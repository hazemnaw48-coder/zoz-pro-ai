# ZOZ's existing WhatsApp link, and how Operator #98 connects to it

## The link (found in the repo, not assumed)
- Component: Supabase Edge Function `zoz-whatsapp-control` (`supabase/functions/zoz-whatsapp-control/index.ts`; `supabase/config.toml` `[functions.zoz-whatsapp-control]`).
- URL: `https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-whatsapp-control`, from `whatsapp-center.html:85-87`. Project ref also appears in other Edge Function files. It is the project of ZOZ Pro's own tables (`zoz_whatsapp_*`, `zoz_pro_company_tasks`).
- What it does today: Meta webhook (GET verify, POST signed events), idempotent event ledger, message store, delivery-status updates, inbound triage task (`zoz_pro_company_tasks`, `input.source = whatsapp_inbound`, agent `services_manager`), owner-approved send, owner inbox actions. Docs: `docs/ZOZ_WHATSAPP_OPERATIONS.md`.
- Observed live (read-only `GET ?health=1`, saved in `zoz-link-health-20261201-1320.json`): reachable over HTTPS, `server_ready=true`, `owner_auth_ready=true`, `meta_webhook_ready=false`, `meta_send_ready=false`, mode `draft_only`, emergency stop on. Unauthenticated POST returns 401 `owner_auth_required`; GET verify with a wrong token returns 403. So the function is deployed and guarded, but NOT connected to Meta: its Meta secrets are not set, so no WhatsApp message can reach it or leave it today.

## Design: one webhook, two consumers
Meta allows one webhook URL per app. The existing function owns it. The Operator does not register a second webhook. It consumes what the function already stores:
1. WhatsApp -> Meta -> `zoz-whatsapp-control` (signature, dedupe ledger, message, triage task). Existing.
2. Operator `GET`s queued `whatsapp_inbound` tasks (`src/operator/zoz-link.js pumpInbound`, read-only), records them in the router customer lane (no job, no reply) and enqueues a `zoz_inbound_handoff` notification for Instinct (ids, class, length only; no customer text or number).
3. Instinct triages (carrier loop or any consumer that pulls `/operator/notifications/pull`) and returns text.
4. Operator writes the result as a DRAFT in `zoz_whatsapp_outbox` (`status=draft`, `requires_owner_approval=true`, idempotent key). ZOZ's own owner action `approve_send` sends it. Disabled unless `ZOZ_LINK_ALLOW_DRAFTS=1`, and blocked by the external-comms kill switch.
Owner commands (separate lane) still use `/operator/whatsapp` or the carrier; customers' messages never become commands.

## Env names (values never in the repo)
`ZOZ_LINK_SUPABASE_URL` (origin above), `ZOZ_LINK_SUPABASE_KEY` (a Supabase key allowed to read `zoz_pro_company_tasks` and insert into `zoz_whatsapp_outbox`), optional `ZOZ_LINK_ALLOW_DRAFTS=1`. Endpoints (bearer): `GET /operator/zoz-link/health`, `POST /operator/zoz-link/pump`.

## Status
- LOCAL/SIMULATED: adapter and endpoints tested against a local fake PostgREST and fake health endpoint (`test/operator-zoz-link.test.js`).
- LIVE, observed: only the read-only health probe above.
- NOT TESTED: any read of the real tasks table, any draft write, any Meta traffic.
- Blockers: (1) `meta_webhook_ready=false` / `meta_send_ready=false`: owner must set the Meta secrets on that function and complete the number coexistence step in `ZOZ_WHATSAPP_OPERATIONS.md`. (2) A Supabase key scoped to those two tables for the Operator host (not requested, not used; the pump itself is now the Supabase Edge Function, which is not deployed). (3) The documented business number is +20 12 22748475, which is also the owner's own phone. Meta cannot deliver a message from that number to itself, so owner commands need a different owner phone (set `ZOZ_OPERATOR_OWNER_PHONE`) or the control center, and Instinct's line cannot be that number's webhook.

## Live inspection of the ZOZ Supabase project (13:27, read-only; Management API with the stored read token, counts and names only, no row content)
- Project oxyzxbkwhafzaztraowc "zoz-pro-production-state", ACTIVE_HEALTHY, eu-central-1. Function `zoz-whatsapp-control` ACTIVE v6.
- Edge Function secret NAMES present: Gemini, Google client, Notion, Supabase keys, ZOZ_OWNER_EMAIL, CLOUDFLARE_ACCOUNT_ID. None of META_WHATSAPP_VERIFY_TOKEN / APP_SECRET / ACCESS_TOKEN / GRAPH_API_VERSION exist. This matches `meta_webhook_ready=false, meta_send_ready=false`.
- Counts: zoz_whatsapp_channels 1, zoz_whatsapp_messages 0, zoz_whatsapp_outbox 0, zoz_whatsapp_webhook_events 0, zoz_pro_company_tasks 197 of which 0 are `whatsapp_inbound`. So no WhatsApp message has ever reached ZOZ.
- Another deployed function, `zoz-instinct-ops` (ACTIVE v1, verify_jwt=true, not in this repo): "ZOZ Instinct Operations API v1.1", an owner-only bridge (actions status, tasks_list, task_create, task_update, work_items_list, agent_runs_list, procedure_run), authenticates the caller's Supabase Auth JWT and requires the owner user id, CORS origin https://app.instinct.com, uses the caller's JWT so RLS applies. Unauthenticated GET returns 401. It is the existing ZOZ-to-Instinct task route; calling it needs the owner's Supabase Auth session, which is not available to the Operator (the vault holds the Supabase dashboard login, not an app auth session). NOT called.
