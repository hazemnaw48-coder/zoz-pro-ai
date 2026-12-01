-- SUPERSEDED (2026-12-01): the operator queue now lives in supabase/migrations/20261201160000_zoz_operator_pump.sql,
-- which also uses the name zoz_operator_jobs but with a different shape (uuid id, source_task_id, lease columns).
-- Do not apply this file: create table if not exists would silently skip against that table and the two schemas
-- cannot coexist. Kept only as the record of the earlier Node-store design.
-- PROPOSED ONLY. Not in supabase/migrations/, not applied anywhere, not tested against Postgres.
-- Durable multi-instance store for the WhatsApp operator queue. The local implementation (src/operator/store-file.js)
-- is a single-writer JSON file with the same semantics; this is the design for a shared store.
-- Access is service-role from an Edge Function/server only. RLS enabled with NO policies: anon/authenticated get nothing.
create table if not exists public.zoz_operator_jobs (
  id text primary key,
  tenant_id text not null,
  idempotency_key text not null,
  text text not null,
  klass text not null check (klass in ('safe','sensitive','unknown')),
  kind text,
  kinds text[] not null default '{}',
  state text not null check (state in ('needs_clarification','awaiting_approval','queued','running','retry_wait','succeeded','unverified','failed','dead_letter','rejected','expired','cancelled')),
  attempts int not null default 0,
  max_attempts int not null default 3,
  timeout_ms int not null default 60000,
  next_run_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  worker_id text,
  approval jsonb,            -- {code, status, actionHash, expiresAt, decidedAt}
  result jsonb,              -- {evidence: text[]}; state 'succeeded' requires non-empty evidence
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key),
  check (state <> 'succeeded' or jsonb_array_length(coalesce(result->'evidence','[]'::jsonb)) > 0)
);
create index if not exists zoz_operator_jobs_claim_idx on public.zoz_operator_jobs (next_run_at) where state in ('queued','retry_wait');
create table if not exists public.zoz_operator_events (
  id bigserial primary key,
  tenant_id text not null,
  job_id text references public.zoz_operator_jobs(id),
  kind text not null,        -- processed_message | state_change | outbound
  key text,
  details jsonb not null default '{}',
  at timestamptz not null default now(),
  unique (tenant_id, kind, key)
);
alter table public.zoz_operator_jobs enable row level security;
alter table public.zoz_operator_events enable row level security;
-- Atomic claim (SECURITY INVOKER): one worker wins per job.
create or replace function public.zoz_operator_claim(p_worker text)
returns setof public.zoz_operator_jobs language sql as $$
  update public.zoz_operator_jobs j set state='running', attempts=attempts+1, worker_id=p_worker,
         lease_expires_at = now() + (timeout_ms || ' milliseconds')::interval, updated_at=now()
  where j.id = (select id from public.zoz_operator_jobs where state in ('queued','retry_wait') and next_run_at <= now()
                order by next_run_at for update skip locked limit 1)
  returning j.*;
$$;
