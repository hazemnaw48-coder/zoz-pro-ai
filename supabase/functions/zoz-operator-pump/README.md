# zoz-operator-pump (Edge Function, Deno)

A scheduled pump for the operator link, written for Supabase Edge Functions so it needs no Node host and no new resource.
It is **not deployed** and no cron job points at it.

## What one run does

1. Reads the kill table (`zoz_operator_kill`). A missing or engaged `all` scope stops the run with `emergency_stop_all` before anything else happens. Seeded engaged.
2. Calls `zoz_operator_enqueue(limit, max_age)` — mirrors `zoz_pro_company_tasks` rows (`input->>source = 'whatsapp_inbound'`, `status in ('queued','running')`, created within the age window) that have no job yet into `zoz_operator_jobs`, `on conflict do nothing`. It never writes to `zoz_pro_company_tasks`.
3. Calls `zoz_operator_claim(limit, lease_seconds, lease_owner, max_attempts, stale_after)` — `for update skip locked`, so two overlapping cron fires can never process the same job. A job whose source task is older than the staleness window is dead-lettered as `stale_task` instead of being handed out.
4. For each claimed job, `zoz_operator_complete(job, body, followup_seconds, send_blocked_reason, lease_owner)` in one transaction: job to `succeeded`, one `zoz_operator_outbox` draft (`requires_owner_approval = true`, `status = 'draft'`), one `zoz_operator_followups` row. Idempotent on `job_id`.
5. On error, `zoz_operator_fail(job, error, max_attempts, lease_owner)` — `next_attempt_at` from the backoff ladder 30s / 2m / 10m / 30m, and at the 4th attempt the job goes to `dead` plus a `zoz_operator_dead_letter` row.
6. Records one `zoz_operator_runs` row (observability only; a failure there never fails the run).

## Leases: what happens when a run dies

A run that dies after claiming leaves rows in `leased`. The lease is the only thing that separates "someone is working on it" from "someone *was* working on it", so the claim query treats the two differently:

- **Live lease** (`lease_expires_at > now()`): never claimed, never touched. This is what stops two overlapping fires from handling one job.
- **Expired lease with attempts left** (`lease_expires_at < now()`, `attempts < max_attempts`): due again on the next fire, and the claim counts the lost attempt (`attempts + 1`). A job that keeps crashing therefore walks the same ladder as a job that keeps failing.
- **Expired lease with no attempts left** (`attempts >= max_attempts`): the claim dead-letters it (`last_error_code = 'lease_expired'`) instead of handing it out again, so a poison job cannot cycle forever.

`complete` and `fail` take the caller's lease owner and refuse a worker whose lease was taken over (`lease_lost`). A stale worker can therefore never write a second draft or clear another worker's lease. Neither function can move a `dead` job, and `fail` cannot turn a `succeeded` job back into a retry.

## Limits that cannot be exceeded

- `maxItems` 20 per run, hard cap 50; `maxRuntimeMs` 8000 (a caller may lower it, never raise it past 20000); `leaseSeconds` 120; `maxAttempts` 4; `maxAgeSeconds` 86400 (only mirror source tasks newer than a day) and `staleAfterSeconds` 86400 (bury a job whose source task has aged out). Both are clamped in SQL to 60 s .. 7 days.
- **No outbound path exists in this function.** No Graph call, no customer message: the only thing it writes is an owner-facing draft. Every response reports `outbound: "disabled"`. Meta sends stay with `zoz-whatsapp-control` and the owner's approval.
- `external_comms` and `spend` kill scopes are seeded engaged and reported in every summary.

## Env (names only)

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (already present in the project), `OPERATOR_PUMP_SECRET` (the Bearer the cron job presents; the scheduled SQL reads it from Supabase Vault — **not present yet**), `OPERATOR_PUMP_LEASE_OWNER` (optional label; two instances should use different labels so the run log shows which one held a lease).

## Checking the Deno entrypoint

`deno check index.ts` passes with the Deno built-ins alone. It used to fail while resolving `jsr:@supabase/functions-js/edge-runtime.d.ts`, whose own types import `npm:openai@^4.52.5`; that package is type-only, we use no Supabase client types, so the import was removed rather than papered over. Nothing else changed: `index.ts` still only reads four env names and hands the request to `handle()`.

## Compatibility with the live webhook (zoz-whatsapp-control v6)

The pump only reads what v6 already writes: `zoz_pro_company_tasks` rows whose `input.source = 'whatsapp_inbound'`, written with `owner_id = 3361f235-cf85-4678-b7ab-87068f06c207` and deduped by `input.source_provider_message_id`. It never touches `zoz_whatsapp_*` tables or the webhook. v6 stays the only webhook; this function is additive and reversible by dropping its six tables.

The two cron jobs that touch the same table were read from `cron.job` on 2026-12-01, and one of them matters:

- **Job 10, `zoz-company-agent-worker`, every minute**: calls the `zoz-company-agent` Edge Function, which claims with
  `zoz_pro_company_tasks?owner_id=eq.<owner>&status=eq.queued&order=priority.asc,created_at.asc&limit=1` and then PATCHes that row to `running`.
  **There is no `input->>'source'` filter**, so it does take `whatsapp_inbound` tasks. This is why the pump mirrors `queued` **and** `running`: if it only looked at `queued`, a task the worker claimed in the same minute would never reach the operator.
- **Job 16, `zoz-mehwar-stale-task-recovery`, every 3 minutes**: filters `owner_id = <owner>`, `status = 'running'`, `updated_at < now() - 12 min` **and** `input->>'app_key' = 'mehwar-saas'`. A WhatsApp inbound task has no `app_key`, so job 16 never touches it.

What this means, honestly: there is no write-write race, because the pump never updates `zoz_pro_company_tasks`; it only reads. But a WhatsApp inbound task **is** also executed by the company agent, so the owner can get both the agent's result and the operator's draft for the same message. Whether the worker should skip `whatsapp_inbound` is an owner decision on a production function this branch does not change.

## Tests (local only, no network, no deploy)

- `test/operator-pump-core.test.js` — backoff, kill gating, limits, draft shape, and an assertion that the module contains no Graph host.
- `test/operator-pump-migration.test.js` — applies the **real** migration file to Postgres (PGlite, WASM) with a stub for `zoz_pro_company_tasks` and the three Supabase roles, then exercises it: the kill seed, RLS on with no policies, service-role-only grants, enqueue dedupe and the starvation fix, live vs expired leases, the exhausted-lease dead letter, the lease-owner guard, complete idempotency, the full backoff ladder, and a check that no schedule line in the file is uncommented.
- `test/operator-pump-http.test.js` — a real HTTP server around `handle()` plus a mock PostgREST that follows the same claim rules: 401 without the token, inert under emergency stop, single-processing under a lease, a crashed run recovered after expiry, a stalled worker refused after takeover, retry then dead-letter, duplicate fire, item and runtime limits, and zero requests to any external host.
- `node scripts/operator-pump-e2e.mjs` — the same path as a runnable report.
