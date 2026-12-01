// WhatsApp-first operator core. Pure, dependency-free, no network unless a sender/executors are injected.
// Nothing here is deployed or activated; with no sender configured nothing is ever sent.
import { killed } from "./kill.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { classifyCommand, normalizePhone, parseApproval, actionHash, SAFE_KINDS } from "./policy.js";
import { JobStore, newCode, isTerminal } from "./queue.js";
import { formatJobMessage } from "./format.js";
import { createRouter } from "./router.js";

const DAY = 86_400_000;
const OUT_MAX_ATTEMPTS = 4, OUT_BACKOFF_MS = [0, 30_000, 120_000, 600_000];
const APPROVAL_TTL_MS = 30 * 60_000;

export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret || typeof signatureHeader !== "string" || !/^sha256=[a-f0-9]{64}$/i.test(signatureHeader)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const actual = Buffer.from(signatureHeader.slice(7), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function extractMessages(payload) {
  const out = [];
  if (payload?.object !== "whatsapp_business_account") return out;
  for (const entry of payload.entry ?? []) for (const ch of entry.changes ?? []) {
    if (ch.field !== "messages") continue;
    const v = ch.value ?? {};
    for (const m of v.messages ?? []) {
      out.push({
        id: String(m.id ?? ""), from: String(m.from ?? ""), type: String(m.type ?? ""),
        text: m.type === "text" ? String(m.text?.body ?? "") : "",
        timestampMs: Number(m.timestamp) > 0 ? Number(m.timestamp) * 1000 : null,
        phoneNumberId: String(v.metadata?.phone_number_id ?? ""),
      });
    }
  }
  return out;
}

/**
 * tenant: { tenantId, phoneNumberId, appSecret, verifyToken, getOwnerSession(now) -> {phone, active, expiresAt} | null }
 * executors: { [kind]: async (job, { signal }) => ({ ok, evidence: string[], retryable?, error? }) }
 * sender: async ({ to, text }) => ({ ok, providerMessageId?, error? })   (absent => nothing is sent)
 */
export function createOperator({ tenant, executors = {}, engine = null, sender = null, store = new JobStore(), workerId = "operator-worker-1" }) {
  const outbox = store.outbox;

  async function say(job, now, textOverride, evType = "outbound") {
    const text = textOverride ?? formatJobMessage(job, { now });
    const ownerPhone = tenant.getOwnerSession(now)?.phone;
    const entry = { at: now, jobId: job?.id ?? null, correlationId: job?.idempotencyKey ?? null, to: ownerPhone ?? null, text, status: "not_sent", error: null, adapter: sender?.label ?? "none", attempts: 0, nextAttemptAt: null };
    store.pushOutbox(entry);
    const ev = store.event(evType, { jobId: entry.jobId, adapter: entry.adapter });
    await deliver(entry, ownerPhone, now);
    ev.status = entry.status; ev.doneAt = Date.now();
    if (entry.error) ev.error = entry.error;
    store.touch();
    return entry;
  }
  async function deliver(entry, ownerPhone, now) {
    if (killed.externalComms(store)) { entry.status = "blocked_by_kill"; entry.error = "external_comms_killed"; return; }
    if (!ownerPhone) { entry.error = "no_owner_session"; return; }
    if (store.meta.lastOwnerInboundAt == null || now - store.meta.lastOwnerInboundAt >= DAY) { entry.status = "window_closed"; entry.error = "service_window_closed"; return; }
    if (!sender) { entry.error = "sender_not_configured"; return; }
    entry.attempts = (entry.attempts ?? 0) + 1;
    try {
      const r = await sender({ to: ownerPhone, text: entry.text });
      if (r?.ok && r.providerMessageId) { entry.status = "sent"; entry.providerMessageId = r.providerMessageId; entry.error = null; entry.nextAttemptAt = null; entry.sentAt = now; return; }
      entry.error = r?.error ?? "send_unverified";
    } catch (e) { entry.error = String(e?.message ?? e).slice(0, 120); }
    // Outbound retry with backoff, then dead-letter. A failed send never disappears and never retries forever.
    if (entry.attempts >= OUT_MAX_ATTEMPTS) { entry.status = "dead_letter"; entry.nextAttemptAt = null; store.event("outbox_dead_letter", { jobId: entry.jobId, attempts: entry.attempts }); }
    else { entry.status = "failed"; entry.nextAttemptAt = now + OUT_BACKOFF_MS[Math.min(entry.attempts, OUT_BACKOFF_MS.length - 1)]; }
  }
  // Re-send due failed outbox entries (called from the worker tick). Only to the verified owner session; honours kill switch and the 24 h window.
  async function retryOutbox(now) {
    let n = 0;
    for (const e of store.outbox) {
      if (e.status !== "failed" || (e.nextAttemptAt ?? 0) > now) continue;
      const ownerPhone = tenant.getOwnerSession(now)?.phone;
      await deliver(e, ownerPhone, now); n++; store.event("outbox_retry", { jobId: e.jobId, attempts: e.attempts, status: e.status });
    }
    if (n) store.touch();
    return n;
  }
  // Delivery receipts from Meta statuses, correlated by provider message id.
  function applyDeliveryStatus(providerMessageId, status, now) {
    const e = store.outbox.find((o) => o.providerMessageId === providerMessageId);
    if (!e) return { matched: false };
    const rank = { sent: 1, delivered: 2, read: 3 };
    if (status === "failed") { e.deliveryStatus = "failed"; if (e.status === "sent") { e.status = "failed"; e.error = "provider_reported_failed"; e.nextAttemptAt = now; } }
    else if ((rank[status] ?? 0) > (rank[e.deliveryStatus] ?? 0)) e.deliveryStatus = status;
    store.event("delivery_receipt", { jobId: e.jobId, dstatus: e.deliveryStatus }); store.touch();
    return { matched: true, jobId: e.jobId, deliveryStatus: e.deliveryStatus };
  }
  // Automatic follow-up from an authorised reader (bearer-gated in mount.js). Goes only to the verified owner session.
  async function followup(jobId, text, now = Date.now()) {
    const job = store.get(jobId);
    if (!job) return { ok: false, error: "job_not_found" };
    const t = String(text ?? "").trim();
    if (!t || t.length > 500) return { ok: false, error: "text_1_to_500_chars" };
    const e = await say(job, now, t, "followup_sent");
    return { ok: e.status === "sent", status: e.status, error: e.error };
  }

  function senderVerified(from, now) {
    const s = tenant.getOwnerSession?.(now);
    if (!s || s.active !== true || !(s.expiresAt > now)) return false;
    const a = normalizePhone(from), b = normalizePhone(s.phone);
    return Boolean(a) && a === b;
  }

  async function handleMessage(m, now) {
    if (m.phoneNumberId !== tenant.phoneNumberId) { store.log({ at: now, ev: "ignored_other_number" }); return { ignored: "other_number" }; }
    if (!m.id) return { ignored: "no_id" };
    const dedupeKey = `${tenant.tenantId}:${m.id}`;
    if (store.findByIdempotency(dedupeKey) || store.isProcessed(dedupeKey)) return { duplicate: true };
    if (!senderVerified(m.from, now)) {
      // No reply to unverified senders: nothing is disclosed and nothing is queued.
      store.log({ at: now, ev: "rejected_sender", key: dedupeKey });
      store.markProcessed(dedupeKey);
      return { rejected: "unverified_sender" };
    }
    if (!m.viaIngest) { store.meta.lastOwnerInboundAt = Math.max(store.meta.lastOwnerInboundAt ?? 0, m.timestampMs ?? now); store.touch(); }   // a relay never opens the Meta 24 h window
    if (m.type !== "text") {
      store.markProcessed(dedupeKey);
      await say(null, now, "أستقبل أوامر نصية فقط حاليًا. لم يُنشأ شيء.");
      return { ignored: "non_text" };
    }
    const appr = parseApproval(m.text);
    if (appr) {
      store.markProcessed(dedupeKey);
      return await handleApproval(appr, now);
    }
    const c = classifyCommand(m.text);
    const base = { tenantId: tenant.tenantId, idempotencyKey: dedupeKey, text: m.text.trim(), now };
    if (c.klass === "invalid" || c.klass === "unknown") {
      const { job } = store.create({ ...base, klass: "unknown", kind: null, state: "needs_clarification" });
      await say(job, now);
      return { jobId: job.id, state: job.state };
    }
    if (c.klass === "sensitive") {
      const { job } = store.create({ ...base, klass: "sensitive", kind: c.kind, kinds: c.kinds, state: "awaiting_approval" });
      job.approval = { code: newCode(), status: "pending", actionHash: actionHash(job), expiresAt: now + APPROVAL_TTL_MS, decidedAt: null }; store.touch();
      await say(job, now);
      return { jobId: job.id, state: job.state };
    }
    const { job } = store.create({ ...base, klass: "safe", kind: c.kind, state: "queued" });
    await say(job, now);
    return { jobId: job.id, state: job.state };
  }

  async function handleApproval({ decision, code }, now) {
    store.sweep(now);
    const job = store.list((j) => j.state === "awaiting_approval" && j.approval?.code === code)[0];
    if (!job) { await say(null, now, "لا توجد مهمة بانتظار هذه الموافقة (الرمز غير معروف أو منتهي أو استُخدم). لم يُنفَّذ شيء."); return { approval: "unknown_code" }; }
    if (decision === "reject") {
      job.approval.status = "rejected"; job.approval.decidedAt = now; store.touch();
      store.setState(job, "rejected", now);
      await say(job, now);
      return { jobId: job.id, state: job.state };
    }
    if (job.approval.actionHash !== actionHash(job)) { store.setState(job, "failed", now, { error: "approval_scope_mismatch" }); await say(job, now); return { jobId: job.id, state: job.state }; }
    job.approval.status = "approved"; job.approval.decidedAt = now; store.touch();
    store.setState(job, "queued", now, { nextRunAt: now });
    await say(job, now, `سُجّلت موافقتك على المهمة ${job.id} فقط (${job.kind}). دخلت الطابور، لم تُنفَّذ بعد.`);
    return { jobId: job.id, state: job.state };
  }

  function gate(job) {
    if (job.klass === "sensitive") {
      const a = job.approval;
      if (!a || a.status !== "approved" || a.actionHash !== actionHash(job)) return "approval_required";
    } else if (!SAFE_KINDS.includes(job.kind)) return "unsupported_kind";
    return null;
  }

  async function runOnce(now) {
    store.heartbeat(workerId, now);
    for (const j of store.sweep(now)) await say(j, now);
    if (store.fatal) return null;
    if (!killed.externalComms(store)) await retryOutbox(now);   // durable store lost single-writer ownership or failed: claim nothing
    if (killed.execution(store)) return null;   // kill switch (all): nothing is claimed, jobs stay queued and durable
    let job = null;
    for (let i = 0; i < 50; i++) {   // a held job (killed agent) is put back and must not block the jobs behind it
      const c = store.claim(workerId, now);
      if (!c) return null;
      if (killed.agent(store, c.kind, c.assignee)) {   // no attempt consumed; retried after 30 s
        store.setState(c, "queued", now, { attempts: c.attempts - 1, nextRunAt: now + 30_000, workerId: null, leaseExpiresAt: null });
        continue;
      }
      job = c; break;
    }
    if (!job) return null;
    const blocked = gate(job);
    if (blocked) { store.setState(job, "failed", now, { error: blocked, workerId: null, leaseExpiresAt: null }); await say(job, now); return job; }
    const exec = engine ? (j, ctx) => engine.execute(j, ctx) : executors[job.kind];
    if (typeof exec !== "function") {
      store.setState(job, "dead_letter", now, { error: "no_executor_registered", workerId: null, leaseExpiresAt: null });
      await say(job, now); return job;
    }
    await say(job, now);
    const ac = new AbortController();
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve(exec(job, { signal: ac.signal })),
        new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error("timeout")); }, Math.min(job.timeoutMs, 2 ** 31 - 1)); }),
      ]);
      if (result?.ok) store.complete(job, result, now);
      else store.fail(job, String(result?.error ?? "executor_failed").slice(0, 160), now, { retryable: result?.retryable !== false });
    } catch (e) {
      store.fail(job, String(e?.message ?? e).slice(0, 160), now);
    } finally { clearTimeout(timer); }
    await say(job, now);
    return job;
  }

  async function drain(clock, maxSteps = 50) {
    for (let i = 0; i < maxSteps; i++) if (!(await runOnce(clock()))) break;
  }

  const router = createRouter({ store, cfg: { onStatus: (id, st, now) => applyDeliveryStatus(id, st, now), tenantId: tenant.tenantId, phoneNumberId: tenant.phoneNumberId, supportPhones: tenant.supportPhones ?? [], isOwner: (from, now) => senderVerified(from, now) }, handleOwnerMessage: (m, now) => handleMessage(m, now) });

  async function handleWebhook({ rawBody, headers = {}, now = Date.now() }) {
    const sig = headers["x-hub-signature-256"];
    if (!verifyMetaSignature(rawBody, sig, tenant.appSecret)) return { status: 401, body: { ok: false, error: "invalid_signature" } };
    let payload;
    try { payload = JSON.parse(rawBody); } catch { return { status: 400, body: { ok: false, error: "invalid_json" } }; }
    store.event("webhook_received", { messages: extractMessages(payload).length });
    const results = await router.routePayload(payload, now);   // every event goes through the route table; only owner_command can create jobs
    return { status: 200, body: { ok: true, results } };
  }

  // Ingest of a WhatsApp-derived notice relayed by a trusted forwarder (NOT Meta). Separate secret, timestamped HMAC, owner-only,
  // safe commands only: it can never approve anything and never extends the Meta service window.
  async function handleIngest({ rawBody, headers = {}, now = Date.now() }) {
    if (!tenant.ingestSecret) return { status: 404, body: { ok: false, error: "ingest_disabled" } };
    const ts = Number(headers["x-zoz-timestamp"]), sig = headers["x-zoz-signature"];
    if (!Number.isFinite(ts) || Math.abs(now - ts) > 5 * 60_000) return { status: 401, body: { ok: false, error: "stale_or_missing_timestamp" } };
    if (!verifyMetaSignature(`${ts}.${rawBody}`, sig, tenant.ingestSecret)) return { status: 401, body: { ok: false, error: "invalid_signature" } };
    let b; try { b = JSON.parse(rawBody); } catch { return { status: 400, body: { ok: false, error: "invalid_json" } }; }
    const okStr = (x, n) => typeof x === "string" && x.length > 0 && x.length <= n;
    if (!okStr(b.source, 40) || !okStr(b.messageId, 100) || !okStr(b.from, 30) || !okStr(b.text, 1000)) return { status: 400, body: { ok: false, error: "invalid_fields" } };
    const lag = Number.isFinite(b.receivedAt) && b.receivedAt <= now ? now - b.receivedAt : null;
    store.event("ingest_received", { source: b.source, sourceLagMs: lag });
    if (parseApproval(b.text)) { store.event("ingest_refused", { reason: "approval_not_accepted_via_ingest" }); return { status: 200, body: { ok: true, results: [{ refused: "approval_not_accepted_via_ingest" }] } }; }
    const iroute = router.ingestRouteFor(b.source);
    if (iroute !== "owner_command") return { status: 200, body: { ok: true, results: [router.recordIngest(iroute, b, now)] } };
    const r = await handleMessage({ id: `ingest:${b.source}:${b.messageId}`, from: b.from, type: "text", text: b.text, phoneNumberId: tenant.phoneNumberId, viaIngest: true }, now);
    return { status: 200, body: { ok: true, results: [r] } };
  }

  function verifyChallenge(query) {
    if (query["hub.mode"] === "subscribe" && tenant.verifyToken && query["hub.verify_token"] === tenant.verifyToken && query["hub.challenge"]) return { status: 200, body: String(query["hub.challenge"]) };
    return { status: 403, body: "forbidden" };
  }

  return { store, outbox, followup, router, retryOutbox, applyDeliveryStatus, handleWebhook, handleIngest, verifyChallenge, runOnce, drain, handleMessage, say, isTerminal };
}
