# Deploy record — v120 (v119 + shadow gate + JSON-mode Workers AI)

**Deployed 2026-12-19 06:24Z under the owner's explicit approval; verification and one cron cycle passed.** This file describes exactly what would be uploaded,
how it would be verified, and how it would be rolled back. It needs the owner's review
of the diff and the test output before any deploy.

## Deployed record (2026-12-19 06:24Z)

| item | value |
| --- | --- |
| request | `POST /v1/projects/oxyzxbkwhafzaztraowc/functions/deploy?slug=zoz-company-agent` -> **HTTP 201** |
| files | 19, 658,951 bytes total, every sha256 equal to `DEPLOY_MANIFEST.json` |
| version | **120**, `ACTIVE`, `verify_jwt` **false** |
| `updated_at` | `1797661443630` |
| `entrypoint_path` | `..._120/source/supabase/functions/zoz-company-agent/index.ts` |
| `ezbr_sha256` | `ac3b45be56a555b99f6fba9f33896a096f0512336d25b82ceb010ccbb87c0c34` |
| `source_sha256` | `bab77c786c135a0c1af81a091d9b4b391fa4a58086d7c365c8c0b953095e5d8f` |
| bundle | 1,513,462 bytes · `sha256` `883b1ce103a639ac49acd4ed6d27152cfb8d990ecb1ce6c92c78f88f3913a43e` · header `ESZIP2.3` |

Bundle checks (live bytes): `runWorkersAiJson` 5 · `closeTaskShadow` 12 · `content_quality` 7 ·
`const DELIVERY_GATE_MODE = "shadow";` 1 · `const SHADOW_WRITES = false;` 1 ·
`encodeURIComponent(CF_MODEL)` **0** · `const DELIVERY_GATE_MODE = gateModeFromEnv` **0**.

One cron cycle (job 10, `*/15`, 06:30Z) on test task `df7117f4-0cb8-42bf-9142-abce15cfac5a`:

- attempt 1: 70B, HTTP 200, valid JSON, `customer_result` 65 chars -> **SHORT_VALUE**, refused (12.8 s)
- attempt 2 (strict, with the length rule): 70B, **succeeded** (9.2 s), `customer_result` 278 chars
- task result: `delivery.mode="shadow"` · `decision="awaiting_owner"` · `reason_code="CHECKPOINT_UNVERIFIED"` ·
  `enforce_decision="awaiting_owner"` · `legacy_would_complete=false` · `content_quality.ok=true` (278/250, deliverable 1,866)
- status `awaiting_owner` - the same outcome v119 would have written
- writes from the shadow path: **0** artifact rows, **0** checkpoint rows, **0** deliverable rows
- task cancelled at 06:31:54Z after the cycle was recorded

## What changed against v119 (the live version)

Two changes, nothing else. `index.ts` is the only file modified from v119; the other
files in this directory are either unchanged from v119 or new/imported modules listed below.

### 1. Workers AI now asks for JSON and validates it

v119 sent a plain chat request and hoped for JSON:

```
fetch(.../ai/run/ + CF_MODEL, { body: { messages, max_tokens: 4096, temperature: 0.2 } })
```

with the production model `@cf/meta/llama-3.1-8b-instruct-fp8-fast`, which is **not** on
Cloudflare's JSON-mode model list. Production recorded `no JSON object in the reply` and
`Expected ',' or '}' after property value in JSON at position 231`.

v120 sends `response_format: {type:"json_object"}`, uses a JSON-mode capable model when the
configured one is not on that list (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`),
detects a truncated reply and retries once with 50% more room, and refuses a reply that
does not parse into a non-empty object. The parser is still the v119 shared
`parseModelJsonReply`; nothing repairs a broken object into a "good" one.

### 2. The delivery gate is wired in shadow mode only

`delivery_gate.ts`, `delivery_evidence.ts`, `deliverable_text.ts`, `review_score.ts`,
`task_close.ts`, `runtime_label.ts` and `workers_ai.ts` are the v115 modules, already
covered by the 162-test suite. `index.ts` now calls `closeTaskShadow(...)` on all four
close paths. That wrapper:

* forces `mode: "shadow"` — `const DELIVERY_GATE_MODE: DeliveryMode = "shadow";` is a
  constant; `ZOZ_DELIVERY_GATE=enforce` in the environment is recorded and ignored;
* passes `dryRun: true`, so no artifact row and no checkpoint row is written;
* returns the legacy patch unchanged on every path, including when the gate throws.

The record is stored beside the result as `result.delivery`, so the owner can see what
enforce *would* have decided (`enforce_decision`, `enforce_reason_code`) next to what
actually happened (`legacy_would_complete`, `decision`).

## The model, and why it is the default

| model | JSON-mode list | 8 calls (2 sequential + 6 parallel) | p50 latency | customer_result |
| --- | --- | --- | --- | --- |
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | yes | **8/8 valid** | 19.7 s (16.6-23.8 s) | 325-535 chars, contract met |
| `@cf/meta/llama-3.1-8b-instruct` | yes | 2/8 valid | 4.6 s | 6 refused: under 250 chars |

The 8B model is four times faster and still fails the content contract three times out of
four, so the 70B is the default. Its 20 s median sits inside the provider's 45 s timeout
with room for the strict retry, but a 45 s cap plus a 24 s reply leaves little slack under
real load; that is the number to watch after any deploy.

## The content contract (valid JSON is not a good result)

`content_quality.mjs` measures the customer-facing answer. The guard refuses a reply whose
`customer_result` is under 250 characters (`SHORT_VALUE`), retries once with the rule
spelled out, and fails rather than passing a thin answer. The shadow record carries the
measurement as `content_quality` so the owner can see it without it deciding anything.

## Deploy layout (this is the part that breaks a deploy if it is guessed)

`index.ts` imports `../_shared/model-json.ts`, so the upload must keep that relationship:

| file in this directory | destination in the function payload |
| --- | --- |
| `index.ts`, `model_json_guard.mjs`, `delivery_*.ts`, `task_close.ts`, `deliverable_text.ts`, `review_score.ts`, `runtime_label.ts`, `workers_ai.ts`, `department_executions.ts`, `peach-*.mjs`, `skills/*`, `deno.json` | `supabase/functions/zoz-company-agent/` |
| `_shared/model-json.ts` | `supabase/functions/_shared/model-json.ts` |

Uploading `_shared/model-json.ts` **inside** `zoz-company-agent/` makes the entrypoint fail
to resolve at boot; that is exactly the class of failure v119 fixed on the import side.

Checked locally: with that layout the module graph loads (the only failure in Node is
`Deno.serve`, which is the Deno runtime, not a code error).

## What this build does not do

No enforce mode, no `shadow_strict`, no new table, no migration, no secret change, no
provider switch, no change to any task status rule. It cannot complete or block a task
that v119 would not have completed or blocked.

## Live proof of the guard (2026-12-19, isolated, read + inference only)

Run against the real Workers AI endpoint with the production-shaped prompt:

| case | configured model | model used | result |
| --- | --- | --- | --- |
| A | `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (production) | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (overridden) | HTTP 200, 2.96 s, 10/10 keys, 1,822 bytes |
| B | `@cf/meta/llama-3.1-8b-instruct` | same | HTTP 200, 2.92 s, 10/10 keys, 1,708 bytes |

Both replies arrived as `result.response` **already parsed into an object**, which v119
would have turned into `"[object Object]"`; the guard accepts the object as-is.
Baseline control with v119's exact request shape (no `response_format`, production model)
returned HTTP 200 with a raw newline inside a string: `Invalid control character at line 4
column 56`. That is the defect class production recorded.

## Tests (run on this tree)

```
node --test tests/model_json_guard_test.mjs                       13 passed, 0 failed
node --experimental-strip-types --test tests/v120_shadow_gate_test.ts  7 passed, 0 failed
node --experimental-strip-types tests/delivery_gate_v2_test.ts   162 passed, 0 failed
node --experimental-strip-types tests/model_path_119_test.ts      19 passed, 0 failed
```

## If it were deployed, verification would be (all read-only)

1. `GET /v1/projects/{ref}/functions` → version 120, new `updated_at`, status `ACTIVE`.
2. `GET .../functions/zoz-company-agent/body` → record SHA-256 and byte size.
3. In that bundle: `runWorkersAiJson` present, `closeTaskShadow` present,
   `const DELIVERY_GATE_MODE: DeliveryMode = "shadow"` present,
   `encodeURIComponent(CF_MODEL)` absent.
4. One cron cycle on a test task: `result.delivery.mode == "shadow"`, the task status
   identical to what v119 would have written, and `provider_attempts` showing the
   JSON-mode model with `json_mode: true`.

## Rollback (executable)

**Target state to restore:** version 119 · ACTIVE · `verify_jwt` false ·
`entrypoint_path` ending `.../user_fn_oxyzxbkwhafzaztraowc_a8c9a006-8cda-4cdd-83cf-1a94ba74eb61_119/source/supabase/functions/zoz-company-agent/index.ts` ·
`ezbr_sha256` `86d179b06b882515f59679543f5b84b88ca529f0c285e1c3978e1ebd9f2e2017` ·
`source_sha256` `70918dba3cca13cdcf8acab12930316ca37d74f1e4fd1d6156ebc45572a11517` ·
bundle 1,375,142 bytes · `sha256` `0fec5851f319a13b55a662efa624606838ce6d5d105c67f018de2bd2ccd11985` · header `ESZIP2.3`.
All five values were read from the API on 2026-12-19, not from a report.

**Saved payloads (local, never uploaded):**

| file | bytes | sha256 | what it is |
| --- | --- | --- | --- |
| `zoz-company-agent_v119_rollback.bin` | 1,375,142 | `0fec5851…1985` | the raw `/body` bytes, `ESZIP2.3` |
| `zoz-company-agent_v119_rollback.ezbr` | 132,884 | `757ac293e1990d3e370fd40786bd6ce960023f96a2994648242bf5ea14dc103d` | `"EZBR"` + Brotli(quality 11) of those bytes |

The `.ezbr` file was built locally and checked: it decompresses to exactly 1,375,142 bytes
whose `sha256` is `0fec5851…1985` (round-trip identical). Its Brotli stream alone hashes to
`573cd72835a90e1f1331e06a04beb0bca913acd87fd584c6db70b56a7c4500b4`.
**It is code-identical, not byte-identical, to the artifact Supabase stored for v119**
(`86d179b0…`), because the platform compressed its own copy. That is why the hash-reference
route below is the first choice.

**Route A — reference the stored v119 artifact (no upload):**

```
PATCH /v1/projects/oxyzxbkwhafzaztraowc/functions/zoz-company-agent
      ?ezbr_sha256=86d179b06b882515f59679543f5b84b88ca529f0c285e1c3978e1ebd9f2e2017
      &source_sha256=70918dba3cca13cdcf8acab12930316ca37d74f1e4fd1d6156ebc45572a11517
```

Works only while the v119 artifact is still retained server-side. Unproven until executed.

**Route B — redeploy the v119 source tree (the path that produced v119):**
`POST /v1/projects/oxyzxbkwhafzaztraowc/functions/deploy?slug=zoz-company-agent` with the
ten files of `source_v119` (`index.ts`, `_shared/model-json.ts`, `deno.json`, `skills/*` x4,
`peach-*.mjs` x2, `department_executions.ts`).

**Route C — last resort:** upload the saved `.ezbr` bytes and verify by the decompressed hash.

**Verification after any route (read-only):**
1. `GET /v1/projects/{ref}/functions` → `ACTIVE`, `verify_jwt` false, a **new version number**
   (a rollback creates a new version, it does not reuse the label "119").
2. `GET .../functions/zoz-company-agent/body` → 1,375,142 bytes and `sha256` `0fec5851…1985`.
   If the bundler does not reproduce byte-identical output, compare modules instead:
   `parseModelJsonReply` present, `runWorkersAiJson` and `closeTaskShadow` absent.
3. One cron cycle on a test task: it completes exactly as v119 did and carries no
   `result.delivery` field.

No schema, table or secret changes are involved, so there is no data rollback.
