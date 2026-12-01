# ZOZ -> Instinct events path (outbox, consumer, stages)

Status 2026-12-01: **local only.** The producer side is built and was already tested; the Instinct-side consumer now
exists as real code (`src/operator/instinct-consumer.js`) instead of a stand-in, and the whole path runs end to end
against a loopback HTTP server. Nothing is deployed, no host exists, no cron job points at it, and no live Instinct
inbound path has been proven. Delivery is a scheduled pull. It is never a push.

## The path

1. **Event** in ZOZ (job terminal state, approval needed, or an ops event such as `budget_stop`).
2. **Outbox** (`src/operator/notify.js`): one signed, deduped notification per event. `sig = sha256=HMAC-SHA256(secret, "<id>.<createdAt>.<body>")`. Payloads carry ids, state, provider and at most 200 characters of evidence, never command text or approval codes.
3. **Transport**: either the consumer leases items from the outbox (`POST /operator/notifications/pull`, Bearer) or, in stage 0, reads signed envelope files from a shared folder.
4. **Consumer** (`src/operator/instinct-consumer.js`): verifies the signature, dedupes by notification id, runs the handler, retries a failing handler with its own backoff, dead-letters locally after `maxAttempts`, acks every finished item **with a result**, and heartbeats on every poll.
5. **Ack and result** land back on the notification (`state = acked`, `result = {status, note}`), visible to ZOZ at `GET /operator/notifications` and `GET /operator/notifications/health`.
6. **Dead letter and replay**: the producer dead-letters an item nobody acks after `maxAttempts` deliveries; `POST /operator/notifications/replay` revives it. The consumer keeps its own dead-letter list for items whose handler failed.
7. **Heartbeat**: every poll and ack stamps the consumer, and `GET /operator/notifications/health` reports `consumer.alive` (seen within 120 s). The consumer's own `health()` reports the same view from its side.

## Stages, and what each one needs

| stage | transport | what it needs | state |
| --- | --- | --- | --- |
| 0 | file spool (`fileSpoolTransport`): producer writes `queue/<id>.json`, consumer writes `acks/<id>.json` | both sides on one machine or one shared folder | built and tested locally |
| 1 | HTTP pull (`httpTransport`): `POST /operator/notifications/pull` and `/ack` | a ZOZ endpoint reachable from wherever the consumer runs, plus a read token that must not travel through chat | built and tested on loopback only |
| 2 | push webhook into Instinct | an inbound webhook on the Instinct side | does not exist |

Instinct has no inbound webhook and no tool that can POST to ZOZ, so stage 2 is unavailable and stage 1 needs an owner
decision (a host plus a token). Stage 0 works today only where a folder is shared, which for the current setup means a
scheduled agent reading a spool, not an automatic delivery from the Supabase project.

## Measured latency (local, `node scripts/operator-instinct-e2e.mjs`)

The consumer polls on its own cadence and the event arrives at a phase inside it, so the number below is the real lag a
scheduled consumer sees. Worst case is one full poll interval.

| consumer poll | event -> notification | event -> ack with result |
| --- | --- | --- |
| 200 ms | 1 ms | 124 ms |
| 1000 ms | 0 ms | 508 ms |
| 3000 ms | 1 ms | 1513 ms |

These are local loopback numbers. They say nothing about a hosted deployment, and the path is still a poll: at a 60 s
cadence a 3 am ops alert reaches the consumer up to a minute later.

## What the end-to-end run proves

`scripts/operator-instinct-e2e.mjs` (19 checks, exit 0) drives a synthetic ZOZ ops event through the real store event
path, the real outbox, a real loopback HTTP server and the real consumer: notification created, pulled, signature
verified, handled once, acked with the result, result visible on the notification, consumer alive in the producer's
health, and a redelivery acked as a duplicate without a second handler call. A forged envelope is rejected and never
acked, so it stays with the producer to dead-letter.

## What is not proven

- No live Instinct side. The consumer is the real implementation, but it ran locally against a local producer.
- No hosted endpoint, no token issued, no cron, no deployment, no production row written.
- Not real time. Every number above is a poll interval, and a quiet poll is not evidence that nothing happened.
