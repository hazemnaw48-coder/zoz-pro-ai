/**
 * ZOZ App Control — device control-plane adapter for Cloudflare Workers + D1.
 *
 * Reimplements the phone-facing half of the Supabase Edge Function
 * `zoz-pro-device-agent` (supabase/functions/zoz-pro-device-agent/index.ts) with the
 * same action names, the same request headers and the same response fields, so an app
 * build that points at this Worker needs no other change.
 *
 * Scope: the 13 actions the installed app actually calls (see ACTIONS). Owner actions
 * (pair_code_create, device_list, device_revoke, job_enqueue, job_approve, job_list)
 * are NOT implemented here: they authenticate with a Supabase owner JWT, which has no
 * equivalent on a Worker yet. They answer 501 instead of silently failing open.
 *
 * Security parity with the Supabase function, deliberately kept:
 * - device auth = SHA-256 of the bearer token against a non-revoked credential row
 *   bound to an active device of the same owner; no token, no data;
 * - server-side ui_control allowlist re-checked at claim time (target package, step
 *   verbs, studio read-only, sensitive text) before a job is handed out;
 * - capabilities are granted per device and checked again per job;
 * - intake tokens are single-channel, hashed at rest, and replace the previous one.
 *
 * This module holds no secret and performs no I/O except the injected D1 handle.
 */

export const CAPABILITIES = new Set(["device.health_check", "device.ui_control", "flow.generate_scene"]);

export const ACTIONS = new Set([
  "pair_exchange",
  "heartbeat",
  "device_health",
  "poll_jobs",
  "complete_job",
  "job_status",
  "enable_phone_control",
  "enable_flow_automation",
  "device_intake_token",
  "request_flow_control_diagnostic",
  "request_app_control",
  "production_intake_complete",
  "register_local_file_intake",
]);

const OWNER_ACTIONS = new Set([
  "pair_code_create",
  "device_list",
  "device_revoke",
  "job_enqueue",
  "job_approve",
  "job_list",
]);

const APP_PACKAGES = new Set([
  "com.zozpro.flowbridge",
  "com.zozpro.flowbridge.next",
  "com.zozpro.flowbridge.next2",
  "com.zozpro.flowbridge.auto",
  "com.zozpro.flowbridge.auto2",
]);

const CONTROL_PACKAGES = new Set([
  "com.ss.android.tt.creator",
  "com.google.android.apps.youtube.creator",
  "com.zhiliaoapp.musically",
  "com.google.android.youtube",
]);
const STUDIO_PACKAGES = new Set(["com.ss.android.tt.creator", "com.google.android.apps.youtube.creator"]);
const REGULAR_PACKAGES = new Set(["com.zhiliaoapp.musically", "com.google.android.youtube"]);
const ALLOWED_STEPS = new Set(["inspect", "read_screen", "tap", "scroll", "wait", "type_text"]);
const TEXT_PURPOSES = new Set(["title", "description", "prompt", "tags", "comment", "business_copy", "search_query"]);
const STUDIO_NAV_LABELS = [
  "analytics", "overview", "dashboard", "insights", "content", "posts", "videos", "audience",
  "engagement", "comments", "subscribers", "earn", "monetization", "community", "revenue",
  "الإحصاءات", "احصاءات", "إحصاءات", "التحليلات", "تحليلات", "نظرة عامة", "لوحة البيانات",
  "الرؤى", "المحتوى", "المنشورات", "الفيديوهات", "المنتدى", "تحقيق الربح", "الربح", "الجمهور",
  "التفاعل", "التعليقات", "المشتركون", "الأرباح", "إيرادات", "الإيرادات", "المشاهدات",
];

// Channels the app is allowed to bind a device intake token to (same list as production).
const INTAKE_CHANNELS = new Set(["UC9fr5B0SZZkmVAApfCqEO3w", "UCIael48cvwPG3gKj--c7HKw"]);

const DEVICE_PATCH_FIELDS = new Set([
  "app_version", "device_status", "capabilities", "intake_source_id",
  "last_seen_at", "last_heartbeat_at", "revoked_at", "updated_at",
]);

const MAX_JOB_PAYLOAD = 12000;
const LEASE_MINUTES = 30;

export function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function isStudioNavigationLabel(value) {
  const v = String(value).toLowerCase().trim();
  return Boolean(v) && STUDIO_NAV_LABELS.some((x) => v.includes(x));
}

export function sensitiveWorkText(value) {
  const v = String(value ?? "");
  return (
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(v) ||
    /\b\+?\d[\d ()-]{7,}\d\b/.test(v) ||
    /\b(?:AIza[0-9A-Za-z_-]{20,}|sb_secret_[0-9A-Za-z_-]+|gh[pousr]_[0-9A-Za-z_]{20,}|github_pat_[0-9A-Za-z_]{20,})\b/.test(v) ||
    /\b(?:bearer\s+|service[_ -]?role|api[_ -]?key|access[_ -]?token|password|secret)\b/i.test(v) ||
    /\b\d{13,19}\b/.test(v) ||
    ["كلمة المرور", "رمز التحقق", "الرقم القومي", "رقم البطاقة", "مفتاح سري"].some((x) => v.toLowerCase().includes(x))
  );
}

/** Server-side gate for `device.ui_control`, identical to the Supabase implementation. */
export function validateUiControl(payload) {
  if (!payload || typeof payload !== "object") return "control_payload_invalid";
  const target = String(payload.target_package || "");
  if (!CONTROL_PACKAGES.has(target)) return "target_app_not_allowlisted";
  const steps = payload.steps;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 30) return "control_steps_invalid";
  for (const step of steps) {
    if (!step || typeof step !== "object") return "control_step_invalid";
    const verb = String(step.action || "");
    if (!ALLOWED_STEPS.has(verb)) return "control_action_not_allowlisted";
    if (verb === "read_screen" && !CONTROL_PACKAGES.has(target)) return "read_screen_target_not_allowed";
    if (STUDIO_PACKAGES.has(target) && verb === "type_text") return "studio_read_only";
    if (STUDIO_PACKAGES.has(target) && verb === "tap" &&
        !isStudioNavigationLabel(String(step.text || step.content_description || step.view_id || ""))) {
      return "studio_navigation_only";
    }
    if (REGULAR_PACKAGES.has(target) && verb === "type_text") {
      const value = String(step.text || "");
      if (!TEXT_PURPOSES.has(String(step.input_purpose || "").toLowerCase()) ||
          !value.trim() || value.length > 3000 || sensitiveWorkText(value)) {
        return "sensitive_or_nonbusiness_text_blocked";
      }
    }
  }
  return null;
}

export function createAdapter({ db, now = () => new Date().toISOString(), uuid = () => crypto.randomUUID(), mint = newToken }) {
  const first = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()) ?? null;
  const all = async (sql, ...args) => {
    const r = await db.prepare(sql).bind(...args).all();
    return r?.results ?? r ?? [];
  };
  const run = async (sql, ...args) => {
    const r = await db.prepare(sql).bind(...args).run();
    return Number(r?.meta?.changes ?? 0);
  };

  const event = (ownerId, deviceId, jobId, type, details = {}) =>
    run(
      "INSERT INTO zoz_pro_device_job_events (id, owner_id, device_id, job_id, event_type, details, created_at) VALUES (?,?,?,?,?,?,?)",
      uuid(), ownerId, deviceId, jobId, type, JSON.stringify(details), now(),
    );

  async function patchDevice(id, fields) {
    const keys = Object.keys(fields).filter((k) => DEVICE_PATCH_FIELDS.has(k));
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(", ");
    await run(`UPDATE zoz_pro_device_registry SET ${sets} WHERE id = ?`, ...keys.map((k) => fields[k]), id);
  }

  async function deviceFromHeaders(headers) {
    const token = headers["x-zoz-device-token"] || "";
    if (token.length < 40) return null;
    const hash = await sha256Hex(token);
    const cred = await first(
      "SELECT id, owner_id, device_id FROM zoz_pro_device_credentials WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1",
      hash,
    );
    if (!cred) return null;
    const dev = await first(
      "SELECT id, owner_id, device_name, capabilities FROM zoz_pro_device_registry WHERE id = ? AND owner_id = ? AND device_status = 'active' LIMIT 1",
      cred.device_id, cred.owner_id,
    );
    if (!dev) return null;
    await run("UPDATE zoz_pro_device_credentials SET last_used_at = ? WHERE id = ?", now(), cred.id);
    return { ...cred, device: { ...dev, capabilities: JSON.parse(dev.capabilities || "[]") } };
  }

  const ok = (body) => ({ status: 200, body: { ok: true, ...body } });
  const fail = (error, status = 400) => ({ status, body: { ok: false, error } });

  async function pairExchange(body) {
    const code = clean(body.pairing_code, 100);
    if (!/^[a-f0-9]{32}$/i.test(code)) return fail("رمز الاقتران غير صالح.", 400);
    const t = now();
    const codeHash = await sha256Hex(code);
    const challenge = await first(
      "SELECT id, owner_id FROM zoz_pro_device_pairing_challenges WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? LIMIT 1",
      codeHash, t,
    );
    if (!challenge) return fail("رمز الاقتران منتهي أو مستخدم.", 401);
    const consumed = await run(
      "UPDATE zoz_pro_device_pairing_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
      t, challenge.id, t,
    );
    if (consumed !== 1) return fail("رمز الاقتران استُخدم بالفعل.", 409);

    const requested = clean(body.app_package, 120);
    const appVersion = clean(body.app_version || "0.1.0", 30);
    const appPackage = APP_PACKAGES.has(requested) ? requested : "com.zozpro.flowbridge";
    const deviceName = clean(body.device_name || "Android device", 100);
    const deviceId = uuid();
    const caps = ["device.health_check"];
    await run(
      "INSERT INTO zoz_pro_device_registry (id, owner_id, device_name, platform, app_package, app_version, device_status, capabilities, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      deviceId, challenge.owner_id, deviceName, "android", appPackage, appVersion, "active", JSON.stringify(caps), t, t,
    );
    const raw = mint();
    await run(
      "INSERT INTO zoz_pro_device_credentials (id, owner_id, device_id, token_hash, created_at) VALUES (?,?,?,?,?)",
      uuid(), challenge.owner_id, deviceId, await sha256Hex(raw), t,
    );
    await event(challenge.owner_id, deviceId, null, "studio_controller_paired", { device_name: deviceName, app_version: appVersion, capability_scope: caps });
    return ok({
      device_id: deviceId,
      device_token: raw,
      intake_token: "",
      device_name: deviceName,
      capabilities: caps,
      paired_at: t,
    });
  }

  async function deviceHealth(d, body) {
    const t = now();
    await patchDevice(d.device_id, {
      last_seen_at: t, last_heartbeat_at: t, updated_at: t,
      app_version: clean(body.app_version || "0.1.0", 30),
    });
    return ok({ device_id: d.device_id, status: "active", server_time: t, capabilities: d.device.capabilities });
  }

  async function pollJobs(d) {
    const t = now();
    const stale = await all(
      "SELECT id, attempts, max_attempts FROM zoz_pro_device_jobs WHERE device_id = ? AND owner_id = ? AND status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ? LIMIT 10",
      d.device_id, d.owner_id, t,
    );
    for (const job of stale) {
      const exhausted = Number(job.attempts) >= Number(job.max_attempts || 3);
      await run(
        "UPDATE zoz_pro_device_jobs SET status = ?, lease_expires_at = NULL, error_code = ?, error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
        exhausted ? "failed" : "queued",
        exhausted ? "lease_expired_max_attempts" : "lease_expired",
        "انتهت مهلة تنفيذ المهمة دون تأكيد من الهاتف.",
        exhausted ? t : null, t, job.id,
      );
      await event(d.owner_id, d.device_id, job.id, "job_lease_expired", { requeued: !exhausted, attempts: job.attempts });
    }
    await patchDevice(d.device_id, { last_seen_at: t, last_heartbeat_at: t, updated_at: t });

    // Only jobs this device may actually run: a queued job for a capability the device was
    // not granted must not sit at the head of the queue and starve everything behind it.
    const granted = d.device.capabilities.filter((c) => CAPABILITIES.has(c));
    const marks = granted.map(() => "?").join(",");
    const job = granted.length
      ? await first(
        `SELECT id, capability_id, payload, attempts, max_attempts FROM zoz_pro_device_jobs WHERE device_id = ? AND owner_id = ? AND status = 'queued' AND scheduled_at <= ? AND capability_id IN (${marks}) ORDER BY priority ASC, created_at ASC LIMIT 1`,
        d.device_id, d.owner_id, t, ...granted,
      )
      : null;
    if (!job) {
      const head = await first(
        "SELECT capability_id FROM zoz_pro_device_jobs WHERE device_id = ? AND owner_id = ? AND status = 'queued' AND scheduled_at <= ? ORDER BY priority ASC, created_at ASC LIMIT 1",
        d.device_id, d.owner_id, t,
      );
      return ok({ job: null, ...(head ? { blocked: "capability_not_granted" } : {}), server_time: t });
    }
    const payload = JSON.parse(job.payload || "{}");
    if (job.capability_id === "device.ui_control") {
      const invalid = validateUiControl(payload);
      if (invalid) {
        await run(
          "UPDATE zoz_pro_device_jobs SET status = 'failed', error_code = ?, error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
          invalid, "رفض الخادم أمر تحكم خارج نطاق تطبيقات العمل أو يحتوي بيانات حساسة.", t, t, job.id,
        );
        await event(d.owner_id, d.device_id, job.id, "ui_control_blocked", { reason: invalid });
        return ok({ job: null, blocked: invalid, server_time: t });
      }
    }
    const attempt = Number(job.attempts || 0) + 1;
    const lease = new Date(Date.parse(t) + LEASE_MINUTES * 60000).toISOString();
    const claimed = await run(
      "UPDATE zoz_pro_device_jobs SET status = 'running', attempts = ?, started_at = ?, lease_expires_at = ?, updated_at = ? WHERE id = ? AND device_id = ? AND status = 'queued'",
      attempt, t, lease, t, job.id, d.device_id,
    );
    if (claimed !== 1) return ok({ job: null, server_time: t });
    await event(d.owner_id, d.device_id, job.id, "job_started", { capability_id: job.capability_id, attempt });
    return ok({
      job: { id: job.id, capability_id: job.capability_id, payload, attempt },
      server_time: t,
    });
  }

  async function completeJob(d, body) {
    const jobId = clean(body.job_id, 40);
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return fail("Job ID is invalid.", 400);
    const outcome = clean(body.outcome, 20);
    if (!["succeeded", "failed", "cancelled"].includes(outcome)) return fail("Invalid job outcome.", 400);
    const t = now();
    const job = await first(
      "SELECT id, attempts, max_attempts FROM zoz_pro_device_jobs WHERE id = ? AND device_id = ? AND owner_id = ? AND status = 'running' LIMIT 1",
      jobId, d.device_id, d.owner_id,
    );
    if (!job) return fail("المهمة غير موجودة أو لم تعد قيد التنفيذ.", 404);
    const needsOwnerApproval = outcome === "failed" && clean(body.error_code, 80) === "owner_approval_required";
    const retry = outcome === "failed" && !needsOwnerApproval && Number(job.attempts) < Number(job.max_attempts || 3);
    const status = needsOwnerApproval ? "awaiting_owner_approval" : retry ? "queued" : outcome;
    let result = "{}";
    if (body.result && typeof body.result === "object") {
      const encoded = JSON.stringify(body.result);
      // Never slice encoded JSON: a half-written object is unreadable to every reader.
      result = encoded.length <= MAX_JOB_PAYLOAD ? encoded : JSON.stringify({ truncated: true, bytes: encoded.length });
    }
    await run(
      "UPDATE zoz_pro_device_jobs SET status = ?, result = ?, error_code = ?, error_message = ?, approval_required = ?, approval_status = ?, lease_expires_at = NULL, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      status, result, clean(body.error_code, 80) || null, clean(body.error_message, 500) || null,
      needsOwnerApproval ? 1 : 0, needsOwnerApproval ? "pending" : "not_required",
      retry || needsOwnerApproval ? null : t, t, jobId,
    );
    await event(d.owner_id, d.device_id, jobId, needsOwnerApproval ? "job_awaiting_owner_approval" : `job_${outcome}`, { retry, status });
    return ok({ job_id: jobId, status, requeued: retry, approval_required: needsOwnerApproval });
  }

  async function jobStatus(d, body) {
    const jobId = clean(body.job_id, 40);
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return fail("Job ID is invalid.", 400);
    const row = await first(
      "SELECT status FROM zoz_pro_device_jobs WHERE id = ? AND device_id = ? AND owner_id = ? LIMIT 1",
      jobId, d.device_id, d.owner_id,
    );
    return ok({ found: Boolean(row), job_id: jobId, status: row ? row.status : "" });
  }

  async function setCapabilities(d, capabilities, type, details, extra = {}) {
    await patchDevice(d.device_id, { capabilities: JSON.stringify(capabilities), updated_at: now() });
    await event(d.owner_id, d.device_id, null, type, { capabilities, ...details });
    return ok({ device_id: d.device_id, capabilities, ...extra });
  }

  async function enablePhoneControl(d) {
    const caps = new Set(["device.health_check", "device.ui_control"]);
    if (d.device.capabilities.includes("flow.generate_scene")) caps.add("flow.generate_scene");
    if (d.device.capabilities.includes("video.intake.upload")) caps.add("video.intake.upload");
    const scope = ["com.ss.android.tt.creator", "com.google.android.apps.youtube.creator", "com.zhiliaoapp.musically", "com.google.android.youtube"];
    return setCapabilities(d, [...caps], "studio_access_enabled", { scope }, {
      scope,
      intake_preserved: caps.has("video.intake.upload"),
      flow_preserved: caps.has("flow.generate_scene"),
    });
  }

  async function enableFlowAutomation(d) {
    const caps = new Set([...d.device.capabilities, "flow.generate_scene"]);
    const res = await setCapabilities(d, [...caps], "flow_automation_enabled", { capability_id: "flow.generate_scene" });
    return { status: res.status, body: { ...res.body, capabilities: [...caps] } };
  }

  async function deviceIntakeToken(d, body) {
    const channelId = clean(body.channel_id, 80);
    if (!INTAKE_CHANNELS.has(channelId)) {
      return fail("القناة غير مفعّلة لاستقبال ملفات الهاتف؛ فِكرة كيدز مستبعدة حتى تأكيد وجهتها.", 403);
    }
    const channel = await first(
      "SELECT channel_id, display_name FROM zoz_pro_managed_channels WHERE owner_id = ? AND channel_id = ? AND is_active = 1 LIMIT 1",
      d.owner_id, channelId,
    );
    if (!channel) return fail("القناة غير مسجلة أو غير نشطة في حساب المالك.", 404);
    const t = now();
    const previous = await first(
      "SELECT intake_source_id FROM zoz_pro_device_registry WHERE id = ? AND owner_id = ? LIMIT 1",
      d.device_id, d.owner_id,
    );
    if (previous?.intake_source_id) {
      await run(
        "UPDATE zoz_pro_video_intake_sources SET is_active = 0, revoked_at = ? WHERE id = ? AND owner_id = ? AND is_active = 1",
        t, previous.intake_source_id, d.owner_id,
      );
    }
    const raw = mint();
    const sourceId = uuid();
    await run(
      "INSERT INTO zoz_pro_video_intake_sources (id, owner_id, channel_id, source_name, secret_hash, is_active, created_at) VALUES (?,?,?,?,?,1,?)",
      sourceId, d.owner_id, channelId, `ZOZ Android — ${clean(d.device.device_name, 80)}`, await sha256Hex(raw), t,
    );
    const caps = [...new Set([...d.device.capabilities, "device.health_check", "video.intake.upload"])];
    await patchDevice(d.device_id, { intake_source_id: sourceId, capabilities: JSON.stringify(caps), updated_at: t });
    await event(d.owner_id, d.device_id, null, "device_intake_token_issued", { channel_id: channelId, source_id: sourceId });
    return ok({ intake_token: raw, source_id: sourceId, channel_id: channelId, channel_name: channel.display_name, capabilities: caps });
  }

  async function enqueueJob(d, capabilityId, payload, { priority = 3, approvalRequired = false } = {}) {
    const t = now();
    const body = JSON.stringify(payload);
    if (body.length > MAX_JOB_PAYLOAD) return fail("Job payload too large.", 413);
    const jobId = uuid();
    await run(
      "INSERT INTO zoz_pro_device_jobs (id, owner_id, device_id, capability_id, payload, status, approval_required, approval_status, attempts, max_attempts, priority, idempotency_key, scheduled_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,0,3,?,?,?,?,?)",
      jobId, d.owner_id, d.device_id, capabilityId, body,
      approvalRequired ? "awaiting_owner_approval" : "queued",
      approvalRequired ? 1 : 0, approvalRequired ? "pending" : "not_required",
      priority, `${capabilityId}-${jobId}`, t, t, t,
    );
    await event(d.owner_id, d.device_id, jobId, "job_created", { capability_id: capabilityId, approval_required: approvalRequired });
    return jobId;
  }

  async function requestFlowControlDiagnostic(d, body) {
    if (!d.device.capabilities.includes("flow.generate_scene")) return fail("Flow automation is not enabled for this device.", 403);
    const desired = clean(body.flow_account_email, 254).toLowerCase();
    if (desired && !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(desired)) return fail("Flow account email is invalid.", 400);
    const jobId = await enqueueJob(d, "flow.generate_scene", {
      task_type: "flow_control_diagnostic", flow_account_email: desired, save_only: true,
    }, { priority: 5 });
    return ok({ job_id: jobId, status: "queued", task_type: "flow_control_diagnostic" });
  }

  async function requestAppControl(d, body) {
    const target = clean(body.target_package, 120);
    if (!CONTROL_PACKAGES.has(target)) return fail("التطبيق خارج قائمة التطبيقات الأربعة المسموح بها.", 403);
    if (!d.device.capabilities.includes("device.ui_control")) {
      return fail("فعّل قدرة التحكم المقيّد من تطبيق ZOZ Studio Control أولًا.", 403);
    }
    const section = clean(body.section || "screen", 30).toLowerCase();
    const steps = section === "analytics" && STUDIO_PACKAGES.has(target)
      ? [{ action: "wait", milliseconds: 900 },
         { action: "tap", text: "Analytics", alternates: ["الإحصاءات", "التحليلات", "Insights", "Analytics"] },
         { action: "wait", milliseconds: 1400 },
         { action: "read_screen", section: "analytics" }]
      : [{ action: "wait", milliseconds: 900 }, { action: "read_screen", section: "screen" }];
    const payload = { target_package: target, owner_approved: false, steps };
    const invalid = validateUiControl(payload);
    if (invalid) return fail(invalid, 400);
    const jobId = await enqueueJob(d, "device.ui_control", payload, { priority: 1 });
    return ok({ job_id: jobId, target_package: target, status: "queued", read_only: STUDIO_PACKAGES.has(target) });
  }

  async function productionIntakeComplete(d, body) {
    const proposalId = clean(body.proposal_id, 40);
    const assetId = clean(body.asset_id, 40);
    const channelId = clean(body.channel_id, 80);
    if (!/^[0-9a-f-]{36}$/i.test(proposalId) || !/^[0-9a-f-]{36}$/i.test(assetId) || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId)) {
      return fail("Production completion identifiers are invalid.", 400);
    }
    const proposal = await first(
      "SELECT id, spec FROM zoz_pro_agent_work_items WHERE id = ? AND owner_id = ? AND kind = 'flow_production_proposal' AND status = 'in_progress' LIMIT 1",
      proposalId, d.owner_id,
    );
    if (!proposal) return fail("مقترح الإنتاج غير موجود أو لم يعد قيد التنفيذ.", 404);
    const asset = await first(
      "SELECT id FROM zoz_pro_video_intake_assets WHERE id = ? AND owner_id = ? AND channel_id = ? AND status = 'ready_for_review' LIMIT 1",
      assetId, d.owner_id, channelId,
    );
    if (!asset) return fail("لم يتم التحقق من ملف الفيديو النهائي في استقبال القناة المطلوبة.", 409);
    const spec = JSON.parse(proposal.spec || "{}");
    if (String(spec.channel_id || "") !== channelId) return fail("ملف الفيديو لا يطابق قناة مقترح الإنتاج.", 403);
    const t = now();
    await run(
      "UPDATE zoz_pro_agent_work_items SET status = 'completed', spec = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'in_progress'",
      JSON.stringify({ ...spec, production_status: "ready_for_review", intake_asset_id: assetId, completed_at: t }),
      t, proposalId, d.owner_id,
    );
    await event(d.owner_id, d.device_id, null, "flow_production_completed", { proposal_id: proposalId, asset_id: assetId, channel_id: channelId });
    return ok({
      proposal_id: proposalId, asset_id: assetId, channel_id: channelId,
      production_status: "ready_for_review", publication_performed: false,
    });
  }

  async function handle(action, body = {}, rawHeaders = {}) {
    const headers = Object.fromEntries(Object.entries(rawHeaders).map(([k, v]) => [k.toLowerCase(), String(v)]));
    if (!action) return fail("Unsupported device agent action.", 404);
    if (action === "pair_exchange") return pairExchange(body);
    if (OWNER_ACTIONS.has(action)) return fail("owner_auth_not_implemented", 501);
    if (!ACTIONS.has(action)) return fail("Unsupported device agent action.", 404);

    const d = await deviceFromHeaders(headers);
    if (!d) return fail("الجهاز غير مقرون أو تم إلغاء صلاحياته.", 401);

    switch (action) {
      case "heartbeat":
      case "device_health":
        return deviceHealth(d, body);
      case "poll_jobs":
        return pollJobs(d);
      case "complete_job":
        return completeJob(d, body);
      case "job_status":
        return jobStatus(d, body);
      case "enable_phone_control":
        return enablePhoneControl(d);
      case "enable_flow_automation":
        return enableFlowAutomation(d);
      case "device_intake_token":
        return deviceIntakeToken(d, body);
      case "request_flow_control_diagnostic":
        return requestFlowControlDiagnostic(d, body);
      case "request_app_control":
        return requestAppControl(d, body);
      case "production_intake_complete":
        return productionIntakeComplete(d, body);
      case "register_local_file_intake":
        await event(d.owner_id, d.device_id, null, "local_file_intake_registered", {
          permission_granted: Boolean(body.permission_granted), app_version: clean(body.app_version, 30),
        });
        return ok({ device_id: d.device_id, registered: true });
      default:
        return fail("Unsupported device agent action.", 404);
    }
  }

  return { handle };
}
