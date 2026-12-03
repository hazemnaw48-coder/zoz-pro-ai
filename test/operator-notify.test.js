// ZOZ -> consumer notification outbox. Local. The consumer is SIMULATED (not Instinct). Pull polling is not instant push.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobStore } from "../src/operator/queue.js";
import { openFileJobStore } from "../src/operator/store-file.js";
import { createNotifier, verifyNotification } from "../src/operator/notify.js";
import { createSimulatedConsumer, SIM_LABEL } from "../src/operator/sim-consumer.js";
import { exportBundle } from "../src/operator/export.js";

const SECRET = "notify-secret-test";
const mkJob = (s, kind, key) => s.create({ tenantId: "t", idempotencyKey: key, text: "SECRET COMMAND TEXT", klass: "safe", kind, state: "queued", now: Date.now() }).job;

test("events become signed, idempotent notifications; tampering and wrong secrets fail; no command text leaks", () => {
  const store = new JobStore(), nf = createNotifier(store, { secret: SECRET });
  const j = mkJob(store, "status", "k"); assert.equal(nf.list().length, 0, "creation of a safe job is not a notification");
  store.setState(j, "running", Date.now()); store.complete(j, { ok: true, evidence: ["jobs ok"], provider: "p" }, Date.now());
  store.setState(j, "succeeded", Date.now());   // duplicate terminal state event: same dedupe key
  assert.equal(nf.list().length, 1);
  const [w] = nf.lease(Date.now());
  assert.ok(verifyNotification(SECRET, w)); assert.ok(!verifyNotification("other", w));
  assert.ok(!verifyNotification(SECRET, { ...w, body: w.body.replace("succeeded", "failed") }), "tampered body");
  assert.ok(!w.body.includes("SECRET COMMAND TEXT")); assert.equal(JSON.parse(w.body).evidence, "jobs ok");
  const sens = store.create({ tenantId: "t", idempotencyKey: "m", text: "merge PR 1", klass: "sensitive", kind: "merge", state: "awaiting_approval", now: Date.now() }).job;
  assert.ok(nf.list().some((n) => n.type === "approval_needed") && sens);
  
});

test("push transport: retries with exponential backoff, redelivery when unacked, dead-letter after maxAttempts, replay, idempotent ack", async () => {
  const store = new JobStore(), nf = createNotifier(store, { secret: SECRET, maxAttempts: 4, backoffBaseMs: 1000, ackTimeoutMs: 5000 });
  const T = 1_000_000; nf.enqueue("ops_alert", { event: "budget_alert" }, "d1", T);
  const id = nf.list()[0].id; let fails = 2, delivered = [];
  const transport = { deliver: async (w) => { if (fails-- > 0) return { ok: false, error: "down" }; delivered.push(w.id); return { ok: true }; } };
  await nf.dispatch(transport, T);            // attempt 1 fails -> retry at +1000
  assert.equal(nf.list()[0].state, "pending"); assert.equal(nf.list()[0].nextAttemptAt, T + 1000);
  await nf.dispatch(transport, T + 500); assert.equal(nf.list()[0].attempts, 1, "not due yet");
  await nf.dispatch(transport, T + 1000);     // attempt 2 fails -> +2000
  assert.equal(nf.list()[0].nextAttemptAt, T + 1000 + 2000);
  await nf.dispatch(transport, T + 3000);     // attempt 3 ok -> delivered, waiting for ack
  assert.deepEqual(delivered, [id]); assert.equal(nf.list()[0].state, "delivered");
  await nf.dispatch(transport, T + 8000);     // unacked past ackTimeout -> redelivered (attempt 4)
  assert.equal(delivered.length, 2); assert.equal(nf.list()[0].attempts, 4);
  await nf.dispatch(transport, T + 14000);    // still unacked, attempts exhausted -> dead letter
  assert.equal(nf.list()[0].state, "dead"); assert.ok(store.events.some((e) => e.type === "notification_dead"));
  assert.equal(nf.ack(id, {}, T + 15000).error, "dead_letter_replay_first");
  assert.equal(nf.replay("N-9999").error, "not_found");
  assert.ok(nf.replay(id, T + 16000).ok); assert.equal(nf.list()[0].attempts, 0);
  await nf.dispatch(transport, T + 16000);
  assert.ok(nf.ack(id, { result: { status: "ok", note: "done" }, consumer: "c" }, T + 16100).ok);
  assert.equal(nf.ack(id, {}, T + 16200).duplicate, true, "ack is idempotent");
  assert.equal(nf.replay(id).error, "only_dead_letters_can_be_replayed");
  const h = nf.health(T + 16300); assert.deepEqual(h.counts, { pending: 0, delivered_unacked: 0, acked: 1, dead: 0 }); assert.equal(h.consumer.alive, true);
  assert.equal(nf.health(T + 16300 + 10 * 60_000).consumer.alive, false, "heartbeat goes stale");
});

test("notifications survive a restart and are exported", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "op-nf-")), "s.json");
  let store = openFileJobStore(file); let nf = createNotifier(store, { secret: SECRET });
  nf.enqueue("job_update", { jobId: "J-1" }, "x", Date.now());
  store.close?.(); store = openFileJobStore(file); nf = createNotifier(store, { secret: SECRET });
  assert.equal(nf.list().length, 1); assert.equal(nf.enqueue("job_update", { jobId: "J-1" }, "x").duplicate, true);
  assert.equal(exportBundle(store).tables.meta.notify.items.length, 1); store.close?.();
});

test("full HTTP cycle: ZOZ event -> signed notification -> SIMULATED consumer polls, verifies, handles, acks with result -> measured; dead-letter + replay over HTTP", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "op-nfe-"));
  Object.assign(process.env, { ZOZ_DATA_DIR: dir, ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1", ZOZ_OPERATOR_WORKER_INTERVAL_MS: "100",
    META_WHATSAPP_APP_SECRET: "s", META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: "PN", ZOZ_OPERATOR_OWNER_PHONE: "+15550001111",
    ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z", ZOZ_OPERATOR_NOTIFY_SECRET: SECRET, ZOZ_OPERATOR_NOTIFY_ACK_TIMEOUT_MS: "300", ZOZ_OPERATOR_NOTIFY_MAX_ATTEMPTS: "2" });
  delete process.env.META_WHATSAPP_ACCESS_TOKEN;
  const { server } = await import("../src/server.js"); const { resetOperatorForTests } = await import("../src/operator/mount.js");
  const { createHmac } = await import("node:crypto"); resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok", "content-type": "application/json" };
  try {
    assert.equal((await fetch(base + "/operator/notifications/pull", { method: "POST", body: "{}" })).status, 401);
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN" }, messages: [{ id: "wamid.N1", from: "15550001111", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "status" } }] } }] }] });
    const t0 = Date.now();
    await fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "s").update(raw).digest("hex") } });
    const sim = createSimulatedConsumer({ base, token: "tok", secret: SECRET });
    let n = 0; for (let i = 0; i < 50 && !n; i++) { await new Promise((r) => setTimeout(r, 200)); n = await sim.pollOnce(); }
    assert.ok(n >= 1, "consumer received a notification");
    const ev = (await (await fetch(base + "/operator/events?limit=500", { headers: B })).json()).events;
    const ts = (t, f = () => true) => ev.find((e) => e.type === t && f(e));
    const done = ts("job_state", (e) => e.state === "succeeded"), created = ts("notification_created"), deliv = ts("notification_delivered"), acked = ts("notification_acked");
    assert.ok(done.ts <= created.ts && created.ts <= deliv.ts && deliv.ts <= acked.ts, "ordered: processed < notification < delivered < acked");
    console.log(`# ${SIM_LABEL} cycle (ms from webhook): processed +${done.ts - t0}, notification created +${created.ts - t0}, pulled +${deliv.ts - t0}, acked +${acked.ts - t0} (poll 200 ms)`);
    const list = (await (await fetch(base + "/operator/notifications", { headers: B })).json()).notifications;
    assert.equal(list.find((x) => x.state === "acked").result.status, "ok");
    assert.equal((await (await fetch(base + "/operator/notifications/health", { headers: B })).json()).health.consumer.alive, true);
    // a consumer that never acks: redelivered, then dead-lettered, then replayed over HTTP
    const raw2 = raw.replace("wamid.N1", "wamid.N2");
    await fetch(base + "/operator/whatsapp", { method: "POST", body: raw2, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "s").update(raw2).digest("hex") } });
    await new Promise((r) => setTimeout(r, 400));
    const pull = async () => (await (await fetch(base + "/operator/notifications/pull", { method: "POST", headers: B, body: JSON.stringify({ consumer: "lazy" }) })).json()).items;
    assert.equal((await pull()).length, 1); await new Promise((r) => setTimeout(r, 350)); assert.equal((await pull()).length, 1, "redelivered (same id) after ack timeout");
    await new Promise((r) => setTimeout(r, 350)); assert.equal((await pull()).length, 0);
    const dead = (await (await fetch(base + "/operator/notifications?state=dead", { headers: B })).json()).notifications;
    assert.equal(dead.length, 1, "dead-lettered after maxAttempts without ack");
    assert.equal((await fetch(base + "/operator/notifications/replay", { method: "POST", headers: B, body: JSON.stringify({ id: dead[0].id }) })).status, 200);
    const again = await createSimulatedConsumer({ base, token: "tok", secret: SECRET }).pollOnce(); assert.equal(again, 1);
    assert.equal((await (await fetch(base + "/operator/notifications?state=dead", { headers: B })).json()).notifications.length, 0);
  } finally { server.close(); resetOperatorForTests(); delete process.env.ZOZ_OPERATOR_NOTIFY_SECRET; delete process.env.ZOZ_OPERATOR_WORKER_INTERVAL_MS; }
});
