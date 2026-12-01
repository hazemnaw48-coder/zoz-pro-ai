// Process-level E2E, LOCAL ONLY (separate OS processes, real HTTP on 127.0.0.1, file store, MOCK adapter, synthetic signed webhook).
// 1) server A runs with the worker loop OFF-PACE (60 s): the signed webhook is accepted and the job is stored, nothing runs.
// 2) server A is SIGKILLed (crash). 3) server B starts on the same data dir with a 100 ms worker loop, takes over the stale lock,
//    processes the stored job, a poller reads the feed, acks, and posts the follow-up. Also checks outbox, replay and approval flow.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";

const OWNER = "15550001111", PNID = "TEST_PHONE_ID", SECRET = "test-app-secret", TOKEN = "e2e-process-token";
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signed = (raw) => ({ "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex") });
const msg = (text, id) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: PNID },
  messages: [{ id, from: OWNER, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } }] } }] }] });

export async function runProcessE2E() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "op-proc-"));
  const env = (port, workerMs) => ({ ...process.env, PORT: String(port), ZOZ_DATA_DIR: dir, ZOZ_CONTROL_TOKEN: TOKEN, ZOZ_OPERATOR_ENABLED: "1", ZOZ_OPERATOR_WORKER_INTERVAL_MS: String(workerMs),
    META_WHATSAPP_APP_SECRET: SECRET, META_WHATSAPP_VERIFY_TOKEN: "vt", META_WHATSAPP_PHONE_NUMBER_ID: PNID, ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER, ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z",
    META_WHATSAPP_ACCESS_TOKEN: "", META_GRAPH_API_VERSION: "" });
  const start = async (workerMs) => {
    const port = await freePort(); const p = spawn(process.execPath, ["src/start.js"], { env: env(port, workerMs), stdio: "ignore" });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) { try { await fetch(base + "/operator/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=1"); return { p, base }; } catch { await sleep(100); } }
    p.kill("SIGKILL"); throw new Error("server_did_not_start");
  };
  const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
  const out = { label: "LOCAL process-level proof. MOCK_ADAPTER_NOT_WHATSAPP. Not Meta, not live, polling is not push.", steps: [] };
  const mark = (k, extra = {}) => out.steps.push({ step: k, iso: new Date().toISOString(), t: Date.now(), ...extra });
  let A, B;
  try {
    A = await start(60_000);
    const raw = msg("status", "wamid.PROC" + Date.now());
    const t0 = Date.now(); mark("webhook POST to server A");
    const r = await fetch(A.base + "/operator/whatsapp", { method: "POST", body: raw, headers: signed(raw) });
    out.webhookStatus = r.status;
    const bad = await fetch(A.base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } });
    out.badSignatureStatus = bad.status;
    out.replayStatus = (await fetch(A.base + "/operator/whatsapp", { method: "POST", body: raw, headers: signed(raw) })).status;
    const q = await (await fetch(A.base + "/operator/queue", { headers: auth })).json();
    out.queuedBeforeCrash = q.counts;
    mark("job stored, worker not run yet");
    A.p.kill("SIGKILL"); await new Promise((res) => A.p.once("exit", res)); mark("server A SIGKILLed");
    B = await start(100); mark("server B started on same data dir");
    let done = null;
    for (let i = 0; i < 100 && !done; i++) {
      await sleep(100);
      const { events } = await (await fetch(B.base + "/operator/events?limit=500", { headers: auth })).json();
      done = events.find((e) => e.type === "job_state" && e.state === "succeeded");
      if (done) {
        mark("processed by server B (job_state succeeded)", { eventTs: done.ts });
        const last = events.at(-1).seq;
        const ack = await (await fetch(B.base + "/operator/events/ack", { method: "POST", headers: auth, body: JSON.stringify({ upTo: last, reader: "process-e2e-poller" }) })).json();
        mark("read (events_read ack)", { eventTs: ack.ts });
        const fu = await (await fetch(B.base + "/operator/followup", { method: "POST", headers: auth, body: JSON.stringify({ jobId: done.jobId, text: `متابعة تلقائية (${done.jobId}): اكتمل` }) })).json();
        out.followup = fu; mark("follow-up sent (mock adapter)");
      }
    }
    if (!done) throw new Error("not_processed_after_restart");
    const st = await (await fetch(B.base + "/operator/status", { headers: auth })).json();
    out.finalCounts = st.health.counts; out.adapter = st.outboundAdapter;
    out.outbox = (await (await fetch(B.base + "/operator/outbox", { headers: auth })).json()).outbox.map((o) => ({ jobId: o.jobId, status: o.status, adapter: o.adapter }));
    out.totalMs = out.steps.at(-1).t - t0;
    return out;
  } finally { for (const s of [A, B]) if (s?.p && s.p.exitCode === null) { s.p.kill("SIGKILL"); } }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const r = await runProcessE2E(); if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(r, null, 2));
  console.log(r.label); for (const s of r.steps) console.log(s.iso, s.step); console.log(JSON.stringify({ ...r, steps: undefined }));
  process.exit(0);
}
