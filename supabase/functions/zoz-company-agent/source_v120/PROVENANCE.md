# source_v120 — how this tree was produced

This directory is an **authored** tree, not a reconstruction. It starts from the exact
source production runs (`source_v119`, verified byte-for-byte against the deployed bundle
`0fec5851…1985`) and adds two reviewed changes.

## Provenance of each file

| file | origin | sha256 |
| --- | --- | --- |
| `index.ts` | `source_v119/index.ts` + the v120 edits | `b4257bad3795e4ef3562dcb789ecf999962a9f5a63d8d5276aa841530925a82b` |
| `model_json_guard.mjs` | new in v120 | `51c0efcd49cbf167b9021c85a9c749a064770b022d616bef64a18e676da8beae` |
| `task_close.ts` | `v115/task_close.ts` + `dryRun` and `closeTaskShadow` | `10e1d1b0426a535d5acf9a570872e9a0a76ebe5ae74bfbca95f4e69d375cf7b7` |
| `delivery_gate.ts` | `v115/`, unchanged | `706f336d4ef9709260c3856f2ed1652ed61eb30b82d5c5d12ea8b4906e600a3d` |
| `delivery_evidence.ts` | `v115/`, unchanged | `6907e4bdce6f227e8057c6802a76a01316807bb81e09f3c15391a895bfb13d29` |
| `deliverable_text.ts` | `v115/`, unchanged | `6c1f07878dde75fb33e3697ac87768fec31c3d9113206879bfaf8a78b55b64bd` |
| `review_score.ts` | `v115/`, unchanged | `b3eaddab06e290c6f37720dfd897e7b46c1d6f9ddfb0892ceae71b4ce516164f` |
| `runtime_label.ts` | `v115/`, unchanged | `c320ab2d27d640e45f73e2dcc77deba4125d579ba112534ef4a674666c33c9bf` |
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
