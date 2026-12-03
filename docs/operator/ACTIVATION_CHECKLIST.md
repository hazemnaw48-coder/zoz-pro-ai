# Operator activation checklist (nothing here is requested or assumed approved)

Current state: code on branch only. `/operator/*` answers 404 unless `ZOZ_OPERATOR_ENABLED=1`. Not deployed.

## Decisions for the owner
1. Number/trigger: the business number +20 12 22748475 is in coexistence via Peach. Owner commands would come from his personal number TO that business number. Decide: use that, or a separate command number, or a distinct trigger prefix. Meta must confirm the same number can serve app and API before any webhook is enabled.
2. Owner session design: today a fixed owner phone + explicit expiry from env. Decide whether to bind to the Supabase owner login instead.
3. Durable storage: the scheduled pump's storage is now the Supabase tables in `supabase/migrations/20261201160000_zoz_operator_pump.sql` (PROPOSED, not applied; needs owner approval). The older `docs/operator/proposed_migration_zoz_operator_jobs.sql` is superseded and must not be applied: its `zoz_operator_jobs` table has a different shape and would collide. The request-path operator still uses the local JSON file store (single instance, needs a persistent disk; Cloud Run scale-to-zero and Vercel serverless do NOT keep it).
4. Which unavailable executors to wire (analyze, build_branch, preview) and with what credentials/scope.
5. Hosting: where `/operator/whatsapp` runs publicly (a public HTTPS URL is required by Meta).
6. Executors for sensitive kinds stay unwired; each needs its own explicit approval design.

## Meta items (the owner does these; secrets never via chat)
- Phone Number ID and WABA ID (not secrets).
- App webhook: callback URL `https://<host>/operator/whatsapp`, verify token, subscribe field `messages`.
- Secret names (values entered by the owner in the host's secret store): `META_WHATSAPP_APP_SECRET`, `META_WHATSAPP_VERIFY_TOKEN`, `META_WHATSAPP_ACCESS_TOKEN` (system-user token, minimum WhatsApp scopes, only needed for replies), `META_GRAPH_API_VERSION` (e.g. v21.0, verify in dashboard).
- Plain env: `ZOZ_OPERATOR_ENABLED=1`, `META_WHATSAPP_PHONE_NUMBER_ID`, `ZOZ_OPERATOR_OWNER_PHONE` (owner sender ID, E.164), `ZOZ_OPERATOR_OWNER_SESSION_EXPIRES` (ISO time, required), optional `ZOZ_OPERATOR_STORE_PATH`, `ZOZ_OPERATOR_TENANT_ID`, existing `ZOZ_CONTROL_TOKEN` (guards /operator/status and /operator/tick).
- Without the access token the operator uses the MOCK adapter and sends nothing.

## Costs and limits
- Free service replies only inside the 24h window after the owner's last message; the operator records `window_closed` otherwise and sends nothing. Meta's current terms for free service messages must be re-confirmed before use (docs/ZOZ_WHATSAPP_OPERATIONS.md notes a 1,000/month free tier, unverified here).
- No new paid service is introduced by this code. File storage needs a persistent disk; Supabase tables would sit in the existing project.
- Inbound webhook and the worker cron: `/operator/tick` (bearer) can be called by an existing scheduler; none is created or activated.

## Closed by default, Postgres/Supabase mounting (local-proven on PGlite, NOT tested on real Supabase)
- Without `ZOZ_OPERATOR_ENABLED=1` every `/operator/*` route is 404. Nothing starts, no store is opened.
- `ZOZ_OPERATOR_STORE=postgres` + `ZOZ_OPERATOR_DATABASE_URL` selects the Postgres store. The `pg` package is NOT a dependency: if it is absent the mount returns 503 `operator_misconfigured: pg_driver_not_installed`. Install it only on the owner's approval.
- Single writer: the store uses an optimistic version guard. On a conflict or write failure `store.fatal` is set, the operator claims no more jobs, `/operator/status` shows `storeFatal`. Restart to recover.
- `GET /operator/readiness` (bearer): booleans/labels only, no secret values, plus a blockers list.
- Migration is proposed only: `docs/operator/proposed_migration_zoz_operator_state.sql` (the store also self-creates the table on open; apply the file first if you want the DB role to lack DDL rights).
- No always-on host is needed for the pump any more: it is a Supabase Edge Function called by the existing pg_cron job (not deployed, migration not applied). Still required before anything is live: the owner's approval to apply the migration and deploy the function, the `OPERATOR_PUMP_SECRET` and Vault secret, a real WhatsApp sender, and the Meta credential names that are still absent.
