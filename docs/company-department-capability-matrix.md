# ZOZ Pro — Company Department Capability Matrix

Base: deployed `zoz-company-agent` **v70** (Management API, 2026-12-03), reconciled into this repo on branch `ops/company-departments-runtime-20261203`.
Scope note: the owner's live check (2026-12-03, 12:31 EET) reported **18 departments / 18 active agents**. The deployed source registers **19 agent keys** in `DEPARTMENT_TOOL_BINDINGS` (the `ceo`/`executive` roles share one department). The exact `zoz_pro_company_departments` rows are not readable from the repo; department keys below come from the handoff alias map and agent bindings.

## Shared worker route (all departments)

`cron zoz-company-agent-worker (every minute)` → `zoz-company-agent` action `run_next` → stale-recovery/dead-letter sweep → managed-app worker → handoff seeding → pick first runnable queued task (priority asc, `not_before` honored, max 5 scanned) → agent resolution (assigned agent, else the single active department agent) → lease claim (`input._dispatch`) → heartbeats → `loadDepartmentToolContext` (grants → adapters → audited reads) → model deliverable → `executeCompanyDepartmentAction` (allow-listed adapter) → deterministic independent QA `evaluateTaskEvidence` (`independent_evidence_review_v1`, pass = score ≥ 80 + verified artifact + no required fixes) → auto-accept for internal tasks (`approval_required=false`) → `seedAcceptedCompanyHandoffs` creates child tasks (execution passed through per target department) → next cycle runs them.

Audit surfaces: `zoz_pro_agent_runs` (main run + review run), `zoz_pro_tool_gateway_audit` (every tool read and every adapter execution), `zoz_pro_agent_memory` + `zoz_pro_agent_memory_events` (artifacts and checkpoints).

Approval boundary (unchanged by this work): publishing, external send, spend, deletes, and permission changes stay owner-gated; adapters refuse any task with `approval_required != false` or `external_actions_authorized = true` before touching the database.

## Per-department matrix

| Department key | Agent key | Granted tools (v70 bindings) | Working server adapters | Executable internal operation (new) | Output artifact | QA | Audit |
|---|---|---|---|---|---|---|---|
| executive | ceo | zoz_company_runtime, supabase, zoz_tool_gateway, youtube_data_api, tiktok_display_api, zoz_production_center, zoz_content_studio, amazon_kdp, github, notion | direct_supabase_rest, supabase_edge_function_and_rest, imported_report_store_only, supabase_vault_server_adapter (github/notion) | `record_department_digest` over queue/runs/audit/channels/kdp/content | `zoz_pro_agent_memory` row `dept_digest_ceo` (SHA-256, read-back verified) | evidence rules v1, ≥80 | agent_runs + gateway audit + memory event |
| research | research_lead | gemini, youtube_data_api, tiktok_display_api, supabase | supabase_edge_function_and_rest, direct_supabase_rest | `record_department_digest` over youtube/tiktok snapshots | `dept_digest_research_lead` | same | same |
| content | content_producer | gemini, youtube_data_api, tiktok_display_api, zoz_content_studio, zoz_production_center | supabase_edge_function_and_rest | `create_content_script` (existing, unchanged) + `record_department_digest` | `zoz_pro_content_scripts` draft / `dept_digest_content_producer` | same | same |
| digital_products | digital_product_manager | gemini, amazon_kdp, supabase | imported_report_store_only, direct_supabase_rest | `record_department_digest` over KDP catalog + sales | `dept_digest_digital_product_manager` | same | same |
| publishing | publishing_manager | gemini, amazon_kdp, zoz_production_center | imported_report_store_only, supabase_edge_function_and_rest | `record_department_digest` over KDP + production intake | `dept_digest_publishing_manager` | same | same |
| services | services_manager | gemini, supabase, zoz_content_studio | direct_supabase_rest, supabase_edge_function_and_rest | `record_department_digest` over scripts/calendar/queue | `dept_digest_services_manager` | same | same |
| software | software_engineer | gemini, supabase, zoz_company_runtime, github, notion | direct_supabase_rest, vault server adapters | `record_department_digest` over repo/notion/queue/runs | `dept_digest_software_engineer` | same | same |
| app_factory | app_factory_engineer | gemini, supabase, zoz_company_runtime, github, notion | direct_supabase_rest, vault server adapters | `record_department_digest` | `dept_digest_app_factory_engineer` | same | same |
| app_factory | app_factory_product_designer | gemini, supabase, github | direct_supabase_rest, vault server adapters | `record_department_digest` | `dept_digest_app_factory_product_designer` | same | same |
| app_factory | app_factory_ui_engineer | gemini, supabase, github | direct_supabase_rest, vault server adapters | `record_department_digest` | `dept_digest_app_factory_ui_engineer` | same | same |
| app_factory | app_factory_backend_engineer | gemini, supabase, github | direct_supabase_rest, vault server adapters | `record_department_digest` | `dept_digest_app_factory_backend_engineer` | same | same |
| app_factory | app_factory_build_engineer | gemini, supabase, github | direct_supabase_rest, vault server adapters | `record_department_digest` | `dept_digest_app_factory_build_engineer` | same | same |
| sales_marketing | sales_agent | gemini, youtube_data_api, tiktok_display_api, zoz_content_studio | supabase_edge_function_and_rest | `record_department_digest` over channels/snapshots/scripts | `dept_digest_sales_agent` | same | same |
| paid media unit* | paid_media_director | gemini, supabase, zoz_company_runtime, zoz_tool_gateway, tiktok_marketing_api | direct_supabase_rest, supabase_edge_function_and_rest (marketing API until OAuth verified) | `record_department_digest` over queue/audit/runs | `dept_digest_paid_media_director` | same | same |
| paid media unit* | tiktok_ads_operator | gemini, supabase, zoz_tool_gateway, tiktok_marketing_api | direct_supabase_rest, supabase_edge_function_and_rest | `record_department_digest` | `dept_digest_tiktok_ads_operator` | same | same |
| paid media unit* | ads_performance_analyst | gemini, supabase, tiktok_marketing_api | direct_supabase_rest, supabase_edge_function_and_rest | `record_department_digest` | `dept_digest_ads_performance_analyst` | same | same |
| paid media unit* | ads_compliance_reviewer | gemini, supabase, tiktok_marketing_api | direct_supabase_rest, supabase_edge_function_and_rest | `record_department_digest` | `dept_digest_ads_compliance_reviewer` | same | same |
| finance | finance_controller | gemini, amazon_kdp, supabase | imported_report_store_only, direct_supabase_rest | `record_department_digest` over KDP catalog + sales totals | `dept_digest_finance_controller` | same | same |
| operations | operations_qa | gemini, supabase, zoz_tool_gateway, zoz_company_runtime, youtube_data_api, tiktok_display_api, zoz_production_center, github, notion | all of the above | `record_department_digest` over queue/runs/audit | `dept_digest_operations_qa` | reviewer is ceo for this agent | same |

\* The paid-media unit's exact department keys are not named in the repo alias map (handoffs to them resolve by exact `department_key`); the four agents and their bindings are registered in v70.

## What `record_department_digest` proves per execution

1. **Real internal action**: reads the department's granted datasets through the existing server adapters (already audited per read in `zoz_pro_tool_gateway_audit`).
2. **Output**: a deterministic digest (dataset statuses, record counts, computed highlights, samples) with SHA-256 over canonical JSON.
3. **Artifact**: upserted `zoz_pro_agent_memory` row (`dept_digest_<agent_key>`), verified by read-back (task marker + hash must match).
4. **Audit**: `zoz_pro_tool_gateway_audit` `department.digest.record` running → succeeded/failed with `request_id`, plus `zoz_pro_agent_memory_events` `department_digest_recorded`.
5. **Status**: success returns `artifact.id`, which satisfies the deterministic QA's verified-artifact rule, so internal tasks (`approval_required=false`) can auto-complete; refusal cases return `blocked` with a specific error before any write.
6. **Idempotency**: a retried execution for the same task reuses the existing artifact and writes nothing.

## Dispatcher semantics added (run_next)

- **Lease**: claiming a task writes `input._dispatch` (`lease_token`, `lease_expires_at` = now+15min, `heartbeat_at`, `attempts`).
- **Heartbeat**: two lease-guarded heartbeats per run (after tool-context load, after model output); the stale sweeper keys off `updated_at`.
- **Idempotency**: claim is a conditional `queued→running` PATCH; adapters reuse existing artifacts; handoff dedup by `handoff_key` and content work keys (existing).
- **Backoff/retry**: execution failure requeues with `not_before = now + 2^(attempts-1) min` (cap 15 min); queue query hides future `not_before`.
- **Dead-letter**: `dead_letter:stale_recovery_exhausted` (after 2 recoveries), `dead_letter:no_active_agent_for_department` (after 3 routing attempts), `dead_letter:execution_attempts_exhausted` (after 3 execution attempts). All terminal `failed`, visible with `error_message`.
- **Recovery**: stale `running` > 20 min → runs failed, task requeued (max 2), then dead-letter.
- **Dedup & rotation**: up to 5 queued tasks scanned per cycle; unroutable tasks back off instead of blocking the head; claim conflict rotates to the next task.

## Known limits (unchanged by this work)

- `zoz_pro_company_departments` / `zoz_pro_company_agents` / `zoz_pro_agent_tool_access` contents are DB-side; this matrix reflects the deployed code's registry, not a live row dump.
- `github`/`notion` adapters depend on per-owner Vault credentials; `tiktok_marketing_api` is unverified until OAuth connects; `amazon_kdp` is imported-reports-only. Departments whose tools are all unavailable get an honest `blocked` result, never a fabricated artifact.
- Deployment, merge, migrations, and any production write remain owner-gated; this branch changes code only.
