# zoz-operator-pump (Edge Function, Deno)

A scheduled pump for the operator link, written for Supabase Edge Functions so it needs no Node host and no new resource.
It is **not deployed** and no cron job points at it.

## What one run does

1. Reads the kill table (`zoz_operator_kill`). A missing or engaged `all` scope stops the run with `emergency_stop_all` before anything else happens. Seeded engaged.
2. Calls `zoz_operator_enqueue(limit)` — mirrors eligible `zoz_pro_company_tasks` rows (`input->>source = 'whatsapp_inbound'`, `status = 'queued'`) into `zoz_operator_jobs`, `on conflict (source_task_id) do nothing`. It never writes to `zoz_pro_company_tasks`.
3. Calls `zoz_operator_claim(limit, lease_seconds, lease_owner)` — `for update skip locked`, so two overlapping cron fires can never process the same job, and a crashed run releases its jobs when the lease expires.
4. For each claimed job, `zoz_operator_complete(job, body, followup_seconds, send_blocked_reason)` in one transaction: job to `succeeded`, one `zoz_operator_outbox` draft (`requires_owner_approval = true`, `status = 'draft'`), one `zoz_operator_followups` row. Idempotent on `job_id`.
5. On error, `zoz_operator_fail(job, error, max_attempts)` — attempts +1, `next_attempt_at` from the backoff ladder 30s / 2m / 10m / 30m, and at the 4th attempt the job goes to `dead` plus a `zoz_operator_dead_letter` row.
6. Records one `zoz_operator_runs` row (observability only; a failure there never fails the run).

## Limits that cannot be exceeded

- `maxItems` 20 per run, hard cap 50; `maxRuntimeMs` 8000 (a caller may lower it, never raise it past 20000); `leaseSeconds` 120; `maxAttempts` 4.
- **No outbound path exists in this function.** No Graph call, no customer message: the only thing it writes is an owner-facing draft. Every response reports `outbound: "disabled"`. Meta sends stay with `zoz-whatsapp-control` and the owner's approval.
- `external_comms` and `spend` kill scopes are seeded engaged and reported in every summary.

## Env (names only)

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (already present in the project), `OPERATOR_PUMP_SECRET` (the Bearer the cron job presents; the scheduled SQL reads it from Supabase Vault — **not present yet**), `OPERATOR_PUMP_LEASE_OWNER` (optional label).

## Compatibility with the live webhook (zoz-whatsapp-control v6)

The pump only reads what v6 already writes: `zoz_pro_company_tasks` rows whose `input.source = 'whatsapp_inbound'` and whose `input.source_provider_message_id` is the provider id. It never touches `zoz_whatsapp_*` tables or the webhook. v6 stays the only webhook; this function is additive and reversible by dropping its five tables. The existing jobs (`zoz-company-agent-worker` every minute, `zoz-mehwar-stale-task-recovery` every 3 minutes) keep working because the pump never changes task status or claims tasks.

## Tests (local only, no network, no deploy)

- `test/operator-pump-core.test.js` — backoff, kill gating, limits, draft shape, and an assertion that the module contains no Graph host.
- `test/operator-pump-http.test.js` — a real HTTP server around `handle()` plus a mock PostgREST: 401 without the token, inert under emergency stop, single-processing under a lease, retry then dead-letter, idempotent duplicate fire, item and runtime limits, and zero requests to any external host.
- `node scripts/operator-pump-e2e.mjs` — the same path as a runnable report.
