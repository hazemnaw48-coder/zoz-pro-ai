# App Control: the two contracts, side by side, and what changed since `b17cfc5`

This file answers the one open question from the review: the reports mentioned
`POST /ingest/appcontrol-notify` with `x-zoz-device-credential` in one place and
`POST /functions/v1/zoz-pro-device-agent` with `x-zoz-device-token` in another. There is no mismatch.
One Worker serves two contracts, on purpose, separated by path, by header, by table and by authority.
Below is the literal comparison, then the test that pins it.

## 1. Literal comparison

| # | Caller | Method and path | Headers | Body | Auth scope |
|---|---|---|---|---|---|
| 1 | Installed 0.9.10 app (branch `main`, `b4ac132`) | `POST https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-pro-device-agent` (`MainActivity.kt:91`) | `apikey` (the app's publishable key, `MainActivity.kt:94`), `content-type: application/json`, `x-zoz-device-token` (`MainActivity.kt:1707-1712`) | JSON with `action` plus that action's fields | Supabase anon key + device token. Today: HTTP 402 `exceed_egress_quota`. |
| 2 | Worker/D1 device plane (`src/adapter.mjs`) | `POST https://<worker>/functions/v1/zoz-pro-device-agent` (`src/router.mjs`) | `content-type: application/json`, `x-zoz-device-token`; `apikey` ignored | identical shape, same `action` names, 13 of them | device token row in `zoz_pro_device_credentials`; 6 owner actions answer 501 |
| 3 | Adapter prototype `7c3bca8` | same as row 2 | same | same 13 actions | same. `schema.sql` and `README.md` byte-identical to row 2; `src/adapter.mjs` differs by +22/-8 internal fixes only (queue starvation, sliced JSON) |
| 4 | Android notification forwarder (this branch) | `POST https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify` (`core/ForwardPolicy.kt:17-19`) | `content-type: application/json`, `x-zoz-device-credential` | exactly 5 fields: `v`, `event`, `package`, `postedAt`, `key` | credential minted by row 5, stored as SHA-256 in `zoz_pro_notif_devices` |
| 5 | Android enrollment (this branch) | `POST .../device/enroll` | `content-type: application/json` | `{code, device_id}` | the one-time code is the auth: single use, expiring, hashed in `zoz_pro_notif_enroll_codes` |
| 6 | Old capture path (`d90e3f2`, unwired by `0d7d15d`) | same path as row 4 | same header as row 4 | could carry `from`, and `text` in text mode | same credential; the Worker refuses that body with `400 content_field_rejected` |

Why the device-plane path repeats the Supabase function path: so the phone's existing calls map one to
one. A future build changes the host constant and nothing else. That is compatibility by design, not a
collision. The notification plane never reuses that path or that header.

Authority separation, in one line: a device token cannot post a notification event (401), a notification
credential cannot run a device action (401), and the two live in separate tables with separate code paths.

## 2. The test that pins the wire body

`workers/appcontrol-d1/checks/contract.check.mjs` (19 checks) posts the exact bytes the Android
forwarder builds, through the real router into the real schema, with the clock frozen at the instant the
payload was produced. The same literal is asserted on the Kotlin side in
`NotifEventTest.jsonIsByteForByteTheWorkerContractPayload`. If either side changes a byte of the body, one
of the two tests fails.

Covered: five fields exactly, dedupe key equals `sha256(package|notifId|postTime)[0:32]`, no content key,
kill switch refuses before any write, the body is accepted, the repeat is a duplicate, one row for two
deliveries, the events table has no column that could hold content, the stored row is the metadata sent,
cross-plane auth fails in both directions, the device plane still works with its own header, a
content-bearing body is refused with `400 content_field_rejected`, and health reports the switch.

## 3. Status since `b17cfc5`

Three commits on top of the review branch, no force, no history change:

| Commit | What it does |
|---|---|
| `0d7d15d` | one sender per notification: the capture callback no longer builds or posts a payload; a test fails if it is wired back |
| `8a321d0` | the worker checks move to `checks/*.check.mjs`, out of any `test/` directory, so the root `node --test` on the CI runner's Node 20 no longer executes them; README states the Node 22.5 requirement |
| `209144a` | the contract test above, plus the Kotlin golden assertion |

With those, matrix rows 14 and 15 in `appcontrol-integration-matrix-20261208.md` are closed: the
notification path has one sender, and the root CI job no longer picks up the worker checks.

Local results after all three commits: 94 Node assertions across four checks (43 + 18 + 14 + 19), zero
failures; 71 Kotlin tests, zero failures, zero skipped. Still no phone, no radio, no live Worker, and no
claim of a live run: no event has arrived from a real device, and the kill switch stays off.
