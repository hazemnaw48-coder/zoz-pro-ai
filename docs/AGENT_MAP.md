# ZOZ Agent Map

Source of truth: the code on branch `ops/agent-map-20261202` (based on PR #98, head 376bddc). Every row comes from reading the file named in it.
Nothing here was run against production, a paid provider, Meta or a device. Items marked UNVERIFIED are not proven by this repo.

Required fields per agent: Task, Engine, Tools, Inputs/Outputs, Permissions, Cost limits, Health/Heartbeat, Retries, Fallback, Trace, Kill.

## 1. Operator subsystem (PR #98, src/operator/*)

### 1.1 Operator core (operator.js, router.js, policy.js, format.js)
- Task: WhatsApp-first operator. Turns an owner command into a job; sensitive jobs wait for a separate approval code.
- Engine: none. Pure rule logic (regex classification in policy.js). No LLM.
- Tools: queue (JobStore), router, outbox sender (senders.js: MOCK or Meta Cloud API, only if configured).
- Inputs/Outputs: in = Meta webhook payload (HMAC verified, verifyMetaSignature) or relayed ingest notice; out = job, Arabic status message, outbox draft.
- Permissions: SAFE kinds status, read, analyze, build_branch, run_tests, preview, report, followup. SENSITIVE kinds merge, deploy, production_write, oauth, social_publish, delete, spend, workers_change need approval (code, 30 min TTL, bound to action hash). Router routes: owner_command only may create jobs, approve, reply; customer, support, delivery_status, system_alert, instinct_notice, unknown cannot.
- Cost limits: none of its own (see budget.js).
- Health/Heartbeat: JobStore.health, worker heartbeat; stale worker after 120s.
- Retries: outbound send max 4 attempts, backoff 0, 30s, 120s, 600s.
- Fallback: with no sender configured nothing is sent.
- Trace: store.event feed (append-only, max 5000), audit (max 2000), router inbox keeps masked sender, length and digest, never the body.
- Kill: scopes all, external_comms.

### 1.2 Agents registry (agents.js)
- Task: named agents. An agent is a name, allowed job kinds, optional provider allow-list, enabled flag.
- Engine: none (registry). Delegation is recorded on the job as assignee.
- Tools: defineAgent, assignJob, listAgents, allowedProviders.
- Inputs/Outputs: in = agent definition or job id plus agent name; out = job_assigned event.
- Permissions: assignment never bypasses the approval gate. Refused if agent disabled, kind not allowed, job not queued, retry_wait or awaiting_approval.
- Cost limits: inherited from budget per provider.
- Health/Heartbeat: listAgents shows killed flag and open job count.
- Retries: none.
- Fallback: none (invalid assignee fails non-retryably).
- Trace: events agent_defined, job_assigned.
- Kill: scope agent (by kind or by assignee name).

### 1.3 Providers (providers.js)
- Task: provider adapter layer. A provider only executes one task. ZOZ owns queue, state, decisions.
- Engine: adapters. local-executor (priority 50, real safe executors in-process); instinct (priority 10, optional, only if a transport is injected; not registered by default, no live Instinct bridge in this repo).
- Tools: register, execute, candidates, status.
- Inputs/Outputs: in = job; out = {ok, evidence, error, retryable}.
- Permissions: assignee allow-list; kind match.
- Cost limits: per provider via budget.reserve before every call; unitsPerCall and paymentCentsPerCall declared by the adapter.
- Health/Heartbeat: status() shows circuit state per provider; optional p.available().
- Retries: timeout 60s, 1 extra try, delay 200ms doubling, retryable errors only.
- Fallback: priority order failover. Circuit opens after 3 consecutive failures, half-open after 30s cooldown.
- Trace: events provider_call, provider_failover, circuit_open, circuit_half_open, circuit_closed.
- Kill: scope provider:<id>.

### 1.4 Queue (queue.js)
- Task: job store. States needs_clarification, awaiting_approval, queued, running, retry_wait, succeeded, unverified, failed, dead_letter, rejected, expired, cancelled.
- Engine: none.
- Tools: create, claim, fail, complete, sweep, heartbeat, health, snapshot, restore.
- Inputs/Outputs: in = job spec with idempotency key; out = job state history.
- Permissions: success only with non-empty evidence, else unverified.
- Cost limits: none.
- Health/Heartbeat: heartbeat(workerId) extends lease; workerAlive false after 120s.
- Retries: maxAttempts 3, backoff base 5s doubling, lease timeout 60s then retry, then dead_letter.
- Fallback: dead_letter after attempts exhausted; approval expiry sets expired.
- Trace: job history, event feed.
- Kill: all (claims stop).
- Durable stores: store-file.js (JSON atomic write, 0600, lock file), store-pg.js (Postgres snapshot with optimistic version, store_conflict fails closed).

### 1.5 Budget (budget.js)
- Task: local per-provider ledger.
- Engine: none.
- Tools: setLimits, reserve, snapshot.
- Inputs/Outputs: in = provider id, units, paymentCents; out = ok or refusal reason.
- Permissions: payment cap defaults to 0 cents, any call declaring a cost is refused.
- Cost limits: 500 calls per day per provider, alert at 80%, auto-stop at the limit, UTC day. It does not prevent external charges made outside this layer.
- Health/Heartbeat: snapshot.
- Retries: none. Fallback: refused provider is skipped, next provider tried.
- Trace: events budget_alert, budget_stop, budget_refused, budget_limits_set.
- Kill: via provider or all.

### 1.6 Kill switch (kill.js)
- Task: owner-controlled stop.
- Engine: none. Tools: setKill, getKill.
- Scopes: all, provider, agent, scheduler, external_comms.
- Permissions: read, export and restore ignore the switch.
- Trace: event kill_changed. Durable in store.meta.kill.

### 1.7 Scheduler (scheduler.js)
- Task: recurring SAFE jobs.
- Engine: none. Tools: add, list, tick.
- Inputs/Outputs: out = at most one job per due slot (idempotency key sched:<id>:<slot>).
- Permissions: SAFE kinds only. Cost: bounded by budget. Retries: missed slots are skipped, no burst.
- Trace: job_created events. Kill: scheduler.

### 1.8 Executors (executors.js)
- Task: real safe executors for SAFE kinds. analyze is static analysis; optional model analysis needs GEMINI_API_KEY and GEMINI_MODEL and is not tested against Google. build_branch makes a local branch only, no push. preview boots a local process only.
- Engine: local node, child processes with minimal env.
- Permissions: no deploy, no push, no network target.

### 1.9 Notifications (notify.js, consumer.js, instinct-consumer.js, sim-consumer.js)
- Task: signed outbox from ZOZ to a consumer, at-least-once.
- Engine: HMAC-SHA256 signature. Instinct consumer code exists; the live Instinct endpoint is UNVERIFIED. The sim consumer is labelled SIMULATED_INSTINCT_CONSUMER and is not Instinct.
- Inputs/Outputs: in = job terminal states, approval needed, budget_alert, budget_stop, circuit_open; out = pull or push item with ack.
- Permissions: payloads never carry command text or approval codes.
- Health/Heartbeat: consumer heartbeat, alive within 120s.
- Retries: maxAttempts 5, backoff 2s doubling, ack timeout 30s.
- Fallback: dead letter, replay only for dead items.
- Trace: events notification_created, delivered, retry, acked, dead, replayed.
- Kill: all.

### 1.10 Meta live checks and ZOZ link (meta-live.js, zoz-link.js)
- Task: explicit verification steps and read-only link to the zoz-whatsapp-control function.
- Permissions: sends nothing unless the caller asks with a test recipient; zoz-link is read-only by default and honours external_comms kill; env names only, no values.

### 1.11 Heartbeat cron (api/cron/heartbeat.js)
- Task: scheduled cloud readiness check.
- Permissions: needs CRON_SECRET bearer, fails closed; outside production returns preview_only.
- Inputs/Outputs: reads a blob status file (max 256 KB). Engine: none.

### 1.12 Mount (mount.js)
- Task: server entry for the operator. Disabled unless ZOZ_OPERATOR_ENABLED=1; every route answers 404 otherwise.
- Engine: none. Wires store (file or Postgres via the pg package, which is not a dependency), budget, providers, scheduler, agents, notifier.
- Tools: routes /operator/whatsapp (Meta signature), /operator/status and /operator/tick (owner bearer token).
- Inputs/Outputs: HTTP in, JSON out. Permissions: owner token or Meta HMAC. Cost limits: via budget. Health/Heartbeat: /operator/status. Retries and Fallback: none of its own; missing pg driver or DATABASE_URL fails with operator_misconfigured. Trace: event feed. Kill: all scopes via kill.js.

## 2. Main app engine (src/)

### 2.1 Gemini agent (gemini-agent.js)
- Task: runs instructions prefixed gemini:assist:.
- Engine: Gemini, default model gemini-3.8-flash, overridable by GEMINI_MODEL.
- Tools: at most 3 tool calls per run.
- Inputs/Outputs: prompt up to 3500 chars, output up to 12000 chars. Credential-shaped prompts are refused.
- Permissions: through the execution gate.
- Cost limits: none in code.
- Health/Heartbeat: none.
- Retries: none. Fallback: none. A 503 on the default model fails the task.
- Trace: activity entries in state.
- Kill: none in this layer (no kill switch; the operator kill.js does not govern it).

### 2.2 cloud-worker.js, cloud-run-worker.js, orchestrator.js, cloud-queue.js
- Task: process queued commands. Safe instructions: system:health-check, system:project-summary, plus gemini:assist:.
- Engine: in-band on Cloud Run with Supabase state (ZOZ_PRO_EXECUTION_RUNTIME=cloud-run-inband, ZOZ_PRO_STATE_BACKEND=supabase), or Vercel queue.
- Tools: state store with lock, assertTaskTransition, evaluateExecutionGate. Only agent id codex executes.
- Inputs/Outputs: in = command id; out = task status and activity.
- Permissions: gate allows only status assigned and agent codex.
- Cost limits: none.
- Health/Heartbeat: getCloudRunWorkerStatus (state, lastRunAt, lastError, counters).
- Retries: sweep of up to 10 commands recovers stuck ones. Fallback: none. In-flight guard against double run.
- Trace: activity list. Kill: none in this layer.

## 3. Supabase functions (supabase/functions/*)

### 3.1 zoz-company-agent
- Task: company agent with Gemini. Engine: chain gemini 3.8, 3.5-lite, 3.7, keys from GEMINI_API_KEY and variants. Timeout 20s per call, no backoff.
- Permissions: owner auth. Fallback: next model in chain. Cost limits: none in code. Trace: task rows.

### 3.2 zoz-pro-agent, zoz-pro-agent-control
- Task: YouTube sync, drafts, diagnostics, private upload. Engine: gemini-3.5-flash-lite (agent).
- Tools: control keeps a tool table with risk and approval flags; youtube.private_upload requires explicit saved owner approval; others internal write or read only.
- Permissions: owner email check. Cost: none in code.

### 3.3 zoz-tool-gateway, zoz-factory-build, zoz-app-factory-intake, zoz-managed-app-control
- Task: tool gateway, factory build and intake, managed app control. Not examined in depth: behaviour UNVERIFIED beyond auth (bearer sign-in required).

### 3.4 zoz-whatsapp-control
- Task: Meta webhook, message ledger, inbound task creation. Channel state: is_enabled false, emergency_stop true, draft_only. Not changed.

### 3.5 zoz-pro-device-agent
- Task: Android device capabilities device.health_check, device.ui_control, flow.generate_scene. Permissions: fixed package and host allow-lists, owner email.

### 3.6 zoz-operator-pump
- Task: pump for the operator queue (logic in pump-core.mjs, pump-http.mjs). Env names OPERATOR_PUMP_SECRET, lease owner. Not deployed by this branch.

### 3.7 Others
- zoz-canva-multi-adapter, zoz-canva-multi-connect, zoz-pro-youtube-analytics, zoz-tiktok-ads: integration functions, owner-only. Not examined in depth.

## 4. Not built / not verified
- Agent Factory is not built. Operator code is a seed.
- No live Gemini, Supabase, Meta or Instinct call was made for this map.
- Secret existence in hosting is UNVERIFIED.
