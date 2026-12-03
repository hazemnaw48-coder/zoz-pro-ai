# Persistent host and scheduler — what already exists (checked 2026-12-01 13:34–13:35 EET)

Read-only inventory. **No resource was created, no production Worker or function was changed, no cron job was added.**

## 1. Scheduler that already runs in the ZOZ project

The Supabase project `oxyzxbkwhafzaztraowc` already has a working scheduler: `pg_cron 1.6.4` and `pg_net 0.20.4` are installed, and eight cron jobs are active:

| jobid | schedule | what it calls |
| --- | --- | --- |
| 6 | `17 3 * * *` | `net.http_post` → `zoz-pro-youtube-analytics?action=autopilot_run` (token from `vault.decrypted_secrets`) |
| 7 | `23,53 * * * *` | `net.http_post` → `zoz-pro-youtube-analytics?action=live_monitor_run` |
| 10 | `* * * * *` | `net.http_post` → an Edge Function (every minute) |
| 11 | `0 7 * * 4` | insert into `zoz_pro_company_tasks` |
| 12 | `35 4 * * *` | insert into `zoz_pro_company_tasks` |
| 13 | `10 5 * * *` | insert into `zoz_pro_company_tasks` |
| 14 | `*/15 * * * *` | scan `zoz_pro_managed_apps` |
| 16 | `*/3 * * * *` | pick up stale `zoz_pro_company_tasks` |

This is the zero-new-resource answer to "an always-on worker": a cron job that calls an endpoint, with the token kept in Supabase Vault instead of an environment variable. The operator pump follows that pattern too. **Superseded 2026-12-01:** the owner chose the free Supabase Edge Function
path, so the pump is `supabase/functions/zoz-operator-pump` (Deno) and its proposed job is the commented block at the end
of `supabase/migrations/20261201160000_zoz_operator_pump.sql`. The earlier Node-endpoint job in
`proposed_cron_zoz_operator_pump.sql` is superseded and must not be applied.

## 2. Where the Node operator can run

| Candidate | State | Verdict |
| --- | --- | --- |
| Supabase Edge Functions (40 active; `zoz-whatsapp-control` v6, `zoz-instinct-ops` v1) | Deno, not Node; the operator is a Node HTTP server with a Postgres store | cannot host it as-is |
| Vercel (preview of PR #98 is auth-protected, 302) | serverless, no persistent worker, and the preview is not a stable host | no |
| Cloudflare Workers — `zoz-ai-control`, `zoz-pro-ai` (owner's own check: no Cron triggers, no secrets on `zoz-pro-ai`) | changing them means editing production Workers | not without the owner's explicit go-ahead |
| Cloud Run `src/start.js` | request-based scaling: no worker loop runs between requests | no |
| Render | not inspectable from this account without choosing a workspace; nothing created | unverified |

So: there is an existing scheduler and it needs no new resource, but the **process** that would be scheduled (the Node operator) still has no always-on host. Until one is chosen, the pump runs only on demand (`scripts/operator-live-cycle.mjs`, or a manual POST), which is a real limitation, not a detail.

## 3. What "always-on" would require, in order of cost

1. **A cron job calling a hosted operator endpoint** (needs the host in 2 plus the job in `proposed_cron_zoz_operator_pump.sql`).
2. **A free always-on Node host** in an account the owner already has, with a persistent disk or the Postgres store (`ZOZ_OPERATOR_STORE=postgres`, migration in `docs/operator/proposed_migration_zoz_operator_state.sql`, not applied).
3. Anything else is a new paid resource and is out of scope.

## 4. Prerequisites before any of that is switched on

- The six Meta secrets (see `META_CREDENTIALS_STATUS.md`) — without them the webhook and the sender are both dead, and a scheduler would only poll an empty queue.
- The operator's own store: file store needs a disk; Postgres store needs the proposed migration applied with the owner's approval.
- The pump token (`ZOZ_PRO_CONTROL_TOKEN`) stored in Supabase Vault as `zoz_operator_pump_secret` so the cron command never contains a literal secret.

## Re-check of linked accounts, 2026-12-01 15:14 EET (read-only, nothing created or changed)

What I could read, and how:

- **GitHub, public API**: the repo's checks include `Workers Builds: zoz-pro-ai` from the Cloudflare Workers and Pages app, so a **Cloudflare Workers service named `zoz-pro-ai` is linked to this repo** (account `6e0ed46d7751a50e2ac8cc71e7c708f2`, production environment, script `zoz-pro-ai`). Every build on this branch fails (build id `5796b632-5320-432e-b5bd-d1ffa4e50727` on head `3f8796c`). The repo has **no `wrangler.toml`**, so the service is configured only in the Cloudflare dashboard and its build has no worker entry to deploy. That failure is not caused by this branch.
- **Repo**: `vercel.json` declares a **Vercel cron** at `/api/cron/heartbeat`, schedule `0 3 * * *` (daily, 03:00). A Vercel project is linked and its preview check passes. `cloudbuild.yaml` is a Cloud Run deploy template, not evidence of a deployed service. No `render.yaml`, no Render references.
- **Supabase Management API** (read token): eight active cron jobs, `pg_cron 1.6.4`, `pg_net 0.20.4`. This is the only scheduler proven to be running.

What I could not read, and what is missing:

- **Cloudflare**: no integration or token in my tool surface (I have no Cloudflare, Render, Vercel or GCP connector). Enumerating Workers, Triggers, Cron Triggers or secret **names** needs a Cloudflare API token with Workers read. I did not guess at what is deployed there; the only fact above is what GitHub reports.
- **Render**: nothing in the repo and no token, so I cannot say whether a Render service exists in the account. A Render API key would be needed.
- **GCP / Cloud Run**: `cloudbuild.yaml` is a template; no token, so no service inventory.

Shortest free/existing option: the **existing Supabase pg_cron + pg_net calling the Edge Function** (`supabase/functions/zoz-operator-pump`). It creates no resource, costs nothing extra, and is already the pattern of the eight live jobs. The Vercel cron is daily only, which cannot drive a per-minute pump, and the Cloudflare Worker has no deployable entry in the repo. The only blocker for the pump is the owner's approval to apply its migration and deploy the function; nothing else is missing.
