# ZOZ owns the task; Instinct is a detachable provider (local, branch only)

| Piece | File | Notes |
|---|---|---|
| Queue, state, leases, retries, events | `queue.js`, `operator.js`, `store-file.js`, `store-pg.js` | No Instinct reference (a test greps for it). |
| Scheduler | `scheduler.js` | Recurring safe jobs, idempotent per slot, durable in `store.meta.schedules`. |
| Provider Adapter + registry | `providers.js` | Contract `{id, kinds, priority, invoke(job,{signal})}`. Priority failover, per-provider timeout, retries, circuit breaker (open/half-open/closed). A task-level failure (`retryable:false`) does not fail over. |
| Local engine | `createLocalEngineProvider` | ZOZ's own real safe executors (node --test, repo reads, status, static analysis). This is the REAL alternate engine. |
| Instinct adapter | `createInstinctProvider(transport)` | Needs an injected transport. No live Instinct bridge exists in this repo, so it is NOT registered by `mount.js`. Tests use a labelled CONTRACT STUB. |
| Budget / quotas | `budget.js` | Per provider/tool: calls/day (default 500), units, payment cents/day (**default 0**: a paid provider is never called), alert at 80%, auto-stop at the limit, UTC-day reset. **Local ledger only: it counts calls made through this layer and does NOT prevent external charges** (a provider's own billing, another use of a key). Only a real billing control at the provider can do that. |
| Kill switch | `kill.js`, `POST /operator/kill {scope: all\|provider\|agent\|scheduler\|external_comms, target, on}` | Bearer-only. `all` claims nothing (jobs stay queued); `agent` holds that job kind without consuming an attempt; `external_comms` blocks every outbound send. Read, export and restore ignore it. |
| Export / import | `export.js`, `GET /operator/export[?table=events&format=ndjson]` | Format `zoz-operator-export/1`: JSON tables (jobs, events, outbox, audit, processed, meta) with sha256 checksums; NDJSON per table. Approval codes are never exported (also scrubbed from outbox text). Jobs awaiting approval import as `failed: approval_lost_on_import` and must be re-requested. Import verifies checksums and refuses a non-empty target. Tested into a fresh file store and a Postgres (PGlite) store. |

## Not done / needs the owner
- Instinct live bridge: a transport endpoint and credential for calling Instinct from ZOZ. Not requested or created.
- Model engines (Gemini via `analyze`) need `GEMINI_API_KEY` and permission to spend; the adapter exists in `executors.js`, untested against Google. No model provider is called by default (cap 0).
- Billing control: nothing here caps real spend at a provider.
- Restore is a library/CLI step (`importBundle`), deliberately not an HTTP endpoint on a live store.

## Delegation to named agents (`agents.js`)
`POST /operator/agents {name, kinds[], providers?[], enabled}` defines an agent; `POST /operator/assign {jobId, agent}` delegates an open job (queued, retry_wait, awaiting_approval) to it; `GET /operator/agents` lists them (`named`). An agent may only take its listed kinds and, if `providers` is set, only those providers run its jobs. Kill by name with `{scope:"agent", target:"<name>"}`. Assignment never bypasses the approval gate. State, `assignee` and an event `job_assigned` are durable and exported. All bearer-only, local.
