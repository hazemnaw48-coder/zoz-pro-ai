# MEHWAR notifications without FCM (design, owner instruction 2026-12-03 item 3)

Fact base (REPORTED by the audit agent, read-only, products/mehwar @ 3065aa4): no Firebase/FCM anywhere, no
google-services.json, Capacitor 8 core only (appId com.zoz.mehwar), no android/ platform folder yet. Order events are
already inserted as rows into `mehwar_notifications` by mehwar-android-delivery/index.ts. Per the owner: no new
Firebase project, no new paid service.

Live schema (VERIFIED by the audit agent on the live MEHWAR DB, read-only, 2026-12-03 03:29 EET; 367 rows, latest
00:52 UTC): `id uuid`, `company_id uuid NOT NULL`, `user_id uuid NOT NULL`, `title text NOT NULL`, `body text`,
`read_at timestamptz`, `created_at timestamptz default now()`. There is NO request_id, type or channel column:
the link to a request is inferred from title/body, and read_at is the read flag. RLS: a user reads/updates only
their own rows (user_id = auth.uid + company membership); inserts are server-side. Live titles seen: "Order status
update", "New deliverable added", "Partial result delivered" (bodies ~70-190 chars).

## Design
The phone polls the EXISTING `mehwar_notifications` table over Supabase REST (PostgREST), read-only, RLS enforced
server-side. No new service is created: the table, the API and the inserting function already exist.

- Scheduler: WorkManager `PeriodicWorkRequest` (15 min platform minimum, network-required constraint). Runs with the
  app closed. (REPORTED platform behaviour; device proof pending.)
- Worker query (the finalized adapter, read-only):
  `GET {SUPABASE_URL}/rest/v1/mehwar_notifications?select=id,company_id,title,body,read_at,created_at&created_at=gt.{watermark_iso}&order=created_at.asc&limit=50`
  with the user's own Supabase session JWT (anon key); RLS restricts results to the user's own rows. The service
  key never goes on the phone. MehwarPoller dedups by id (covers created_at ties), posts one local notification
  per new row, persists the watermark. On failure: exponential backoff (capped 6h), no crash.
- Kind inference (no type column): title contains "status" -> status_update, "deliverable" -> deliverable_ready,
  "partial"+"deliver"/"result" -> partial_deliverable, else other (icon/priority only; the full title/body still shown).
- Optional write (OFF by default, owner decision pending): PATCH read_at when the owner opens the notification.
  RLS allows updating own rows; the adapter ships read-only.
- Payload: MEHWAR order data only (order id, status, title/body). No WhatsApp content; the WhatsApp notification
  agent app stays offline-only and is untouched.
- Auth: Supabase anon key + the owner's session, or a read-only PostgREST role; never the service key on the phone.

## Honest limits (NOT TESTED, need the owner/device)
- Latency: up to ~15 min + Doze, not instant. FCM would be instant but was excluded by the owner.
- WorkManager scheduling, real network, and notification display need the MEHWAR android/ platform (not yet created)
  and a device test on the owner's vivo V2342.

## What is proven now (VERIFIED)
`MehwarPollerTest` in CI: dedup by id, watermark advance, no duplicates across a simulated process restart,
exponential backoff with reset, empty poll, bounded dedup set. Reference core: mehwarpoll/MehwarPoller.kt (pure
Kotlin, no Android, transport injected). It is reference code for com.zoz.mehwar and is not wired into this app.
