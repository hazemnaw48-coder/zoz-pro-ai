-- PROPOSED MIGRATION — NOT APPLIED. Applying it is a production change and needs the owner's explicit go-ahead.
-- Adds the operator pump's own tables and SQL functions. It does not touch any existing table, job, function or policy,
-- and it contains no schedule: the cron block at the bottom is commented out on purpose.
--
-- Review pass 2 (2026-12-01, after the owner read HEAD 2a534e7). What changed and why:
--   * claim now reclaims jobs whose lease EXPIRED because the run that held them died. Before, only queued/failed rows
--     were eligible, so a crash after claim left a row leased forever. A LIVE lease is still never touched, and an
--     expired lease that has used up its attempts is dead-lettered instead of cycling forever.
--   * complete/fail take the caller's lease owner and refuse a stale worker ('lease_lost'). Neither can resurrect a
--     dead job, and fail can no longer turn a succeeded job back into a retry.
--   * enqueue only looks at tasks that have no job yet (before, a backlog of already-mirrored tasks could fill the
--     limit and starve new rows forever) and mirrors with ON CONFLICT DO NOTHING, so a duplicate provider_message_id
--     (a Meta redelivery) skips that one row instead of aborting the whole mirror.
--   * explicit table grants to service_role and revokes from anon/authenticated instead of relying on schema defaults.
--   * Review pass 3 (2026-12-01, after reading the live cron definitions): cron job 10 (zoz-company-agent) claims
--     zoz_pro_company_tasks by owner_id + status='queued' with NO source filter, so it takes whatsapp_inbound tasks too
--     and flips them to 'running' within a minute. The pump used to mirror only status='queued', so it lost any task the
--     worker got to first. enqueue now mirrors queued OR running tasks, and both enqueue and claim carry a staleness
--     window so a backlog (or a first run against history) cannot turn into a burst of late owner notices.
--
-- Rollback (reverse order):
--   drop function public.zoz_operator_complete(uuid, text, integer, text, text);
--   drop function public.zoz_operator_fail(uuid, text, integer, text);
--   drop function public.zoz_operator_claim(integer, integer, text, integer, integer);
--   drop function public.zoz_operator_enqueue(integer, integer);
--   drop table public.zoz_operator_dead_letter, public.zoz_operator_followups, public.zoz_operator_outbox,
--              public.zoz_operator_runs, public.zoz_operator_jobs, public.zoz_operator_kill;
--
-- This file has never been applied, so the widened function signatures below do not leave an older overload behind.
-- (create or replace cannot change an argument list: on an already-migrated database it would create a second function.)

-- 1. Kill state. Missing row = engaged (fail closed). Seeded engaged for every scope.
create table if not exists public.zoz_operator_kill (
  scope text primary key,
  engaged boolean not null default true,
  reason text,
  updated_at timestamptz not null default now()
);
insert into public.zoz_operator_kill (scope, engaged, reason) values
  ('all', true, 'seed: pump inert until the owner disengages'),
  ('external_comms', true, 'seed: no outbound path'),
  ('spend', true, 'seed: no paid calls')
on conflict (scope) do nothing;

-- 2. Jobs mirrored from ZOZ tasks. One row per source task, forever.
create table if not exists public.zoz_operator_jobs (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'whatsapp_inbound',
  source_task_id uuid not null unique references public.zoz_pro_company_tasks(id) on delete cascade,
  source_status text,
  source_created_at timestamptz,
  provider_message_id text,
  conversation_id uuid,
  contact_id uuid,
  channel_id uuid,
  sender_phone text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','leased','succeeded','failed','dead')),
  attempts integer not null default 0,
  lease_owner text,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists zoz_operator_jobs_due_idx on public.zoz_operator_jobs (status, next_attempt_at);
create index if not exists zoz_operator_jobs_lease_idx on public.zoz_operator_jobs (lease_expires_at) where status = 'leased';
create index if not exists zoz_operator_jobs_stale_idx on public.zoz_operator_jobs (source_created_at) where status in ('queued','failed');
create unique index if not exists zoz_operator_jobs_provider_msg_idx on public.zoz_operator_jobs (provider_message_id) where provider_message_id is not null;

-- 3. Owner-facing drafts. Never sent by the pump.
create table if not exists public.zoz_operator_outbox (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.zoz_operator_jobs(id) on delete cascade,
  kind text not null default 'owner_notice',
  body text not null,
  status text not null default 'draft' check (status in ('draft','blocked','sent')),
  requires_owner_approval boolean not null default true,
  send_blocked_reason text not null default 'external_comms_killed',
  created_at timestamptz not null default now()
);

-- 4. Follow-ups. One per job.
create table if not exists public.zoz_operator_followups (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.zoz_operator_jobs(id) on delete cascade,
  kind text not null default 'owner_triage_check',
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','done','canceled')),
  created_at timestamptz not null default now()
);
create index if not exists zoz_operator_followups_due_idx on public.zoz_operator_followups (status, due_at);

-- 5. Dead letters.
create table if not exists public.zoz_operator_dead_letter (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.zoz_operator_jobs(id) on delete cascade,
  source_task_id uuid,
  attempts integer,
  last_error_code text,
  payload jsonb,
  created_at timestamptz not null default now()
);

-- 6. Run log (observability).
create table if not exists public.zoz_operator_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  claimed integer not null default 0,
  succeeded integer not null default 0,
  failed integer not null default 0,
  dead integer not null default 0,
  stopped_reason text,
  lease_owner text,
  limits jsonb not null default '{}'::jsonb
);

-- 7. Enqueue: mirror eligible tasks that have no job yet. Read-only on zoz_pro_company_tasks.
create or replace function public.zoz_operator_enqueue(
  p_limit integer default 50,
  p_max_age_seconds integer default 86400
) returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
        max_age integer := greatest(60, least(604800, coalesce(p_max_age_seconds, 86400)));
begin
  -- status 'queued' OR 'running': cron job 10 (zoz-company-agent, every minute) runs a claim in the function body that
  -- selects these rows by owner_id + status='queued' with NO input->>'source' filter and then flips the row to
  -- 'running'. So a whatsapp_inbound task can already be 'running' by the time the pump looks, and a queued-only mirror
  -- would lose it. The age window keeps a backlog or a first run from drafting notices for days-old messages.
  --
  -- Concurrency: two runs can call this at once. The unique index on source_task_id (and the partial one on
  -- provider_message_id) turns the second insert into a no-op instead of an error, which is why ON CONFLICT DO NOTHING
  -- has no target here. A concurrent uncommitted insert makes the second statement wait for the first and then skip; it
  -- does not fail. Both runs order by created_at, so they contend in the same order and cannot deadlock on each other.
  -- If it ever fails anyway, the pump records enqueue_failed and the next cron tick retries; nothing is lost because the
  -- source rows are only read.
  with src as (
    select t.id, t.input, t.status, t.created_at
    from public.zoz_pro_company_tasks t
    where t.input->>'source' = 'whatsapp_inbound'
      and t.status in ('queued', 'running')
      and t.created_at >= now() - make_interval(secs => max_age)
      and not exists (select 1 from public.zoz_operator_jobs j where j.source_task_id = t.id)
    order by t.created_at asc
    limit greatest(1, least(200, coalesce(p_limit, 50)))
  ), ins as (
    insert into public.zoz_operator_jobs (source_task_id, source_status, source_created_at, provider_message_id, conversation_id, contact_id, channel_id, sender_phone, payload)
    select src.id,
           src.status,
           src.created_at,
           nullif(src.input->>'source_provider_message_id', ''),
           case when src.input->>'conversation_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (src.input->>'conversation_id')::uuid end,
           case when src.input->>'contact_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (src.input->>'contact_id')::uuid end,
           case when src.input->>'channel_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (src.input->>'channel_id')::uuid end,
           nullif(src.input->>'sender_phone', ''),
           src.input
    from src
    on conflict do nothing
    returning 1
  ) select count(*) into n from ins;
  return n;
end $$;

-- 8. Claim: due jobs plus jobs whose lease expired, one winner per job, lease stamped, attempts + 1.
create or replace function public.zoz_operator_claim(
  p_limit integer default 20,
  p_lease_seconds integer default 120,
  p_lease_owner text default 'edge-cron',
  p_max_attempts integer default 4,
  p_stale_after_seconds integer default 86400
) returns setof public.zoz_operator_jobs language plpgsql security definer set search_path = public as $$
declare cap integer := greatest(1, least(10, coalesce(p_max_attempts, 4)));
        stale_after integer := greatest(60, least(604800, coalesce(p_stale_after_seconds, 86400)));
begin
  -- A job whose source task is older than the window is not worth an owner notice any more: bury it as stale instead
  -- of handing it out. This is the backlog case (a long outage, or a first run against old rows), not the normal path.
  with stale as (
    select j.id
    from public.zoz_operator_jobs j
    where j.status in ('queued', 'failed')
      and j.source_created_at is not null
      and j.source_created_at < now() - make_interval(secs => stale_after)
    for update skip locked
  ), buried_stale as (
    update public.zoz_operator_jobs j
       set status = 'dead',
           last_error_code = 'stale_task',
           lease_owner = null,
           lease_expires_at = null,
           updated_at = now()
      from stale s
     where j.id = s.id
    returning j.*
  )
  insert into public.zoz_operator_dead_letter (job_id, source_task_id, attempts, last_error_code, payload)
  select id, source_task_id, attempts, last_error_code, payload from buried_stale
  on conflict (job_id) do nothing;
  -- A run that dies after claiming leaves its rows 'leased'. When such a lease expires the job is due again, but only
  -- while it still has attempts left. Bury the exhausted ones first so a poison job cannot cycle forever.
  with expired as (
    select j.id
    from public.zoz_operator_jobs j
    where j.status = 'leased'
      and j.lease_expires_at is not null
      and j.lease_expires_at < now()
      and j.attempts >= cap
    for update skip locked
  ), buried as (
    update public.zoz_operator_jobs j
       set status = 'dead',
           last_error_code = 'lease_expired',
           lease_owner = null,
           lease_expires_at = null,
           updated_at = now()
      from expired e
     where j.id = e.id
    returning j.*
  )
  insert into public.zoz_operator_dead_letter (job_id, source_task_id, attempts, last_error_code, payload)
  select id, source_task_id, attempts, last_error_code, payload from buried
  on conflict (job_id) do nothing;

  return query
  with due as (
    select j.id
    from public.zoz_operator_jobs j
    where (
        (j.status in ('queued', 'failed')
          and j.next_attempt_at <= now()
          and (j.lease_expires_at is null or j.lease_expires_at < now()))
        or
        (j.status = 'leased'
          and j.lease_expires_at is not null
          and j.lease_expires_at < now()
          and j.attempts < cap)
      )
    order by j.next_attempt_at asc, j.created_at asc
    limit greatest(1, least(50, coalesce(p_limit, 20)))
    for update skip locked
  )
  update public.zoz_operator_jobs j
     set status = 'leased',
         lease_owner = left(coalesce(p_lease_owner, 'edge-cron'), 60),
         lease_expires_at = now() + make_interval(secs => greatest(30, least(900, coalesce(p_lease_seconds, 120)))),
         attempts = j.attempts + 1,
         updated_at = now()
    from due
   where j.id = due.id
  returning j.*;
end $$;

-- 9. Complete: job -> succeeded, one owner draft, one follow-up. Idempotent on job_id, and only the lease holder wins.
create or replace function public.zoz_operator_complete(
  p_job_id uuid,
  p_body text,
  p_followup_seconds integer default 900,
  p_send_blocked_reason text default 'external_comms_killed',
  p_lease_owner text default null
) returns text language plpgsql security definer set search_path = public as $$
declare st text; owner text;
begin
  select status, lease_owner into st, owner from public.zoz_operator_jobs where id = p_job_id for update;
  if st is null then return 'missing'; end if;
  if st = 'succeeded' then return 'duplicate'; end if;
  if st = 'dead' then return 'dead'; end if;
  if p_lease_owner is not null and coalesce(owner, '') <> left(p_lease_owner, 60) then return 'lease_lost'; end if;
  update public.zoz_operator_jobs
     set status = 'succeeded', lease_owner = null, lease_expires_at = null, last_error_code = null, updated_at = now()
   where id = p_job_id;
  insert into public.zoz_operator_outbox (job_id, body, send_blocked_reason)
  values (p_job_id, left(coalesce(p_body, ''), 3000), left(coalesce(p_send_blocked_reason, 'external_comms_killed'), 60))
  on conflict (job_id) do nothing;
  insert into public.zoz_operator_followups (job_id, due_at)
  values (p_job_id, now() + make_interval(secs => greatest(60, least(86400, coalesce(p_followup_seconds, 900)))))
  on conflict (job_id) do nothing;
  return 'succeeded';
end $$;

-- 10. Fail: backoff ladder 30s / 2m / 10m / 30m, then dead + dead letter. Only the lease holder wins.
create or replace function public.zoz_operator_fail(
  p_job_id uuid,
  p_error text,
  p_max_attempts integer default 4,
  p_lease_owner text default null
) returns text language plpgsql security definer set search_path = public as $$
declare a integer; st text; owner text;
        cap integer := greatest(1, least(10, coalesce(p_max_attempts, 4)));
        ladder integer[] := array[30, 120, 600, 1800];
begin
  select attempts, status, lease_owner into a, st, owner from public.zoz_operator_jobs where id = p_job_id for update;
  if a is null then return 'missing'; end if;
  if st = 'succeeded' then return 'duplicate'; end if;
  if st = 'dead' then return 'dead'; end if;
  if p_lease_owner is not null and coalesce(owner, '') <> left(p_lease_owner, 60) then return 'lease_lost'; end if;
  if a >= cap then
    update public.zoz_operator_jobs
       set status = 'dead', last_error_code = left(coalesce(p_error, 'failed'), 120), lease_owner = null, lease_expires_at = null, updated_at = now()
     where id = p_job_id;
    insert into public.zoz_operator_dead_letter (job_id, source_task_id, attempts, last_error_code, payload)
    select id, source_task_id, attempts, last_error_code, payload from public.zoz_operator_jobs where id = p_job_id
    on conflict (job_id) do nothing;
    return 'dead';
  end if;
  update public.zoz_operator_jobs
     set status = 'failed',
         last_error_code = left(coalesce(p_error, 'failed'), 120),
         lease_owner = null,
         lease_expires_at = null,
         next_attempt_at = now() + make_interval(secs => ladder[least(a, array_length(ladder, 1))]),
         updated_at = now()
   where id = p_job_id;
  return 'retry';
end $$;

-- 11. RLS: on, no policies. Only the service role (the Edge Function) may touch these tables, and that is granted
--     explicitly here rather than left to schema defaults. service_role carries BYPASSRLS in Supabase, so the function
--     reaches these rows while anon and authenticated get nothing even if a later default privilege grants them access.
alter table public.zoz_operator_kill enable row level security;
alter table public.zoz_operator_jobs enable row level security;
alter table public.zoz_operator_outbox enable row level security;
alter table public.zoz_operator_followups enable row level security;
alter table public.zoz_operator_dead_letter enable row level security;
alter table public.zoz_operator_runs enable row level security;

revoke all on table public.zoz_operator_kill, public.zoz_operator_jobs, public.zoz_operator_outbox,
                   public.zoz_operator_followups, public.zoz_operator_dead_letter, public.zoz_operator_runs
  from anon, authenticated;
grant select, insert, update, delete on table public.zoz_operator_kill, public.zoz_operator_jobs,
      public.zoz_operator_outbox, public.zoz_operator_followups, public.zoz_operator_dead_letter,
      public.zoz_operator_runs to service_role;

revoke all on function public.zoz_operator_enqueue(integer, integer) from public, anon, authenticated;
revoke all on function public.zoz_operator_claim(integer, integer, text, integer, integer) from public, anon, authenticated;
revoke all on function public.zoz_operator_complete(uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.zoz_operator_fail(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.zoz_operator_enqueue(integer, integer) to service_role;
grant execute on function public.zoz_operator_claim(integer, integer, text, integer, integer) to service_role;
grant execute on function public.zoz_operator_complete(uuid, text, integer, text, text) to service_role;
grant execute on function public.zoz_operator_fail(uuid, text, integer, text) to service_role;

-- 12. SCHEDULE — NOT ENABLED. Uncomment only after the migration is applied, the function is deployed and
--     OPERATOR_PUMP_SECRET exists in Vault under the name used below. No existing job is modified.
--     Name check done 2026-12-01: active jobs are zoz-daily-youtube-analytics, zoz-live-channel-monitor,
--     zoz-company-agent-worker, zoz-weekly-system-review, zoz-daily-strategic-agent-analysis,
--     zoz-daily-revenue-growth-review, zoz-fieldops-routine-monitor, zoz-mehwar-stale-task-recovery. No "zoz_operator_pump".
--
-- select vault.create_secret('<pump bearer>', 'zoz_operator_pump_secret', 'Bearer for zoz-operator-pump');
--
-- select cron.schedule(
--   'zoz_operator_pump',
--   '* * * * *',
--   $$
--   select net.http_post(
--     url := 'https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-operator-pump',
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'zoz_operator_pump_secret' limit 1)
--     ),
--     body := '{"limit":20}'::jsonb,
--     timeout_milliseconds := 20000
--   );
--   $$
-- );
--
-- Rollback: select cron.unschedule('zoz_operator_pump');
