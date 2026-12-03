# Content Factory review — 2026-12-01

Read-only review plus local tests of the ZP-009 Content Factory adapter on `main` (commit `f3ffa63`).
Nothing was deployed, merged, or sent to a provider. No production setting, secret, or database was touched.

خلاصة عربية: مسار النشر في Content Factory مبني على بوابتين (موافقة مالك `external_send` ثم إرسال منفصل)،
والاختبارات المحلية كلها ناجحة (86/86). لكن لا شيء يثبت أن رابط الفيديو يعمل فعليًا، ولا أن حساب Upload-Post
أو القناة مهيّأة، والنشر معطّل بالمفتاح `ZOZ_PRO_PUBLISHING_ENABLED`. لم يُنشر أي فيديو.

## 1. The chain as built

| Step | Where | Behaviour |
| --- | --- | --- |
| Draft a publication | `src/server.js:226` | Requires an eligible task, builds the studio URL, creates a pending approval |
| Task eligibility gate | `src/server.js:233` | Only `assigned`, `executing`, `verification`, `completed` tasks may request publication |
| Duplicate guard | `src/server.js:237` | Same `taskId` + `jobId` cannot be drafted twice while an earlier draft is live |
| Owner approval object | `src/server.js:244` | `actionType: "external_send"`, `status: "pending"`, bound to the publication ID |
| Approve/reject sync | `src/server.js:848` | Approval result moves the publication to `approved` or `rejected` |
| Submit gate | `src/server.js:291` | Requires an approved `external_send` approval and `publication.status === "approved"` |
| Provider call | `src/content-publisher.js:212` | Verifies the API key, then uploads with a stable `request_id` and `Idempotency-Key` |
| Status readback | `src/content-publisher.js:323` | Only a provider-confirmed YouTube URL is reported as `published` |

Configuration-only readiness lives in `src/content-factory.js:7` (integration snapshot) and
`src/content-publisher.js:39` (publisher readiness). Neither returns secret values and neither makes a
network request.

## 2. What was actually run locally

Environment: Node `v22.23.5`, repository at `f3ffa63`, no provider credentials set.

| Check | Command | Result |
| --- | --- | --- |
| Full suite on `main` | `node --test` | 76 passed, 0 failed |
| Full suite with this branch's gate tests | `node --test` | 86 passed, 0 failed |
| Content Factory gates (new) | `node --test test/content-factory-approval-gates.test.js` | 10 passed, 0 failed |
| Publisher status without configuration | covered by `test/content-publication-routes.test.js` | `not_configured`, no provider request |

The new `test/content-factory-approval-gates.test.js` walks the whole route chain with the provider replaced
by an in-process mock: draft, duplicate refusal, submit-before-approval refusal, unknown publication 404,
owner approve, queued submit, double-submit refusal, status readback to a verified YouTube URL, and the
rejected-approval path. It also asserts that the API key value never appears in any response body and that
no provider call happens before approval.

## 3. Gaps found (not fixed on this branch)

1. **The video URL is never checked.** `resolveStudioVideoUrl` (`src/content-publisher.js:74`) only builds
   `https://<studio>/outputs/<jobId>/video.mp4` from configuration. Nothing confirms the file exists, is
   reachable by Upload-Post, or is a playable MP4. A wrong `ZOZ_CONTENT_STUDIO_URL` produces a submission
   that fails at the provider, after the owner has already approved it.
2. **A render is not tied to a task.** The only task check is status eligibility (`src/server.js:233`). Any
   eligible task can be paired with any `jobId`. There is no record that the render was produced for that
   task.
3. **Publication IDs can collide.** `"PUB-" + Date.now()` (`src/server.js:240`) is the publication ID, and the
   same value derives the Upload-Post `request_id` (`src/content-publisher.js:166`). Two drafts created in the
   same millisecond would share an ID and an idempotency key. Probability is low; the consequence is a
   publication that silently maps to the wrong provider request.
4. **`completed_unverified` never becomes terminal.** `src/server.js:338` keeps polling any publication in
   `completed_unverified`. A provider that reports completion without a YouTube URL keeps the record in the
   polling set indefinitely.
5. **No live provider proof exists.** `UPLOAD_POST_API_KEY`, `UPLOAD_POST_PROFILE` and
   `ZOZ_PRO_PUBLISHING_ENABLED` are not configured in this runtime, so the credential, the profile-to-channel
   mapping (`ZozAI` → `@zozai-q6z`, `ZozAI2` → `@hazemelzoz7281`), quota and the unlisted-publication path
   are all unverified.

## 4. Not proven by this review

- That the studio origin serves a real MP4 for a real render.
- That the Upload-Post key and profile are valid today, or that the target channel still authorises uploads.
- That a YouTube publication completes end to end. No upload was submitted.
- Anything about the production runtime configuration; only local code and local tests were inspected.

## 5. Recommended next steps

1. Add a pre-submit reachability check for the studio video URL (HEAD/GET, content type, size ceiling) and
   record the result on the publication before the approval is requested.
2. Store the producing task and render metadata on the publication, and refuse a `jobId` that has no recorded
   render for that task.
3. Replace `Date.now()` IDs with a collision-safe ID and keep the derived provider request ID stable across
   retries.
4. Give `completed_unverified` a bounded retry count and a terminal state.
5. Only after 1–4: configure the provider in a private runtime, verify the account and profile, then run one
   owner-approved unlisted publication and confirm the returned YouTube URL.

Each of steps 1–4 is a code change that belongs in its own branch and review. Step 5 needs the owner's
separate approval because it publishes externally.
