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

## F. Stage 2 (owner follow-up 16:38 EET): cap, stop, dead-letter, budget
### F1. Daily cap semantics and concurrency evidence
- The cap counts rows in `zoz_pro_agent_runs` started today (UTC day), not tasks. Each started task writes one main run plus one peer-QA run, and the QA run is not gated. So cap N allows at most N tasks started and up to 2N run rows.
- Harness: `test/zoz-company-agent-chain.test.mjs`, "concurrency harness" tests. 4 parallel `run_next` calls against the real handler with a fake REST layer and random async delays, 20 rounds each for cap 1 and cap 2. Result: model calls (tasks started) never exceeded the cap, and run rows never exceeded 2 x cap.
- What this proves: the check-then-claim race is closed in the in-process model. What it does NOT prove: real Postgres/PostgREST concurrency. The count is not atomic in the database (no lock, no unique constraint). Two ticks that both overshoot both abort, so the cap can under-run but, by the argument above, not over-run. Status: LOCAL HARNESS ONLY. Treat the cap as best-effort until a live concurrency test is approved, and do not rely on it for unattended runs.

### F2. Stop coverage (what the pause flag now covers)
In `zoz-company-agent` (7 action names) every action except `status`, `autonomy_status` and `set_autonomy_controls` is refused while paused: intake (`enqueue_task`, 423), review (`review_task`, 423), and the cron claim/execution path (`run_next`, ran:false). Tested locally. Unreadable controls fail closed.
Other functions (action counts from source; none has a shared stop check):
| Function | Action names | Own stop reference in source | Covered |
|---|---|---|---|
| zoz-pro-agent (15-min cron, autonomous_run) | 13 | none | NO |
| zoz-pro-youtube-analytics (autopilot token) | 43 | none | NO |
| zoz-screen-factory | 5 | none | NO |
| zoz-managed-app-control | 10 | none | NO (its commands run via company-agent `run_next`, which IS covered, but its own HTTP actions are not) |
| zoz-pro-device-agent | 21 | none | NO |
| zoz-tool-gateway | 10 | none | NO |
| zoz-pro-agent-control | 6 | none | NO |
| zoz-canva-multi-adapter | 6 | none | NO |
| zoz-app-factory-*, zoz-factory-build, zoz-tiktok-ads, zoz-provision-private-repo | handler style differs | none | NO |
| zoz-whatsapp-control | 9 | emergency_stop / is_enabled referenced | own stop, separate |
A true global stop needs the same guard added to each function above, one reviewed PR per function, or disabling the Supabase cron jobs (infra change, owner approval). It is NOT built. Do not describe the company-agent pause as a global kill switch.

### F3. Dead-letter observability
Dead-lettering (route failure exhausted, or stale recovery exhausted) now also writes an `company_task_dead_lettered` row in the existing `zoz_pro_agent_memory_events` table (task id, reason, time). Tested locally. This is an in-system record plus the `dead_lettered_today` count in `autonomy_status`. A push notification (WhatsApp or email) is an external send and is NOT built; it needs separate approval and a design for rate limiting.

### F4. Monthly budget and agent cost (VERIFIED by source read, not enforced)
- `budget_monthly` is selected from `zoz_pro_company_agents` for display in `status`. No code compares spend with it. NOT ENFORCED.
- Every run row is written with `estimated_cost: 0` as a constant, and seeded child tasks get `cost_limit: 0`. Real model usage is not measured, so cost tracking is NOT MEASURED, not zero-cost.
- Model calls use configured provider keys (Cloudflare, Gemini). Whether those plans are free or paid is NOT KNOWN to me. No paid provider or service was enabled or called by this work.
- To enforce a budget, the code would need real cost accounting per call and a pre-check against a stored limit. That is a design plus likely schema decision, NOT BUILT.

## G. Per-department matrix (local fake harness, Node >= 22.18)
`test/zoz-company-agent-chain.test.mjs` runs each of the 18 registered specialties (`DEPARTMENT_SPECIALTIES`) through the real `zoz-company-agent` handler `run_next` against an in-memory fake REST layer and fake model, synthetic data only. Each test asserts: route to the department agent, specialty execution succeeded, artifact row with SHA-256 read back, independent QA passed, auto-accept, `external_actions_performed` not true, and the accepted task delivers an internal-only queued child (cost_limit 0, external actions off).
Result: 18/18 pass (ceo, research_lead, digital_product_manager, publishing_manager, services_manager, software_engineer, app_factory_engineer/product_designer/ui_engineer/backend_engineer/build_engineer, sales_agent, paid_media_director, tiktok_ads_operator, ads_performance_analyst, ads_compliance_reviewer, finance_controller, operations_qa).
Notes and limits:
- digital_product_manager and publishing_manager first returned `blocked: no_verified_department_data` because the fake had no books/intake tables. That is the correct refusal to claim success. They pass once synthetic rows exist.
- operations_qa is the QA reviewer for others; its own QA review falls to the `ceo` agent, which the fake now provides.
- The fake model returns a fixed handoff to digital_products, so handoff TARGET variety is not covered here; the per-target mapping is covered by the adapter tests in zoz-department-executions (36/36).
- LIVE-TESTED on production (15:47, synthetic task): research, operations, executive only. The other 15 are LOCAL FAKE HARNESS only.
- On Node < 22.18 (CI runs Node 20) the matrix is not registered and the chain suite skips explicitly.

## H. Stage 4 (owner directive 16:50 EET): exactly what exists and what does not
Status words: VERIFIED LOCAL = automated test on Node 22 with fake fetch/REST. NOT TESTED = no test. Nothing here is deployed or live-tested.

### H1. Stop (partially global, NOT complete)
Guard reads the one row `company_autonomy_controls` (`paused:true`), fails closed if unreadable.
| Path | Guarded | Evidence |
|---|---|---|
| zoz-company-agent: every action except status / autonomy_status / set_autonomy_controls (scheduled `run_next` and manual intake/review) | YES | VERIFIED LOCAL (chain tests) |
| managed-app command worker (runs inside company `run_next`) | YES, indirectly | VERIFIED LOCAL by code order |
| zoz-pro-agent scheduled `autonomous_run` | YES | VERIFIED LOCAL (test/zoz-autonomy-stop-other-functions.test.mjs) |
| zoz-pro-agent manual run_management_cycle, create_draft, dispatch_flow_prompt, books_monitor, record_book_snapshot, update_book_record, evaluate_latest_video | YES (423) | VERIFIED LOCAL for 6 of them; evaluate_latest_video and record_book_snapshot are in the guard list but have no test |
| zoz-pro-agent read-only analyze actions | not guarded on purpose | VERIFIED LOCAL |
| zoz-pro-youtube-analytics scheduled `autopilot_run`, `live_monitor_run` | YES | VERIFIED LOCAL |
| youtube `autopilot_handoff` | no guard needed: source returns disabled:true without work | read from source |
| youtube-analytics manual actions (43 action names: channel sync, upload, privacy changes, intake) | NO | NOT TESTED, NOT BUILT |
| zoz-screen-factory, zoz-app-factory-source-write, zoz-managed-app-control HTTP actions, zoz-pro-device-agent, zoz-tool-gateway, zoz-pro-agent-control, canva adapters, tiktok-ads, factory-build, provision-private-repo | NO | NOT BUILT. screen-factory and source-write are owner-session-only; guards need the supabase-js clients faked first |
| zoz-whatsapp-control | own emergency_stop / is_enabled (not re-verified) | REPORTED |
| Supabase cron jobs themselves (the scheduler) | cannot be stopped from code | NOT BUILT; stopping cron needs owner action in the Supabase dashboard (infra) |
So: a pause covers the company agent, the autonomous worker and the autopilot/live-monitor crons. It is NOT a complete global stop. Do not call it one.

### H2. Daily cap
Not atomic in the database (no lock or unique constraint, no RPC; adding one needs a DB change that is not allowed here). Mitigation: post-claim recount (aborts on overshoot) plus a local race harness (4 parallel ticks, 20 rounds, caps 1 and 2: tasks started never above cap, rows never above 2 x cap). Status: BEST-EFFORT, VERIFIED LOCAL only against the fake REST layer, NOT TESTED against real concurrent Postgres. Unsuitable for unattended runs.

### H3. Budget
Built: `monthly_run_cap` (agent runs per UTC month), enforced before claim and again after claim, VERIFIED LOCAL. This is a USAGE budget, not money. NOT built: currency budget. `budget_monthly` on agents is still only displayed; run rows still hard-code `estimated_cost: 0`; real provider cost is not measured. A money budget needs cost accounting per call: NOT BUILT.

### H4. Bug found and fixed in this stage
A stored `daily_run_cap: null` was read as 0, so a task loop with "no cap" saved through `set_autonomy_controls` would block every `run_next` ("daily_run_cap_reached"). Regression test added. The previous #124 head has this bug.

### H5. Dead-letter alerting
In-system only: event rows `company_task_dead_lettered` and counters in `autonomy_status`. No push alert (that is an external send). Nothing polls these rows. NOT BUILT: any delivery to the owner.
