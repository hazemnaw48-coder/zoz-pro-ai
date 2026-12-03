# Screen factory wiring (owner order 2/5, 2026-12-03)

Draft only. **Not deployed. Not merged.** Deploying these function updates to the ZOZ
production project is a gated action that needs the owner's explicit approval.

## What was wrong

`zoz-screen-factory:v5` (deployed) inserts a job with `status=awaiting_code_adapter` and
`execution_adapter=zoz_private_source_writer`, then returns. Nothing ever picks the job up:

- no worker claims queued jobs, no lease/heartbeat, no retry or recovery;
- no code path calls the current source-writer adapter (`zoz-app-factory-source-write`) for
  screen jobs, and that adapter's gate rejects the MEHWAR project shape anyway
  (`metadata.request_type` is `owner_mehwar_product_build`, not `owner_app_factory_request`);
- the project's `control_plane.source_writer_status` is
  `github_app_push_permission_verified_factory_adapter_pending`, not the `connected` value the
  v5 enqueue gate requires, so execution job types currently get 409.

## What this branch changes (current assets only, no new factory, no migrations)

### `supabase/functions/zoz-screen-factory/index.ts` (v6 draft)

Baseline is the deployed v5 source (extracted from the live bundle), extended:

- `enqueue` unchanged (same gates, same idempotency via `idempotency_key`), plus optional
  `auto_execute: true` which immediately drives the new job through the pipeline.
- New `execute {job_id}`: claims one job with an atomic conditional update, stores a
  **lease** (`result.lease = {owner, acquired_at, expires_at, heartbeat_at}`), calls the
  current source-writer adapter with `request_id = job id` (writer-side idempotency), then
  moves the job to `building` with `branch_name`, `commit_sha` and the build record id.
- New `tick`: heartbeats leased jobs (extends `expires_at`), resolves the workflow run from
  `commit_sha` when `workflow_run_id` is not known yet (fails terminally after 20 misses),
  and on completion finalizes:
  - `conclusion != success` -> `failJob` (retry with linear backoff up to `MAX_RETRIES`,
    then terminal `failed`);
  - `conclusion == success` -> verify a non-expired artifact named
    `<product_key>-<platform>-<run_number>` exists via the Actions API, record
    `{artifact_id, artifact_name, size, workflow_run_id, workflow_run_url, verified_at}` in
    `job.result.verification`, sync the `zoz_pro_android_app_builds` row, and **only then**
    set the screen's `implementation_status='implemented'`.
- New `recover`: requeues `running` jobs whose lease expired
  (`payload.recovery_count` incremented) and lists `queued` jobs whose backoff elapsed.
- Lease/heartbeat/retry state lives in the existing `payload`/`result` jsonb columns — no
  schema change. `job.status` stays inside the live CHECK constraint
  (queued/awaiting_code_adapter/running/succeeded/failed/awaiting_owner_approval/cancelled);
  the build-wait sub-state is `result.phase = "source_write" | "building"`. Retry budget: 2
  retries (pre-commit writer failures only; post-commit failures are terminal because the
  writer's request_id idempotency would replay the same commit), 5-minute linear backoff
  base. Lease: 10 minutes, heartbeated every tick (builds take ~4 minutes).

### `supabase/functions/zoz-app-factory-source-write/index.ts` (v5 draft)

Baseline is the deployed v4 source, extended with a screen-job mode:

- accepts `factory_job: true` + a validated `screen` payload when the project's
  `control_plane.private_source_repository_status === "verified_private"` (legacy
  whole-product mode unchanged);
- adds the screen's specification/data contract/acceptance criteria to the generation
  prompt, commits `src/App.tsx` + `src/style.css` to the project's `products/` branch with a
  screen-scoped commit message, dispatches the current `native-product-factory.yml`
  build/test workflow, records the build row with `factory_job_id` + `screen_key`, and keeps
  `request_id` idempotency (repeat call with the same job id returns the existing commit);
- the GitHub credential still comes from the single existing choke point
  (`zoz_get_external_tool_secret(..., 'github')`), so rotating that secret needs no code
  change.

### `supabase/functions/zoz-app-factory-provision/index.ts`, `zoz-provision-private-repo/index.ts`

Byte-identical restores of the deployed v8/v4 sources (the repo had no copy of them).

### `harness/screen-factory-fixture-run.mjs`

Non-production fixture runner used to test the wiring for real without deploying:

- creates an isolated fixture project row + synthetic fixture screens (marked `fixture:true`)
  and a dedicated branch `products/mehwar-fixture-<stamp>` in the private repo;
- runs the same state machine as v6 (enqueue with fixed idempotency keys, execute with
  lease, writer step with the same idempotency semantics, tick/poll, artifact verification,
  screen -> implemented only after success + artifact);
- proves the retry path (forced first-attempt failure) and the recovery path (expired lease
  reclaim + idempotent re-execute, no duplicate commit);
- the fixture product carries a real `test:smoke` script (asserts the built bundle contains
  the screen's Arabic title) so "tests pass" is a real workflow step, not a formality;
- emits an evidence JSON with job IDs, commit SHAs, workflow run IDs, artifact IDs.

It never touches the 11 registered MEHWAR screens or the `products/mehwar` branch.

## Remaining gated steps (owner approval required)

1. Deploy `zoz-screen-factory` v6 + `zoz-app-factory-source-write` v5 to the ZOZ production
   project.
2. Flip the MEHWAR project's `control_plane.source_writer_status` to `connected` after a
   verified writer run.
3. If the GitHub secret behind `zoz_get_external_tool_secret(..., 'github')` is the banned
   production-factory PAT: rotate it to a fine-grained token scoped to
   `hazemnaw48-coder/zoz-content-production-studio-source` (Contents + Actions RW).
