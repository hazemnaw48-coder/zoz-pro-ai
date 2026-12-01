import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac } from "node:crypto";
import { createOperator, verifyMetaSignature } from "../src/operator/operator.js";
import { classifyCommand, parseApproval } from "../src/operator/policy.js";
import { JobStore } from "../src/operator/queue.js";
import { createOperatorHttpHandler } from "../src/operator/http.js";

// Synthetic test tenant. No real numbers, secrets or customers.
const OWNER = "15550001111", STRANGER = "15550002222", PNID = "TEST_PHONE_ID", SECRET = "test-app-secret";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
function payload(text, { from = OWNER, id, type = "text", ts = T0, pnid = PNID } = {}) {
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA_TEST", changes: [{ field: "messages", value: {
    metadata: { phone_number_id: pnid }, messages: [{ id: id ?? "wamid.TEST" + Math.random(), from, type, timestamp: String(Math.floor(ts / 1000)), ...(type === "text" ? { text: { body: text } } : {}) }] } }] }] });
}
function make({ executors = {}, sender, session, storeOpts } = {}) {
  const sent = [];
  const tenant = { tenantId: "test-tenant", phoneNumberId: PNID, appSecret: SECRET, verifyToken: "vt",
    getOwnerSession: () => session === undefined ? { phone: "+" + OWNER, active: true, expiresAt: T0 + 7 * 86400000 } : session };
  const snd = sender === undefined ? async (m) => { sent.push(m); return { ok: true, providerMessageId: "mock-" + sent.length }; } : sender;
  const op = createOperator({ tenant, executors, sender: snd, store: new JobStore(storeOpts) });
  const post = (text, o = {}, now = T0) => { const raw = payload(text, o); return op.handleWebhook({ rawBody: raw, headers: { "x-hub-signature-256": sign(raw) }, now }); };
  return { op, sent, post, tenant };
}
const ok = (ev = ["tests: 10/10 pass"]) => async () => ({ ok: true, evidence: ev });

test("signature: rejects missing/bad, accepts valid", async () => {
  const { op } = make();
  const raw = payload("status");
  assert.equal((await op.handleWebhook({ rawBody: raw, headers: {}, now: T0 })).status, 401);
  assert.equal((await op.handleWebhook({ rawBody: raw, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) }, now: T0 })).status, 401);
  assert.equal(verifyMetaSignature(raw, sign(raw), SECRET), true);
  assert.equal(verifyMetaSignature(raw, sign(raw), ""), false);
  assert.equal(op.store.list().length, 0);
});

test("unverified sender: no job, no reply, audited", async () => {
  const { op, sent, post } = make();
  const r = await post("status", { from: STRANGER });
  assert.equal(r.body.results[0].rejected, "unverified_sender");
  assert.equal(op.store.list().length, 0);
  assert.equal(sent.length, 0);
  assert.ok(op.store.audit.some((a) => a.ev === "rejected_sender"));
});

test("no/expired/inactive owner session rejects even the owner number", async () => {
  for (const session of [null, { phone: "+" + OWNER, active: false, expiresAt: T0 + 1e9 }, { phone: "+" + OWNER, active: true, expiresAt: T0 - 1 }]) {
    const { op, post } = make({ session });
    const r = await post("status");
    assert.equal(r.body.results[0].rejected, "unverified_sender");
    assert.equal(op.store.list().length, 0);
  }
});

test("other phone_number_id is ignored", async () => {
  const { op, post } = make();
  const r = await post("status", { pnid: "OTHER" });
  assert.equal(r.body.results[0].ignored, "other_number");
  assert.equal(op.store.list().length, 0);
});

test("duplicate delivery of same wamid creates one job and one reply", async () => {
  const { op, sent, post } = make();
  await post("اختبر المشروع", { id: "wamid.DUP" });
  await post("اختبر المشروع", { id: "wamid.DUP" });
  assert.equal(op.store.list().length, 1);
  assert.equal(sent.length, 1);
});

test("classification: safe, sensitive (every category), unknown, compound fails closed", () => {
  assert.equal(classifyCommand("status").klass, "safe");
  assert.equal(classifyCommand("اختبر PR 92").kind, "run_tests");
  assert.equal(classifyCommand("حلل الأخطاء").kind, "analyze");
  const sens = { merge: "merge PR 92", deploy: "deploy to production", production_write: "run the migration", oauth: "اربط حساب Google OAuth",
    social_publish: "انشر الفيديو على تيك توك", delete: "احذف الفروع القديمة", spend: "ادفع اشتراك Supabase", workers_change: "فعّل الوركر" };
  for (const [kind, text] of Object.entries(sens)) assert.ok(classifyCommand(text).kinds?.includes(kind), `${kind}: ${text}`);
  assert.equal(classifyCommand("run tests then merge").klass, "sensitive");
  assert.equal(classifyCommand("اختبر ثم ادمج").klass, "sensitive");
  assert.equal(classifyCommand("هاي").klass, "unknown");
  assert.equal(classifyCommand("").klass, "invalid");
});

test("safe job auto-runs, reports success only with evidence", async () => {
  const { op, sent, post } = make({ executors: { run_tests: ok() } });
  const r = await post("run tests on branch x");
  const job = op.store.get(r.body.results[0].jobId);
  assert.equal(job.state, "queued");
  await op.runOnce(T0 + 1000);
  assert.equal(job.state, "succeeded");
  assert.match(sent.at(-1).text, /تم التحقق/);
  assert.match(sent.at(-1).text, /10\/10/);
  assert.ok(!sent.slice(0, -1).some((m) => /تم التحقق/.test(m.text)), "no success wording before completion");
});

test("executor claiming success without evidence is unverified, never 'succeeded'", async () => {
  const { op, sent, post } = make({ executors: { run_tests: async () => ({ ok: true, evidence: [" ", ""] }) } });
  const r = await post("run tests");
  await op.runOnce(T0 + 1000);
  assert.equal(op.store.get(r.body.results[0].jobId).state, "unverified");
  assert.ok(!sent.some((m) => /تم التحقق/.test(m.text)));
  assert.match(sent.at(-1).text, /بدون دليل/);
});

test("sensitive: not executed without approval; approval is job-specific, one-time, owner-only", async () => {
  let ran = 0;
  const { op, sent, post } = make({ executors: { merge: async () => { ran++; return { ok: true, evidence: ["merged (mock)"] }; } } });
  const r = await post("merge PR 92", { id: "wamid.M1" });
  const job = op.store.get(r.body.results[0].jobId);
  assert.equal(job.state, "awaiting_approval");
  await op.runOnce(T0 + 1000);
  assert.equal(ran, 0);
  assert.equal(job.state, "awaiting_approval");
  assert.match(sent.at(-1).text, /وافق [A-Z0-9]{6}/);
  // generic yes, stranger approval, wrong code do nothing
  await post("نعم موافق", { id: "wamid.A1" });
  await post(`وافق ${job.approval.code}`, { id: "wamid.A2", from: STRANGER });
  await post("وافق AAAAAA", { id: "wamid.A3" });
  await op.runOnce(T0 + 2000);
  assert.equal(ran, 0);
  assert.equal(job.state, "awaiting_approval");
  // a command cannot approve itself
  const self = await post("merge PR 93 وافق ABCDEF", { id: "wamid.S1" });
  assert.equal(op.store.get(self.body.results[0].jobId).state, "awaiting_approval");
  // real approval
  await post(`approve ${job.approval.code}`, { id: "wamid.A4" }, T0 + 3000);
  assert.equal(job.state, "queued");
  await op.runOnce(T0 + 4000);
  assert.equal(ran, 1);
  assert.equal(job.state, "succeeded");
  // reuse of the same code does nothing
  await post(`approve ${job.approval.code}`, { id: "wamid.A5" }, T0 + 5000);
  await op.runOnce(T0 + 6000);
  assert.equal(ran, 1);
});

test("approval for one job does not authorize another", async () => {
  let ran = [];
  const { op, post } = make({ executors: { merge: async (j) => { ran.push(j.id); return { ok: true, evidence: ["ok"] }; }, deploy: async (j) => { ran.push(j.id); return { ok: true, evidence: ["ok"] }; } } });
  const a = op.store.get((await post("merge PR 1", { id: "w1" })).body.results[0].jobId);
  const b = op.store.get((await post("deploy site", { id: "w2" })).body.results[0].jobId);
  await post(`approve ${a.approval.code}`, { id: "w3" });
  await op.drain(() => T0 + 5000);
  assert.deepEqual(ran, [a.id]);
  assert.equal(b.state, "awaiting_approval");
});

test("tampered job after approval is refused at the gate", async () => {
  let ran = 0;
  const { op, post } = make({ executors: { merge: async () => { ran++; return { ok: true, evidence: ["x"] }; } } });
  const a = op.store.get((await post("merge PR 1", { id: "w1" })).body.results[0].jobId);
  await post(`approve ${a.approval.code}`, { id: "w2" });
  a.text = "merge PR 999";
  await op.runOnce(T0 + 2000);
  assert.equal(ran, 0);
  assert.equal(a.state, "failed");
  assert.equal(a.error, "approval_required");
});

test("approval expires; reject works", async () => {
  const { op, post } = make({ executors: { merge: ok(["x"]) } });
  const a = op.store.get((await post("merge A", { id: "w1" })).body.results[0].jobId);
  await post(`approve ${a.approval.code}`, { id: "w2" }, T0 + 31 * 60_000);
  assert.equal(a.state, "expired");
  const b = op.store.get((await post("delete old branches", { id: "w3" })).body.results[0].jobId);
  await post(`ارفض ${b.approval.code}`, { id: "w4" });
  assert.equal(b.state, "rejected");
});

test("retries with backoff then dead-letter; non-retryable fails once", async () => {
  let calls = 0;
  const { op, sent, post } = make({ executors: { run_tests: async () => { calls++; return { ok: false, error: "flaky" }; }, analyze: async () => ({ ok: false, error: "bad input", retryable: false }) } });
  const j = op.store.get((await post("run tests", { id: "w1" })).body.results[0].jobId);
  await op.runOnce(T0 + 1000);
  assert.equal(j.state, "retry_wait");
  assert.equal(j.nextRunAt, T0 + 1000 + 5000);
  assert.equal(await op.runOnce(T0 + 2000), null, "not due yet");
  await op.runOnce(T0 + 6000);
  assert.equal(j.nextRunAt, T0 + 6000 + 10000);
  await op.runOnce(T0 + 16000);
  assert.equal(j.state, "dead_letter");
  assert.equal(calls, 3);
  assert.match(sent.at(-1).text, /الطابور الميت/);
  const k = op.store.get((await post("analyze logs", { id: "w2" })).body.results[0].jobId);
  await op.runOnce(T0 + 20000);
  assert.equal(k.state, "failed");
  assert.equal(k.attempts, 1);
});

test("executor hang hits timeout and retries", async () => {
  const { op, post } = make({ storeOpts: { timeoutMs: 30 }, executors: { run_tests: () => new Promise(() => {}) } });
  const j = op.store.get((await post("run tests", { id: "w1" })).body.results[0].jobId);
  await op.runOnce(T0 + 1000);
  assert.equal(j.state, "retry_wait");
  assert.equal(j.error, "timeout");
});

test("lost worker: expired lease is swept and requeued; heartbeat extends lease and reports health", async () => {
  const { op, post } = make({ executors: { run_tests: ok() } });
  const j = op.store.get((await post("run tests", { id: "w1" })).body.results[0].jobId);
  op.store.claim("dead-worker", T0 + 1000);
  assert.equal(j.state, "running");
  op.store.heartbeat("dead-worker", T0 + 30_000);
  assert.equal(op.store.sweep(T0 + 61_000).length, 0, "heartbeat extended lease");
  assert.equal(op.store.sweep(T0 + 30_000 + 60_001).length, 1);
  assert.equal(j.state, "retry_wait");
  assert.equal(op.store.health(T0 + 30_000 + 60_001).workerAlive, true);
  assert.equal(op.store.health(T0 + 30_000 + 200_000).workerAlive, false);
});

test("sensitive kind with no executor registered goes to dead_letter after approval, never 'succeeded'", async () => {
  const { op, post } = make();
  const a = op.store.get((await post("deploy to production", { id: "w1" })).body.results[0].jobId);
  await post(`approve ${a.approval.code}`, { id: "w2" });
  await op.runOnce(T0 + 2000);
  assert.equal(a.state, "dead_letter");
  assert.equal(a.error, "no_executor_registered");
});

test("window closed and missing sender: nothing is sent, outbox says why", async () => {
  const noSender = make({ sender: null, executors: { run_tests: ok() } });
  await noSender.post("run tests");
  assert.equal(noSender.op.outbox.at(-1).status, "not_sent");
  assert.equal(noSender.op.outbox.at(-1).error, "sender_not_configured");
  const failing = make({ sender: async () => ({ ok: false, error: "boom" }), executors: { run_tests: ok() } });
  await failing.post("run tests");
  assert.equal(failing.op.outbox.at(-1).status, "failed");
  const w = make({ executors: { run_tests: ok() } });
  await w.post("run tests");
  w.sent.length = 0;
  const j = w.op.store.list()[0];
  await w.op.say(j, T0 + 25 * 3600_000);
  assert.equal(w.op.outbox.at(-1).status, "window_closed");
  assert.equal(w.sent.length, 0);
});

test("unknown text and non-text create no runnable work", async () => {
  const { op, post, sent } = make();
  const r = await post("هاي");
  assert.equal(op.store.get(r.body.results[0].jobId).state, "needs_clarification");
  await post("", { id: "w9", type: "image" });
  assert.equal(op.store.list((j) => j.state === "queued").length, 0);
  assert.match(sent.at(-1).text, /نصية فقط/);
});

test("parseApproval is strict", () => {
  assert.equal(parseApproval("وافق ab12cd").code, "AB12CD");
  assert.equal(parseApproval("وافق على كل شيء"), null);
  assert.equal(parseApproval("approve ABC123 and merge everything"), null);
});

test("END TO END over real HTTP with mock WhatsApp payloads and test tenant", async () => {
  const calls = [];
  const { op, sent, tenant } = make({ executors: {
    run_tests: async (job) => { calls.push(job.id); return { ok: true, evidence: ["npm test: 115/115 pass (mock)"] }; },
    merge: async (job) => { calls.push(job.id); return { ok: true, evidence: ["merge commit abc123 (mock)"] }; } } });
  const server = http.createServer(createOperatorHttpHandler(op));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/operator/whatsapp`;
  const send = (text, extra = {}) => { const raw = payload(text, { ...extra, ts: Date.now() }); return fetch(base, { method: "POST", body: raw, headers: { "x-hub-signature-256": extra.badSig ? "sha256=" + "1".repeat(64) : sign(raw) } }).then(async (r) => ({ status: r.status, body: await r.json() })); };
  try {
    assert.equal(await (await fetch(`${base}?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=987`)).text(), "987");
    assert.equal((await fetch(`${base}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=987`)).status, 403);
    assert.equal((await send("status", { badSig: true })).status, 401);
    assert.equal((await send("run tests", { from: STRANGER, id: "e2e-s" })).body.results[0].rejected, "unverified_sender");
    assert.equal(sent.length, 0);

    const r1 = await send("run tests for PR 92", { id: "e2e-1" });
    const j1 = op.store.get(r1.body.results[0].jobId);
    await op.drain(() => Date.now());
    assert.equal(j1.state, "succeeded");

    const r2 = await send("merge PR 92", { id: "e2e-2" });
    const j2 = op.store.get(r2.body.results[0].jobId);
    await op.drain(() => Date.now());
    assert.equal(j2.state, "awaiting_approval");
    assert.deepEqual(calls, [j1.id]);
    await send(`وافق ${j2.approval.code}`, { id: "e2e-3" });
    await op.drain(() => Date.now());
    assert.equal(j2.state, "succeeded");
    assert.deepEqual(calls, [j1.id, j2.id]);

    const texts = sent.map((m) => m.text);
    assert.ok(sent.every((m) => m.to === tenant.getOwnerSession().phone));
    assert.ok(texts.some((t) => /وافق [A-Z0-9]{6}/.test(t)));
    assert.equal(texts.filter((t) => /تم التحقق/.test(t)).length, 2);
    assert.equal(op.store.health(Date.now()).workerAlive, true);
  } finally { server.close(); }
});
