// ZOZ link adapter (existing zoz-whatsapp-control + its tables) against a LOCAL FAKE PostgREST/Edge function. SIMULATED: no Supabase, no Meta, no customer data.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOperator } from "../src/operator/operator.js";
import { JobStore } from "../src/operator/queue.js";
import { createNotifier } from "../src/operator/notify.js";
import { createZozLink, createPostgrestDb, probeHealth, inboundTaskToHandoff, buildReplyDraft } from "../src/operator/zoz-link.js";

const mkTask = (n, over = {}) => ({ id: `task-${n}`, created_at: "2026-12-01T10:00:0" + n + "Z", input: { source: "whatsapp_inbound", source_message_id: `msg-${n}`, source_provider_message_id: `wamid.IN${n}`, conversation_id: `conv-${n}`, contact_id: `ct-${n}`, channel_id: "ch-1", sender_phone: "15557770000", customer_message: "synthetic customer text " + n, classification: "needs_context", received_at: "2026-12-01T10:00:00Z", external_actions_allowed: false, ...over } });
function fake(tasks = [mkTask(1), mkTask(2)]) {
  const state = { outbox: [], calls: [], fail: false };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks).toString();
    state.calls.push(`${req.method} ${req.url.split("?")[0]}`);
    const j = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith("/functions/v1/zoz-whatsapp-control?health=1")) return j(200, { ok: true, service: "zoz-whatsapp-control", server_ready: true, owner_auth_ready: true, meta_webhook_ready: false, meta_send_ready: false, default_mode: "draft_only", emergency_stop_default: true });
    if (!/^Bearer fake-key$/.test(req.headers.authorization ?? "") || req.headers.apikey !== "fake-key") return j(401, { message: "bad key" });
    if (state.fail) return j(500, {});
    if (req.method === "GET" && req.url.startsWith("/rest/v1/zoz_pro_company_tasks")) return j(200, tasks);
    if (req.method === "POST" && req.url.startsWith("/rest/v1/zoz_whatsapp_outbox")) { const row = JSON.parse(body); if (state.outbox.some((o) => o.idempotency_key === row.idempotency_key)) return j(201, []); state.outbox.push(row); return j(201, [row]); }
    j(404, {});
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, state, url: `http://127.0.0.1:${server.address().port}` })));
}
const make = () => { const store = new JobStore(); const notifier = createNotifier(store, { secret: "n" }); const op = createOperator({ tenant: { tenantId: "t", phoneNumberId: "P", appSecret: "s", getOwnerSession: () => null }, store }); return { op, store, notifier }; };

test("health probe reads the existing function's readiness booleans; unreachable host is reported, not thrown", async () => {
  const f = await fake();
  try {
    const h = await probeHealth({ baseUrl: f.url }); assert.equal(h.reachable, true); assert.equal(h.serverReady, true); assert.equal(h.metaWebhookReady, false); assert.equal(h.metaSendReady, false); assert.equal(h.defaultMode, "draft_only");
  } finally { f.server.close(); }
  const dead = await probeHealth({ baseUrl: "http://127.0.0.1:9", timeoutMs: 500 }); assert.equal(dead.reachable, false);
});

test("pump: reads queued inbound tasks (GET only), records them in the customer lane, hands to Instinct without the customer text or number, dedupes, creates no job and no WhatsApp message", async () => {
  const f = await fake(); const { op, store, notifier } = make();
  try {
    const link = createZozLink({ db: createPostgrestDb({ baseUrl: f.url, key: "fake-key" }), operator: op, notifier });
    const r1 = await link.pumpInbound(); assert.equal(r1.length, 2); assert.ok(r1.every((x) => x.notificationId));
    const r2 = await link.pumpInbound(); assert.ok(r2.every((x) => x.duplicate), "second pump: all duplicates");
    assert.equal(link.stats.pumped, 2); assert.equal(link.stats.duplicates, 2);
    assert.ok(f.state.calls.every((c) => c.startsWith("GET")), "read-only: only GET calls reached the ZOZ side");
    assert.equal(store.list().length, 0, "no job"); assert.equal(store.outbox.length, 0, "no WhatsApp message");
    const leased = notifier.lease(Date.now() + 10); assert.equal(leased.length, 2); const wire = JSON.stringify(leased.map((x) => x.body));
    assert.ok(!wire.includes("synthetic customer text") && !wire.includes("15557770000"), "handoff carries no customer text or number");
    assert.ok(wire.includes("wamid.IN1") && wire.includes("externalActionsAllowed"));
    assert.equal(op.router.summary().counts.customer.received, 2);
  } finally { f.server.close(); }
});

test("pump: invalid rows ignored; wrong key and server errors surface as errors, never as silent success", async () => {
  const f = await fake([{ id: "x", input: { source: "other" } }, { id: "y" }, mkTask(3)]); const { op, notifier } = make();
  try {
    const link = createZozLink({ db: createPostgrestDb({ baseUrl: f.url, key: "fake-key" }), operator: op, notifier });
    assert.equal((await link.pumpInbound()).length, 1); assert.equal(link.stats.invalid, 2);
    await assert.rejects(createZozLink({ db: createPostgrestDb({ baseUrl: f.url, key: "wrong" }), operator: op, notifier }).pumpInbound(), /postgrest_401/);
    f.state.fail = true; await assert.rejects(link.pumpInbound(), /postgrest_500/);
    assert.throws(() => createPostgrestDb({ baseUrl: f.url, key: "" }), /zoz_link_not_configured/);
  } finally { f.server.close(); }
});

test("result -> owner-approval draft in zoz_whatsapp_outbox: disabled by default, idempotent, never sent/approved, blocked by the external-comms kill switch", async () => {
  const f = await fake(); const { op } = make(); const db = createPostgrestDb({ baseUrl: f.url, key: "fake-key" });
  const h = inboundTaskToHandoff(mkTask(1));
  try {
    assert.deepEqual(await createZozLink({ db, operator: op }).submitResult({ handoff: h, text: "draft reply" }), { skipped: "writes_disabled" });
    assert.equal(f.state.outbox.length, 0);
    const link = createZozLink({ db, operator: op, allowWrites: true });
    const a = await link.submitResult({ handoff: h, text: "رد مقترح", ref: "J-0001" }); assert.equal(a.created, true);
    const row = f.state.outbox[0]; assert.equal(row.status, "draft"); assert.equal(row.requires_owner_approval, true); assert.equal(row.created_by, "agent"); assert.equal(row.channel_id, "ch-1"); assert.equal(row.idempotency_key, "operator:wamid.IN1:J-0001");
    const b = await link.submitResult({ handoff: h, text: "رد مقترح", ref: "J-0001" }); assert.equal(b.duplicate, true); assert.equal(f.state.outbox.length, 1);
    op.store.meta.kill = { all: false, scheduler: false, externalComms: true, providers: {}, agents: {} };
    assert.deepEqual(await link.submitResult({ handoff: h, text: "x", ref: "J-0002" }), { skipped: "external_comms_killed" });
    assert.throws(() => buildReplyDraft({ handoff: h, text: "" }), /text_1_to_1000/); assert.throws(() => buildReplyDraft({ handoff: { ...h, channelId: null }, text: "x" }), /handoff_missing_ids/);
  } finally { f.server.close(); }
});

test("HTTP mount: /operator/zoz-link/pump and /health are bearer-only and 404 when the link env is absent; readiness names the link state", async () => {
  const f = await fake();
  Object.assign(process.env, { ZOZ_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "op-zl-")), ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1", META_WHATSAPP_APP_SECRET: "s", META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: "P",
    ZOZ_OPERATOR_OWNER_PHONE: "+15550001111", ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z", ZOZ_OPERATOR_NOTIFY_SECRET: "ns" });
  delete process.env.ZOZ_LINK_SUPABASE_URL; delete process.env.ZOZ_LINK_SUPABASE_KEY; delete process.env.ZOZ_LINK_ALLOW_DRAFTS;
  const { server } = await import("../src/server.js"); const { resetOperatorForTests } = await import("../src/operator/mount.js");
  resetOperatorForTests(); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok" };
  try {
    assert.equal((await fetch(base + "/operator/zoz-link/pump", { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(base + "/operator/zoz-link/pump", { method: "POST", body: "{}", headers: B })).status, 404, "not configured => 404");
    assert.equal((await (await fetch(base + "/operator/readiness", { headers: B })).json()).zozLink, "not configured");
    process.env.ZOZ_LINK_SUPABASE_URL = f.url; process.env.ZOZ_LINK_SUPABASE_KEY = "fake-key";
    const rd = await (await fetch(base + "/operator/readiness", { headers: B })).json(); assert.equal(rd.zozLink, "configured (read-only)"); assert.ok(!JSON.stringify(rd).includes("fake-key"));
    const p = await (await fetch(base + "/operator/zoz-link/pump", { method: "POST", body: "{}", headers: B })).json(); assert.equal(p.results.length, 2);
    const h = await (await fetch(base + "/operator/zoz-link/health", { headers: B })).json(); assert.equal(h.serverReady, true); assert.equal(h.metaWebhookReady, false);
  } finally { server.close(); resetOperatorForTests(); delete process.env.ZOZ_LINK_SUPABASE_URL; delete process.env.ZOZ_LINK_SUPABASE_KEY; f.server.close(); }
});
