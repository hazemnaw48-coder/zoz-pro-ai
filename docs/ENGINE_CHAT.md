# Engine chat UI (`engine-chat.html`)

Owner-approved build (2026-12-19): a chat box inside the ZOZ Pro panel that takes an Arabic
request, creates a company task, runs it on the deployed engine, and returns the deliverable with
its artifact name, fingerprint and a download.

Files:

| File | Role |
| --- | --- |
| `engine-chat.html` | The page: RTL Arabic chat, department suggestion, live status, result + artifact card. |
| `engine-chat-core.js` | Pure logic: department routing, canonical JSON + SHA-256, engine response/error mapping, artifact extraction. No DOM, no network. |
| `tests/engine-chat.test.js` | `node --test` suite for the core module (synthetic fixtures only). |

Linked from `zoz-home/index.html` (ops area) and `company-office.html` (header).

## Contract the page uses

Read from the **deployed** `zoz-company-agent` source (project `oxyzxbkwhafzaztraowc`,
version 111), not from this repo's older copy:

* `POST /functions/v1/zoz-company-agent` with `{ action, ...body }`, headers `apikey` (publishable
  key) and `authorization: Bearer <owner session>`.
* `enqueue_task` — `{ title, description, department_key, task_type, input_payload }` →
  `200 { ok: true, task }`. Refused with `safe_no_op` while the operator kill scope `all` is engaged.
* `run_task` — `{ task_id }` → `200 { ok, ran, task_id, status, department_action, ... }`,
  `409 { reason: not_found | not_queued | not_before | no_department | already_claimed | not_runnable }`,
  `200 { skipped: true, reason: "operator_kill_all_engaged" }`, `503` for a retryable
  book-incomplete run.
* Task status and result are read straight from PostgREST (`zoz_pro_company_tasks`, RLS policy
  `owner manages company tasks`), so polling costs one row read and never calls the heavy
  `status` action.
* The artifact body is read from `zoz_pro_agent_memory` (specialty outputs) or
  `zoz_pro_content_scripts` (content drafts), both owner-scoped by RLS.

## Fingerprint

Specialty artifacts store `content.specialty.sha256`, computed by the engine over a canonical
JSON of `{task_id, agent_key, operation, output_type, generated_at, summary, output, datasets}`.
`engine-chat-core.js` re-implements the same canonicalisation and re-hashes the stored content, so
the page can show "البصمة مطابقة للمحتوى" only when the recomputed digest equals the recorded one.
Verified against three real production artifacts (`dept_specialty_operations_qa`,
`dept_specialty_finance_controller`, `dept_specialty_research_lead`): all three matched.

## States the page handles

| State | Where it comes from |
| --- | --- |
| لا جلسة / جلسة منتهية / حساب غير مسجّل | 401 and 403 from the function |
| قفل التشغيل | `skipped: true, reason: operator_kill_all_engaged` |
| مهمة في الطابور / قيد التنفيذ | task row `status` |
| المهمة مش في الطابور / اتclaimت | 409 `not_queued`, `already_claimed` (the page keeps polling the same task) |
| تأجيل / مفيش وكيل نشط | 409 `not_before`, `not_runnable` |
| فشل مزوّد | task `status=failed` or `503` |
| مخرج ناقص | finished task with no verified artifact in `execution_trace.department_action` |
| حد حصة/ميزانية | 429 or a quota/budget message |

## Security posture

* No secret in the page: only the publishable client key already used by `company-office.html`.
* No `service_role`, no admin key, no RLS change, no new secret.
* Owner authority is enforced server-side by the function (`/auth/v1/user` + owner row in
  `zoz_pro_tool_connections`); the page does not decide who is the owner.
* All rendered engine text is escaped; artifact download is a client-side blob of the row the
  owner's own RLS already lets them read.

## Deploy plan (not executed)

1. Merge the branch to `main` (owner approval) — the static pages ship from GitHub Pages.
2. Nothing else to deploy: no function, no secret, no migration, no cron.
3. Verify after deploy: open `zoz-home/` → شات المحرك, confirm the session pill is green, send one
   test request, confirm the task id + artifact + fingerprint.
4. Rollback: revert the merge commit. The page is additive; `company-office.html` keeps its own
   task form either way, and no engine state is touched by the page itself.

## Known limits

* `run_task` executes a full model chain inside one edge invocation; if the invocation dies the task
  stays `running` until the engine's 20-minute stale recovery. The page keeps polling and says so
  instead of pretending the run finished.
* Content-department tasks call the content studio with the caller's session; without a session
  they come back blocked (`owner_session_required`), which the page shows as a blocked department
  step rather than a success.
* The chat creates one task per send; it does not review or accept tasks. Owner review stays in
  `company-office.html` (`review_task`), unchanged.
