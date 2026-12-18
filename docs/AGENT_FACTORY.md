# ZOZ Agent Factory — one agent produced and run

Status: **branch only.** No production write, no deploy, no merge, no skill enabled, no agent
activated in production.

This document covers what exists today, the creation path this branch adds, the test agent that
was produced and run, and the production plan that needs one owner approval.

## 1. What exists today (evidence-based)

| Item | State | Evidence |
| --- | --- | --- |
| Agent map (PR #110) | **SPEC_ONLY** | `docs/AGENT_MAP.md` exists only on branch `ops/agent-map-20261202`; 404 on `main`. It documents code, it does not create agents. |
| Departments / agents | **IMPLEMENTED + LIVE** | ZOZ production: 19 rows in `zoz_pro_company_departments`, 19 in `zoz_pro_company_agents`, all `status=active`. Read 2026-12-19 01:19 EET. |
| Agent instructions in the engine | **IMPLEMENTED + LIVE** | `roleInstructions` map inside `zoz-company-agent` (deployed v111, bundle sha256 `9407c956…`), 19 keys, generic fallback `Execute the department mission…`. |
| Engine routing | **IMPLEMENTED + LIVE** | `run_next` picks a queued task and routes it to the assigned agent, else to **the single active agent of the task's department**; the prompt is built from `name_ar`, `role_title`, `mission`. |
| Skill registry | **SPEC_ONLY / local only** | `skills/registry.json` + hub live on `zoz-content-production-studio-source`, branch `feature/zoz-skill-registry-20261205` (PR #54, unmerged, local service only). 29 skills, all `draft`/`tested`, none `enabled`. No skill table exists in the ZOZ production database (checked: zero `%skill%` tables). |
| Screen factory | **IMPLEMENTED, never executed** | `zoz-screen-factory` v13 and `zoz-app-factory-source-write` v12 are deployed; `zoz_pro_screen_factory_screens` holds 11 screens; `zoz_pro_screen_factory_jobs` holds **0 rows**, so the `awaiting_code_adapter` state is a code path nobody has run, not a proven adapter. |
| Agent creation (this branch) | **IMPLEMENTED + TESTED locally** | `supabase/functions/_shared/agent-factory.mjs` + `zoz-agent-factory` + `zoz_pro_agent_definitions` migration. 16 tests pass; one agent produced and run through the real engine source. |

There is no "agent creation department" in the live system: the 19 departments cover executive,
research, content, digital products, publishing, services, the app factory, software, sales, paid
media, finance and operations. This branch adds the department definition, it does not invent a
parallel map.

## 2. The creation path

An Arabic request becomes an agent in four steps, all on existing structures:

1. **Request → validated spec.** `validateRequest` checks the request text, the department (exists,
   active), the agent key (format, uniqueness), name/role, the instructions (`mission`, ≥200
   chars), every skill id against the registry snapshot, the autonomy level, the budget (must be 0)
   and forbidden directives. Every failure returns an Arabic message with a stable code.
2. **Spec → hashed definition.** `buildDefinition` normalises the spec, pins each skill's version
   and content SHA-256, and hashes the whole thing (`spec_hash`) and the bindings (`skill_hash`).
3. **Definition → rows.** `zoz_pro_agent_definitions` gets the definition (source request, spec,
   hashes, `status=draft`); `zoz_pro_company_agents` gets the agent row with `status=draft`.
   The engine only routes to `status=active`, so a draft agent is inert by construction.
4. **Owner activation.** `activateAgent` requires an `approval_ref`, re-verifies `spec_hash` and
   every skill hash, then flips the agent to `active`. No path in this code sets `enabled` on a
   skill, grants a tool, or spends.

Skill references are checked against `supabase/functions/_shared/skills.catalog.json`, a read-only
snapshot of the existing registry (10 shared + 19 agent skills) with per-file SHA-256. The test
suite asserts the snapshot hashes still equal the registry's own `content_sha256` values, so the
snapshot cannot drift silently.

### Endpoints (`zoz-agent-factory`, `verify_jwt = true`)

| Action | Body | Result |
| --- | --- | --- |
| `status` | – | factory version + catalog provenance |
| `validate` | `request` | errors/warnings only, writes nothing |
| `create` | `request` | definition + draft agent, hashes |
| `activate` | `definition_id`, `approval_ref` | owner activation, hash re-check |
| `get` | `definition_id` | the stored definition |

The caller must be the owner: identity comes from the verified JWT (`ZOZ_OWNER_ID` /
`ZOZ_OWNER_EMAIL`), never from the body. The service key is used inside the function only and is
never returned or accepted from a caller.

## 3. The test agent that was produced and run

Produced from this Arabic request (local store, test data):

> أريد وكيلًا داخل قسم إنشاء الوكلاء يراجع أي مواصفة وكيل جديدة قبل التفعيل…

| Field | Value |
| --- | --- |
| Department | `agent_factory` — قسم إنشاء الوكلاء (new, `active`, priority 95) |
| Agent | `agent_spec_reviewer` — وكيل تدقيق مواصفات الوكلاء |
| Agent id | `582abe30-7c59-4090-8267-0c5c0280b294` |
| Definition id | `e6845373-3ab0-4dae-8dfe-580f05b02a44` |
| `spec_hash` | `ed98a8c4e4ba9384cc181b72fc051d5af5aa0407063c2c4b52c4ef9817ac71a2` |
| `skill_hash` | `e224bfbea056bd52ce0b12f7cce72052848d7b9ad93ed8c27c147debca38035d` |
| Skills bound | `agent-orchestrator` 1.0.0 `5b9d4632…`, `qa-engineer` 1.0.0 `74d784e8…` |
| Task | `65576751-589a-4c49-9ceb-94164427b51e` — «تدقيق مواصفة وكيل جديد قبل التفعيل» |

### The run

Executed by **the deployed engine source itself** (v112, bundle sha256
`7c997a76b7f04c896b73950565dc5d0abf246cb2e0bebc978f07f5d9a6b4b918`), extracted with
`factory/local-engine/extract.mjs` and executed under Node with a local PostgREST-compatible store
(`factory/local-engine/db.mjs`). The only source edit is removing the Deno type-only import.

| Evidence | Value |
| --- | --- |
| Provider / model | google / `gemini-3.5-flash-lite` (real call, free tier) |
| Prompt | 7,246 chars, sha256 `2c45af911dbf44cbf209d5bc187d3f1fdfeb67c92886525e8b0a5f4c263b8e8b` |
| Prompt contains | `You are وكيل تدقيق مواصفات الوكلاء … Department mission: راجع أي مواصفة وكيل جديدة قبل التفعيل…` — the produced row is what the engine used |
| Skill guard | `record_only` (state `tested`): the binding is recorded in the run, the prompt keeps the mission, no skill text is injected and nothing is enabled |
| Task end state | `awaiting_owner` (the engine's normal state for an internal draft; acceptance is an owner act) |
| Deliverable | 1,582 chars, sha256 `f5a64aeb4ba3755eee933af07c4346d898a9da75030dcd16b20d4f5572738a1b` |
| Engine response | sha256 `5e752207d66fe09e81b261cf3cf1dec7078ecb9d87b693276fda995112f1d5a4` |
| Skill candidate from the run | `e8bd9c2e-b6b0-4e5d-9000-65559c442be3`, sha256 `1aa9ef828f9e87fcf9763ae1efbc09172f0057fa1c86c6cfa815754a1290d344` — proposed only, never enabled |

The deliverable is a real review: verdict «يحتاج تعديلًا», findings with fixes per finding, and a
recommendation to re-submit after correction. It did not invent data; it flagged the two skills as
unverified because the brief it received listed ids without hashes.

### The guard finding (important for production)

Engine v112 added the run-guard: an agent with **no binding** in `bindings.generated.ts` is refused
before the task is claimed. Running the produced agent on v112 without a binding returned
`skill_not_active` and backed the task off — the engine never guessed. So producing the agent is
not enough: the production path also needs a binding entry, which today is generated by
`skills/runtime/build-bindings.mjs` and shipped with an engine deploy.

`factory/bindings.mjs` emits that entry in the loader's own shape and `factory/bind-skills.mjs` runs
the engine's `guardRun` against it. Result for the test agent:

| Evidence | Value |
| --- | --- |
| Binding | `agent-spec-reviewer`, state `tested`, `instruction_sha256 423dddf0cb04106325261b7a8efd81490cd633b744353d5693207e2a566e9dcd` |
| Shared skill hashes | equal to the hashes pinned at creation (`5b9d4632…`, `74d784e8…`) |
| Contract test (engine's own loader) | `ok`, mode `record_only`, registry `2.0.0` |

**What this proves:** a new agent can be created from an Arabic request, get instructions and a
hashed skill binding, pass the engine's own run-guard, be routed, and produce a saved,
hash-verifiable output that also feeds the skill-candidate pipeline.
**What it does not prove:** production behaviour (no production row or binding exists), the panel
UI, or routing in a department that already has an active agent.

## 4. Tests

`node --test tests/agent-factory.test.mjs` — 16 passing:

duplicate key · unknown department · inactive department · short mission / empty request ·
invalid keys · unknown skill · empty skill list · skill without a hash · forbidden directive ·
non-zero budget · `execute_approved` · active-agent warning · activation without `approval_ref` ·
tampered `spec_hash` · changed skill hash · double activation · catalog-vs-registry hash equality.

## 5. Production plan (needs one owner approval)

Nothing below has been done. Order matters; each step is reversible.

1. **Migration** `20261219000000_zoz_agent_definitions.sql` — one new table
   (`zoz_pro_agent_definitions`), one unique index, one read policy. Additive; no existing table,
   row, function or policy is touched. Rollback: `drop table public.zoz_pro_agent_definitions;`
2. **Deploy** `zoz-agent-factory` (new function, `verify_jwt = true`) and set `ZOZ_OWNER_ID` /
   `ZOZ_OWNER_EMAIL`. No existing function is redeployed. Rollback: delete the function.
3. **Insert the department row** `agent_factory` (قسم إنشاء الوكلاء, `active`, priority 95).
   This changes the structure from 19 to 20 departments / 20 agents — the owner's call, since the
   earlier requirement was 18 operational + executive.
4. **Create the agent** through the function itself (`create`) → `draft`, then the owner decides
   whether to `activate` with an `approval_ref`.
5. **Bind the skill** — emit the binding entry (`factory/bindings.mjs`) into
   `skills/runtime/build-bindings.mjs` output and redeploy the engine. Without this step engine
   v112 refuses the agent with `skill_not_active` before claiming the task. Rollback: revert the
   bindings commit and redeploy the previous engine version (the current one is kept as the
   rollback target).
6. **One real task** in production for that agent, then read the result and hash. This is the only
   closure evidence that counts for production.

**Risks:** (a) a 20th department contradicts the earlier 18+19 structure — decision needed;
(b) a second active agent in one department makes unassigned routing ambiguous (the factory warns,
the engine then refuses to route rather than guessing); (c) step 5 redeploys the engine, so it
carries the engine's own rollback discipline and one-version-at-a-time rule; (d) the new table adds
RLS surface — read only for authenticated, no write policy; (e) production writes stay inside the
function's service-key path, the same pattern the engine already uses.

## 7. How to reproduce locally

```
node --test tests/agent-factory.test.mjs
node factory/cli.mjs seed-department --store <store> --file <dept.json>
node factory/cli.mjs create          --store <store> --request <request.json>
node factory/cli.mjs activate        --store <store> --definition <id> --approval-ref "<text>"
node factory/cli.mjs task            --store <store> --definition <id> --title "<ar>" --objective "<ar>"
node factory/local-engine/extract.mjs --bundle <engine bundle> --out <engine dir>
node factory/bind-skills.mjs --store <store> --definition <id> --engine-dir <engine dir> \
  --skills-dir <dir> --out <evidence.json>
GEMINI_API_KEY=... node factory/local-engine/run.mjs --store <store> --task <id> \
  --engine-dir <engine dir> --out <proof dir> --owner <uuid>
```

The engine bundle is fetched read-only with the Supabase Management API
(`GET /v1/projects/<ref>/functions/zoz-company-agent/body`). Nothing in this flow writes to Supabase.
