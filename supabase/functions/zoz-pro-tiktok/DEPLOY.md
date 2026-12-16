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
