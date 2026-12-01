# WhatsApp-first ZOZ Operator (branch, not deployed)

Status: local/branch only. Mounted in `src/server.js` behind `ZOZ_OPERATOR_ENABLED=1` (off by default, 404 otherwise), no deployment, no production worker, no outbound messages unless a `sender` is injected.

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
Available: run_tests (fixed `node --test`, optional `test/*.test.js` target, success needs exit 0, pass>0, fail 0), status, report, followup, read (README.md and docs/*.md only).
Unavailable, fail explicitly with `executor_unavailable`: analyze, build_branch, preview. Sensitive kinds have no executors.

## Outbound adapters
MOCK_ADAPTER_NOT_WHATSAPP (default) vs META_CLOUD_API (only if the owner configures credentials; request shape tested with a fake fetch, NOT tested against Meta).

See `docs/operator/ACTIVATION_CHECKLIST.md`.
