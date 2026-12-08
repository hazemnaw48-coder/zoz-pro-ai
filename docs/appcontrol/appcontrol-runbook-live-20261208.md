# App Control notification plane: live-run runbook (every step stopped)

Nothing in this file has been executed. Each step names what it changes, what can go wrong, the exact
words the owner has to say before it runs, and the check that proves it worked before the next step.

Preconditions already true: kill switch is off (`zoz_pro_engine_settings` has no
`notif_ingest_enabled` row), nothing is deployed, no secret was created, no APK was built or installed,
no phone setting was touched.

Owner decision still open, and it gates steps 6-9: use the original signing key, or approve a
side-by-side application. This runbook does not choose.

---

## Step 1. Deploy the Worker to a test subdomain

- Changes: creates a Worker (`zoz-appcontrol-notify-test.<account>.workers.dev`) with `src/router.mjs`,
  `src/adapter.mjs`, `src/notif.mjs`.
- Risk: a public endpoint exists. It answers 401 without a credential and 503 while the kill switch is
  off, but it is reachable.
- Needs: the Cloudflare API token already in the vault (Workers edit, `zoz-wa-edge` only), a deploy
  action, which is not authorized.
- Approval text (owner, verbatim): «أوافق على نشر Worker باسم zoz-appcontrol-notify-test على حساب Cloudflare، بدون ربط أسرار إنتاج، وبدون تشغيل الاستقبال.»
- Acceptance: `GET /health` returns 200 with `kill_switch: true`; `POST /ingest/appcontrol-notify`
  without a credential returns 401; `GET /admin/stats` returns 501.

## Step 2. Apply the schema to the test D1

- Changes: creates the 13 tables of `schema.sql` in a new D1 database (no production database, no
  Supabase, no migration of any existing row).
- Risk: low, separate database. Do not point it at anything that already holds data.
- Approval text: «أوافق على إنشاء قاعدة D1 تجريبية وتطبيق schema.sql عليها (13 جدولًا) بدون أي بيانات إنتاج.»
- Acceptance: 13 tables exist; `SELECT count(*) FROM zoz_pro_notif_events` = 0;
  `SELECT * FROM zoz_pro_engine_settings WHERE key='notif_ingest_enabled'` returns no row.

## Step 3. Issue one enrollment code

- Changes: one row in `zoz_pro_notif_enroll_codes`, hashed, expires in minutes.
- Risk: a live code that mints a device credential. Single use, expiring, and the credential only
  opens ingest, nothing else.
- Approval text: «أوافق على إصدار كود تسجيل واحد لجهاز واحد، صالح لدقائق، بدون أي كود آخر.»
- Acceptance: the row exists with `used_at IS NULL` and a future `expires_at`.

## Step 4. Build and install the app

- Blocked on the owner's signing decision. Two paths, and only these two:
  1. the original signing key: the build replaces the installed 0.9.10 without an uninstall;
  2. a side-by-side application: this branch already sets `applicationIdSuffix = ".sbstest"`, so the
     build installs next to 0.9.10 and touches nothing in the existing app's data.
- What this work did not do: build an APK, change a package id, request install, or touch the installed
  app or its data.
- Approval text (path 1): «أوافق على بناء APK موقّع بالمفتاح الأصلي وتثبيته على هاتفي بدل 0.9.10.»
- Approval text (path 2): «أوافق على بناء APK جانبي بـ applicationId منفصل وتثبيته بجانب 0.9.10 دون حذفه.»
- Acceptance: the app is listed with the expected version; the existing app (if path 2) is untouched and
  still opens.

## Step 5. Grant Notification Access

- Changes: a system setting on the phone, granted by the owner's own tap in Android settings.
- Risk: the listener sees every app's notifications. The code keeps only package, id and post time, and
  only WhatsApp Business passes the policy, but the grant itself is broad.
- Approval text: «أوافق على منح صلاحية الوصول إلى الإشعارات للتطبيق، وأعرف أنها صلاحية عامة لكل التطبيقات.»
- Acceptance: the listener is listed as enabled; the viewer opens and shows the toggle off.

## Step 6. Enroll the device

- Changes: the app exchanges the code for a credential and seals it with the Keystore key; one row in
  `zoz_pro_notif_devices`.
- Risk: one device credential exists. It can only post notification events.
- Approval text: «أوافق على تسجيل الجهاز بالكود الصادر، وأعرف أن الكود يُستهلك مرة واحدة.»
- Acceptance: `zoz_pro_notif_devices` has one row with `revoked_at IS NULL`; the app shows a short
  success code, not the credential.

## Step 7. Turn the kill switch on

- Changes: one row `notif_ingest_enabled = '1'`. This is the step that makes ingest accept events.
- Risk: events start being stored. Metadata only: package, event, posted time, dedupe key.
- Approval text: «أوافق على تشغيل مفتاح الاستقبال notif_ingest_enabled=1 على قاعدة الاختبار.»
- Acceptance: `GET /health` reports `kill_switch: false`.

## Step 8. One real message, one event

- Changes: the owner sends one WhatsApp Business message to the phone, or receives one. Nothing is sent
  by this system, and nothing is read.
- Risk: none to the account. This is the first real proof the path works.
- Approval text: «أوافق على إرسال/استقبال رسالة واتساب بزنس واحدة كاختبار، وأنتظر ظهور حدث واحد فقط في قاعدة الاختبار.»
- Acceptance: exactly one row in `zoz_pro_notif_events` with `package = 'com.whatsapp.w4b'`; no content
  column exists to hold a message; no second POST for the same notification (this needs the
  single-forwarder patch landed, otherwise the phone posts twice).

## Step 9. Revoke, then stop

- Changes: `revoked_at` on the device row.
- Acceptance: the next ingest returns 401; the kill switch is set back to off.

---

## Order that matters

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8, then 9. Steps 4 and 5 are on the phone and only the owner can do them.
Steps 1-3 and 7 are Cloudflare/console actions. Nothing else is authorized by any single approval: each
step above needs its own words.

## What is not in this runbook on purpose

- No production Supabase, no Meta/WhatsApp Business API, no coexistence, no pairing code, no Peach, no
  WhatsApp Web, no reading of message text, no proxy around auth or RLS.
- No second device, no bulk enrollment, no scheduled polling.
