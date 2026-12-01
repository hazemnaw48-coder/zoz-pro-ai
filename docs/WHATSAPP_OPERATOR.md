# WhatsApp-first ZOZ Operator (branch, not deployed)

Status: local/branch only. Mounted in `src/server.js` behind `ZOZ_OPERATOR_ENABLED=1` (off by default, 404 otherwise), no deployment, no production worker, no outbound messages unless a `sender` is injected.

## Current architecture (2026-12-01). Read this before running anything.

There are two separate things in this repo, and the difference matters:

1. **The request-path operator** (this document, `src/operator/*`, Node): the webhook handler, queue, approvals, executors and the file or Postgres store. It runs in-process with `src/server.js` and drains in-band. It is LOCAL only. Its file store needs a disk and a single writer; `docs/operator/proposed_migration_zoz_operator_state.sql` is a proposal, not applied.
2. **The scheduled pump**: the owner chose the free Supabase path, so this is **not** a Node worker. It is a Supabase Edge Function (Deno) at `supabase/functions/zoz-operator-pump`, driven by the existing pg_cron + pg_net, with its own tables and functions in `supabase/migrations/20261201160000_zoz_operator_pump.sql`. That migration is **PROPOSED and NOT APPLIED**, the function is **not deployed**, no cron job exists and no secret has been created. See `supabase/functions/zoz-operator-pump/README.md`.

Consequences for anyone reading older notes here or in `docs/operator/`:

- **Do not apply `docs/operator/proposed_migration_zoz_operator_jobs.sql`.** It is the earlier Node-store design, it is superseded, and it reuses the table name `zoz_operator_jobs` with a different shape, so applying it would silently collide with the Edge Function migration.
- **Do not run a Node worker as the pump.** The always-on Node host question is closed by the Edge Function decision; no Node worker should be started for it.
- There is **no `deno.lock`** in the repo (a stray one was committed by mistake and removed; it is now ignored).
- The ZOZ -> Instinct events path (outbox, signed notifications, the Instinct-side consumer, stages and measured poll latency) is in `docs/operator/INSTINCT_EVENTS_PATH.md`. It is local only: there is no live Instinct inbound path.

## Flow
Meta webhook (signed) -> `verifyMetaSignature` -> `extractMessages` -> sender check against the owner session (phone match, session active, not expired; any other sender gets no job and no reply) -> idempotency by `tenant:wamid` -> `parseApproval` / `classifyCommand` -> job (`J-0001`...) -> queue -> executor registry -> evidence check -> WhatsApp status message.

## Classes
- safe: status, read, analyze, build_branch, run_tests, preview, report, followup. Auto-run.
- sensitive: merge, deploy, production_write, oauth, social_publish, delete, spend, workers_change. State `awaiting_approval`; a separate owner message `وافق CODE` / `approve CODE` is required. The code is bound to one job and a hash of its exact text, one-time, expires in 30 minutes. Compound commands fail closed (any sensitive match makes the whole job sensitive). A command can't approve itself.
- unknown: `needs_clarification`, never runs.

## Queue
States: needs_clarification, awaiting_approval, queued, running, retry_wait, succeeded, unverified, failed, dead_letter, rejected, expired, cancelled. Lease/timeout per job (default 60s), retries with exponential backoff (5s, 10s), 3 attempts then `dead_letter`, non-retryable errors go to `failed`, worker heartbeat extends leases and feeds `store.health()`. `succeeded` requires non-empty evidence from the executor, otherwise `unverified`.

## Status messages
Arabic, generated from job state only. Success wording ("تم التحقق") exists only for `succeeded`. Messages respect the 24h WhatsApp service window; outside it the outbox records `window_closed` and nothing is sent.

## Durable queue
`src/operator/store-file.js`: JSON snapshot, atomic write, mode 0600, single writer; restart/recovery tested (queued survives, mid-run crash lease expires then retries, approvals/replay dedupe survive restart). Multi-instance design: `docs/operator/proposed_migration_zoz_operator_jobs.sql` (proposed, not applied, untested).

## Executors (real, safe kinds only)
Available: run_tests, status, report, followup, read (README.md and docs/*.md only), build_branch (LOCAL branch from HEAD in a temp worktree + `npm run build`; writes no code, never pushes), preview (boots the app as a LOCAL process and probes /api/health and /; not a deployed Preview).
analyze: built-in STATIC analysis (syntax check of up to 400 JS files, risky-pattern and secret-shape scan reporting locations only, never values). Optional model analysis of one README/docs file only when the host has GEMINI_API_KEY and GEMINI_MODEL (injected-fetch test only, NOT tested against Google).
Not existing at all: any executor that writes code or pushes (no coding agent, no push credential on the operator), any deployed Preview. Sensitive kinds have no executors.

## Panel
`public/operator.html` (read-only; no approve buttons, approval CODE never exposed) over bearer-only endpoints: /operator/jobs, /operator/jobs/J-xxxx, /operator/queue, /operator/agents, /operator/approvals, /operator/outbox, /operator/status.

## Postgres
`docs/operator/proposed_migration_zoz_operator_jobs.sql` applied and tested on a real Postgres engine (PGlite, a devDependency; fresh in-memory database per test) in `test/operator-pg.test.js`: RLS on/no policies, idempotency unique, state and evidence CHECKs, claim function. NOT tested: true multi-connection SKIP LOCKED races, a Supabase project, and there is no runtime Postgres adapter yet (the running store is the file store).

## Outbound adapters
MOCK_ADAPTER_NOT_WHATSAPP (default) vs META_CLOUD_API (only if the owner configures credentials; request shape tested with a fake fetch, NOT tested against Meta).

See `docs/operator/ACTIVATION_CHECKLIST.md`.

## Event feed, worker loop and latency proof (local only)
- `GET /operator/events?after=N` (bearer): append-only feed (`webhook_received`, `job_created`, `job_state`, `outbound`, `events_read`, `followup_sent`). No message text or approval codes.
- `POST /operator/events/ack {upTo, reader}` (bearer): records `events_read` with a timestamp = the read time.
- `POST /operator/followup {jobId, text<=500}` (bearer): sends only to the verified owner phone through the adapter; records `followup_sent`. Subject to the 24h service window.
- `ZOZ_OPERATOR_WORKER_INTERVAL_MS` (>=50): optional background worker loop; the webhook then only enqueues. Unset = old inline drain.
- `src/operator/consumer.js`: LOCAL rule-based reader (not ChatGPT) that proves the poll/ack/follow-up contract.
- `npm run e2e:operator [text] [out.json]` prints the measured timeline; `test/operator-e2e-latency.test.js` asserts ordering. Numbers are local, mock adapter, loop 100 ms, poll 200 ms: they are configuration-dependent, not a promise for production.
- NOT proven: real Meta delivery, ChatGPT or Make reading the feed, a deployed host, Supabase runtime store.

## Postgres runtime store (`src/operator/store-pg.js`)
`openPgJobStore(db, {id})` persists the full queue snapshot in `zoz_operator_state` (RLS on, no policies) with an optimistic version guard: a second instance writing the same id gets `store_conflict` instead of overwriting. Proven on PGlite (restart survival, idempotency, conflict). NOT mounted in `mount.js` (needs a real `pg`/Supabase driver and project) and NOT tested against Supabase. Snapshot persistence is single-writer by design; per-row `SKIP LOCKED` claiming (proposed migration) is proven on PGlite as SQL only.
