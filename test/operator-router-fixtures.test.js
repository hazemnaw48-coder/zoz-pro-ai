// Router fixtures on the operator core: owner commands, approval isolation, restart persistence of dedupe, malformed payloads, expired session. Synthetic, MOCK sender.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createOperator } from "../src/operator/operator.js";
import { openFileJobStore } from "../src/operator/store-file.js";

const OWNER = "15550001111", CUST = "15559990000", PN = "FIX_PN", SECRET = "fix-secret", T0 = Date.parse("2026-12-01T10:00:00Z");
const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const body = (messages, extra = {}) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: PN }, messages, ...extra } }] }] });
const m = (id, from, text, type = "text") => ({ id, from, type, timestamp: String(Math.floor(T0 / 1000)), ...(type === "text" ? { text: { body: text } } : {}) });
function make(file, session) {
  const sent = [];
  const tenant = { tenantId: "t", phoneNumberId: PN, appSecret: SECRET, verifyToken: "v", getOwnerSession: () => session === undefined ? { phone: "+" + OWNER, active: true, expiresAt: T0 + 1e9 } : session };
  const op = createOperator({ tenant, executors: { status: async () => ({ ok: true, evidence: ["ok"] }) }, sender: async (x) => { sent.push(x); return { ok: true, providerMessageId: "m" + sent.length }; }, store: openFileJobStore(file) });
  const post = (raw, now = T0) => op.handleWebhook({ rawBody: raw, headers: { "x-hub-signature-256": sign(raw) }, now });
  return { op, sent, post };
}
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "op-fx-")), "s.json");

test("sensitive owner command waits for approval; a customer cannot approve or reject it; the owner can", async () => {
  const { op, post, sent } = make(tmp());
  const r = await post(body([m("o1", OWNER, "deploy production")]));
  const jobId = r.body.results[0].jobId; const job = op.store.get(jobId);
  assert.equal(job.state, "awaiting_approval");
  const code = job.approval.code;
  const sentBefore = sent.length;
  await post(body([m("c1", CUST, `approve ${code}`), m("c2", CUST, `approve ${jobId} ${code}`), m("c3", CUST, `reject ${code}`)]));
  assert.equal(op.store.get(jobId).state, "awaiting_approval", "customer lane cannot decide approvals");
  assert.equal(op.store.get(jobId).approval.status, "pending");
  assert.equal(sent.length, sentBefore, "no reply to the customer");
  await post(body([m("o2", OWNER, `reject ${code}`)]));
  assert.notEqual(op.store.get(jobId).state, "awaiting_approval", "the owner's own decision is honoured");
});

test("restart: route dedupe, counters and owner job dedupe survive a store reload", async () => {
  const f = tmp(); let a = make(f);
  await a.post(body([m("c1", CUST, "hello"), m("o1", OWNER, "status")]));
  await a.op.drain(() => T0);
  await a.op.store.flush?.(); a.op.store.close?.();
  const b = make(f);
  const r = await b.post(body([m("c1", CUST, "hello"), m("o1", OWNER, "status")]));
  assert.equal(r.body.results[0].duplicate, true, "customer replay after restart is a duplicate");
  assert.equal(r.body.results[1].duplicate, true, "owner replay after restart is a duplicate");
  assert.equal(b.op.store.list().length, 1);
  const s = b.op.router.summary(); assert.equal(s.counts.customer.received, 1); assert.equal(s.counts.customer.duplicate, 1);
});

test("owner non-text message gets the text-only reply and no job; customer non-text is recorded silently", async () => {
  const { op, post, sent } = make(tmp());
  await post(body([m("o1", OWNER, "", "image")]));
  assert.equal(op.store.list().length, 0); assert.equal(sent.length, 1, "owner told text-only");
  await post(body([m("c1", CUST, "", "image"), m("c2", CUST, "", "audio")]));
  assert.equal(sent.length, 1, "nothing sent to the customer");
  assert.equal(op.router.summary().counts.customer.received, 2);
});

test("malformed / hostile payloads: no crash, no job, no reply", async () => {
  const { op, post, sent } = make(tmp());
  const cases = [JSON.stringify({}), JSON.stringify({ object: "page", entry: [] }), JSON.stringify({ object: "whatsapp_business_account" }),
    JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages" }] }] }),
    JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "message_template_status_update", value: {} }] }] }),
    body([{ from: OWNER, type: "text", text: { body: "status" } }]),            // no id
    body([m("x1", OWNER, "status")], { statuses: [{}] })];                       // status without id
  for (const raw of cases) assert.equal((await post(raw)).status, 200);
  assert.equal(op.store.list().filter((j) => j.text !== "status").length, 0);
  assert.ok(op.store.list().length <= 1, "only the one well-formed owner message can create a job");
  assert.equal(sent.length <= 2, true);
});

test("expired owner session: the owner number is routed as customer (no job, no reply)", async () => {
  const { op, post, sent } = make(tmp(), { phone: "+" + OWNER, active: true, expiresAt: T0 - 1 });
  const r = await post(body([m("o1", OWNER, "status")]));
  assert.equal(r.body.results[0].route, "customer");
  assert.equal(op.store.list().length, 0); assert.equal(sent.length, 0);
});

test("one payload mixing owner, customer and status events: each lane handled independently, owner job unaffected", async () => {
  const { op, post } = make(tmp());
  const raw = body([m("c1", CUST, "status"), m("o1", OWNER, "status"), m("c2", CUST, "deploy production")], { statuses: [{ id: "wamid.s1", status: "sent", recipient_id: CUST }] });
  const r = await post(raw);
  assert.deepEqual(r.body.results.map((x) => x.route), ["customer", "owner_command", "customer", "delivery_status"]);
  assert.equal(op.store.list().length, 1); assert.equal(op.store.list()[0].kind, "status");
});
