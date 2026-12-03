# MEHWAR notifications without FCM (design, owner instruction 2026-12-03 item 3)

Fact base (REPORTED by the audit agent, read-only, products/mehwar @ 3065aa4): no Firebase/FCM anywhere, no
google-services.json, Capacitor 8 core only (appId com.zoz.mehwar), no android/ platform folder yet. Order events are
already inserted as rows into `mehwar_notifications` by mehwar-android-delivery/index.ts. Per the owner: no new
Firebase project, no new paid service.

## Design
The phone polls the EXISTING `mehwar_notifications` table over Supabase REST (PostgREST), read-only, RLS enforced
server-side. No new service is created: the table, the API and the inserting function already exist.

- Scheduler: WorkManager `PeriodicWorkRequest` (15 min platform minimum, network-required constraint). Runs with the
  app closed. (REPORTED platform behaviour; device proof pending.)
- Worker: GET rows with created_at > watermark (order by created_at, limit 50) -> MehwarPoller dedups by id, posts one
  local notification per new row, persists the watermark. On failure: exponential backoff (capped 6h), no crash.
- Payload: MEHWAR order data only (order id, status, title/body). No WhatsApp content; the WhatsApp notification
  agent app stays offline-only and is untouched.
- Auth: Supabase anon key + the owner's session, or a read-only PostgREST role; never the service key on the phone.

## Honest limits (NOT TESTED, need the owner/device)
- Latency: up to ~15 min + Doze, not instant. FCM would be instant but was excluded by the owner.
- WorkManager scheduling, real network, and notification display need the MEHWAR android/ platform (not yet created)
  and a device test on the owner's vivo V2342.
- Column names of mehwar_notifications must be confirmed against the live schema before the real adapter ships.

## What is proven now (VERIFIED)
`MehwarPollerTest` in CI: dedup by id, watermark advance, no duplicates across a simulated process restart,
exponential backoff with reset, empty poll, bounded dedup set. Reference core: mehwarpoll/MehwarPoller.kt (pure
Kotlin, no Android, transport injected). It is reference code for com.zoz.mehwar and is not wired into this app.
