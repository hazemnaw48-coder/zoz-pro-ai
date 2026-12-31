# source_v115 — the source that production actually runs

This directory is a **reference copy of the deployed v115 function**, not authored
source. It exists because the function running in production (version 116,
`ACTIVE`) was built from a tree whose authored TypeScript is not present in
this repository: `main`'s root `index.ts` is 2,052 lines, while the deployed
`index.ts` is 5,556 lines. (Update 2026-12-31: the earlier claim that "no
branch of the 166 has more than 2,160" is no longer accurate — reconstructed
post-build JS trees now exist in the repository at 5,556–5,644 lines, including
`source_v115/`, `source_v119/`, `v115/`, and branch
`fix/mehwar-book-customer-result-20261226`. See `../PROVENANCE.production.md`.)

## Where it comes from

The deployed ESZIP bundle was downloaded from the Supabase Management API
(`GET /v1/projects/oxyxbkwhafzaztraowc/functions/zoz-company-agent/body`).
Its SHA-256 is
`2b4c9dab07562fd855984a2a93d7800dcfc86495c2ea126f4a5b06697323544a`
(1,367,900 bytes) — identical to the copy kept as the rollback artifact.

Each module below was extracted from that bundle and then verified: its bytes
appear **verbatim** inside the bundle at the offset shown. No file was edited,
reformatted or regenerated.

| file | bytes | sha256 | bundle offset |
| --- | --- | --- | --- |
| `department_executions.ts` | 58784 | `7e7ef108c205dbcfaaa043b28b9102c099e8de1d0dcb2f7810b188e88cf0cda3` | 276262 |
| `index.ts` | 269888 | `f66e108e82f6bd908fad829719221ba53c5f6bcceaf3788c4ed416a2d2f22558` | 1207 |
| `peach-adapter.mjs` | 15216 | `38986ff408c6bd1a7642ab6dd15d723ed393ff4f3389e370b7a4b4d7d943ab60` | 335046 |
| `peach-enforcement.mjs` | 10086 | `bec6d654d22e537f6fabe564c443fce57804433642602c1fe6149cf81f6d30b5` | 350262 |
| `skills/bindings.generated.ts` | 212916 | `3ebfc3f9cd80e42a318fa0e1bff86fe082cc49b4996cf1251f44ca2969805683` | 372298 |
| `skills/run-guard.ts` | 4107 | `a40c8b555b3a9144cb8eca118c8e7d2f4c5840cbaf7ef1a47a8519cff20d93e5` | 360348 |
| `skills/skill-candidate.ts` | 8200 | `7268d60e2b2b38a00198c17584b4d0561bb0d30d6588a99428bc3b26d8aeb760` | 585214 |
| `skills/skill-loader.ts` | 7843 | `ac3aca7d4f9dc455705319475ad6b21f60bba9a04993ba113b1b95437720cbcc` | 364455 |
| `_shared/model-json.ts` | 5167 | `c48f6aeb8a3bfff1e60d1a1a404cd5b432e2491501377694ca40615e865f51d6` | 271095 |

Tree fingerprint (sha256 of `file:sha256` lines, in path order):
`7a0953a462d2ece9613d4781387e6cd880b8417c3a6011208f2dc6fe05314766`

## What this copy is not

- It is **post-build JavaScript** with type annotations stripped. It is not the
  authored TypeScript, and the authored TypeScript was not found: no commit in
  the repository history (40 commits touch the root `index.ts` path, all ≤2,160 lines), no
  branch, no stash and no dangling commit carries it.
- Comments and structure survive, types do not. A `deno check` of this tree needs
  `// @ts-nocheck`; that is a property of the recovery, not a code change.
- It cannot be proven to be byte-identical to what a human wrote; it is proven to
  be byte-identical to what production runs.

## Relation to the deployed version

| item | value |
| --- | --- |
| function | `zoz-company-agent` |
| version | 116 (`ACTIVE`) |
| deployed at | 2026-12-18T23:26:04.892Z |
| bundle sha256 | `2b4c9dab…544a` |
| index.ts | 269,888 bytes · `f66e108e82f6bd908fad829719221ba53c5f6bcceaf3788c4ed416a2d2f22558` |
