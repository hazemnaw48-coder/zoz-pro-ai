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

    node checks/adapter.check.mjs

43 assertions, all green, run against real SQLite (`node:sqlite`) through a D1-shaped shim:
pairing + replay, auth, capability grants, queue/claim/lease/completion, ui_control and
sensitive-text gates, intake-token rotation, production completion, revocation, owner boundary.

## Not in scope

- file bytes: uploads are signed URLs issued by Supabase Storage and validated in the app; moving
  them needs R2 and, for documents, an app change (`MainActivity.kt:1616`);
- the intake API (`zoz-pro-youtube-analytics`, 44 actions) and the panel/owner surface.

---

# Notification plane (event-driven ingest)

Same Worker, same D1, second credential plane. The phone sends one event per notification as it
arrives; nothing polls.

| Route | Auth | Body | Response |
| --- | --- | --- | --- |
| `POST /device/enroll` | one-time code | `{code, device_id}` | `{ok, credential, device_id, enrolled_at}` |
| `POST /ingest/appcontrol-notify` | `x-zoz-device-credential` | `{v, event, package, postedAt, key}` | `{ok, duplicate, event_id?, received_at}` |
| `GET /health` | none | | `{ok, plane, kill_switch}` |
| `* /admin/...` | none | | `501 owner_auth_not_implemented` |

Errors: `bad_code` / `code_expired_or_used` / `code_already_used`, `device_not_paired_or_revoked`,
`kill_switch` (503), `content_field_rejected`, `unknown_field:<name>`, `package_not_allowed`,
`bad_key`, `bad_posted_at`, `posted_at_out_of_range`, `bad_version`.

Why the payload cannot carry content:

- `v` is the constant 1; `event` is the constant `posted`;
- `package` is the app id, allowlisted to `com.whatsapp.w4b`;
- `postedAt` is the timestamp the OS stamped on the notification;
- `key` is the first 32 hex chars of `SHA-256(package|notification id|postTime)`;
- any other key is refused (`unknown_field`), and a content key (`text`, `from`, `title`, `body`,
  `sender`, `phone`, `chat`, `jid`, `preview`, `media`, `url`, `contact`, `content`, `message`,
  `number`) is refused with `content_field_rejected` even when it is empty;
- the D1 table has no column that could hold any of those.

Kill switch: `zoz_pro_engine_settings.notif_ingest_enabled = '1'` enables ingest; anything else is
`503 kill_switch`. It is off until the owner sets it.

## Tests

    node checks/adapter.check.mjs       # 43 assertions, control plane
    node checks/notif.check.mjs         # 18 assertions, notification plane + latency
    node checks/integration.check.mjs   # 14 assertions, both planes on one D1
    node checks/contract.check.mjs      # 19 assertions, the Android wire body through the Worker

All three run against real SQLite through a D1-shaped shim, which needs Node 22.5 or newer
(`node:sqlite`). They are plain scripts, not `node --test` files, and they sit outside a `test/`
directory on purpose: the repository root runs `node --test`, which executes every file under a
`test/` directory on the runner's Node 20 and fails on `node:sqlite` before the first assertion. `notif.test.mjs` also reports handler
latency over 500 ingests and localhost HTTP round trip over 100 requests. Those numbers are the
server side only: no TLS, no mobile radio, no phone. Real device latency is unmeasured.
