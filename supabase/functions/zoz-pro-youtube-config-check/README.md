# zoz-pro-youtube-config-check — owner session required

**Candidate for deployment: `65583ef2` — includes the owner-session gate; supersedes `32a788d` for release.** See `CANDIDATE.md`.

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

Two layers, both kept:

1. **`supabase/config.toml`** sets `verify_jwt = true` (from the earlier branch). It rejects a request with no JWT or an invalid one at the gateway.
2. **The function source is now in the repository** with an owner gate that runs before either table probe. It follows the same pattern as `zoz-ad-studio` (lines 25/31) and `zoz-video-provider-connect` (lines 12/15): `fetch(SUPABASE_URL + "/auth/v1/user")` with `apikey` = the publishable key and `authorization` = the caller's bearer token, 10-second timeout, accepted only when the returned id exists, the email equals the owner address, and `email_confirmed_at` is present. Anything else returns 401 `Owner session required.`

The gateway check alone was not an owner check: the publishable (anon) key is a signed project JWT and would have passed it. The in-code gate is what limits access to the owner.

**Order:** `OPTIONS` (204, no body) → method check (GET only, 405) → owner session (401) → the two table probes → the report.

**The report is unchanged**: same keys, same values, same formatting. Only the gate in front of it is new.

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


## Tests

`test/auth-matrix.mjs` — eight cases, 8 of 8 pass. Every backend call is counted; the harness refuses and counts any host it does not mock.

| Case | Result | `select` on the two tables | Calls to `/auth/v1/user` |
|---|---|---|---|
| no header | 401 `Owner session required.` | 0 | 0 |
| anon key as bearer | 401 | 0 | 1 (rejected by the auth server) |
| invalid JWT | 401 | 0 | 1 (rejected) |
| non-owner session | 401 | 0 | 1 |
| owner session without a confirmed email | 401 | 0 | 1 |
| confirmed owner session | 200, same report | 2 | 1 |
| `OPTIONS` | 204, no body | 0 | 0 |
| `POST` | 405 | 0 | 0 |

Run it with `LABEL=branch FN_PATH=<index.ts with the jsr import line removed> node --experimental-strip-types test/auth-matrix.mjs`.

## What was verified locally (2026-12-16)

1. **The file parses and the block is correct.** `supabase/config.toml` parses as TOML with 7 `[functions.*]` blocks and no duplicate keys; `zoz-pro-youtube-config-check` reads back `verify_jwt = true`.
2. **The function has no authentication in code.** The deployed bundle serves `GET` and returns the report to any caller; there is no `/auth/v1/user` call and no owner comparison anywhere in it. That is the reason for this branch: the gateway check would be the only gate.
3. **No caller to protect.** Nothing in this repository references the function, no deployed edge function calls it, no `cron.job` entry targets it, and a GitHub-wide code search for the name returns zero results.

**What cannot be proven before a deploy:** that the gateway actually rejects a missing or invalid JWT for this slug (the per-function setting could be overridden in the dashboard), and that no caller outside this repository exists.

**How a break would show up:** a `GET` returns the platform's 401 body (a `msg`/`message` JSON) instead of the configuration report. There is no cron entry or panel page that would report it, so detection is manual: open the URL, expect 401.

**Rollback:** delete the block and redeploy, roughly two to three minutes, no data, schema or secret touched.

## Why there is no test in this branch

`config.toml` is read by the deploy pipeline when the function is built; it is not code that runs inside the function, and there is no local emulation of the gateway's JWT check available here. The branch also contains no function source (the deployed bundle is the only copy), so there is nothing under test beyond the TOML file itself, which point 1 above checks.

## What `verify_jwt = true` does NOT do — read this before relying on it

**`verify_jwt = true` accepts the public anon key.** The anon key is a signed project JWT, so a caller who holds it (it is shipped in every panel page and is public by design) still passes the gateway and still receives the configuration report.

So this branch does **not** restrict access to the owner. What it closes is exactly two kinds of caller:

- a request with **no** `Authorization` header;
- a request with an **invalid or expired** JWT.

It does not close a caller holding the publishable/anon key. Nothing in this branch should be read as owner protection: the function has no owner check in its code, and the gateway check is not one.

Closing the endpoint for a caller holding the public key needs an owner check inside the function (session verified through `/auth/v1/user`, email compared to the owner, `email_confirmed_at` present), or deleting the function. Neither is part of this branch; the design is proposed separately.
