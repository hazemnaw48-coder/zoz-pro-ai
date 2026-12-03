# What can reach ChatGPT, and what cannot (part A, 2026-12-01)

## Proven locally in this repo (synthetic, MOCK adapter, no Meta, no Preview)
- Signed inbound webhook (HMAC-SHA256 on the raw body, Meta format) -> owner-identity check -> idempotent durable job (replay creates no second job) -> separate non-production worker loop -> real executor -> event feed -> read ack -> automatic follow-up. Tests: `test/operator-server.test.js`, `test/operator-e2e-latency.test.js`, `test/operator-durable.test.js`.
- Measured, 5 runs of `npm run e2e:operator` (status executor, worker loop 100 ms, consumer poll 200 ms): arrival to follow-up 216, 218, 223, 220, 219 ms (processed ~101 ms, read ~109 ms after processed). With the real `run_tests` executor on test/operator.test.js: processed +320 ms, follow-up +418 ms. These are floors set by the loop intervals on one machine, not production numbers. Saved in `docs/operator/e2e-latency-*.json`.
- The "reader" in that proof is `src/operator/consumer.js`, a local rule-based poller. It is NOT ChatGPT.

## What ZOZ exposes for a reader (pull only)
`GET /operator/events?after=N` with the owner bearer token. ZOZ cannot push into a ChatGPT conversation. Anything that reads the feed must call it on its own schedule or on an event it supports.

## What ChatGPT documents (source: https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt, fetched 2026-12-01)
- Tasks can be one-time, recurring or monitoring, and notify by push or email.
- Event-triggered (webhook-based) tasks respond to **supported Gmail, Slack or GitHub activity only**. They are for eligible users on Plus, Pro, Business, Enterprise and Edu; **Free and Go accounts cannot create them**. Gmail tasks can fire on a new message or filter by sender or subject.
- Active task limits: 3 Free/Go, 5 Plus, 10 Business/Edu, 15 Pro/Enterprise. Free users: one-time or at most daily recurring, with flexible windows; hourly schedules and exact times need a paid plan.
- A completed scheduled task can use the plan's usage allowance even when it posts nothing.
- The page documents no generic custom-webhook URL that an outside service (ZOZ, Make) can call to wake a chat or task. So a ZOZ webhook cannot be assumed to reach ChatGPT in the background. This is "not documented", not "proven impossible".
- Plugins page (https://help.openai.com/en/articles/20001256-plugins-in-chatgpt): "not all plugins will support events".

## Consequences (facts vs. untested)
- WhatsApp text sent to ChatGPT, and ChatGPT receiving a background push, are separate things. Nothing in this repo proves either.
- A path that is documented: ChatGPT task on the owner's Gmail (new message / sender / subject) on a paid plan; Slack or GitHub events likewise. Whether the owner's plan has this was not checked here (needs owner's account), and no Gmail subscription or task was created.
- Pull path that needs no push: a scheduled ChatGPT task (paid plan for hourly) that calls `GET /operator/events`. Not tested: it requires a deployed Preview URL and a tool able to send the bearer header; this repo has neither.
- Peach/WhatsApp inbound to ZOZ: **NOT AVAILABLE per the Instinct side** (reported by the Instinct main agent from its own checks, 2026-12-01; not re-verified in this repo). The WhatsApp line is Instinct's own business account and is not exposed for routing. The ZOZ code accepts Meta-format signed webhooks, but nothing can point this line at it. A separate WhatsApp Business API number and webhook (owner's Meta/WABA decision) would be required.

## Instinct-side facts (source: Instinct main agent, verified this session, relayed 10:13; not independently re-checked here)
- Event sources available to this account: only gmail, google-calendar and location. WhatsApp has no event source.
- Measured inbound WhatsApp latency to Instinct: 3 s and 15 s (two samples).
- No Gmail event source was created. Instinct's pricing for it is unverified, so no subscription exists.
- Whether the owner's ChatGPT plan includes event-triggered tasks is unknown.
