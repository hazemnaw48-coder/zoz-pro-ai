# Deploy and rollback

## Deploy (owner approval required)

1. Confirm the 15-minute analytics sync caller sends `x-zoz-autopilot-token`; `analytics` is the only action kept open for it.
2. Redeploy `zoz-pro-tiktok` from this folder. Current production version: v19 (`ezbr_sha256` `7ede1101627b47656c44fd61aef93aec1e869b2463ec67fd519ca38d8b3f9699`).
3. Keep `verify_jwt = false`: the internal scheduler path carries no JWT.
4. No secrets, schema or dashboard setting change.

## Post-deploy checks

- `action=analytics` with the scheduler credential returns the same shape as before and a new snapshot row appears within 15 minutes.
- `action=accounts` with the scheduler credential returns 403.
- `action=accounts` with the owner session still returns 200.

## Rollback

Redeploy the previous bundle (v19) from the dashboard. No data or schema change is involved; the only behavioural difference is the internal action allowlist.

## Where the rollback plan lives

The pull-request description could not be updated: the available GitHub token is scoped to Contents + Workflows and returns `403 Resource not accessible by personal access token` on the pulls endpoint. This file is the deploy and rollback record for the branch (owner decision, 2026-12-16: no new token is requested for this).

## Caller identified (2026-12-16, corrected)

The writer of the 15-minute `tiktok_*` snapshots is `zoz-pro-agent`, not this function. An earlier version of this section read the cadence as an unidentified caller of `zoz-pro-tiktok`; that reading was wrong.

- Deployed `zoz-pro-agent` (v71) defines `syncTikTokAnalyticsForAgent` (source line 1890). It reads the TikTok credential through the `zoz_pro_tiktok_get_credentials` RPC, calls `open.tiktokapis.com` directly, then POSTs the row itself: `db("zoz_pro_tiktok_analytics_snapshots", {method:"POST", ... source:"tiktok-display-api"})` at line 2013, and PATCHes `zoz_pro_social_channels.last_synced_at`.
- Its callers are `autonomous_run` (line 2448) and `analyze_tiktok_account` (line 2082). The function describes itself as `automatic_worker_schedule: "every 15 minutes via Supabase Cron"`, `tiktok_analytics_sync: true`.
- Chain: cron job 10 (`*/15`) -> `zoz-company-agent` (`run_next`) -> `functions/v1/zoz-pro-agent` -> `autonomous_run` -> snapshot write.
- Timing: `zoz_pro_automation_runs` holds 3405 `zoz_pro_agent_autonomous_worker` runs, the last at 2026-12-16 12:15:17.487Z. The new snapshot landed at 12:15:22.576Z, five seconds later.

Consequences:

- No external or unidentified caller of this function exists in the evidence. Nothing calls `action:"analytics"` here on a schedule; the panel's `zoz-tool-gateway` reaches it with an owner session.
- The earlier "no auth session for 7 hours" observation is explained: `zoz-pro-agent` authenticates its scheduled run with `x-zoz-autopilot-token`, a shared secret, so no session activity accompanies the snapshots.
- The `analytics` allowance for internal callers in `index.ts` is not required by any known caller. It is kept as a conservative bound; dropping it to an empty allowlist is the owner's call.
- Rotating `zoz_autopilot_secret` would still stop the TikTok sync, through `zoz-pro-agent` and the company-agent tasks, not through this function.
