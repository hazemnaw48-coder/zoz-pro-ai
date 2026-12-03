# ZOZ Core: stop controls review and worker enable plan (DRAFT, doc only)
Repo hazemnaw48-coder/zoz-pro-ai, main b4ac132. Source review only. Nothing deployed or changed.

## A. Stop controls, repeat limits, budget caps found in source (VERIFIED by reading source)
| Control | Where | State |
|---|---|---|
| Depth cap for handoffs | zoz-company-agent/index.ts ~L753 (`depth >= 2`) | present, live-proven (chain stopped at depth 2) |
| Forced no-external-action on seeded child tasks | index.ts ~L826-839 (external_actions_authorized:false, approval_required:false, cost_limit:0) | present |
| Auto-accept only if approval_required=false AND external_actions_authorized!=true AND checkpoint verified | index.ts ~L415, ~L571 | present |
| Retry / backoff / dead-letter | department_executions.ts L22-27: 3 attempts, backoff 60s doubling to 15m, 2 stale recoveries, 15m lease | present, VERIFIED LOCAL (unit + retry-sim test) |
| Lease guard against duplicate writers | leaseGuardFilter, index.ts ~L1858, ~L1982 | present, VERIFIED LOCAL |
| Queue sweep size | 5 queued tasks examined per tick | present |
| Per-department / per-agent stop | routing only considers status=active departments and agents (index.ts ~L682-683); an inactive one makes tasks back off, then dead-letter | works as a stop lever, needs a DB status change (owner action), NOT TESTED live |
| Global kill switch (one flag that halts all autonomous runs) | none found in the function | MISSING |
| Monthly budget enforcement | `budget_monthly` column is read for display (~L1501); no enforcement found | MISSING / NOT FOUND |
| Per-day task creation / repeat cap | none found | MISSING |
| Alerting on dead-letter | dead-letter is a task row (failed, "dead_letter:" prefix); no push alert found | MISSING |

Gap statement: the system must NOT be called safe for continuous unattended runs until a global stop flag, a daily run cap and a dead-letter alert exist.

## B. Proposed local change (Draft PR, not applied)
1. Add an owner-controlled flag (for example a row in an existing settings/memory table, key `company_autonomy_paused`) read at the top of the cron tick: if paused, return without claiming any task. Adds one read per tick.
2. Add a daily cap on tasks claimed per owner (count of runs started today); stop at the cap.
3. Count dead-lettered tasks per day and expose them in the existing status action for the dashboard/WhatsApp report.
4. Tests with the fake REST harness (chain test) for pause, cap and dead-letter count.
No schema change if an existing table is reused. If a new column or table is needed, that is a separate DB approval request.

## C. Why the Vercel panel says worker disabled (VERIFIED from src/cloud-queue.js, src/cloud-run-worker.js, live /api/health)
The flag reports only the Cloud Run in-band worker. Panel runtime is vercel-queue (queuedCommands 0). That worker only runs system:health-check, system:project-summary and text-only gemini:assist. The real autonomous loop is the Supabase cron on zoz-company-agent (picked up a task in ~55s in the 15:47 test).

## D. Cloud Run worker enable plan (NOT EXECUTED, needs separate owner approval)
Affected: a Cloud Run service (Dockerfile and cloudbuild.yaml exist in repo), its env settings and secrets.
- Env: ZOZ_PRO_EXECUTION_RUNTIME=cloud-run-inband, ZOZ_PRO_STATE_BACKEND=supabase, Supabase credentials as Cloud Run secrets (owner sets them; never in chat), ZOZ_PRO_WORKER_SWEEP_LIMIT (default 10).
- max-instances=1 (required by the source comments to avoid double execution), concurrency low.
- Trigger: authenticated POST /api/worker/sweep from a scheduler.
- Prereqs before enabling: section B controls merged and tested; a staging/preview run with synthetic data.
- Cost: NOT KNOWN. No billing data available to me; any estimate would be a guess. Owner to confirm the Cloud Run and scheduler budget cap first.
- Risks: duplicate execution (mitigated by durable claim, in-flight guard, lease guard, max-instances=1); load (10 commands per sweep); wrong runtime flags leave it "cloud-run-misconfigured".
- Rollback: unset ZOZ_PRO_EXECUTION_RUNTIME or set max-instances=0 / delete the scheduler job; command rows stay in Supabase and are idempotently skipped when completed.
- Open question: whether this worker adds anything over the existing Supabase cron path. It handles the panel's control commands (health-check, project-summary), not company department tasks.


## E. Update after PR #124 review (owner review 16:33 EET)
### E1. Naming: this is a company-agent pause, NOT a global kill switch
The pause flag and daily cap are read only at the top of zoz-company-agent `run_next`. That covers the company task loop and the managed-app command worker it runs (both sit behind that guard). It does NOT cover:
| Writer | Own stop control | Covered by pause flag |
|---|---|---|
| zoz-pro-agent autonomous worker (15-min Supabase cron) | none verified by me | NO |
| zoz-screen-factory / source-write | none found (retry caps only) | NO |
| operator-pump (#98) | its own kill scopes (external_comms, spend) per prior report, NOT re-verified | NO |
| zoz-whatsapp-control | emergency_stop per prior report (is_enabled=false), NOT re-verified | NO |
| Vercel panel worker | disabled | n/a |
Status: GLOBAL STOP = NOT BUILT. A real one needs the same check in each writer above (separate PRs, one per function, each with tests), or disabling the Supabase cron jobs (an infra change that needs owner approval).

### E2. Daily cap race
`daily_run_cap` is count-then-act. Fix in this PR: after the run row is created, the run count is re-read; if it exceeds the cap the run is marked failed (`daily_run_cap_exceeded_after_claim`), the task goes back to `queued`, and no model call happens. Two concurrent ticks that both overshoot both abort, so the cap is never exceeded (it can under-run). Tested with a simulated race (fake REST, not real concurrency). NOT TESTED against real concurrent cron runs. Do not enable the cap in production until a live concurrency test is approved.

### E3. Dead-letter alert
`autonomy_status` reports `dead_lettered_today` (pull, read-only). A push alert needs an outbound channel (WhatsApp/email), which is an external send and needs separate owner approval. Status: PULL ONLY, push NOT BUILT.

### E4. CI compatibility
CI `ZOZ Pro CI` runs `npm test` on Node 20, which cannot import `.ts`. The retry-sim test now skips explicitly on old Node (like the department-executions suite) instead of failing. Simulated with `--no-experimental-strip-types`: 15 skipped, 0 failed. Real logic runs on Node >= 22.18.
