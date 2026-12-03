// ZOZ test event -> signed notification -> SIMULATED consumer (scheduled poll) -> ack with result. Local, mock adapter. Measured, not instant.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";

export async function runNotifyE2E({ pollMs = 1000, out } = {}) {
  const NS = "notify-e2e-secret", S = "test-app-secret";
  Object.assign(process.env, { ZOZ_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "op-nfy-")), ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1", ZOZ_OPERATOR_WORKER_INTERVAL_MS: "100",
    META_WHATSAPP_APP_SECRET: S, META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: "PN", ZOZ_OPERATOR_OWNER_PHONE: "+15550001111", ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z", ZOZ_OPERATOR_NOTIFY_SECRET: NS });
  delete process.env.META_WHATSAPP_ACCESS_TOKEN;
  const { server } = await import("../src/server.js"); const { resetOperatorForTests } = await import("../src/operator/mount.js");
  const { createSimulatedConsumer, SIM_LABEL } = await import("../src/operator/sim-consumer.js");
  resetOperatorForTests(); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok" };
  const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN" }, messages: [{ id: "wamid.NE" + Date.now(), from: "15550001111", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "status" } }] } }] }] });
  try {
    const sim = createSimulatedConsumer({ base, token: "tok", secret: NS });
    const t0 = Date.now();
    await fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", S).update(raw).digest("hex") } });
    let n = 0; const dl = Date.now() + 30_000;
    while (!n && Date.now() < dl) { await new Promise((r) => setTimeout(r, pollMs)); n = await sim.pollOnce(); }
    if (!n) throw new Error("no_notification");
    const ev = (await (await fetch(base + "/operator/events?limit=500", { headers: B })).json()).events;
    const f = (t, p = () => true) => ev.find((e) => e.type === t && p(e));
    const rows = [["webhook arrival", f("webhook_received").ts], ["processed (succeeded)", f("job_state", (e) => e.state === "succeeded").ts], ["notification created", f("notification_created").ts], ["consumer pulled (delivered)", f("notification_delivered").ts], ["consumer ack with result", f("notification_acked").ts]];
    const list = (await (await fetch(base + "/operator/notifications", { headers: B })).json()).notifications;
    const r = { label: `LOCAL. ${SIM_LABEL}, not Instinct. Scheduled pull (${pollMs} ms), not instant push.`, pollMs, timeline: rows.map(([k, t]) => ({ step: k, iso: new Date(t).toISOString(), msSinceArrival: t - rows[0][1] })),
      ackMsAfterCreate: f("notification_acked").ms, notification: list.find((x) => x.state === "acked"), consumerLog: sim.log, ms: { processedToNotification: rows[2][1] - rows[1][1], notificationToAck: rows[4][1] - rows[2][1], arrivalToAck: rows[4][1] - rows[0][1] } };
    if (out) fs.writeFileSync(out, JSON.stringify(r, null, 2)); return r;
  } finally { server.close(); resetOperatorForTests(); }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const r = await runNotifyE2E({ pollMs: Number(process.argv[2]) || 1000, out: process.argv[3] });
  console.log(r.label); for (const s of r.timeline) console.log(s.iso, `+${String(s.msSinceArrival).padStart(5)} ms`, s.step); console.log(JSON.stringify(r.ms), JSON.stringify(r.notification.result)); process.exit(0);
}
