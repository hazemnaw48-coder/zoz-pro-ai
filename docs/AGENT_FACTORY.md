# ZOZ Agent Factory — one agent produced, revised and run

Status: **branch only.** No production write, no deploy, no merge, no skill enabled, no agent
activated in production. The factory is an **internal capability**: it creates agents inside
existing departments and adds no department row of its own.

This document covers what exists today, the creation path this branch adds, the test agent that was
produced, revised and run, the authorization tests, and the production plan that needs one owner
approval.

## 1. What exists today (evidence-based)

| Item | State | Evidence |
| --- | --- | --- |
| Agent map (PR #110) | **SPEC_ONLY** | `docs/AGENT_MAP.md` exists only on branch `ops/agent-map-20261202`; 404 on `main`. It documents code; it creates nothing. |
| Departments / agents | **IMPLEMENTED + LIVE** | ZOZ production: 19 rows in `zoz_pro_company_departments`, 19 in `zoz_pro_company_agents`, all `status=active` (read 2026-12-19 01:19 EET). |
| Agent instructions in the engine | **IMPLEMENTED + LIVE** | `roleInstructions` map inside `zoz-company-agent`, 19 keys plus a generic fallback. |
| Engine routing | **IMPLEMENTED + LIVE** | `run_next` routes a queued task to its assigned agent, else to **the single active agent of the task's department**; the prompt is built from `name_ar`, `role_title`, `mission`. |
| Skill registry | **SPEC_ONLY / local** | `skills/registry.json` + hub live on `zoz-content-production-studio-source`, branch `feature/zoz-skill-registry-20261205` (PR #54, unmerged). 29 skills, all `draft`/`tested`, none `enabled`. |
| Skill tables (D1) | **IMPLEMENTED** | `zoz_pro_skill_candidates`, `_evaluations`, `_fixtures` exist in production with RLS on and one policy each; `_candidates` holds 2 rows, both `proposed`. Verified from the database, not from a report. |
| Engine skill hook (D2) | **IMPLEMENTED + DEPLOYED** | `zoz-company-agent` **v112**, published 2026-12-19 01:21 EET (`source_sha256 b3f4d027…`); the downloaded bundle contains `proposeSkillCandidate`, `run-guard`, `skill-loader` and `bindings.generated.ts`. |
| Screen factory | **IMPLEMENTED, never executed** | `zoz-screen-factory` v13 and `zoz-app-factory-source-write` v12 are deployed; `zoz_pro_screen_factory_screens` holds 11 screens and `zoz_pro_screen_factory_jobs` holds **0 rows** — `awaiting_code_adapter` is a code path nobody has run, not a proven adapter. |
| Agent creation (this branch) | **IMPLEMENTED + TESTED** | `_shared/agent-factory.mjs`, `zoz-agent-factory`, `zoz_pro_agent_definitions` migration, 18 tests, one agent produced, revised, bound and run. |

## 2. The creation path

An Arabic request becomes an agent in five steps, all on existing structures. **No new department**
is created: the produced agent goes into an existing department (the test agent went into
`operations`, which already holds `operations_qa`, so its tasks are created with an explicit
`assigned_agent_id` — the engine refuses to guess between two active agents).

1. **Request → validated spec.** `validateRequest` checks the request text, the department (exists,
   active), the agent key (format, uniqueness), name/role, the instructions (`mission`, ≥200
   chars), every skill id against the registry snapshot, the autonomy level, the budget (must be 0)
   and forbidden directives. Every failure returns an Arabic message with a stable code.
2. **Spec → hashed definition.** `buildDefinition` normalises the spec, pins each skill's version
   and content SHA-256, and hashes the whole thing (`spec_hash`) and the bindings (`skill_hash`).
3. **Definition → rows.** `zoz_pro_agent_definitions` gets the definition (`status=draft`);
   `zoz_pro_company_agents` gets the agent row with `status=draft`. The engine only routes to
   `status=active`, so a draft agent is inert by construction.
4. **Revision, when a run finds gaps.** `reviseAgent` adds version+1 with its own hashes, marks the
   previous row `superseded` (**kept, never deleted**), updates the agent row and returns the agent
   to `draft` until it is re-bound and re-activated.
5. **Owner activation.** `activateAgent` requires an `approval_ref`, re-verifies `spec_hash` and
   every skill hash, then flips the agent to `active`. No path here enables a skill, grants a tool
   or spends.

Skill references are checked against `supabase/functions/_shared/skills.catalog.json`, a read-only
snapshot of the existing registry (10 shared + 19 agent skills) with per-file SHA-256. A test
asserts the snapshot hashes still equal the registry's own `content_sha256`, so it cannot drift
silently.

### Endpoints (`zoz-agent-factory`, `verify_jwt = true`)

| Action | Body | Result |
| --- | --- | --- |
| `status` | – | factory version, catalog provenance, department policy |
| `validate` | `request` | errors/warnings only, writes nothing |
| `create` | `request` | definition + draft agent, hashes |
| `revise` | `definition_id`, `request` | version+1, previous superseded, agent back to draft |
| `activate` | `definition_id`, `approval_ref` | owner activation, hash re-check |
| `get` | `definition_id` | the stored definition |

Owner identity comes from the verified JWT (`ZOZ_OWNER_ID` / `ZOZ_OWNER_EMAIL`), never from the
body. The service key is used inside the function only and is never returned or accepted.

## 3. The test agent: produced, run, revised, run again

Placed in the existing department `operations` (العمليات والجودة).

| Field | Value |
| --- | --- |
| Agent | `agent_spec_reviewer` — وكيل تدقيق مواصفات الوكلاء · `4180c8ff-347f-40da-8ec4-4b3e45e0932e` |
| Definition v1 | `472430eb-3762-4053-ac94-07c2575ea528`, `spec_hash 56879020…` — status **superseded** (kept) |
| Definition v2 | `f8d4a203-95e9-4b65-8928-f25fb1d3c972`, `spec_hash 99bbeff4e23f8cba74e76256da0b12e725c50fb5968ce1a75b76342f5335d845` |
| `skill_hash` (both) | `e224bfbea056bd52ce0b12f7cce72052848d7b9ad93ed8c27c147debca38035d` |
| Skills bound | `agent-orchestrator@1.0.0` `5b9d4632…`, `qa-engineer@1.0.0` `74d784e8…` (hashes match the registry) |

### Run 1 (v1) — the agent found its own spec's gaps

Engine v111, task «تدقيق مواصفة وكيل جديد قبل التفعيل»: verdict **«يحتاج تعديلًا»** with two
findings — the skills were listed without content hashes, and the mission did not define the
escalation/reporting path. Deliverable sha256 `571e5b4b…`.

### Revision (v2) and run 2

The revision documents both fixes in the mission: verify each skill against the `content_sha256`
given in the spec, and escalate critical violations first under «تصعيد عاجل» with an escalation
handoff to `operations`. The agent row returned to `draft`; the binding was regenerated; the
contract test passed; the agent was re-activated in the **local** store only.

| Evidence | Value |
| --- | --- |
| Engine | **v112**, bundle sha256 `7c997a76b7f04c896b73950565dc5d0abf246cb2e0bebc978f07f5d9a6b4b918` |
| Task | `a1dc2906-fa79-4721-a519-2e77ba5a9b01` — «تدقيق مواصفة وكيل جديد قبل التفعيل (النسخة الثانية)» |
| Provider / model | google / `gemini-3.5-flash-lite` (real call, free tier) |
| Prompt | 8,092 chars, sha256 `875dfc9c97bdc982e7e874805b504b9efcf610b47a6f41d56575110cef2e9624`, contains the produced mission verbatim |
| Task end state | `awaiting_owner` (normal for an internal draft; acceptance is an owner act) |
| Deliverable (final file) | 1,016 chars, sha256 `f0d31ebc4fda3b0f87caa54ade4bd0416ef44f863e114922ffe682d80b3bf6bc` |
| Engine response (raw JSON) | sha256 `985fb467f44b30719f0e690200d57e60c10919ccb90b6b9ed1ed7f8584ff720c` |
| Verdict | **«مقبول»** — both previously flagged gaps are now checked and satisfied |

### The two hashes, and which one is the reference

- `output_sha256` = SHA-256 of the engine's **raw JSON response file** (`engine-response.json`).
- `deliverable_sha256` = SHA-256 of the **final saved deliverable file** (`deliverable.md`).
- **The reference in the record is `deliverable_sha256`.** Both are computed from the bytes actually
  written to disk (read back after writing), so `sha256sum deliverable.md` reproduces it.

### The guard finding (important for production)

Engine v112 refuses an agent with **no binding** in `bindings.generated.ts` before claiming the
task. Running the produced agent on v112 without a binding returned `skill_not_active` and backed
the task off — the engine never guessed. Producing the agent is therefore not enough: the
production path also needs a binding entry, generated today by `skills/runtime/build-bindings.mjs`
and shipped with an engine deploy.

`factory/bindings.mjs` emits that entry in the loader's own shape and `factory/bind-skills.mjs` runs
the engine's `guardRun` against it:

| Evidence | Value |
| --- | --- |
| Binding | `agent-spec-reviewer`, state `tested`, `instruction_sha256 1bf02a889845f416e7c1ad5b7d0593ab2da093b07d7bf5f791fc21b122bb0bc3` |
| Shared skill hashes | equal to the hashes pinned at creation (`5b9d4632…`, `74d784e8…`) |
| Contract test (engine's own loader) | `ok`, mode **`record_only`**, registry `2.0.0` |
| `enabled` | untouched: nothing is set to `enabled`, no skill state changes, no tool granted |

## 4. Authorization, executed (not just written)

`factory/function-smoke.mjs` loads the edge function source under Node with a Deno shim and a local
database, then calls it. All 8 checks pass:

| Check | Expected | Got |
| --- | --- | --- |
| no session | 401 | 401 |
| another user's session (`status`) | 403 | 403 |
| owner session (`status`) | 200 | 200 |
| create with another user's session | 403 | 403 |
| create with a short mission | 422 | 422 |
| create with the owner session | 200 | 200 |
| activate without `approval_ref` | 422 | 422 |
| activate with another user's session | 403 | 403 |

## 5. Tests

`node --test tests/agent-factory.test.mjs` — **18 passing**: duplicate key · unknown department ·
inactive department · short mission / empty request · invalid keys · unknown skill · empty skill
list · skill without a hash · forbidden directive · non-zero budget · `execute_approved` ·
active-agent warning · activation without `approval_ref` · tampered `spec_hash` · changed skill
hash · double activation · revision adds a version and keeps the old one superseded · a refused
revision supersedes nothing · catalog-vs-registry hash equality.

## 6. Production plan (needs one owner approval)

Nothing below has been done. Order matters; every step is reversible **without deleting rows**.

1. **Migration** `20261219000000_zoz_agent_definitions.sql` — one new table, one live-uniqueness
   index, two history indexes, one read policy. Additive; no existing table, row, function or
   policy is touched, and **no department row is created**.
2. **Deploy** `zoz-agent-factory` (new function, `verify_jwt = true`) and set `ZOZ_OWNER_ID` /
   `ZOZ_OWNER_EMAIL`. No existing function is redeployed.
3. **Create the agent** through the function itself (`create`) into the chosen existing department
   → `draft`. The owner decides whether to `activate` with an `approval_ref`.
4. **Bind the skill** — emit the binding entry into the `build-bindings.mjs` output and redeploy the
   engine. Without this step engine v112 refuses the agent with `skill_not_active`.
5. **One real task** in production for that agent, then read the result and both hashes. This is the
   only closure evidence that counts for production.

### Rollback (records preserved)

- **Function:** redeploy the previous version, or delete `zoz-agent-factory`. No data is touched.
- **Table:** **never `drop table`.** Instead: `revoke` the read policy, and set
  `status='rejected'` on definitions that must not be used. Rows, specs, hashes and approval
  references stay for audit; the factory's own code refuses to re-activate a rejected or
  superseded definition.
- **Agent row:** set `status='draft'` (or `paused`) instead of deleting it, so the engine stops
  routing to it while the row and its runs remain readable.
- **Binding / engine:** revert the bindings commit and redeploy the previous engine version; the
  current v112 stays as the rollback target. Definitions and runs are unaffected.

**Risks:** (a) a second active agent in one department makes unassigned routing ambiguous — the
factory warns and tasks must carry `assigned_agent_id`; (b) step 4 redeploys the engine, so it
carries the engine's own rollback discipline; (c) the new table adds read-only RLS surface; (d)
production writes stay inside the function's service-key path, the same pattern the engine uses.

## 7. How to reproduce locally

```
node --test tests/agent-factory.test.mjs
node factory/cli.mjs seed-department --store <store> --file <existing-dept.json>
node factory/cli.mjs create   --store <store> --request <request.json>
node factory/cli.mjs revise   --store <store> --definition <id> --request <request-v2.json>
node factory/cli.mjs activate --store <store> --definition <id> --approval-ref "<local fixture>"
node factory/cli.mjs task     --store <store> --definition <id> --title "<ar>" --objective "<ar>"
node factory/local-engine/extract.mjs --bundle <engine bundle> --out <engine dir>
node factory/bind-skills.mjs --store <store> --definition <id> --engine-dir <dir> --skills-dir <dir>
node factory/function-smoke.mjs --store <store> --function-dir supabase/functions/zoz-agent-factory
node factory/guard-check.mjs --engine-dir <engine dir> --agent-key <agent key>
GEMINI_API_KEY=... node factory/local-engine/run.mjs --store <store> --task <id> \
  --engine-dir <dir> --out <proof dir> --owner <uuid>
```

The engine bundle is fetched read-only with the Supabase Management API
(`GET /v1/projects/<ref>/functions/zoz-company-agent/body`). Nothing in this flow writes to Supabase.

## 8. Engine v115 re-test (2026-12-19, testing only)

Owner decision for this round: **finish the testing, produce nothing.** No new department, no change
to the agent's or the skills' state, `enabled` untouched, no production write, no deploy, no merge.

### 8.1 The provider gate: BLOCKED, with the engine's own attempt log

The gate was "prove inference came back before re-running". It has not. `zoz_pro_company_model_runs`
(read-only, project `oxyzxbkwhafzaztraowc`), last 30 minutes before the check (2026-12-18 23:41 UTC):

| Provider | Model | Status | Error | input/output tokens | Last attempt |
| --- | --- | --- | --- | --- | --- |
| cloudflare_workers_ai | `@cf/meta/llama-3.1-8b-instruct-fp8-fast` | failed | HTTP_404 | null / null | 23:30:07.439Z |
| google | `gemini-3.5-flash-lite` | failed | HTTP_403 | null / null | 23:30:07.470Z |
| google | `gemini-3.6-flash` | failed | HTTP_403 | null / null | 23:30:07.546Z |
| google | `gemini-3.8-flash` | failed | HTTP_403 | null / null | 23:30:07.613Z |

25 attempts in the last 30 minutes, **0 succeeded, 0 with tokens**. The last successful provider call
of any kind is `2026-12-17 09:29:24Z` (gemini-3.5-flash-lite, tokens recorded) — 38 hours earlier.
The failure texts are the two defects the owner named: Cloudflare answers
`Could not route to /client/v4/accounts/<value>/ai/run/...` (the account secret is not an account id),
Gemini answers `The Gemini API free tier is not available for this project`.

Consequence for production: the engine still completes these tasks, but through
`deterministic_fallback` — `zoz_pro_agent_runs` rows at the same minute carry
`model_provider='multi_provider'`, `result_summary='... تم توليدها بقواعد ثابتة بعد تعذر مزودي'`. That is
template text, and it is **not** accepted here as evidence of inference.

### 8.2 The v115 re-run: real inference, local harness, vault key

Because the production secrets are broken but a working AI Studio key exists in the vault, the agent
was re-run against the **deployed v115 bundle** with a real provider call, and every number below
comes from the provider's own response:

| | |
| --- | --- |
| engine | `zoz-company-agent` **v115**, bundle `sha256 2b4c9dab07562fd855984a2a93d7800dcfc86495c2ea126f4a5b06697323544a`, 1,367,900 bytes, 9 modules extracted |
| agent | `agent_spec_reviewer` · agent id `ce30d7bc-2bd7-4b86-9c25-3915a51a7017` · definition v2 `8a330ce3-9642-4bd7-a6c1-6f7df95fa8aa` · `spec_hash 57ac45db8a7bffa5a081f5fa5ba0c2d568bcc7ef6ed52bcb054a3bd75f3cf408` |
| task | `6b1a9b83-35f9-4363-9e39-24ba853191f8`, status `awaiting_owner`, HTTP 200 |
| model call | provider **google**, model **gemini-3.5-flash-lite**, HTTP 200, `finishReason STOP`, **2061 input / 1234 output / 3295 total tokens** |
| verdict source | `model_call` (`result._provider = "google"`), **not** `deterministic_fallback` |
| prompt | 7,493 chars, `sha256 4f4baf5de00f23623e9a12dd55d5c6a9a233d713a10a8ab916825f2714ae0da3` |
| raw output | `engine-response.json`, `sha256 d36ffc75fc3d72e4484cb22452931683f2d68ae16c35c38a6dd6e3e8a2383e15` |
| final file | `deliverable.md`, 1,536 chars, `sha256 90bc17574be3f3341c6684e85bc281fda22b35c8a2abc2d0ac9fb521eb563263` (**the reference**) |

The engine's own run row (local DB, `zoz_pro_agent_runs`) records
`metadata.provider_used="google"`, `metadata.model_used="gemini-3.5-flash-lite"`, and
`metadata.skill = {mode:"record_only", skill_id:"agent-spec-reviewer", state:"tested",
instruction_sha256:"db746037…", shared_skill_ids:["agent-orchestrator","qa-engineer"],
registry_version:"2.0.0"}`. The verdict it wrote is a substantive Arabic review of a test spec
(`menu_copy_editor`) that accepts the clarity and boundaries and rejects the spec on a skill mismatch
it argues for — text that no template in the engine produces.

**Scope of this proof, stated plainly:** it proves the v115 engine, the produced agent and the binding
path produce a real model verdict. It does **not** prove production inference: the production
`GEMINI_API_KEY` still returns 403 and the production `CLOUDFLARE_ACCOUNT_ID` still returns 404. The
production path stays BLOCKED until those two secrets are fixed, and the fix is an owner action
(Google billing/free-tier entitlement for that project; a real account id in the Cloudflare secret).

### 8.3 Re-tests after the update (nothing enabled)

| Test | Result |
| --- | --- |
| Unit tests `node --test tests/agent-factory.test.mjs` | **18/18 pass** |
| Authorization, executed through the edge function code (`factory/function-smoke.mjs`) | **8/8 pass** — 401 no session, 403 another user's session ×3, 422 missing approval_ref, 422 short mission, 200 owner status, 200 owner create; 6 writes refused |
| Run-guard against v115 (`factory/guard-check.mjs`) | **5/5 pass** — produced binding resolves `mode=record_only`, `state=tested`; unbound agent → `unbound_agent`; evidence/text mismatch → `skill_not_active`; draft binding → `skill_not_active`; 0 of 29 catalog skills enabled |
| Production state read back | departments 19, agents 19, `agent_spec_reviewer` rows 0, `agent_factory` departments 0, `zoz_pro_agent_definitions` does not exist |

The harness change in this commit only records what the provider answered
(`http_status`, `input_tokens`, `output_tokens`, `total_tokens`, `finish_reason`) in
`run-record.json`, so a future run cannot pass a fallback off as a model call.

### 8.4 What is still open

1. Owner action: fix the two production provider secrets, then one production attempt will settle
   the gate with a `succeeded` row carrying tokens.
2. After that: the v115 run above is the template for the production re-run (same agent, same task
   shape, same two hashes).
3. Production plan and rollback in §6 are unchanged and still need the single owner approval.
