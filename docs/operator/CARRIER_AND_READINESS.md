# ZOZ operator: requirement matrix and the Instinct carrier contract

Labels: LOCAL = proven by tests/process runs here. SIMULATED = mock sender or synthetic Meta payload. LIVE = none. Nothing in this repo has run against Meta, a real host or Supabase.

Scheduled pump (2026-12-01): it is a Supabase Edge Function (Deno) at `supabase/functions/zoz-operator-pump`, not a Node worker, with a PROPOSED migration that is not applied and a function that is not deployed. The Node host rows below describe the request-path operator and the optional Node worker loop, which the Edge Function decision replaces for scheduling. See `docs/WHATSAPP_OPERATOR.md`.

## Requirement matrix (HEAD at the time of writing)
| need | where | state |
|---|---|---|
| inbound adapter (Meta webhook, signature, verify GET) | operator.js handleWebhook, mount.js | LOCAL, synthetic signed payloads |
| outbound adapter | senders.js: Meta Cloud API sender (NOT TESTED vs Meta), mock labelled MOCK_ADAPTER_NOT_WHATSAPP | mock LOCAL; Meta untested |
| inbox | router.js route inbox (metadata only), /operator/routes | LOCAL |
| outbox | store outbox, /operator/outbox (status, attempts, nextAttemptAt, deliveryStatus, correlationId) | LOCAL |
| queue + worker | queue.js, worker loop, leases, heartbeat | LOCAL; no always-on host |
| durable store | file store, Postgres store (PGlite) | LOCAL; real Supabase untested |
| event ids + dedupe | per route and per message id, persisted | LOCAL |
| acknowledgements | job state messages, notification ack, Meta delivery receipts correlated to outbox by provider message id (monotonic sent<delivered<read) | LOCAL/SIMULATED |
| retries, backoff, dead-letter | jobs: queue.js. Outbound sends: 4 attempts, backoff 0/30 s/2 min/10 min, then dead_letter (audited) | LOCAL |
| request-to-result correlation | correlationId = inbound message id on jobs and every outbox entry | LOCAL |
| audit log | event feed + audit, route_event, outbox_retry, outbox_dead_letter, delivery_receipt | LOCAL |
| sender identity + command permissions | owner session, per-route permission table, approvals bound to job and code, approvals refused on ingest | LOCAL |
| read-only default, approval for sensitive/external | safe kinds run; sensitive kinds wait for a separate owner approval | LOCAL |

## Instinct carrier contract (zoz-carrier/1)
Why: Instinct has no way to POST to a remote host and no event feed. The real link is the owner's existing WhatsApp line with Instinct. So an Instinct agent carries each relayed command to an operator running in its own sandbox and returns the result.

Flow: owner writes to Instinct on WhatsApp -> Instinct main relays the text and the WhatsApp message id to the operator task agent -> the agent runs `scripts/operator-carrier.mjs` -> main sends `replyText` to the owner on the same line.

Input (stdin JSON): `{"relayId": "<WhatsApp message id of the owner's message>", "text": "<owner's exact command>"}`. Only the owner's own message is relayed, verbatim.
Output (one JSON line): `contract, label, ok, relayId, correlationId, jobId, kind, state, evidence[], error, replyText, outboundMockAdapter, durationMs`. Refusal: `state: "refused_not_safe"` with a Arabic `replyText`; nothing queued.
Rules: safe kinds only (status, read, analyze, build_branch, run_tests, preview, report, followup). Sensitive, unknown and approval text are refused, never queued. The same relayId returns the earlier result and does not run twice. Secrets are generated per process and never printed. The label is always `CARRIER_LOCAL_SANDBOX_NOT_ZOZ_HOST_NOT_META`: this is not the ZOZ host and not a Meta send.
Limits: runs only while an Instinct agent is awake; state is in the sandbox temp dir and can be lost on restart; executors act on the sandbox clone. Instinct-originated updates to ZOZ use ingest `source=instinct_notice` (recorded, never executed).

## What is still needed for a real, continuous operator
Always-on host with a disk and an HTTPS URL for /operator/*; a WhatsApp Business API number with the Meta app webhook and secrets set on that host; real Postgres credentials and the pg driver. All are separate owner approvals.
