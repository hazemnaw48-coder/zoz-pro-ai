# source_v120 — how this tree was produced

This directory is an **authored** tree, not a reconstruction. It starts from the exact
source production runs (`source_v119`, verified byte-for-byte against the deployed bundle
`0fec5851…1985`) and adds two reviewed changes.

## Provenance of each file

| file | origin | sha256 |
| --- | --- | --- |
| `index.ts` | `source_v119/index.ts` + the v120 edits | `15f7d095be159a8a358a668f851783535022ecc65021fcdfd3df9cd32cf3f7df` |
| `model_json_guard.mjs` | new in v120 | `659673f285a6cd550706eb3fa0bba1a995cc60c8e35e54caf32dde5eacf79afa` |
| `task_close.ts` | `v115/task_close.ts` + `dryRun`, `closeTaskShadow`, `content_quality` | `dd04308efa0974d8a9fd3c0aaf8d2f8ec446b2495300593d6f644125b1c91f5b` |
| `delivery_gate.ts` | `v115/`, unchanged | `706f336d4ef9709260c3856f2ed1652ed61eb30b82d5c5d12ea8b4906e600a3d` |
| `delivery_evidence.ts` | `v115/`, unchanged | `6907e4bdce6f227e8057c6802a76a01316807bb81e09f3c15391a895bfb13d29` |
| `deliverable_text.ts` | `v115/`, unchanged | `6c1f07878dde75fb33e3697ac87768fec31c3d9113206879bfaf8a78b55b64bd` |
| `review_score.ts` | `v115/`, unchanged | `b3eaddab06e290c6f37720dfd897e7b46c1d6f9ddfb0892ceae71b4ce516164f` |
| `runtime_label.ts` | `v115/`, unchanged | `c320ab2d27d640e45f73e2dcc77deba4125d579ba112534ef4a674666c33c9bf` |
| `content_quality.mjs` | new in v120 | `14636bcd2bae98a4e48649db31e6b022f285c1742a03edf9a463db55bc54537b` |
| `workers_ai.ts` | `v115/`, unchanged | `9d1b79423f5308ed98fc4cf328e0b5160415dff6e88d0a9cf97f8ecbd9f57179` |
| `_shared/model-json.ts` | `source_v119`, unchanged | `c48f6aeb8a3bfff1e60d1a1a404cd5b432e2491501377694ca40615e865f51d6` |
| `department_executions.ts`, `peach-*.mjs`, `skills/*` | `source_v119`, unchanged | (see `source_v119/PROVENANCE.md`) |

## The edits inside `index.ts`

1. Header replaced (v115's `@ts-nocheck` note described a reconstruction; the flag itself
   is kept because the file is still post-build JS).
2. Imports added: `parseModelJsonReply` + `STRICT_JSON_INSTRUCTION` from the v119 shared
   module (v119 shipped exactly this import), `runWorkersAiJson` + `resolveJsonModel`
   from the new guard, and the `DeliveryMode` type.
3. The Cloudflare provider block replaced by one call to `runWorkersAiJson`, with one
   audit row per real attempt (including the strict retry).
4. `const DELIVERY_GATE_MODE = gateModeFromEnv(Deno.env.get("ZOZ_DELIVERY_GATE"));`
   replaced by the shadow constant, `DELIVERY_GATE_REQUESTED` (recorded only) and
   `SHADOW_WRITES = false`.
5. The four `closeTask({...})` calls replaced by `closeTaskShadow({...})`, with `mode`
   removed from the arguments.
6. `recordTaskCheckpoint` calls made conditional on `SHADOW_WRITES`, so shadow writes no
   memory row.

Nothing else in `index.ts` was touched: the v115 gate wiring (the `mainRunForGate`,
`reviewRunForGate`, `delivery` record and `gateCompletes` logic) is carried over verbatim.

## What is proven here and what is not

Proven locally, with no network and no production access: the guard's request shape,
model choice, truncation detection and refusal of bad replies (11 tests); the shadow
wrapper's four guarantees (7 tests); the gate itself (162 tests); the v119 model-path
behaviour (19 tests).

Not proven: a live Workers AI reply, and the behaviour of this tree inside Supabase.
Both need the deploy the owner has not approved, plus a Cloudflare token that the vault
has not released to the sandbox.
