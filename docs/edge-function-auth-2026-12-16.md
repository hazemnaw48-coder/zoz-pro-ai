# Edge function auth notes (2026-12-16)

Read-only audit of the production project `oxyzxbkwhafzaztraowc`. Verdicts for the six functions in scope:
`zoz-kdp-report-import` VERIFIED (verify_jwt = true), and `zoz-ad-studio`, `zoz-video-provider-connect`,
`zoz-pro-ai-video-studio`, `zoz-pro-voiceover`, `zoz-pro-tiktok` PARTIAL (verify_jwt = false, owner check inside the function).

## verify_jwt

`supabase/config.toml` now pins `verify_jwt = true` for `zoz-ad-studio` and `zoz-video-provider-connect`.
Both are called only from the panel with the owner's access token. `zoz-kdp-report-import` is already `true`.

`zoz-pro-voiceover` and `zoz-pro-device-agent` stay at `verify_jwt = false` on purpose: the Android client
authenticates with a device credential, not a user JWT, so gateway JWT verification would reject it.

## Device authentication (zoz-pro-voiceover, zoz-pro-device-agent)

- Header: `x-zoz-device-token`, at least 40 characters.
- Verification: the token is SHA-256 hashed and matched against `zoz_pro_device_credentials.token_hash` with `revoked_at is null`, then the linked device must exist in `zoz_pro_device_registry` with `device_status = active` and the owner must match. `last_used_at` is updated on success.
- Capability: `zoz-pro-voiceover` additionally requires the `video.intake.upload` capability and accepts the device credential only for `action=generate_from_script`. `zoz-pro-device-agent` uses the device credential only on device-scoped actions; its admin actions require an owner session.
- Revocation: set `revoked_at` on the credential or `device_status` away from `active` on the device. Both take effect on the next request; there is no cached session.

## Known gaps (not fixed here)

- `zoz-pro-voiceover-render-once` is deployed with no authentication at all (fix branch `fix/zoz-pro-voiceover-render-once-auth`).
- `zoz-pro-youtube-analytics` accepted the internal scheduler credential for every action (fix branch `fix/zoz-pro-youtube-analytics-internal-scope`).
- `zoz-company-agent` already limits that credential to `run_next` in the deployed v109.
