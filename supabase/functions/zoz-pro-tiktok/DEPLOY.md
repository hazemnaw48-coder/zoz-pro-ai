# Deploy and rollback

## Current production state

`zoz-pro-tiktok` is **v20** (`ezbr_sha256` `cdd489623d484f60df2dc637d966698b29fc1174da7c0f45477ff39fd9ac27df`, deployed 2026-12-16 12:13:46Z from commit `4c934b1e`). v20 keeps `analytics` open to the internal secret.

This branch is now stricter than v20: `INTERNAL_ALLOWED_ACTIONS` is empty, so every action requires an owner session and any request carrying a valid internal secret gets 403. Deploying it is a separate owner decision and a new version.

## Deploy (owner approval required)

1. Redeploy `zoz-pro-tiktok` from this folder.
2. Keep `verify_jwt = false`: the owner session is a bearer token checked in code, and the gateway stays off exactly as in v20. Turning it on would change behaviour for the panel's session calls and was not approved.
3. No secrets, schema or dashboard setting change.

## Post-deploy checks

- `action=accounts` with the owner session returns 200 and the connected accounts.
- `action=analytics` with the owner session returns the same shape as before; the snapshots themselves come from `zoz-pro-agent`, not from this function, so a new row is not evidence about this path.
- `action=accounts` with the internal secret returns 403.
- No authentication returns 401.

## Rollback

Redeploy v20 (`ezbr_sha256` `cdd489623d484f60df2dc637d966698b29fc1174da7c0f45477ff39fd9ac27df`) from the dashboard, or `4c934b1e` from this repository. No data or schema change is involved; the only behavioural difference is the internal action allowlist.

## Where the rollback plan lives

The pull-request description could not be updated: the available GitHub token is scoped to Contents + Workflows and returns `403 Resource not accessible by personal access token` on the pulls endpoint. This file is the deploy and rollback record for the branch (owner decision, 2026-12-16: no new token is requested for this).

## Test results (2026-12-16, isolated harness, mock Supabase)

Eleven cases, run against the v20 source and this branch. Mocked endpoints: `/auth/v1/user`, `zoz_check_autopilot_secret`, `zoz_internal_owner_id`, `zoz_pro_tiktok_get_app_credentials`, the channel and intake tables.

| Case | v20 | This branch |
|---|---|---|
| no headers / `analytics` | 401 | 401 |
| stranger session / `accounts` | 401 | 401 |
| owner session / `analytics` | 409 (mock account not authorized) | 409 (same path) |
| owner session / `accounts` | 200 | 200 |
| internal secret / `analytics` | 409 (allowed, reached the handler) | **403** |
| internal secret / `accounts` | 200 | **403** |
| internal secret / `assets` | 200 | **403** |
| internal secret / `start` | 200 | **403** |
| internal secret / `upload_inbox` | 400 | **403** |
| internal secret / `upload_status` | 400 | **403** |
| invalid internal secret / `analytics` | 401 | 401 |
| internal secret / no `action` at all | 404 | **403** |

An invalid internal secret falls through to owner authentication and returns 401, not 403: the 403 is specific to a secret that `zoz_check_autopilot_secret` accepts.

Every 403 case is also counted, not just read: the harness records each backend call the request makes and refuses any fetch that leaves the mock. On this branch a refused request reaches exactly one RPC (`zoz_check_autopilot_secret`, the check itself), zero tables, zero storage objects and zero external providers, so the action dispatcher is never entered. v20 on the same harness reaches a table or provider call in every one of those cases. The harness is `test/auth-matrix.mjs`; run it with `LABEL=branch FN_PATH=<path to index.ts with the jsr import removed> node --experimental-strip-types test/auth-matrix.mjs`.

Result on this branch: 12 of 12 cases pass. On the deployed v20 source, 5 of 12 pass (the other seven are the behaviour this branch removes).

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
