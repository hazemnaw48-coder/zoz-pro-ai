# Agent factory (branch only)

Creates a new agent from an Arabic request inside an **existing** department: validated definition,
hashed spec, skill bindings pinned by content hash, `draft` row in `zoz_pro_company_agents`,
revisions kept as superseded records, owner-only activation.

- Core: `supabase/functions/_shared/agent-factory.mjs`
- HTTP: `supabase/functions/zoz-agent-factory/index.ts` (`verify_jwt = true`, owner-only)
- Store: `factory/local-store.mjs` (tests/CLI), `_shared/agent-factory-supabase-store.mjs` (server)
- Skill catalog snapshot: `supabase/functions/_shared/skills.catalog.json` (+ `.ts` copy)
- Bindings: `factory/bindings.mjs`, `factory/bind-skills.mjs`
- Local engine runner: `factory/local-engine/` (extract the deployed bundle, run a task offline)
- Authorization smoke test: `factory/function-smoke.mjs` (runs the edge function locally)
- Tests: `tests/agent-factory.test.mjs`

Full write-up, evidence and the production plan: `docs/AGENT_FACTORY.md`.
