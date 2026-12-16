# zoz-pro-youtube-config-check — close anonymous access

Deployed version 16, `verify_jwt = false`, deployed 2026-11-26. It has no source in this repository; the description below comes from the deployed bundle.

## What it exposes today

A `GET` with no authentication returns a JSON report:

- `google_client_id_present` and `google_client_id_matches_expected_client`
- `google_client_secret_present` and whether it differs from the client id
- `supabase_server_key_present`
- whether `zoz_pro_youtube_oauth_states` and `zoz_pro_youtube_analytics_tokens` are reachable
- a `next_step` string

It returns no secret value and no row from any table: the table checks are `select=*&limit=1` calls whose result is reduced to a boolean. What leaks is the configuration state of the project to any visitor: that a server key exists, that the Google client is configured, and that the OAuth tables are reachable.

## Change in this branch

`supabase/config.toml` sets `verify_jwt = true` for `zoz-pro-youtube-config-check`.

## Callers

None found, in either direction:

- No page in this repository references `zoz-pro-youtube-config-check`.
- No deployed edge function calls it: a scan of all 41 deployed bundles finds no reference outside the function itself.
- No `cron.job` entry targets it.

So gateway verification closes anonymous access without breaking a call path that exists in the evidence. If the owner wants the diagnostics later, the same `GET` works with the owner session's access token in the `authorization` header.

## When it takes effect

`config.toml` is applied when the function is deployed or redeployed, not when this branch is merged. Merging alone changes nothing in production. Deploying it is a separate owner decision.

## Rollback

Remove the `[functions.zoz-pro-youtube-config-check]` block and redeploy, which restores `verify_jwt = false`. No data or schema change is involved.

## Note on the gateway check

`verify_jwt = true` rejects a request with no JWT or with an invalid one. Any valid project JWT passes, including the publishable (anon) key used as a bearer token, so this removes anonymous visitors, not a determined caller holding the public key. Closing the endpoint for that caller means deleting it or adding an owner check in code; neither is part of this branch.
