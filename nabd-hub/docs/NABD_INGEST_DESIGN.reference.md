# nabd-ingest: design only (NOT IMPLEMENTED, NOT DEPLOYED)

Status: proposal for owner review. No function, table, migration or secret is created by this document.
Lane: MEHWAR artifact-contract agent (order 1/5). Date: 2026-12-03.

## 1. Purpose
Receive only user-selected notifications forwarded by the Nabd hub Android app (com.zozpro.nabdhub). Today MEHWAR has no receiving contract (verified against products/mehwar/supabase/functions: mehwar_notifications is outbound to the customer only).

## 2. Endpoint
- Edge Function name: `mehwar-nabd-ingest`. Path: `POST /functions/v1/mehwar-nabd-ingest`. Any other method returns 405. OPTIONS is not served (no browser callers).
- `verify_jwt=false` at the gateway because auth is the HMAC below. The function must reject everything that is not verified before any DB write.
- Body: JSON, max 16 KB, `Content-Type: application/json`, else 413/415.

## 3. Authentication: per-device HMAC
Headers: `X-Nabd-Device` (uuid), `X-Nabd-Timestamp` (unix seconds), `X-Nabd-Nonce` (16-32 bytes, base64url), `X-Nabd-Signature` (hex).
Signature = HMAC-SHA256(device_secret, `POST\n/functions/v1/mehwar-nabd-ingest\n{timestamp}\n{nonce}\n{sha256_hex(raw_body)}`).
- Constant-time compare. Timestamp window +/-120 s, else 401 `stale_timestamp`.
- Nonce stored per device for 10 min (unique key device_id+nonce). Duplicate returns 401 `replay`.
- One secret per device, never shared across devices or with the factory-bridge secret. Provisioned through a vault link at enrollment, never over WhatsApp/chat. Rotation: new secret active, old valid for 24 h grace, then revoked. Revoke = set `revoked_at`, effective immediately.
- Same generic 401 body for unknown device, bad signature, revoked (no oracle). Reason goes only to the audit log.

## 4. Tenant and device verification
- Device row binds device_id to exactly one company_id and one user_id (membership checked at enrollment and on every call: active membership required).
- Body must not carry company_id/user_id. They come only from the device row. A body that includes them is rejected 422.

## 5. Schema (strict, unknown fields rejected)
```
{ "schema": 1,
  "event_id": "uuid (client generated)",
  "posted_at": "ISO-8601",
  "app_package": "string <=150, must be in device allowlist",
  "category": "enum: message|email|calendar|system|other",
  "title": "string <=200 (redacted client-side)",
  "text": "string <=1000 (redacted client-side)",
  "selected_by_user": true }
```
- `selected_by_user` must be true and `app_package` must be in the allowlist the user approved for that device (stored server-side from enrollment/updates). Otherwise 403 `app_not_approved`.
- Server redacts again (cards, OTP-like codes, long digit runs, emails/phones masked) before storing. Client redaction is not trusted.

## 6. Idempotency
Unique (device_id, event_id). Repeat returns 200 `{status:"duplicate"}` with no second row and no side effects. Retries by the app are therefore safe.

## 7. Rate limits (per device, enforced in DB, fail closed)
- 30 events/min, 1000/day, plus 100 failed-auth attempts/hour per source before 429 with Retry-After.
- Global ceiling per company: 5000/day. Exceeding writes one audit row, not one per rejected call (avoid log flooding).

## 8. Storage (proposed tables, not created)
- `mehwar_nabd_devices(id, company_id, user_id, label, secret_ref, approved_packages text[], created_at, last_seen_at, revoked_at)`
- `mehwar_nabd_nonces(device_id, nonce, seen_at)` purged after 10 min.
- `mehwar_nabd_events(id, device_id, company_id, event_id, app_package, category, title, text, received_at, expires_at)`
- `mehwar_nabd_audit(id, at, device_id null, outcome, reason, request_id, ip_hash)` no body content.
- RLS on all four: service-role function only; customers read only their own company's events via a view with membership check. No `service_role` shortcuts in client code, no RLS loosening.
- Retention: events 7 days default (`expires_at`), hourly purge job; audit 90 days; user "wipe" action deletes all events for the device immediately.

## 9. Responses
200 `{status:"accepted"|"duplicate"}`; 401 generic; 403 `app_not_approved`; 405; 413; 415; 422 `invalid_schema`; 429. Never echo input back.

## 10. Test plan (all synthetic, tagged `FIXTURE-NABD-<id>`)
Unit (no network): signature vector, wrong secret, altered body, altered path, timestamp +/-121 s, replayed nonce, schema fuzz (extra field, missing field, oversized, wrong types), body with company_id, unapproved package, redaction cases (PAN, OTP, email, phone), idempotent duplicate, rate-limit boundary (30th ok, 31st 429), revoked device, rotation grace window, non-POST methods.
Integration (after owner approves deploy): synthetic company+user+device only; run all unit cases against the deployed version; verify published version, function logs, and that real tables are unchanged (row counts before/after for companies, requests, notifications).

## 11. Cleanup plan
Delete tagged devices, events, nonces, audit rows by explicit IDs; delete synthetic company (cascade) and auth user; verify counts equal pre-test counts; revoke and delete the test device secret from the vault. Rollback of deploy: redeploy previous version or delete the function; migration rollback file ships with the migration. Nothing is applied before review.

## 12. Open decisions for the owner
1. Approve the name `mehwar-nabd-ingest` and header scheme.
2. Retention (7 days proposed) and whether events may feed MEHWAR requests or stay display-only.
3. Enrollment UX for the per-device secret (vault link).
4. Approval to apply a migration and deploy (separate from this design).
Out of scope here: the mehwar-private EPUB bucket change (separate decision, NOT approved).

## 13. Exact wire contract (for client implementers)
Request: `POST https://izcmkxrleppadeshcgwh.supabase.co/functions/v1/mehwar-nabd-ingest` (TLS only; project host is the MEHWAR project; the path below is what is signed, with no query string allowed, a query string returns 400).
Headers (all required, names case-insensitive):
- `Content-Type: application/json`
- `X-Nabd-Device`: device uuid v4, lowercase, with hyphens.
- `X-Nabd-Timestamp`: unix seconds, decimal ASCII digits, no sign, no fraction. Server accepts |now - ts| <= 120.
- `X-Nabd-Nonce`: 16 random bytes encoded base64url without padding (exactly 22 chars, charset A-Za-z0-9_-). Never reused per device (kept 10 min; clients must never reuse at all).
- `X-Nabd-Signature`: lowercase hex of 32 bytes (64 chars).
Signed string (UTF-8, LF `\n` separators, no trailing newline), exactly 5 lines:
```
POST
/functions/v1/mehwar-nabd-ingest
<timestamp decimal>
<nonce as sent>
<sha256 lowercase hex of the exact raw request body bytes>
```
`signature = lowercase_hex(HMAC_SHA256(key = device_secret_bytes, msg = signed string))`.
Sign the exact bytes sent; the server hashes the raw body before JSON parsing. device_secret is 32 random bytes, delivered base64url once at enrollment through a vault link, used as raw bytes (decode, do not use the text as key).
Test vector: products/mehwar/docs/nabd-ingest-test-vector.json (generator gen_nabd_vector.py). Both sides must pass it before any deployment.

Body schema v1 (types and limits; additionalProperties=false; UTF-8; total body <= 16384 bytes):
| field | type | rule |
|---|---|---|
| schema | integer | must be 1 |
| event_id | string | uuid v4 lowercase, client generated, idempotency key |
| posted_at | string | RFC 3339 UTC, not more than 24 h old or 5 min in future |
| app_package | string | 3-150 chars, `^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$`, must be in device approved list |
| category | string | enum: message, email, calendar, system, other |
| title | string | 0-200 chars, already redacted client-side |
| text | string | 0-1000 chars, already redacted client-side |
| selected_by_user | boolean | must be true |
Any other field (including company_id or user_id) returns 422 `invalid_schema`.

Response: 200 `{"status":"accepted"|"duplicate","event_id":"..."}`; errors: 400 bad path/query, 401 `{"error":"unauthorized"}` (single generic body), 403 `{"error":"app_not_approved"}`, 405, 413, 415, 422 `{"error":"invalid_schema"}`, 429 with `Retry-After`.

## 14. Device registration and tenant binding
1. The signed-in MEHWAR customer (JWT, active membership of company C) calls an authenticated action (proposed `mehwar-operations` action `nabd_enroll_device`, not the ingest function) with a label and the initial approved package list.
2. Server creates `mehwar_nabd_devices` row (company_id = C from the membership, user_id = caller), generates device_id and a 32-byte secret, stores the secret only in the vault/secret store (`secret_ref`), and returns the secret once through a one-time vault link. It is never put in a chat channel.
3. The app stores the secret in Android Keystore-backed storage. Binding is fixed server-side: device_id -> (company_id, user_id). Changing it means revoke and re-enroll.
4. Approved-package list changes (add/remove app, pause, wipe) go through authenticated actions by the same user, not through ingest.
5. Revoke/rotate: authenticated action; rotation keeps the old secret 24 h, then revokes it.
Until the owner approves, the client uses a mock and is labelled unconnected.
