# ZOZ -> consumer notifications and WhatsApp-derived ingest (local, test env only)

Nothing here is live. No production worker, no Preview, no Meta. The consumer in every test is `SIMULATED_INSTINCT_CONSUMER` (src/operator/sim-consumer.js): a stand-in, not Instinct.

## 1. ZOZ -> consumer outbox (`src/operator/notify.js`)
Enabled only when `ZOZ_OPERATOR_NOTIFY_SECRET` is set (endpoints 404 otherwise). ZOZ events become notifications:
`job_update` (succeeded/failed/dead_letter/unverified/expired/rejected), `approval_needed`, `ops_alert` (budget_alert, budget_stop, circuit_open; at most one per hour per key).
- **Signed, source-verifiable:** `sig = HMAC-SHA256(secret, id.createdAt.body)`; `verifyNotification()` rejects tampering and wrong secrets.
- **Idempotent:** one notification per dedupe key (e.g. `job:J-0001:succeeded`); duplicates are ignored.
- **Retry/backoff (push transport):** `dispatch(transport)` backs off `2000 ms * 2^(attempt-1)` on failure.
- **Pull transport (the interim for a scheduled consumer):**
  - `POST /operator/notifications/pull {consumer, limit}` (Bearer) leases due items; an item is due when pending, or delivered but not acked within `ZOZ_OPERATOR_NOTIFY_ACK_TIMEOUT_MS` (default 30000).
  - `POST /operator/notifications/ack {id, consumer, result:{status,note}}` is the explicit acknowledgement and the result coming back. It is idempotent.
  - No ack means redelivery with the same id (at-least-once; the consumer dedupes by id). After `ZOZ_OPERATOR_NOTIFY_MAX_ATTEMPTS` (default 5) the item is dead-lettered.
  - `POST /operator/notifications/replay {id}` revives a dead letter. `GET /operator/notifications[?state=dead]` lists them.
- **Heartbeat/health:** every pull, ack or `POST .../heartbeat` records the consumer; `GET /operator/notifications/health` reports counts, oldest pending age and `consumer.alive` (seen within 120 s). Worker heartbeat stays in `/operator/status`.
- **Privacy:** payloads carry job id, kind, state, first evidence line (<=200 chars), provider. Never command text or approval codes. State is durable (store.meta.notify) and exported.

### Measured latency (local, `node scripts/operator-notify-e2e.mjs <pollMs> out.json`; logs `docs/operator/e2e-notify-poll*.json`)
| consumer poll | webhook arrival to consumer pull | arrival to ack with result |
|---|---|---|
| 200 ms | 210 ms | 215 ms |
| 1000 ms | 1012 ms | 1025 ms |
| 3000 ms | 3014 ms | 3019 ms |
Processing itself is about 101 ms (worker loop 100 ms). Latency = the poll interval. This is scheduled polling, never an instant push.

## 2. What an Instinct-side consumer would need (spec, not built on their side)
A scheduled check that can call `POST /operator/notifications/pull` and `/ack` with a Bearer read token, on a URL reachable from Instinct. No such URL exists (no Preview/host), and the token must not travel through chat. Instinct side: no inbound webhook for ZOZ; subscribable event sources are only gmail, google-calendar, location (none created).

## 3. Email interim (within the user's grant only)
Internal test emails to/from hazemnaw48@gmail.com are permitted. A ZOZ -> email -> Instinct path would need a Gmail event source (not created, price unverified, separate decision) or a polled Gmail read. Not built or tested here.

## 4. WhatsApp-derived ingest (`POST /operator/ingest`)
For a trusted forwarder that can make HTTPS calls to ZOZ. Enabled only with `ZOZ_OPERATOR_INGEST_SECRET`. Headers `x-zoz-timestamp` (ms, +-5 min) and `x-zoz-signature = sha256 HMAC(secret, "<ts>.<rawBody>")`; body `{source, messageId, from, text, receivedAt?}`. Owner phone only; idempotent per source+messageId; safe commands run, sensitive ones wait for approval; approvals are refused on this path; it never opens the Meta 24 h reply window. Tested locally (`test/operator-ingest.test.js`). No forwarder exists today, so no real WhatsApp message reaches it.
