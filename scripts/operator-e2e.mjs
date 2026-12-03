// End-to-end latency proof, LOCAL ONLY: synthetic signed Meta-format webhook (test number) -> durable queue -> separate
// worker loop -> real executor -> event feed read+ack by a local consumer -> automatic follow-up to the MOCK adapter.
// Nothing leaves this machine. Every time below is a measured Date.now() value, not an estimate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";

export async function runE2E({ text = "status", pollMs = 200, workerMs = 100, out } = {}) {
  const OWNER = "15550001111", PNID = "TEST_PHONE_ID", SECRET = "test-app-secret", TOKEN = "e2e-control-token";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "op-e2e-"));
  Object.assign(process.env, { ZOZ_DATA_DIR: dir, ZOZ_CONTROL_TOKEN: TOKEN, ZOZ_OPERATOR_ENABLED: "1", ZOZ_OPERATOR_WORKER_INTERVAL_MS: String(workerMs),
    META_WHATSAPP_APP_SECRET: SECRET, META_WHATSAPP_VERIFY_TOKEN: "vt", META_WHATSAPP_PHONE_NUMBER_ID: PNID,
    ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER, ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z" });
  delete process.env.META_WHATSAPP_ACCESS_TOKEN;
  const { server } = await import("../src/server.js");
  const { resetOperatorForTests } = await import("../src/operator/mount.js");
  const { createConsumer } = await import("../src/operator/consumer.js");
  resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: {
    metadata: { phone_number_id: PNID }, messages: [{ id: "wamid.E2E" + Date.now(), from: OWNER, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } }] } }] }] });
  try {
    const consumer = createConsumer({ base, token: TOKEN });
    const sentAt = Date.now();
    const res = await fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex") } });
    if (res.status !== 200) throw new Error("webhook_rejected_" + res.status);
    let polled = null; const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      const r = await consumer.pollOnce();
      if (r.followups.length) { polled = r; break; }
    }
    if (!polled) throw new Error("no_followup_within_60s");
    const { events } = await (await fetch(base + "/operator/events?limit=500", { headers: bearer })).json();
    const first = (t, f = () => true) => events.find((e) => e.type === t && f(e));
    const arrival = first("webhook_received"), created = first("job_created"), running = first("job_state", (e) => e.state === "running"),
      done = first("job_state", (e) => e.state === "succeeded"), read = first("events_read", (e) => e.upTo >= done.seq),
      fu = first("followup_sent"), ob = first("outbound");
    const rows = [["synthetic webhook POSTed", sentAt], ["arrival (webhook_received)", arrival.ts], ["job_created", created.ts], ["worker running", running.ts],
      ["processed (succeeded)", done.ts], ["read (events_read ack)", read.ts], ["automatic follow-up (followup_sent)", fu.ts]];
    const t0 = arrival.ts;
    const lines = rows.map(([k, t]) => `${new Date(t).toISOString()}  +${String(t - t0).padStart(5)} ms  ${k}`);
    const report = {
      label: "LOCAL synthetic proof. MOCK_ADAPTER_NOT_WHATSAPP. Not Meta, not live.", adapter: fu.adapter, followupStatus: fu.status,
      timeline: rows.map(([k, t]) => ({ step: k, iso: new Date(t).toISOString(), msSinceArrival: t - t0 })),
      ms: { arrivalToProcessed: done.ts - arrival.ts, processedToRead: read.ts - done.ts, readToFollowup: fu.ts - read.ts, arrivalToFollowup: fu.ts - arrival.ts },
      config: { workerLoopMs: workerMs, consumerPollMs: pollMs }, jobId: done.jobId, evidence: ob && polled.followups[0], lines,
    };
    if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
    return report;
  } finally { server.close(); resetOperatorForTests(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const r = await runE2E({ text: process.argv[2] || "status", out: process.argv[3] });
  console.log(r.label + "\n" + r.lines.join("\n") + "\n" + JSON.stringify(r.ms));
  process.exit(0);
}
