# What blocks real WhatsApp from reaching ZOZ and ChatGPT (2026-12-01)

Labels: LOCAL-PROVEN = ran here with mock/synthetic input. NOT TESTED = no evidence. Polling and mock sends are never "live notification".

## Proven locally (nothing here touches Meta or a deployed host)
- In-process E2E (`npm run e2e:operator`): arrival to follow-up about 217 ms, loop-bound.
- Process-level E2E (`npm run e2e:operator:process`, `docs/operator/e2e-process-run.json`): separate OS processes over real HTTP. Signed webhook accepted (200), bad signature 401, replay 200 with no second job. The job is stored while the server's worker is idle, the server is SIGKILLed, a new process on the same data dir takes over the stale lock, processes the job, a poller reads the feed and acks, and the follow-up goes to the mock adapter. Outbox entries are recorded with adapter `MOCK_ADAPTER_NOT_WHATSAPP`.
- The reader is a poller. Polling is not push: delay is the poll interval.

## Blockers to REAL WhatsApp -> ZOZ
1. No inbound path. The Instinct side reports the WhatsApp line is Instinct's own business account, with no event source and no webhook that can be pointed at ZOZ (relayed by the Instinct main agent, not re-verified here). The ZOZ webhook accepts Meta-format signed payloads, but nothing sends them. Needs the owner's own WhatsApp Business API number plus webhook registration (Meta/WABA: owner's decision and credentials). Not done, per limits.
2. No outbound path. `createMetaSender` exists but is only used when `META_WHATSAPP_ACCESS_TOKEN` and `META_GRAPH_API_VERSION` are set; untested against Meta. Replies are also limited by the 24 h customer-service window.
3. No deployed host. The scheduled pump does not need one any more: the owner chose the Supabase Edge Function path (`supabase/functions/zoz-operator-pump`, migration proposed and not applied, function not deployed). The rest of this item describes the Node operator, which still has no host. The repo's `src/start.js` is written for Cloud Run request-based scaling (scale-to-zero): CPU is not guaranteed after a response and no loop runs between requests. The worker loop (`ZOZ_OPERATOR_WORKER_INTERVAL_MS`) needs an always-on instance (min instances >= 1 with CPU always allocated, or another long-running host) and a persistent disk for the file store, or a mounted Postgres store (store-pg is not yet wired into mount.js). No Preview URL exists for the operator.

## Blockers to ChatGPT being notified
4. ZOZ can only be polled (`GET /operator/events`, bearer). OpenAI documents event-triggered tasks for Gmail, Slack and GitHub only, on paid plans, and no custom webhook (https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt). So ZOZ cannot push into ChatGPT as documented. A scheduled ChatGPT task polling a reachable URL with a bearer header is the only candidate path; NOT TESTED, and it needs item 3.
5. Whether the owner's ChatGPT plan includes event tasks is unknown.

## Smallest owner steps to move from LOCAL-PROVEN to LIVE (none taken here)
(a) choose a host with always-on CPU and a disk, (b) provide a WhatsApp Business API number/webhook (or choose another channel), (c) decide whether ChatGPT polls the feed or Gmail/Slack events are used instead.
