# App Control: integration matrix, device plane vs notification plane

Repo: `hazemnaw48-coder/zoz-pro-ai`
Branch: `review/appcontrol-event-driven-20261208`
Commits: `4317c57` (device-plane adapter prototype), `0ed9156` (notification plane + router + adapter fixes),
`b17cfc5` (Android event plane + tests; amended from `dd9b525` to make the Kotlin suite green)
Base: `d90e3f2` (= remote `review/appcontrol-notif-copy-20261208`)
Adapter baseline compared: `7c3bca8`

Every row below is either proven by a named test or marked as read-from-code or untested. Nothing here
is a device or network measurement.

## 0. Adapter compatibility with 7c3bca8

`7c3bca8` holds `workers/appcontrol-d1/{README.md,schema.sql,src/adapter.mjs,test/adapter.test.mjs}`.
The branch holds the same tree plus `src/notif.mjs`, `src/router.mjs` and two extra check files.

- `schema.sql`: 0 diff lines.
- `README.md`: 0 diff lines.
- `src/adapter.mjs`: +22 / -8 lines, two fixes only, no contract change:
  1. `poll_jobs` filters by the device's granted capabilities instead of reading the queue head and
     returning `blocked`. A queued job the device may not run can no longer starve the queue.
  2. `complete_job` no longer slices encoded JSON at `MAX_JOB_PAYLOAD`; an oversized result is stored
     as `{"truncated":true,"bytes":N}`, so every reader still gets valid JSON.
- `ACTIONS` is unchanged at the same 13 actions, `OWNER_ACTIONS` unchanged at 6, the path
  (`/functions/v1/zoz-pro-device-agent`) and the header (`x-zoz-device-token`) are unchanged.

Verdict: the prototype is carried forward, not rewritten. Nothing in the device-plane contract moved.

## 1. Matrix

| # | Contract element | Device plane | Notification plane | State | Proof |
|---|---|---|---|---|---|
| 1 | Entry path | `POST /functions/v1/zoz-pro-device-agent` | `POST /device/enroll`, `POST /ingest/appcontrol-notify` | separate, one Worker | `src/router.mjs`; integration.test both planes on one D1 |
| 2 | Auth header | `x-zoz-device-token` | `x-zoz-device-credential` | separate | integration.test: "a device token cannot post a notification event" (401); "a notification credential cannot call a device action" (401) |
| 3 | Credential storage | `zoz_pro_device_credentials`, `zoz_pro_device_registry` | `zoz_pro_notif_devices.credential_hash` (SHA-256 of a 43-char base64url token) | separate tables, no shared secret | `schema.sql:23`, `schema.sql:123`, `src/notif.mjs` `deviceFromCredential` |
| 4 | Enrollment | `pair_exchange` with a pairing challenge | `/device/enroll`: code case-insensitive, single use, expiring, consumed atomically | compatible, independent | notif.test: lowercase code accepted, replayed code 401, expired code 401, bad device id 400 |
| 5 | D1 schema | 9 device/intake tables | +4: `zoz_pro_notif_devices`, `zoz_pro_notif_enroll_codes`, `zoz_pro_notif_events`, `zoz_pro_engine_settings` | one schema file, 13 tables | `grep -n 'CREATE TABLE' schema.sql` |
| 6 | Kill switch | `/health` reports `kill_switch` | `zoz_pro_engine_settings.notif_ingest_enabled = '1'` required, else `503 kill_switch`, checked before any write; absent row = off | off by default | notif.test: "kill switch off by default", "a killed ingest stores nothing"; integration: "health reports the plane and the switch" |
| 7 | Payload limits | job payload capped; oversized result stored as `{truncated,bytes}` | 5 fields only, each length-capped in `clean()` (20/40/120/40), unknown key → 400, wrong version → 400, timestamp outside 7 days → 400 | enforced server-side | notif.test: unknown field 400, bad key 400, stale timestamp 400; integration: "oversized result is stored as parseable JSON" |
| 8 | No content | n/a (control commands) | `CONTENT_FIELDS` (19 names: text, body, title, from, sender, content, message, preview, attachments, media, url, phone, number, chat, jid, contact, ...) → `400 content_field_rejected`; `zoz_pro_notif_events` has no content column | proven on both sides | notif.test: "message text is refused", "sender field is refused", "phone field is refused"; NotifEventTest.jsonCarriesExactlyFiveMetadataFields (fails if any content key appears in the wire body) |
| 9 | Dedupe | `idempotency_key` per job | `key = SHA-256(package|notifId|postTime)[0:32]`, `INSERT OR IGNORE`, second delivery returns `duplicate:true` | proven | notif.test: "same key is a duplicate, not a second row", "exactly one row for two deliveries"; NotifDispatcherTest.aServerDuplicateCountsAsDelivered |
| 10 | Revocation | revoked credential 401, revoked device 401 | `revoked_at` set → 401 | proven | adapter.test: "revoked credential is 401", "revoked device is 401 even with a live credential"; notif.test: "revoked credential is 401" |
| 11 | Offline / retry | none on the device (the app polls) | encrypted outbox (AES-256-GCM, Keystore key), max 500 events / 24 h, one delayed retry per failure, delays 2 s / 8 s / 30 s / 120 s, capped at 30 min, flush when a network appears, one-shot WorkManager job with a CONNECTED constraint | proven at unit level | NotifDispatcherTest (6 tests: queue on failure, single retry request, drain after recovery, no credential sends nothing, duplicate counts as delivered, delay growth); `NotifOutbox.kt:36-38` bounds |
| 12 | Endpoint pinning | n/a | https only, exact host, exact path, no query, no userinfo; one URL literal in the whole module | proven | NotifEventTest.endpointIsTheWorkerAndStrict; PreservationTest.theOnlyEndpointInTheModuleIsTheTestReceiver; ForwardPolicyTest (10) |
| 13 | No polling | n/a | no `PeriodicWorkRequest`, `setPeriodic`, `AlarmManager` or `Timer(` anywhere in the module; the retry worker runs only while the outbox is non-empty | proven | PreservationTest.networkCodeLivesInExactlyOneReviewedFile (scheduled work allowed in exactly one file, and it must not poll) |
| 14 | One sender per notification | n/a | **fails as pushed**: `NotificationViewerService.onNotificationPosted` calls both the event plane and the capture engine, and the engine's callback still builds `ForwardPolicy.payload` (masked `from`, full `text` when text mode is on) and posts it | defect, patch prepared | `NotificationViewerService.kt:22` and `:33`; `NotifRuntime.kt` onCaptured; patch `appcontrol-notif-single-forwarder.patch` |
| 15 | Root CI compatibility | n/a | **fails as pushed**: root `npm test` is `node --test`, which executes every file under a `test/` directory; `workers/appcontrol-d1/test/*.mjs` need `node:sqlite`, absent on the runner's Node 20 | defect, patch prepared | CI run 47969614345 job `verify`: 4 failures, `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`, Node.js v20.20.2; patch `appcontrol-ci-node20-discovery.patch` |

## 2. What row 14 means in practice

With defaults the legacy path is inert: `NotifCopy.DEFAULT_FORWARD_ENABLED = false`, so the capture
callback produces no payload until someone turns forwarding on in the viewer. If it is turned on:

- the phone posts twice per notification (event plane + capture path);
- the capture payload carries a masked sender (and the full text in text mode), which is exactly what
  the owner's metadata-only rule forbids;
- the Worker refuses that payload with `400 content_field_rejected`, so nothing is stored. The server
  rule holds; the wire does not.

The prepared patch removes the second sender and adds a test that fails if the capture path is wired
again. Applied and tested locally: 70 Kotlin tests, 70 passed.

## 3. What row 15 means in practice

The branch's own CI run is red on the `verify` job because the root runner picks up the worker checks on
Node 20. The Android job in the same run is separate. The prepared patch moves the checks out of a
`test/` directory and renames them `*.check.mjs`, so the root runner no longer executes them, and the
README states the Node 22.5 requirement. Applied and tested locally: 43 + 18 + 14 assertions still
green, and `node --test workers/appcontrol-d1/` no longer executes them.

## 4. Untested or unmeasured (stated, not implied)

- `FileNotifOutbox` (the durable encrypted queue) has no unit test; only `MemOutbox` is exercised. The
  bounds and sealing are read from code.
- No phone, no radio, no TLS, no real Worker: the 0.04 ms handler figure and the 0.6 ms localhost
  round trip are in-process and loopback numbers from `notif.check.mjs`, not device latency.
- The Android job's own result (unit tests + lint + assembleDebug in CI) is reported separately.
- `applicationIdSuffix = ".sbstest"` is present on both `debug` and `release` in
  `android/app/build.gradle.kts` on this branch. That is a fact about the branch, and a decision for the
  owner, not something this work settled.
