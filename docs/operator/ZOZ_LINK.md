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
- Blockers: (1) `meta_webhook_ready=false` / `meta_send_ready=false`: owner must set the Meta secrets on that function and complete the number coexistence step in `ZOZ_WHATSAPP_OPERATIONS.md`. (2) A Supabase key scoped to those two tables for the Operator host (not requested, not used; also needs an always-on host to run the pump). (3) The documented business number is +20 12 22748475, which is also the owner's own phone. Meta cannot deliver a message from that number to itself, so owner commands need a different owner phone (set `ZOZ_OPERATOR_OWNER_PHONE`) or the control center, and Instinct's line cannot be that number's webhook.
