# Operator pump activation record (steps 1 to 5 EXECUTED LIVE, step 6 NOT executed)

Project `oxyzxbkwhafzaztraowc`. Kill scopes `all`, `external_comms` and `spend` are all engaged, so the pump answers
`emergency_stop_all` and processes nothing. Step 6 below was not run.

## LIVE state, verified 2026-12-01 16:21 to 16:23 EET

| item | value |
| --- | --- |
| migration | `20261201132636_zoz_operator_pump` applied (in `supabase_migrations.schema_migrations`); 4 functions `zoz_operator_claim/complete/enqueue/fail` exist; claim has `p_stale_after_seconds` |
| tables | `zoz_operator_jobs`, `_outbox`, `_runs`, `_dead_letter` all 0 rows; kill scopes `all`, `external_comms`, `spend` = engaged |
| function | `zoz-operator-pump` v1 ACTIVE, `verify_jwt=false`; health: `auth_ready=true`, `outbound=disabled` |
| function secret | `OPERATOR_PUMP_SECRET` present (16 names now, was 15) |
| Vault secret | `zoz_operator_pump_secret` present, 64 chars, same value (names and length only; value never printed) |
| cron | new job id 17 `zoz_operator_pump`, `* * * * *`, active; Bearer read from Vault at call time. Jobs 6,7,10,11,12,13,14,16 unchanged |
| first live tick | 2026-12-01 16:23 EET: cron run `succeeded`; HTTP 200, `stopped: emergency_stop_all`, enqueued 0, claimed 0 |

Still LOCAL/SIMULATED: the Instinct events path (no inbound endpoint exists), and every end-to-end test. Nothing live sends.

The sections below are the original plan, kept for rollback commands. Where they say "not deployed" or "never applied" they
describe the state at 15:16 and are superseded by the table above.

## The operations, in order

### 1. Apply the migration

```
supabase db push        # or paste supabase/migrations/20261201160000_zoz_operator_pump.sql into the SQL editor
```

- **Creates** 6 tables (`zoz_operator_kill`, `_jobs`, `_outbox`, `_followups`, `_dead_letter`, `_runs`) and 4 functions
  (`enqueue`, `claim`, `complete`, `fail`), all in `public`, all `zoz_operator_*`.
- **Does not touch** any existing table, function, policy or job. The cron block at the bottom of the file is commented
  out, so applying it schedules nothing.
- **Impact**: new objects only. RLS is on with no policies, so `anon` and `authenticated` get nothing; `service_role` is
  granted explicitly.
- **Verify**: `select count(*) from public.zoz_operator_kill` returns 3 rows, all `engaged = true`.
- **Rollback**: the drop list in the file header, in reverse order (4 functions, then 6 tables).

### 2. Generate the pump secret locally and store it twice

```
openssl rand -hex 32 > /tmp/pump-secret        # never printed, never pasted into chat
supabase secrets set OPERATOR_PUMP_SECRET="$(cat /tmp/pump-secret)" --project-ref oxyzxbkwhafzaztraowc
```

and, in SQL, the same value for the cron job to read:

```
select vault.create_secret('<the same value>', 'zoz_operator_pump_secret', 'Bearer for zoz-operator-pump');
```

- **Impact**: one new function secret, one new Vault secret. No existing secret is read or changed.
- **Verify**: `select name from vault.secrets where name = 'zoz_operator_pump_secret'` returns one row; the secrets list
  shows `OPERATOR_PUMP_SECRET`.
- **Rollback**: `supabase secrets unset OPERATOR_PUMP_SECRET`, and `delete from vault.secrets where name = 'zoz_operator_pump_secret'`.
- **Note**: the two copies must be identical. The function compares the incoming Bearer in constant time; a mismatch
  returns 401 and the pump does nothing.

### 3. Deploy the function

```
supabase functions deploy zoz-operator-pump --no-verify-jwt --project-ref oxyzxbkwhafzaztraowc
```

- **Why `--no-verify-jwt`**: the caller is pg_cron, not a Supabase client. The gateway would reject a non-JWT Bearer, so
  the function does its own check instead. That means the endpoint is reachable without a Supabase JWT and the pump
  secret is the only gate. `?health=1` is the one unauthenticated response and it returns booleans and limits only.
- **Impact**: one new Edge Function. No existing function is replaced or changed.
- **Verify**: `curl -s 'https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-operator-pump?health=1'` returns
  `{"ok":true,...,"outbound":"disabled","auth_ready":true,...}`; a POST without the Bearer returns 401 and writes nothing.
- **Rollback**: `supabase functions delete zoz-operator-pump --project-ref oxyzxbkwhafzaztraowc`.

### 4. Enable the cron job

Uncomment the block at the end of the migration file and run it once:

```
select cron.schedule(
  'zoz_operator_pump',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-operator-pump',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'zoz_operator_pump_secret' limit 1)
    ),
    body := '{"limit":20}'::jsonb,
    timeout_milliseconds := 20000
  );
  $$
);
```

- **Impact**: adds a 9th job. The 8 existing jobs are not modified. Every minute, pg_net posts to the function; the
  function returns `emergency_stop_all` while kill scope `all` is engaged, so the only cost is one HTTP call a minute.
- **Verify**: `select jobid, jobname, schedule, active from cron.job where jobname = 'zoz_operator_pump'` returns one row;
  `select status_code from net._http_response order by created desc limit 5` shows 200s within a couple of minutes.
- **Rollback**: `select cron.unschedule('zoz_operator_pump');`

### 5. Optional label

```
supabase secrets set OPERATOR_PUMP_LEASE_OWNER="edge-cron-zoz" --project-ref oxyzxbkwhafzaztraowc
```

- **Impact**: the lease owner recorded on each claimed job and in `zoz_operator_runs`. Cosmetic; useful when more than
  one caller ever exists.
- **Rollback**: `supabase secrets unset OPERATOR_PUMP_LEASE_OWNER`.

### 6. Take the pump out of emergency stop (the only step that changes behaviour)

```
update public.zoz_operator_kill set engaged = false, updated_at = now() where scope = 'all';
```

- **Impact**: from the next cron tick the pump mirrors eligible `whatsapp_inbound` tasks (queued or running, newer than
  24 h) into its own queue and writes one owner-facing **draft** per job plus one follow-up. `external_comms` and
  `spend` stay engaged, and the function has no send path at all, so nothing is sent and nothing is spent.
- **Verify**: `select count(*) from public.zoz_operator_outbox` and `select * from public.zoz_operator_runs order by started_at desc limit 5`.
- **Rollback**: `update public.zoz_operator_kill set engaged = true where scope = 'all';` The pump goes inert on the next
  tick; rows already written stay and can be inspected or deleted.

## What this package does not do

- It does not change the 8 existing jobs, `zoz-whatsapp-control` v6, or anything Meta/WhatsApp.
- It does not enable any outbound send: no Graph host and no `/messages` path exists in the function, and a test asserts it.
- It does not create a customer-facing channel, an email path, or an Instinct inbound endpoint.

## Known behaviours to accept with the approval

1. **Cron job 10 also consumes these tasks.** `zoz-company-agent` (job 10, every minute) claims `zoz_pro_company_tasks`
   by `owner_id` + `status='queued'` with no `input->>'source'` filter and flips the row to `running`. The pump mirrors
   `queued` **and** `running`, so it still sees the task, and it never writes to that table (a test asserts the source row
   is byte-identical before and after). The consequence is double handling: the company agent runs the task and the
   operator also drafts an owner notice for it. Making job 10 skip `whatsapp_inbound` is a separate change to a
   production function and is not in this package.
2. **Cron job 16 does not touch these rows**: it filters `app_key='mehwar-saas'`, which a WhatsApp inbound task never has.
3. **The pump is additive and reversible**: every step above has its own rollback, and steps 1 to 5 change no behaviour
   while kill scope `all` is engaged.
