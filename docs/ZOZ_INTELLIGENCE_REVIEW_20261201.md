# ZOZ Intelligence review — 2026-12-01

Read-only review of the ZOZ Intelligence product as it exists in `hazemnaw48-coder/zoz-pro-ai` on `main`
(commit `f3ffa63`) and on the branch `feat/intelligence-solution-engine` (PR #87, open draft).
No deployment, no function invocation, no database write, no search run.

خلاصة عربية: محرّك ZOZ Intelligence موجود بكوده على فرع فقط وليس على main، والتوثيق فيه يذكر Google Search
بينما الكود يستخدم Tavily. صفحة channel-control.html تخلط مشروعَي Supabase مختلفين. الواجهة تحقّق ملكية
الحساب قبل العرض، ولا تحمل مفتاح service_role. لم يُشغّل أي بحث ولم يُستدعَ أي وكيل.

## 1. Where the pieces actually live

| Piece | Location | Status |
| --- | --- | --- |
| Engine (Deno edge function) | `supabase/functions/zoz-intelligence-engine/index.ts` on `feat/intelligence-solution-engine` | Not on `main` |
| Engine docs | `docs/INTELLIGENCE_ENGINE.md`, `docs/ZOZ_INTELLIGENCE_*.md` on the same branch | Not on `main` |
| Standalone UI | `intelligence.html` on `main` | On `main` |
| Embedded UI | `channel-control.html:681` (`#zoz-intelligence-section`) on `main` | On `main` |
| Migrations | `supabase/migrations/20261123155500_zoz_intelligence_engine.sql` and `..._action_tasks.sql` on the branch | Not on `main` |

`git ls-tree main supabase/functions` lists 13 functions and does not include `zoz-intelligence-engine`.
So the page on `main` calls a deployed function whose source, docs and migrations exist only on an open
draft branch. The deployed revision cannot be traced from `main`.

## 2. What the engine code does (read, not executed)

- `who()` rejects any caller that is not the confirmed owner account: it re-validates the bearer token
  against Supabase Auth, requires `email_confirmed_at`, and compares the email to the owner address.
  Unauthenticated and non-owner callers get 401.
- All database writes use the service-role key server-side; the browser only receives a publishable key.
- `GET ?health=1` returns readiness booleans (`search_provider_ready`, `gemini_ready`, `database_ready`)
  and no secret values.
- Research path: Tavily Search (`search_depth: "basic"`, 8 results) then Gemini (`gemini-3.8-flash` via
  `/v1beta/interactions`) with retry on 429/503. Every run is stored with `execution_status: "not_executed"`.
- Evidence level is a heuristic: `strong` requires at least 4 sources from at least 3 distinct domains,
  otherwise `partial`. The code labels this itself as "not a factual accuracy guarantee".
- A completed run also creates a company task (`zoz_pro_company_tasks`) with `cost_limit: 0`,
  `external_actions_authorized: false`, `approval_required: false`, routed by department.

## 3. Findings

1. **Source drift on the deployed function.** The engine, its docs and its migrations live only on
   `feat/intelligence-solution-engine`. Whatever is deployed cannot be diffed against `main`.
2. **Documentation contradicts the code.** `docs/INTELLIGENCE_ENGINE.md` describes "Gemini Interactions API
   with Google Search grounding", but the code performs search through Tavily and the health endpoint
   reports `search_provider: "tavily"` and `google_search_grounding_enabled: false`. The UI copy on
   `intelligence.html` and `channel-control.html` still says "يبحث عبر Google Search".
3. **Two Supabase projects in one page.** `channel-control.html` runs its main application against the
   production project `oxyzxbkwhafzaztraowc` (`channel-control.html:702`) while the embedded intelligence
   section talks to `vjnwojrqduoxhetutxrs` with a different publishable key. Intelligence runs and company
   data therefore live in different projects, and an owner signed into one page holds sessions for two.
4. **Duplicated UI logic.** The same intelligence flow exists twice (`intelligence.html` and the
   `zi-*` block in `channel-control.html`). They already differ: only the embedded copy checks for missing
   DOM elements before running.
5. **A fixed task ID is wired into the page.** `intelligence.html` shows a "run the original task" button
   that calls `zoz-company-agent` with the hardcoded task `9eed8f83-7ec6-4998-9073-e07048ad51e1` and
   refuses a response whose `task_id` does not match. The page itself asserts that this is the owner's
   original task. Repository content cannot establish that, and no such run was performed during this
   review.
6. **No automated tests.** The engine has no test file and cannot run under the repo's Node runner (Deno).
   Nothing in CI exercises it.

## 4. What was run locally

| Check | Command | Result |
| --- | --- | --- |
| New static contract test | `node --test test/zoz-intelligence-contract.test.js` | 4 passed, 0 failed |
| Full suite with the new test | `node --test` | 80 passed, 0 failed (76 existing + 4 new) |

The contract test pins: both pages call the same two functions, `intelligence.html` targets a single
project host, no page ships a service-role key or private key, and both pages gate the workspace on the
confirmed owner email.

## 5. Not tested

- The deployed engine's behaviour. `https://vjnwojrqduoxhetutxrs.supabase.co` does not resolve from this
  agent's network (`curl: (6) Could not resolve host`), so even the unauthenticated `?health=1` probe could
  not be read. Its readiness, its deployed revision and its search/Gemini credentials remain unverified.
- Any research run, task creation, or agent execution. None was triggered.

## 6. Recommended next steps

1. Land the engine source, docs and migrations on `main` (or record the deployed revision and function
   version) so the running function is traceable.
2. Correct the provider description in `docs/INTELLIGENCE_ENGINE.md` and in both UI copies, or state
   explicitly that the pilot moved from Google grounding to Tavily.
3. Decide which project owns intelligence data and make `channel-control.html` consistent; today it mixes
   production and the intelligence project in one page.
4. Collapse the duplicated UI into one implementation and keep the embedded copy as a link.
5. Remove the hardcoded task ID from the page; load the task from the owner's queue instead.
6. Add a runnable test path for the engine (Deno test or a contract test against a local Supabase) before
   any further claim about its behaviour.
