# App Control on Worker + D1: closure report, round of 2026-12-08 04:1x

Repo `hazemnaw48-coder/zoz-pro-ai`. Branch `review/appcontrol-event-driven-20261208`.
Base `d90e3f2`. Pushed non-force as a new branch; remote head equals local head.

| Commit | Content |
|---|---|
| `4317c57` | device-plane adapter on D1 (13 actions, 9 tables) + `schema.sql` + 43 checks |
| `0ed9156` | notification plane: `src/notif.mjs`, `src/router.mjs`, 18 + 14 checks, two adapter fixes |
| `b17cfc5` | Android event plane: `NotifEvent`, encrypted outbox, dispatcher, one-shot retry, listener wiring, 2 test classes (this SHA replaces `dd9b525`; see "Why the SHA moved") |

## 1. What is proven

Node checks, run locally with Node 22.23.5 against real SQLite through a D1-shaped shim:

    node test/adapter.test.mjs       -> 43 passed, 0 failed
    node test/notif.test.mjs         -> 18 passed, 0 failed
    node test/integration.test.mjs   -> 14 passed, 0 failed

(these are the paths as pushed; patch 2 renames them to `checks/*.check.mjs`)

Handler time over 500 ingests: p50 0.043 ms, p95 0.078 ms. Localhost HTTP round trip over 100 requests:
p50 0.60 ms, p95 1.88 ms. These are in-process and loopback numbers. No TLS, no radio, no phone.

Kotlin unit tests, run locally with JDK 17 + Gradle 8.9 + Android SDK 35:

    gradle :app:testDebugUnitTest --no-daemon
    -> 69 tests, 69 passed, 0 failed, 0 skipped (10 suites)

CI, run 47969614345 on `b17cfc5` (https://github.com/hazemnaw48-coder/zoz-pro-ai/actions/runs/47969614345):

- job `Build and test Android Flow Bridge`: **success**. It ran
  `gradle :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` and printed `BUILD SUCCESSFUL in 1m 23s`.
  Gradle fails that task on any failing test, so the 69 Kotlin tests are green in CI too.
- job `verify`: **failure**. Root `npm test` (`node --test`) discovers `workers/appcontrol-d1/test/*.mjs`
  and runs them on the runner's Node 20.20.2, which has no `node:sqlite`:
  `ERR_UNKNOWN_BUILTIN_MODULE: No such module node:sqlite`. Four subtests fail, all of them these files.
  This is a defect in what was pushed, not a pre-existing failure: the same workflow was green on the
  base commit `d90e3f2` (run 47964900977).

Disclosure: that workflow uploads a debug APK artifact on every push (name `zoz-bridge-0.9.5-apk`,
9.8 MB, expires 2026-12-22). It was produced by the repository's own CI as a side effect of the
authorized push. Nothing was installed, distributed, or signed with a release key.

## 2. Two defects found after the push, both patched and tested, neither landed

1. `appcontrol-notif-single-forwarder.patch` (sha256 f4753294a7ed79046f48f3ed4721dbb1176d2917e1e39767b88d119ffd1394ce).
   The listener feeds both the event plane and the old capture path, and the capture path can post a
   masked sender (and full text in text mode). The Worker refuses it, so nothing is stored, but the phone
   would post twice per notification and put a sender on the wire. The patch removes the second sender
   and adds a test that fails if it comes back. Applied locally: 70 tests, 70 passed.
2. `appcontrol-ci-node20-discovery.patch` (sha256 bf0ec5914fb5e8487063a40ab8ba1e2be578ad055699147376c5bd5ce18ed56c).
   Moves the worker checks out of `test/` and renames them `*.check.mjs`, so the root runner no longer
   executes them, and states the Node 22.5 requirement in the README. Applied locally: 43 + 18 + 14 still
   green, and `node --test workers/appcontrol-d1/` no longer runs them.

Neither patch is pushed: the authorization covered exactly three commits, non-force, nothing else.

## Why the SHA moved from `dd9b525` to `b17cfc5`

The first real run of `:app:testDebugUnitTest` on this branch failed one test that the earlier round never
ran: `PreservationTest.networkCodeLivesInExactlyOneReviewedFile`. That guard allowed exactly one file with
network code and counted `WorkManager` as network code, so the new one-shot retry worker tripped it. The
fix keeps the guard and makes it sharper: transport code still lives in exactly one reviewed file, and
scheduled work is counted separately, allowed in exactly one file, and that file may not poll
(`PeriodicWorkRequest`, `setPeriodic`, `AlarmManager`, `Timer(` all fail the test). Same three commits,
same branch, no force push; the branch had not been pushed before this round.

## 3. Adapter compatibility with `7c3bca8`

Same tree, same 13 actions, same path, same header. `schema.sql` and `README.md` identical. `src/adapter.mjs`
carries two fixes (+22 / -8): `poll_jobs` no longer lets an ungranted job starve the queue, and
`complete_job` no longer stores a sliced JSON fragment. No contract change.

## 4. What blocks the first real notification

Everything below is stopped and unexecuted. Each needs its own words from the owner; the full runbook with
the acceptance test for each step is in `appcontrol-runbook-live-20261208.md`.

1. deploy the Worker to a test subdomain (Cloudflare token already in the vault, deploy not authorized);
2. create the test D1 and apply `schema.sql` (13 tables, no production data);
3. issue one enrollment code;
4. build and install the app, which needs the signing decision: original key, or a side-by-side
   application. This branch already sets `applicationIdSuffix = ".sbstest"` on both variants; that is a
   fact about the branch and the owner's call, not a decision taken here;
5. grant Notification Access on the phone (owner's tap);
6. enroll the device;
7. turn the kill switch on (`notif_ingest_enabled = '1'`), still off today;
8. one real WhatsApp Business message, expecting exactly one event row and no content column;
9. revoke and switch off.

No live run has happened. No event has ever arrived from a phone. The kill switch is off.

## 5. Known gaps, stated plainly

- `FileNotifOutbox` has no unit test; only the in-memory outbox is exercised.
- No device or network measurement exists; the latency numbers above are local.
- The worker checks are not part of CI (Node 20 there, Node 22.5 needed); the second patch fixes the
  discovery collision but adding a Node 22 CI job is a separate change.
- The installed 0.9.10 app cannot be routed through this Worker: its endpoints are compile-time constants
  with host allowlists and no configuration surface. A new build is required, which is the signing
  decision above.
