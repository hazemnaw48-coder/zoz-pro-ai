// Outbound retry/backoff/dead-letter, delivery-receipt correlation, request->result correlation ids, and the Instinct carrier contract.
// LOCAL/SIMULATED: mock senders and synthetic Meta payloads. Nothing here touches WhatsApp.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createOperator } from "../src/operator/operator.js";
import { JobStore } from "../src/operator/queue.js";

const OWNER = "15550001111", PN = "OBX", SECRET = "obx", T0 = Date.parse("2026-12-01T10:00:00Z");
const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const body = (id, text) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: PN }, messages: [{ id, from: OWNER, type: "text", timestamp: String(Math.floor(T0 / 1000)), text: { body: text } }] } }] }] });
const statusBody = (id, status) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: PN }, statuses: [{ id, status, recipient_id: OWNER }] } }] }] });
function make(sender) {
  const tenant = { tenantId: "t", phoneNumberId: PN, appSecret: SECRET, verifyToken: "v", getOwnerSession: () => ({ phone: "+" + OWNER, active: true, expiresAt: T0 + 1e9 }) };
  const op = createOperator({ tenant, executors: { status: async () => ({ ok: true, evidence: ["ok"] }) }, sender, store: new JobStore() });
  const post = (raw, now = T0) => op.handleWebhook({ rawBody: raw, headers: { "x-hub-signature-256": sign(raw) }, now });
  return { op, post };
}

test("outbound: failed send retries with backoff, then dead-letters after 4 attempts; nothing retries forever", async () => {
  let calls = 0; const sender = async () => { calls++; return { ok: false, error: "meta_send_http_500" }; };
  const { op, post } = make(sender);
  await post(body("m1", "status")); await op.drain(() => T0);
  const e = () => op.store.outbox.filter((x) => x.jobId === "J-0001");
  assert.ok(e().every((x) => x.status === "failed" && x.attempts === 1 && x.nextAttemptAt > T0), "first failure scheduled for retry");
  const before = calls; await op.retryOutbox(T0 + 1000); assert.equal(calls, before, "not due yet: no resend");
  let t = T0;
  for (const step of [60_000, 200_000, 700_000, 700_000]) { t += step; await op.retryOutbox(t); }
  assert.ok(e().every((x) => x.status === "dead_letter" && x.attempts === 4), "dead-letter after 4 attempts: " + JSON.stringify(e().map((x) => [x.status, x.attempts])));
  const settled = calls; await op.retryOutbox(t + 1e7); assert.equal(calls, settled, "dead-lettered entries are never resent");
  assert.ok(op.store.events.some((x) => x.type === "outbox_dead_letter"), "audit event written");
});

test("outbound: a transient failure that recovers ends as sent; correlation id ties request to result", async () => {
  let n = 0; const sender = async () => (++n <= 2 ? { ok: false, error: "meta_send_http_503" } : { ok: true, providerMessageId: "wamid.OUT" + n });
  const { op, post } = make(sender);
  await post(body("req-77", "status")); await op.drain(() => T0);
  await op.retryOutbox(T0 + 60_000); await op.retryOutbox(T0 + 300_000);
  const sent = op.store.outbox.filter((x) => x.status === "sent");
  assert.ok(sent.length >= 1 && sent.every((x) => x.attempts >= 1));
  assert.ok(op.store.outbox.every((x) => x.correlationId === "t:req-77"), "every outbox entry carries the inbound message id as correlationId");
  assert.equal(op.store.get("J-0001").idempotencyKey, "t:req-77");
});

test("delivery receipts (signed synthetic Meta statuses) update the matching outbox entry; unknown ids match nothing; failed re-queues the send", async () => {
  let n = 0; const sender = async () => ({ ok: true, providerMessageId: "wamid.R" + ++n });
  const { op, post } = make(sender);
  await post(body("m1", "status")); await op.drain(() => T0);
  const first = op.store.outbox.find((x) => x.providerMessageId);
  await post(statusBody(first.providerMessageId, "delivered")); await post(statusBody(first.providerMessageId, "read")); await post(statusBody(first.providerMessageId, "delivered"));
  assert.equal(first.deliveryStatus, "read", "monotonic: a late 'delivered' does not downgrade 'read'");
  const un = await post(statusBody("wamid.UNKNOWN", "delivered")); assert.equal(un.status, 200);
  assert.equal(op.store.outbox.filter((x) => x.deliveryStatus).length, 1);
  await post(statusBody(first.providerMessageId, "failed"));
  assert.equal(first.status, "failed"); assert.equal(first.error, "provider_reported_failed");
  const calls = n; await op.retryOutbox(T0 + 1000); assert.ok(n > calls, "provider-reported failure is retried");
});

// ---- carrier contract (the Instinct-to-ZOZ direction over the existing WhatsApp line; runs in the Instinct sandbox) ----
const carrier = (input, dir) => { const r = spawnSync("node", ["scripts/operator-carrier.mjs"], { input: JSON.stringify(input), env: { ...process.env, CARRIER_STATE_DIR: dir, CARRIER_OWNER_PHONE: "+" + OWNER }, encoding: "utf8" }); return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout.trim().split("\n").pop()) : null }; };

test("carrier: safe relayed command -> job -> result text for the owner; labelled sandbox-local; duplicate relay returns the same result without re-running", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carrier-"));
  const a = carrier({ relayId: "wamid.OWNER1", text: "status" }, dir);
  assert.equal(a.code, 0); assert.equal(a.out.contract, "zoz-carrier/1"); assert.match(a.out.label, /NOT_ZOZ_HOST_NOT_META/);
  assert.equal(a.out.state, "succeeded"); assert.equal(a.out.correlationId, "zoz-owner:ingest:instinct_carrier:wamid.OWNER1");
  assert.ok(a.out.replyText.includes(a.out.jobId) && a.out.evidence.length > 0); assert.equal(a.out.outboundMockAdapter, "MOCK_ADAPTER_NOT_WHATSAPP");
  const b = carrier({ relayId: "wamid.OWNER1", text: "status" }, dir);
  assert.equal(b.out.duplicate, true); assert.equal(b.out.jobId, a.out.jobId); assert.equal(b.out.replyText, a.out.replyText);
});

test("carrier: sensitive, unknown and approval text are refused and never queued; bad input exits 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carrier-"));
  for (const text of ["deploy production", "merge the PR", "approve ABC123", "طيّر لي الطيارة"]) {
    const r = carrier({ relayId: "wamid.S" + text.length, text }, dir);
    assert.equal(r.out.state, "refused_not_safe", text); assert.equal(r.out.jobId, undefined);
  }
  assert.equal(carrier({ text: "status" }, dir).code, 2);
  assert.equal(carrier({ relayId: "x" }, dir).code, 2);
});
