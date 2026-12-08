# App Control device plane — Worker + D1 adapter (design prototype)

Reimplements the phone-facing half of the Supabase Edge Function `zoz-pro-device-agent` on a
Cloudflare Worker with D1, keeping the exact request/response contract the Android app already
uses. Nothing here is deployed and nothing here talks to Cloudflare or Supabase.

## Why this exists

The Supabase free org returns HTTP 402 `exceed_egress_quota` on every data path, so the phone's
control plane is dead. The app's endpoint is compiled in (`android/.../MainActivity.kt:91`), so this
adapter cannot serve the installed 0.9.10 build. It is the control plane a **new build** would point
at, and it is the evidence that the surface is rebuildable without redesigning the app's protocol.

## Contract (unchanged)

    POST <worker>/functions/v1/zoz-pro-device-agent
    headers: apikey: <publishable key, ignored>   x-zoz-device-token: <48-byte token>
    body:    {"action": "<name>", ...payload}

    -> 200 {"ok": true, ...}      (the app throws on ok:false)

Actions implemented (the 13 the app calls): `pair_exchange`, `heartbeat`, `device_health`,
`poll_jobs`, `complete_job`, `job_status`, `enable_phone_control`, `enable_flow_automation`,
`device_intake_token`, `request_flow_control_diagnostic`, `request_app_control`,
`production_intake_complete`, `register_local_file_intake`.

Owner actions (`pair_code_create`, `device_list`, `device_revoke`, `job_enqueue`, `job_approve`,
`job_list`) answer `501 owner_auth_not_implemented`. They authenticate with a Supabase owner JWT
today; the Worker needs its own owner identity before those can move. Failing closed is deliberate.

## Security parity kept on purpose

- device auth = SHA-256 of the token against a non-revoked credential bound to an active device;
- `device.ui_control` payloads are re-validated server-side at claim time (target package, step
  verbs, studio read-only, sensitive-text block), and a rejected job is marked failed, not delivered;
- capabilities are per device and re-checked per job; intake tokens are single-channel, hashed at
  rest, and replace the previous source;
- job leases (30 min), attempt ceilings and idempotent completion are preserved.

## Schema

`schema.sql` uses the production table names (`zoz_pro_device_registry`, `zoz_pro_device_credentials`,
`zoz_pro_device_jobs`, `zoz_pro_device_job_events`, `zoz_pro_device_pairing_challenges`,
`zoz_pro_video_intake_sources`, `zoz_pro_managed_channels`, `zoz_pro_agent_work_items`,
`zoz_pro_video_intake_assets`) so a later cutover or rollback is a row copy.

## Tests

    node test/adapter.test.mjs

43 assertions, all green, run against real SQLite (`node:sqlite`) through a D1-shaped shim:
pairing + replay, auth, capability grants, queue/claim/lease/completion, ui_control and
sensitive-text gates, intake-token rotation, production completion, revocation, owner boundary.

## Not in scope

- file bytes: uploads are signed URLs issued by Supabase Storage and validated in the app; moving
  them needs R2 and, for documents, an app change (`MainActivity.kt:1616`);
- the intake API (`zoz-pro-youtube-analytics`, 44 actions) and the panel/owner surface.
