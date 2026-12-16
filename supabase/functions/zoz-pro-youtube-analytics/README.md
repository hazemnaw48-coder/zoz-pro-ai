# zoz-pro-youtube-analytics — credential paths and action scopes

Read-only audit note, 2026-12-16. No production setting was changed.

## Three credential paths

| Path | Header | Verified by | Scope |
|---|---|---|---|
| Owner session | `authorization: Bearer <access_token>` | `/auth/v1/user`, email must equal the owner and `email_confirmed_at` must be set | every action |
| Internal scheduler credential | `x-zoz-autopilot-token` | `zoz_check_autopilot_secret(p_token)` | `INTERNAL_ALLOWED_ACTIONS` only; anything else returns 403 |
| Intake token | `x-zoz-intake-token` (32+ chars) | SHA-256 matched against `zoz_pro_video_intake_sources` (`is_active`, `expires_at`), `last_used_at` updated on success | `intake_create`, `intake_signed_part`, `intake_part_done`, `intake_finalize`, `intake_status` only |

The intake path was undocumented before this branch. It is a per-source token tied to a row in `zoz_pro_video_intake_sources`, so revoking it means `is_active = false` on that row (or letting `expires_at` pass); nothing is cached between requests.

The deployed code already narrows this path inside the dispatcher: `if (u.is_intake_source && !["intake_create","intake_signed_part","intake_part_done","intake_finalize","intake_status"].includes(action)) return fail("Approved-center tokens can only create and upload…", 403)` (source line 1512). So the effective intake scope is five actions, not the twelve that `intakeActions` lists. This branch adds a second layer above it: a request that presents an intake token for an action outside the intake set now returns 403 at the gate instead of falling through to owner authentication and returning 401.

The action itself is read from the query string only (`url.searchParams.get("action")`), never from the body, so the two gates above cover every handler in the dispatcher.

## Internal allowlist: who actually uses each action

Callers in the evidence: `cron.job` in the production database, the deployed bundles of `zoz-company-agent` (v109) and `zoz-pro-agent` (v71), the panel pages in this repository, and `zoz-tool-gateway` (v18).

| Action | Kept? | Caller with the internal secret | Evidence |
|---|---|---|---|
| `autopilot_run` | yes | cron job 6 `zoz-daily-youtube-analytics`, `17 3 * * *` | job command targets `?action=autopilot_run` with the secret header |
| `live_monitor_run` | yes | cron job 7 `zoz-live-channel-monitor`, `23,53 * * * *` | job command targets `?action=live_monitor_run` with the secret header |
| `studio_generate` | yes | `zoz-company-agent` line 2004, `zoz-pro-agent` `callAnalyticsTool` | company-agent posts `?action=studio_generate`; pro-agent sends `x-zoz-autopilot-token` on every `callAnalyticsTool` request |
| `managed_channel_sync` | yes | `zoz-pro-agent` lines 1283, 2487 | same tool call path |
| `managed_channel_calendar_generate` | yes | `zoz-pro-agent` line 1288 | same tool call path |
| `autopilot_handoff` | no | none found | the string appears only inside this function |
| `internal_validate` | no | none found | the string appears only inside this function; no cron job or agent targets it |
| `analytics` | no | none with the secret | the panel calls `?action=analytics` with the owner session (repository `youtube-analytics.html` line 145) |
| `videos` | no | none found | — |
| `video_analytics` | no | none found | — |
| `save_snapshot` | no | none found | — |

Removing the six unbacked actions does not remove them from the function; they still work with an owner session. It only stops the internal secret from reaching them.

**Risk to accept:** if something outside the evidence (a database trigger using `pg_net`, an external scheduler, a caller outside this repository) sends one of the six with the secret, it will now get 403 instead of running. The check for that is the 403 body: `Internal scheduler credential is limited to the automation actions.`

## What this branch changes

1. The internal gate no longer depends on the action being present: a request carrying a valid internal secret with no action now returns 403 instead of falling through to the dispatcher.
2. The internal allowlist drops from 11 actions to the 5 with an evidenced scheduled caller.
3. The intake token path is documented, and a request that presents an intake token for a non-intake action returns 403 instead of 401.

## Tests

`test/auth-matrix.mjs` — twelve cases, 12 of 12 pass on this branch. Every refused request is counted, not just read: the harness records each backend call and refuses and counts any host it does not mock.

| Case | Result | Backend calls | Secret checks |
|---|---|---|---|
| no auth / `analytics` | 401 | — | — |
| non-owner session / `analytics` | 401 | — | — |
| internal secret / no action | 403 | 0 | 1 |
| internal secret / `analytics` | 403 | 0 | 1 |
| internal secret / `videos` | 403 | 0 | 1 |
| internal secret / `internal_validate` | 403 | 0 | 1 |
| internal secret / `save_snapshot` | 403 | 0 | 1 |
| internal secret / `autopilot_run` (allowed) | not 403 (reaches the dispatcher) | — | — |
| intake token / `analytics` (out of scope) | 403 | 0 | 0 |
| intake token / `intake_create` (allowed) | not 403 (400 on the missing channel id) | — | — |
| intake token / `intake_source_list` (inner guard) | 403 from the dispatcher's own check | — | — |
| owner session / `analytics` | not 403 (400 on missing dates) | — | — |

Run it with `LABEL=branch FN_PATH=<index.ts with the jsr import line removed> node --experimental-strip-types test/auth-matrix.mjs`.

Owner-session behaviour is unchanged.
