# WhatsApp-first ZOZ Operator (branch, not deployed)

Status: local/branch only. Not mounted in `src/server.js`, no deployment, no production worker, no outbound messages unless a `sender` is injected.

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

## Not built (needs decisions or access)
- Persistence: the store is in-memory. A Supabase table + migration for jobs/approvals is not written or applied.
- Real executors: none are registered. Safe kinds with no executor go to `dead_letter: no_executor_registered`. Sensitive kinds have no executors by design.
- Meta credentials/webhook, owner-session source, mounting in server.js, worker scheduling: see PR description.

## Tests
`node --test test/operator.test.js` (20 tests incl. an HTTP end-to-end run with signed mock WhatsApp payloads and a synthetic test tenant).
