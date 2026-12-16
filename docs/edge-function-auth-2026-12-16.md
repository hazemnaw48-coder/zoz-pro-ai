# Edge function auth notes (2026-12-16)

Read-only audit of the production project `oxyzxbkwhafzaztraowc`. Snapshot taken 2026-12-16 13:32 EET from the deployment records (`GET /v1/projects/{ref}/functions`), the deployed bundles, and isolated tests against a mock Supabase. No production setting was changed.

## How account ownership is proven

Three mechanisms appear across these functions. None of them trusts a header by itself.

1. **Supabase session, verified server-side.** The function takes the caller's bearer token and calls `/auth/v1/user` with the project publishable key. A session is accepted only when the returned user id is a UUID and the email matches the owner address exactly (`hazemnaw48@gmail.com`). Five of the six also require `email_confirmed_at`; `zoz-kdp-report-import` does not.
2. **Paired device credential** (`x-zoz-device-token`, 40+ chars). SHA-256 of the token must match `zoz_pro_device_credentials.token_hash` with `revoked_at is null`; the linked device must be `active` in `zoz_pro_device_registry` and belong to the same owner. `zoz-pro-voiceover` additionally requires the `video.intake.upload` capability and accepts the device only for `action=generate_from_script`.
3. **Internal scheduler credential** (`x-zoz-autopilot-token`). Validated server-side through `zoz_check_autopilot_secret`; the owner id then comes from `zoz_internal_owner_id`. This is a shared secret, not a user session, and is scoped per function (see the table).

Ownership is an email allowlist in code, not a roles table. No function reads `app_metadata` or a role row, and `user_metadata` is never trusted.

## Where RLS is bypassed and why

All six functions talk to PostgREST and Storage with the service-role key, so Postgres row-level security does not apply to their queries. They enforce ownership themselves: every REST path carries `owner_id=eq.<verified id>`, and every storage path is prefixed with the verified owner id (`<owner_id>/...`). This is deliberate: the functions run server-side jobs that must act for one owner without a user JWT on every internal call, so RLS cannot be the boundary. The consequence is that a missed predicate would be a cross-owner read, which is why each query in scope was checked individually.

One table has no owner column: `zoz_pro_agent_tool_access` is a shared definition. `zoz-video-provider-connect` writes one grant row there (agent-scoped) as part of connecting the provider; that write is global by design.

## Per-function record

| Function | Deployed version | verify_jwt (deployed) | Ownership proof | Data access | RLS | Verdict |
|---|---|---|---|---|---|---|
| `zoz-kdp-report-import` | 12 | true | owner email + UUID id (no confirmed-email check) | service role; assets, books, snapshots, agent events filtered by `owner_id` | bypassed; explicit predicates | VERIFIED |
| `zoz-ad-studio` | 11 | false (this branch sets true) | owner email + confirmed email | none; Gemini call only, no database, no storage | not applicable | PARTIAL |
| `zoz-video-provider-connect` | 13 | false (this branch sets true) | owner email + confirmed email | service role; catalog read, connection read/write by `owner_id`, one shared grant row | bypassed; explicit predicates | PARTIAL |
| `zoz-pro-ai-video-studio` | 19 | false | owner email + confirmed email, or scheduler secret limited to the Fekra channel and `fekra_character` | service role; channels and scripts by `owner_id`, storage under `<owner_id>/`, Hugging Face token via `zoz_hf_get_token(p_owner_id)` | bypassed; explicit predicates | PARTIAL |
| `zoz-pro-voiceover` | 11 | false | owner email + confirmed email, or device token with `video.intake.upload` (single action) | service role; channels and scripts by `owner_id`, storage under `<owner_id>/`, signed URLs | bypassed; explicit predicates | PARTIAL |
| `zoz-pro-tiktok` | 19 | false | owner email + confirmed email, or scheduler secret limited to `analytics` (fix branch) | service role; channels, uploads, OAuth state bound to `owner_id` | bypassed; explicit predicates | PARTIAL |

Classification is unchanged: 1 VERIFIED, 5 PARTIAL, 0 UNVERIFIED. PARTIAL means the gateway check (`verify_jwt`) is off and the protection is the in-code owner check.

## verify_jwt

What the gateway check does and does not do: `verify_jwt = true` rejects a request with no JWT or with an invalid or expired one. **It is not an owner check.** Any valid project JWT passes, including the publishable (anon) key used as a bearer token. The email comparison inside the function remains the boundary; the gateway only removes anonymous traffic.

`supabase/config.toml` pins `verify_jwt = true` for `zoz-ad-studio` and `zoz-video-provider-connect`; `zoz-kdp-report-import` is already `true`.

**When the change takes effect:** `config.toml` is applied when the function is deployed or redeployed, not when the branch is merged. Merging this branch alone changes nothing in production.

`zoz-pro-voiceover` and `zoz-pro-device-agent` stay at `false`: the Android client authenticates with a device credential, not a user JWT, so gateway verification would reject it. `zoz-pro-ai-video-studio` and `zoz-pro-tiktok` stay at `false` because their scheduler path carries no JWT.

## Device authentication (zoz-pro-voiceover, zoz-pro-device-agent)

- Header: `x-zoz-device-token`, at least 40 characters.
- Verification: SHA-256 hash matched against `zoz_pro_device_credentials` with `revoked_at is null`, then the device must be `active` in `zoz_pro_device_registry` with the same owner. `last_used_at` is updated on success.
- Capability: `zoz-pro-voiceover` requires `video.intake.upload` and accepts the device only for `action=generate_from_script`. `zoz-pro-device-agent` uses the device credential only on device-scoped actions; its admin actions require an owner session.
- Revocation: set `revoked_at`, or change `device_status` away from `active`. Both apply on the next request; nothing is cached.

## Known gaps and open branches

- `zoz-pro-voiceover-render-once` is deployed with no authentication at all: `fix/zoz-pro-voiceover-render-once-auth` (PR #133).
- `zoz-pro-youtube-analytics` accepted the scheduler secret for every action: `fix/zoz-pro-youtube-analytics-internal-scope` (PR #134).
- `zoz-pro-tiktok` accepted it for every action: `fix/zoz-pro-tiktok-internal-scope` (PR #132).
- `zoz-company-agent` already limits the secret to `run_next` in the deployed v109.
- `zoz-hf-video-pipeline` and `zoz-provision-private-repo` accept the scheduler secret as their only credential; not changed in this set.
- The 15-minute TikTok snapshot writer is `zoz-pro-agent`, corrected 2026-12-16: its `syncTikTokAnalyticsForAgent` POSTs `zoz_pro_tiktok_analytics_snapshots` itself (`source: "tiktok-display-api"`), reached from `autonomous_run`, on the cron 10 (`*/15`) -> `zoz-company-agent` -> `zoz-pro-agent` chain. `zoz_pro_automation_runs` last shows that worker at 12:15:17.487Z and the next snapshot landed at 12:15:22.576Z. No external caller of `zoz-pro-tiktok` exists in the evidence; the panel reaches it through `zoz-tool-gateway` with an owner session. An earlier note in this file read the cadence as an unidentified external scheduler; that reading was wrong.

## Call sites for the two functions this branch flips (2026-12-16)

Every caller found in the repository, with the header it sends:

| Function | Call site | Authorization header |
|---|---|---|
| `zoz-ad-studio` | `channel-control.html:2689` (`action=health`) | `Bearer session.access_token` |
| `zoz-ad-studio` | `channel-control.html:2700` (`action=generate_copy`) | `Bearer session.access_token` |
| `zoz-video-provider-connect` | `channel-control.html:799` (GET status) | `Bearer session.access_token` |
| `zoz-video-provider-connect` | `channel-control.html:838` (POST token) | `Bearer session.access_token` |
| `zoz-video-provider-connect` | `video-provider-connect.html:45` (POST token) | `Bearer session.access_token` |

No deployed edge function calls either one: a scan of all 41 deployed bundles finds no `functions/v1/zoz-ad-studio` or `functions/v1/zoz-video-provider-connect` reference outside the function itself.

So flipping the gateway check does not break a call path that exists in the evidence. The residual risk is a caller outside the repository (a saved browser tab with an old build, a script, a bookmarklet) that sends only the anon key; such a call would go from 200 to 401.


## What was verified locally for the config change (2026-12-16)

1. **The file parses and the blocks are correct.** `supabase/config.toml` parses as TOML with 8 `[functions.*]` blocks and no duplicate keys; `zoz-ad-studio` and `zoz-video-provider-connect` both read back `verify_jwt = true`.
2. **Both functions already require the owner session in code**, so the gateway check cannot break a caller that works today:
   - `zoz-ad-studio` line 25 calls `/auth/v1/user`; line 31 rejects anything whose id is missing, whose email differs from the owner, or whose email is unconfirmed.
   - `zoz-video-provider-connect` line 12 calls `/auth/v1/user`; line 15 returns `Only the confirmed ZOZ owner can connect…` for the same three conditions.
   A request that succeeds today carries a valid owner session. The gateway accepts a valid JWT and passes it through; the code path after it is unchanged.
3. **Every caller in this repository sends the owner's access token** (`grep -n "Bearer '+session.access_token"`):
   - `channel-control.html:801` and `:840` — the two `zoz-video-provider-connect` calls
   - `channel-control.html:2689` and `:2700` — the two `zoz-ad-studio` calls
   - `video-provider-connect.html:45` — the standalone connect page
   No deployed edge function calls either one (scan of all 41 bundles).

**What cannot be proven before a deploy:** that the gateway actually rejects a missing or invalid JWT for these two slugs (the per-function setting could be overridden in the dashboard), and that no caller outside this repository exists.

**How a break would show up:** the gateway's own 401 body (a `msg`/`message` JSON from the platform) instead of the function's `{"ok":false,...}` body. Visible in the browser network tab on the panel; the owner's first sign is the Ad Studio generate button or the Hugging Face connect card returning an error.

**Rollback:** delete the two blocks, redeploy the two functions, roughly two to three minutes, no data, schema or secret touched.

## How this was verified

- Deployment facts: Management API function list (version, `verify_jwt`, `ezbr_sha256`, update time).
- Code: the deployed ESZIP bundles were downloaded and the original sources extracted; five of the six have no source in the repository.
- Behaviour: live unauthenticated, anon-key-only and fake-JWT requests all returned 401 (gateway rejection for `zoz-kdp-report-import`, in-code rejection for the rest); OPTIONS returns no data; the TikTok OAuth callback rejects a missing or unknown state.
- Fixes: each change was tested against a mock Supabase with synthetic data, before and after.
