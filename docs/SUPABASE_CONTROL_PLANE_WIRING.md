# Wiring the ZOZ Pro panel to the ZOZ control plane (reviewed design, read-only)

Status: DESIGN + DRY-RUN ONLY. No env change, no STATE_BACKEND change, no worker, no queue
execution, no write path. Nothing in this document has been applied to the Vercel project.

## 1. What the panel needs, and where ZOZ already has it

| Panel section | ZOZ source | Read |
| --- | --- | --- |
| Engine/agents status | `zoz_pro_agent_runs` | counts by status, last 7 days, newest run time, newest error_summary |
| Tool activity | `zoz_pro_tool_gateway_audit` | counts by status, last call time, last request_id |
| Queues and tasks | `zoz_pro_company_tasks`, `zoz_pro_agent_work_items` | counts by status, oldest awaiting_owner |
| Approvals | `zoz_pro_agent_work_items` (awaiting_owner_approval), `zoz_pro_device_jobs` (approval_state) | counts, no bodies |
| Automations | `zoz_pro_automation_runs` | status per automation, last run, last error |
| Integrations | `zoz_pro_tool_connections` | connection_status, last_checked_at, method |
| Channels | `zoz_pro_*_analytics_snapshots`, `zoz_pro_managed_channel_snapshots` | max(captured_at), row counts |

All of it is aggregate/status data. No customer content, no message bodies, no file bytes.

## 2. Credential options, least privilege first

1. RECOMMENDED: a dedicated Postgres role `zoz_panel_read` with `SELECT` only on the tables above,
   reached through a server-only connection string held in Vercel env. No other grants, no writes.
2. Acceptable: an edge function in the ZOZ project that exposes exactly those aggregates and is called
   with an anon key plus a scoped panel key. Keeps the DB credential inside Supabase.
3. REJECTED for this work: `service_role`. The panel would then be able to write anywhere, which is
   exactly the risk the owner excluded. `src/supabase-state-store.js` currently expects a server-only
   secret key, so option 1 or 2 needs a small adapter; it must not reuse the service key.

## 3. Dry run, read-only, measured today (2026-12-01, Cairo)

Read with a read-only token, aggregates only, against project `oxyzxbkwhafzaztraowc`:

- agent runs, 7 days: 801 succeeded, 17 failed, 1 running since 2026-11-26 09:21
- last 24 h: 106 runs, 0 with an error summary
- tool gateway, 7 days: 1328 succeeded, last call 2026-12-01 05:10
- company tasks: 152 completed, 28 awaiting_owner, 12 failed, 3 blocked, 1 review
- managed app commands: 730 succeeded, last 2026-11-25 09:00
- device jobs: 52 succeeded, 34 cancelled, 15 failed, no pending approvals
- snapshots: YouTube frozen at 2026-11-28 03:17, TikTok current at 2026-12-01 05:13

`scripts/zoz-control-plane-dry-run.mjs` reproduces these numbers from env-provided credentials and
prints nothing else. It refuses to run without `ZOZ_CP_READ_ONLY=1`.

## 4. What would change in Preview only (needs separate approval)

- `ZOZ_CP_READ_ONLY=1`
- `ZOZ_CP_DB_URL` (role `zoz_panel_read`, SELECT only)
- one new panel route `GET /api/zoz/status` returning the table above
- `STATE_BACKEND` stays `blob`; the panel keeps its own state for commands and approvals

## 5. Rollback
Delete the three env vars and the route. The panel falls back to its current behaviour with no data loss,
because the ZOZ read path never writes.

## 6. Not in scope here
No executor, no worker, no sweep, no queue claim, no approvals written back into ZOZ, no customer data.
