# ZOZ Shared Intelligence Foundation
## Blueprint and verified baseline

**Date:** 2026-11-29  
**Repository:** `hazemnaw48-coder/zoz-pro-ai`  
**Branch:** `feature/zoz-shared-intelligence-foundation`  
**Scope:** ZOZ Pro core capabilities shared by ZOZ products, including MEHWAR.  
**Status:** Architecture and acceptance specification only. No production code, database, secrets, customer data, or deployment changed by this document.

---

## 1. Product decision

ZOZ is the shared intelligence, research, operations, and production engine. Each product is a controlled interface and service adapter over that engine.

- **ZOZ core:** understands the request, researches, plans, delegates to specialists, invokes approved tools, produces artifacts, verifies evidence, and records the execution.
- **Product adapters:** translate a product's request into a typed ZOZ work contract and translate verified results back into that product.
- **MEHWAR:** customer-facing business operations SaaS. It receives customer requests and returns real, tenant-private deliverables. It must not expose ZOZ Pro/ZOZ Group branding or internal controls to customers.
- **Instinct:** optional personal assistant for the owner. It is not the ZOZ runtime, source of truth, customer-data store, or a required dependency.

The goal is not to maximize the number of agents or tools. The goal is to increase the number of tasks that finish with correct, useful, evidence-backed, downloadable results.

## 2. Verified production baseline (2026-11-29)

Read-only inspection of the production Supabase project `oxyzxbkwhafzaztraowc` found:

| Area | Observed state |
|---|---:|
| Active departments | 19 |
| Registered specialist agents | 19 |
| Tool catalog records | 38 |
| Tool connections | 21 |
| Agent-to-tool access records | 214 |
| Company tasks | 190 |
| Agent run records | 2,784 |
| Tool gateway audit records | 2,522 |
| Agent work items | 449 |
| Durable memory event records | 65,266 |

These are inventory counts, **not reliability or completion metrics**.

### 2.1 Existing departments

Executive; Research & Intelligence; Media Production; Digital Products; Publishing; Digital Services; App Factory Product Design; App Factory UI; App Factory Backend & Data; Application Factory; App Factory Build & Release; Software Studio; Sales & Marketing; Paid Media; Ads Operations; Ads Analytics; Ads Compliance; Finance & Compliance; Operations & QA.

All 19 departments and 19 specialist agent records were marked active in the inspected database. An active registry row does not prove that every required tool is connected or that every task is currently executing successfully.

### 2.2 Existing production components

The production project has active Edge Functions for the ZOZ agent, company agent, agent control, tool gateway, YouTube analytics, Android device agent, voiceover and factory functions. At inspection, the principal function versions included:

- `zoz-pro-agent`: v63
- `zoz-company-agent`: v63
- `zoz-pro-agent-control`: v19
- `zoz-tool-gateway`: v9
- `zoz-pro-youtube-analytics`: v68
- `zoz-pro-device-agent`: v49

The system already has a multi-provider company-agent path (Cloudflare Workers AI, OpenRouter free-model routing, Cohere and Gemini, subject to server-side configuration), a durable department work queue, a tool access registry, audit records, durable memory and a deterministic evidence-based QA reviewer.

### 2.3 Actual gaps that must drive the work

- The latest reviewed daily business report was scored **45/100** by independent QA. Recorded reasons: no real deliverable with a file ID and an unsupported completion claim.
- A recent proactive production cycle returned a successful wrapper run while reporting **0/3 YouTube channels successful**. Run status must not be confused with task or channel success.
- The publishing test task for MEHWAR explicitly required DOCX and EPUB, had no artifact records in its result, and remained in `awaiting_owner`. It is not a completed customer delivery.
- The currently deployed `zoz-company-agent` is v63, while the repository's `supabase/functions/zoz-company-agent/index.ts` snapshot is older (header says v38 and the source file differs from the deployed v63 snapshot). **Do not patch and deploy this function from the stale repository copy.** First reconcile the exact production source with Git history and tests.
- The current evidence evaluator contains a special long-book-draft rule that can treat a sufficiently long manuscript string as a verified book bundle. This is not a valid substitute for the actual DOCX and EPUB file objects required by the MEHWAR publishing service. Replace this exception with explicit service-specific artifact verification.
- Some catalogue records are not working server integrations. GitHub, Notion, YouTube Data/Analytics, TikTok Display API and ZOZ runtime components have active server evidence. Canva and Runway require additional credential/adapter work; Metricool has a connector entry but still needs credentials/verification; KDP is report-import-only and needs owner action for its workflow. Make's MCP connection is available to this ChatGPT workspace but is not automatically callable by an unattended Supabase Edge Function.
- The model registry at inspection had Gemini primary enabled; Anthropic was disabled/missing a secret, Qwen was disabled/not tested, and local Ollama was disabled/not installed. Other provider fallbacks in code are configuration-dependent and must be individually tested for live availability, quota and cost.

## 3. Target architecture

### Layer A — Product request contract

Every product submits a typed job, not unstructured prose alone:

- `product_key`, `service_key`, `tenant_id`, `request_id`
- user brief, language, audience, intended use and constraints
- required evidence/research level
- required outputs with format, MIME type and quality rules
- allowed tools and data scopes
- cost policy and time/attempt limits
- approval policy and prohibited actions

A MEHWAR customer request must be bound to one company/tenant. ZOZ's owner workspaces and MEHWAR customer tenants must never share customer rows, files, credentials, or memory.

### Layer B — CEO orchestrator and specialist departments

The executive agent converts the brief into a measurable plan, chooses specialist agents, records dependencies and assigns bounded work. Specialists own their subject-matter deliverables; Operations & QA is an independent reviewer, not a substitute writer for every department.

Recommended default workflow:

1. Clarify the requested outcome from the submitted brief and existing context.
2. Identify unknowns, required evidence and service acceptance rules.
3. Delegate research and production work to the correct specialists.
4. Execute only tools explicitly allow-listed for that agent and task.
5. Save drafts and actual artifacts to private storage.
6. Run independent QA against the original request and observed execution evidence.
7. Revise failed work within a bounded retry budget.
8. Return only the verified result, with limitations and source provenance.

### Layer C — Evidence-first research and analysis

Research is a first-class service, not a model prompt that says “research this”.

Each research item should retain:

- source URL and canonical URL;
- publisher / institution / author when available;
- publication date and retrieval timestamp;
- source type (primary record, official documentation, academic paper, news, expert analysis, user-provided);
- relevant excerpt or evidence pointer, with applicable usage/copyright limits;
- claims supported by that source;
- confidence, conflicts and missing evidence.

Outputs must distinguish **verified fact**, **interpretation**, **assumption**, and **recommendation**. Never invent a source, a quote, a statistic or a live search. If a source is unavailable or a connector quota is exhausted, report the limitation rather than silently replacing research with unsupported model knowledge.

Research levels should be selectable by service:
- Quick: targeted answer, with source links for material factual claims.
- Standard: multiple independent sources and a comparison of evidence.
- Deep: primary sources where possible, competing explanations, source quality assessment and a decision brief.

For high-impact or historical/technical claims, require source corroboration. The exact minimum source count should be determined by topic and task, not used as a fake quality metric.

### Layer D — Model routing and resilience

Treat model providers as interchangeable reasoning backends, not as the tool layer.

- Maintain a live model registry with provider, model, secret name (never secret value), free/paid classification, request limits, last successful test, latency and last error.
- Route each task by capability: research synthesis, Arabic writing, code, extraction, classification, QA, and long-context processing.
- Use fallback only when the next provider is known to be configured and eligible under the cost policy.
- Record the provider and model actually used per run.
- Apply timeouts, retry ceilings and circuit breakers; avoid repeatedly calling a provider already returning quota or authorization failures.
- If all providers fail, preserve inputs and report a blocked state. A deterministic template is a fallback plan, not a completed deliverable.
- Keep the zero-spend policy: no paid model, subscription, API credit purchase or upgrade without explicit owner authorization.

### Layer E — Tool gateway and adapters

The tool registry is the source of truth for tool capabilities, connection status, permission scope, pricing class, evidence method and adapter implementation.

Separate the following states:
- `catalogued`: known to the system;
- `credentials_present`: a secret/connection record exists;
- `connected`: authentication is valid;
- `capability_verified`: a safe test operation succeeded;
- `operational`: a production workflow has completed end-to-end with evidence.

Never label a connector “connected” solely because a ChatGPT MCP app is available to the owner. An unattended worker needs a server-callable API/adapter with its own credentials, scope and audit.

Each tool invocation must return:
- request/correlation ID;
- capability and adapter version;
- input fingerprint (no secrets or private content in logs);
- real provider status and sanitized error;
- start/end timestamps;
- returned record/artifact IDs;
- audit event and idempotency key where applicable.

Do not give agents arbitrary database, shell, browser or account permissions. Expose narrow actions with allow-lists and per-tenant scope.

### Layer F — Artifact production and private delivery

A task that promises a file must create and verify a real file. The artifact record must include:
- artifact ID and tenant/company ID;
- originating request/task/run IDs;
- filename, extension and MIME type;
- private storage bucket/path;
- byte size and SHA-256 checksum;
- generation and verification timestamps;
- artifact version and verification result;
- download authorization method.

Verification must inspect the actual stored object, not just a database row or model claim. Test file signature/container structure, required content, readability and secure download.

Service-specific hard gates:

| MEHWAR service | Required completion evidence |
|---|---|
| Publishing / book bundle | Both valid DOCX and EPUB, two artifact IDs, private paths, checksums and successful download tests |
| Script writing | Valid DOCX artifact; PDF only when included in that service's agreed output |
| Research & analysis | Deliverable document plus source register/links and claims-to-sources mapping |
| Video production | Final MP4 file, playable output, media metadata and quality review; external upload remains separately gated |
| Digital products / software | Source package or specified deliverable, build/test results, version/commit and reproducible artifact |
| Finance / operations | Report file or explicit in-app report, source records, period, currency, assumptions and reconciliation evidence |

A text draft may be useful and should be saved, but it cannot satisfy a required DOCX/EPUB/MP4/ZIP output.

### Layer G — Independent quality and status semantics

Use one shared acceptance contract across departments and products.

- `draft`: text or partial work exists.
- `in_progress`: tool or production workflow is running.
- `blocked`: a required provider, credential, source, permission or artifact is unavailable.
- `review`: output exists but failed or awaits QA.
- `completed`: all required acceptance criteria pass and required artifacts are verified.
- `delivered`: the tenant/customer download path has been tested and the result is visible only to the authorized tenant.

A model response of “done”, an Edge Function HTTP 200, a successful run row, a non-empty markdown result, or a task record does **not** independently establish completion.

For every required artifact:
1. The task specification says which artifact type is required.
2. The production adapter creates the file.
3. Private storage confirms the object exists and is non-empty.
4. The verifier reads/inspects the object, checks type and checksum.
5. The deliverables row points to that verified object.
6. The customer download route is tested under the intended tenant identity.
7. Only then may the customer request advance to delivered/completed.

Quality score must be at least 85/100 for ordinary customer deliverables, with no unresolved critical factual, privacy, safety, missing-artifact or unsupported-execution issue. A high score cannot override a missing mandatory artifact or approval.

### Layer H — Durable memory and observability

Store structured memory by owner, product, tenant and task scope. Do not let one MEHWAR tenant's memory become visible to another tenant or be used in another customer's output.

Measure real outcomes:
- task completion rate by service and department;
- first-pass QA pass rate;
- revision / failure / blocked rate;
- actual artifact verification success;
- time to usable result;
- research source coverage and broken-link rate;
- tool success by capability, provider and adapter;
- model quota/latency/fallback rate;
- cost per completed deliverable;
- customer download success and support incidents.

Dashboard “successful runs” separately from “successful business outcomes”.

## 4. How Instinct should fit

Instinct may help the owner personally with inbox triage, reminders, calendar coordination and summaries. It should not become a required sub-agent inside the ZOZ production graph.

At this inspection there was no public, official developer API/MCP contract documented for calling Instinct from the ZOZ server. Therefore:

- Do not invent a webhook/API/MCP endpoint or store an Instinct secret in ZOZ.
- Do not route client files, tenant data, credentials or private research archives into Instinct.
- If the owner obtains access, review its privacy settings, turn off model-training use where available, and start with non-sensitive owner-only material.
- A manually configured email summary can be considered as a limited owner notification channel only after the user's Instinct account exposes and verifies an address/channel. This is not a programmatic ZOZ integration.
- Reassess a native connector only when Instinct publishes a supported server-side API/MCP contract, scopes, pricing, retention and deletion controls.

ZOZ's own research, tool gateway, models, work queue, artifact delivery and QA must continue to function if Instinct is unavailable.

## 5. MEHWAR product contract

MEHWAR should call ZOZ through a narrow server-side adapter with a typed service contract. It should not expose ZOZ admin controls or internal ZOZ names to customers.

For every request, the adapter must:
- authenticate the owner/member and tenant;
- enforce tenant isolation on inputs, memory, tool calls, files and results;
- map MEHWAR's service key to a ZOZ work plan and acceptance rules;
- track request/run/task/artifact IDs end-to-end;
- store generated deliverables in the tenant's private delivery area;
- surface honest statuses and useful progress;
- never mark a request complete before file and download verification;
- preserve owner approval for publishing, customer contact, spend, account changes and destructive actions.

A product's quality is only as strong as the shared core's evidence, real tools and verified artifact pipeline.

## 6. Prioritized delivery plan

### P0 — Correctness and source of truth
1. Reconcile production `zoz-company-agent` v63 source with GitHub. The current repository copy is stale; no production deployment from that copy.
2. Replace the long-markdown book acceptance exception with hard DOCX + EPUB artifact requirements.
3. Review all service contracts for equivalent text-only / fake-artifact completion paths.
4. Add integration tests proving a “completed” task cannot pass when a required artifact is absent, corrupt, wrong MIME type, empty or inaccessible.
5. Reconcile run status, channel success, task status, QA status and customer delivery status as separate values.

### P1 — Research quality and reusable intelligence
1. Build source collection and provenance as a common service.
2. Add claim-to-source mapping and freshness/conflict checks.
3. Connect only affordable, actually server-callable research sources after credential, rate-limit and pricing verification.
4. Add specialist templates for historical research, market research, technical research, financial analysis, competitor analysis and product feasibility.
5. Run blind QA tests using real tasks and score factual accuracy, evidence coverage and usefulness.

### P2 — Product and production adapters
1. Make service adapters use the common ZOZ task and artifact contracts.
2. Connect the existing Android/Flow, video, voiceover, book, document, app factory and software workflows to the common job/evidence format.
3. Test actual artifacts on a phone and customer download paths.
4. Wire Canva, Runway, Metricool, KDP or other tools only when a real server adapter or supported account flow exists. Mark all others as unavailable, not connected.

### P3 — Owner assistant and notifications
1. Keep Instinct as optional owner-facing assistance only.
2. Start with non-sensitive summaries and reminders.
3. Introduce a native ZOZ connector only if Instinct later supplies a supported API/MCP and security contract.
4. Retain ZOZ-native mobile/WhatsApp/email notification options so the business system never depends on Instinct.

## 7. Acceptance tests before declaring the foundation operational

- **Research:** a test brief produces a source register with working URLs, dates and claim mapping; independent review rejects invented or irrelevant citations.
- **Analysis:** every number has a dataset, date range, unit/currency and retrieval time; conflicting or missing inputs are reported.
- **Book production:** both DOCX and EPUB exist in private storage, pass file/container validation, have checksums and are downloadable by the correct tenant only.
- **Script writing:** the agreed DOCX exists, opens, contains the requested text and downloads securely.
- **Video:** a real MP4 exists and plays; audio/video duration and dimensions are checked; upload/publication state is not inferred from an internal database status.
- **App factory:** a commit, CI/build run, installable artifact, checksum and device/preview smoke are recorded; a successful code build is not called a production launch.
- **Multi-tenant security:** a second tenant cannot read the first tenant's tasks, memory, artifacts, signed download paths or reports.
- **Resilience:** a failed model/tool does not produce a false completed result; recovery and retry remain bounded and auditable.
- **Zero-spend:** paid actions remain blocked unless the owner explicitly approves the exact cost and action.
- **External actions:** public publishing, financial transactions, customer messaging, permission/account changes and destructive operations stay behind explicit approval.

## 8. Definition of success

ZOZ becomes the reliable shared engine when every product can submit a typed job, receive a researched/produced result, inspect its sources and execution trace, and retrieve verified files—while preserving security, cost limits and owner control.

The final success metric is not “19 agents active” or “38 tools catalogued”. It is the proportion of customer requests that receive a correct, source-grounded, quality-approved, tenant-private, downloadable result on the first attempt.
