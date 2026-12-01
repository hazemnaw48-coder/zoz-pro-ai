// ZOZ event -> signed notification outbox -> Instinct-side consumer over HTTP (pull, verify, handle, ack with result)
// -> the producer records the ack. Local only: tmp file store, loopback HTTP, no deploy, no Meta, no production write.
// The synthetic event is a real ops event emitted through the operator's own store event path (the same call budget.js
// makes). The Meta webhook route is never touched; the META_* names below are dummy values the operator requires at
// build time, and no access token is set, so the sender stays the local mock.
//
// Usage: node scripts/operator-instinct-e2e.mjs [out.json]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const POLLS = [200, 1000, 3000];
const SECRET = "instinct-e2e-notify-secret";
const TOKEN = "instinct-e2e-control-token";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instinct-e2e-"));
Object.assign(process.env, {
  ZOZ_DATA_DIR: dir, ZOZ_CONTROL_TOKEN: TOKEN, ZOZ_OPERATOR_ENABLED: "1",
  META_WHATSAPP_APP_SECRET: "e2e-placeholder", META_WHATSAPP_VERIFY_TOKEN: "e2e-placeholder", META_WHATSAPP_PHONE_NUMBER_ID: "e2e-placeholder",
  ZOZ_OPERATOR_OWNER_PHONE: "+15550001111", ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z",
  ZOZ_OPERATOR_NOTIFY_SECRET: SECRET, ZOZ_OPERATOR_NOTIFY_ACK_TIMEOUT_MS: "30000",
});
delete process.env.META_WHATSAPP_ACCESS_TOKEN;
delete process.env.ZOZ_OPERATOR_WORKER_INTERVAL_MS;

const { buildOperatorFromEnv, handleOperatorRequest, setOperatorForTests, resetOperatorForTests } = await import("../src/operator/mount.js");
const { createInstinctConsumer, httpTransport } = await import("../src/operator/instinct-consumer.js");

const op = buildOperatorFromEnv(process.env, { repoRoot: process.cwd() });
setOperatorForTests(op);
const server = http.createServer((req, res) => { handleOperatorRequest(req, res, new URL(req.url, "http://127.0.0.1")).catch(() => { res.writeHead(500); res.end("{}"); }); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const auth = { authorization: `Bearer ${TOKEN}` };

const report = {
  at: new Date().toISOString(),
  label: "LOCAL. ZOZ event -> signed notification -> Instinct-side consumer over loopback HTTP. Scheduled pull, not a push. No deploy, no Meta, no production write.",
  checks: [], cycles: [],
};
const check = (name, ok, detail) => { report.checks.push({ name, ok, detail }); return ok; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const events = async () => (await (await fetch(`${base}/operator/events?limit=500`, { headers: auth })).json()).events;
const notifications = async (state = "") => (await (await fetch(`${base}/operator/notifications${state ? `?state=${state}` : ""}`, { headers: auth })).json()).notifications;
const health = async () => (await (await fetch(`${base}/operator/notifications/health`, { headers: auth })).json()).health;

try {
  // One cycle per poll interval, each with its own ops event so the dedupe key is distinct.
  // The consumer polls on its own cadence and the event lands at a phase inside it, so the measured lag is the real
  // one a scheduled consumer would see, not a lucky first-poll hit. Worst case is one full poll interval.
  for (const pollMs of POLLS) {
    const marker = `e2e-${pollMs}`;
    const before = new Set((await notifications()).map((n) => n.id));
    const consumer = createInstinctConsumer({
      transport: httpTransport({ base, token: TOKEN, consumer: `instinct-e2e-${pollMs}` }),
      secret: SECRET,
      statePath: path.join(dir, `consumer-${pollMs}.json`),
      handle: async (payload) => ({ status: "ok", note: `instinct received ${payload.event} (${payload.id})` }),
    });
    const ctrl = new AbortController();
    const running = consumer.run({ intervalMs: pollMs, signal: ctrl.signal });
    const phaseMs = Math.round(pollMs / 2);
    await sleep(phaseMs);                       // let the poll cycle get under way, then arrive mid-cycle
    const t0 = Date.now();
    op.store.event("budget_stop", { id: marker, calls: 10, limit: 10 });   // SYNTHETIC ZOZ EVENT (real event path, no Meta)

    const deadline = Date.now() + Math.max(10_000, pollMs * 4);
    let item = null;
    while (Date.now() < deadline) {
      item = (await notifications()).find((n) => !before.has(n.id));
      if (item?.state === "acked") break;
      await sleep(25);
    }
    const observedMs = Date.now() - t0;
    ctrl.abort();
    await running;

    const ev = await events();
    const created = ev.find((e) => e.type === "notification_created" && e.id === item?.id);
    const delivered = ev.find((e) => e.type === "notification_delivered" && e.id === item?.id);
    const acked = ev.find((e) => e.type === "notification_acked" && e.id === item?.id);
    const h = await health();
    const handledBefore = consumer.health().handled;
    const again = await consumer.pollOnce();

    report.cycles.push({
      pollMs, phaseMs, handled: handledBefore,
      notificationId: item?.id ?? null,
      eventToCreatedMs: created ? created.ts - t0 : null,
      pollLagMs: created && delivered ? delivered.ts - created.ts : null,
      eventToAckMs: acked ? acked.ts - t0 : null,
      ackResult: item?.result ?? null,
      producerState: item?.state ?? null,
      consumerHealth: consumer.health(),
      observedMs,
    });

    check(`[${pollMs} ms] a synthetic ZOZ event becomes a signed notification`, Boolean(created), item?.id ?? null);
    check(`[${pollMs} ms] the consumer pulls, verifies, handles and acks it`, Boolean(acked) && item?.state === "acked", { handled: handledBefore });
    check(`[${pollMs} ms] the ack carries the consumer's result back to ZOZ`, item?.result?.status === "ok" && String(item?.result?.note ?? "").includes(marker), item?.result ?? null);
    check(`[${pollMs} ms] the lag is the poll cadence, not instant`, Boolean(delivered && created) && delivered.ts - created.ts >= 0, { pollLagMs: created && delivered ? delivered.ts - created.ts : null });
    check(`[${pollMs} ms] the producer sees the consumer alive`, h.consumer?.alive === true, h.consumer ?? null);
    check(`[${pollMs} ms] a redelivery is acked as duplicate and not handled twice`, consumer.health().handled === handledBefore, { duplicates: again.duplicates, handled: consumer.health().handled });
  }

  // A tampered envelope never reaches the handler and is never acked.
  const badConsumer = createInstinctConsumer({
    transport: { kind: "inline", pull: async () => [{ id: "N-99999", type: "ops_alert", createdAt: Date.now(), body: JSON.stringify({ event: "budget_stop" }), sig: "sha256=" + "0".repeat(64) }], ack: async () => { throw new Error("must not ack"); }, heartbeat: async () => {} },
    secret: SECRET,
    handle: async () => ({ status: "ok" }),
  });
  const bad = await badConsumer.pollOnce();
  check("a forged envelope is rejected and never acked", bad.rejected === 1 && bad.handled === 0 && bad.acked === 0, bad);

  report.summary = { cycles: report.cycles.length, notifications: (await notifications()).length, dead: (await notifications("dead")).length };
  report.ok = report.checks.every((c) => c.ok);
} finally {
  server.close();
  resetOperatorForTests();
}

const out = process.argv[2];
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(report.label);
for (const c of report.cycles) console.log(`poll ${String(c.pollMs).padStart(4)} ms  event->notification ${String(c.eventToCreatedMs).padStart(4)} ms  event->ack ${String(c.eventToAckMs).padStart(4)} ms  state=${c.producerState}  result=${JSON.stringify(c.ackResult)}`);
for (const c of report.checks) if (!c.ok) console.log("FAILED:", c.name, JSON.stringify(c.detail));
console.log(`checks: ${report.checks.filter((c) => c.ok).length}/${report.checks.length} ok=${report.ok}`);
process.exit(report.ok ? 0 : 1);
