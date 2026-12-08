/** Notification plane: enroll, metadata-only ingest, dedupe, kill switch, revocation, latency. */
import http from "node:http";
import { performance } from "node:perf_hooks";
import { openDb, counter } from "./d1-shim.mjs";
import { createWorker } from "../src/router.mjs";

const { sqlite, db } = openDb();
const worker = createWorker({ db });
const { check, summary } = counter();

const nowIso = new Date().toISOString();
const future = new Date(Date.now() + 5 * 60000).toISOString();

async function sha256(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

sqlite.prepare("INSERT INTO zoz_pro_notif_enroll_codes (id, code_hash, expires_at, created_at) VALUES (?,?,?,?)")
  .run("c1", await sha256("ABCDEF12"), future, nowIso);
sqlite.prepare("INSERT INTO zoz_pro_notif_enroll_codes (id, code_hash, expires_at, created_at) VALUES (?,?,?,?)")
  .run("c2", await sha256("EXPIRED1"), new Date(Date.now() - 60000).toISOString(), nowIso);

const post = (path, body, headers = {}) => worker.fetch({ method: "POST", path, body, headers });

// --- enroll
let r = await post("/device/enroll", { code: "abcdef12", device_id: "dev-0123456789abcdef01234567" });
check("enroll accepts a lowercase code and returns a credential", r.status === 200 && /^[A-Za-z0-9_-]{16,128}$/.test(r.body.credential), JSON.stringify(r.body));
const credential = r.body.credential;
r = await post("/device/enroll", { code: "ABCDEF12", device_id: "dev-0123456789abcdef01234567" });
check("replayed enroll code rejected", r.status === 401);
r = await post("/device/enroll", { code: "EXPIRED1", device_id: "dev-0123456789abcdef01234567" });
check("expired enroll code rejected", r.status === 401);
r = await post("/device/enroll", { code: "ABCDEF12", device_id: "x" });
check("bad device id rejected", r.status === 400);

const H = { "x-zoz-device-credential": credential };
const event = (over = {}) => ({
  v: 1, event: "posted", package: "com.whatsapp.w4b",
  postedAt: new Date().toISOString(), key: "a".repeat(32), ...over,
});

// --- kill switch is checked before anything is stored
r = await post("/ingest/appcontrol-notify", event(), H);
check("kill switch off by default", r.status === 503 && r.body.error === "kill_switch", JSON.stringify(r.body));
check("a killed ingest stores nothing", Number(sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_events").get().n) === 0);
sqlite.prepare("INSERT INTO zoz_pro_engine_settings (key, value) VALUES ('notif_ingest_enabled','1')").run();

// --- ingest
r = await post("/ingest/appcontrol-notify", event(), H);
check("ingest stores a metadata event", r.status === 200 && r.body.duplicate === false && typeof r.body.event_id === "string", JSON.stringify(r.body));
r = await post("/ingest/appcontrol-notify", event(), H);
check("same key is a duplicate, not a second row", r.status === 200 && r.body.duplicate === true);
const rows = sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_events").get();
check("exactly one row for two deliveries", Number(rows.n) === 1);

r = await post("/ingest/appcontrol-notify", event({ text: "hello" }), H);
check("message text is refused", r.status === 400 && r.body.error === "content_field_rejected", JSON.stringify(r.body));
r = await post("/ingest/appcontrol-notify", event({ from: "Sara" }), H);
check("sender field is refused", r.status === 400 && r.body.error === "content_field_rejected");
r = await post("/ingest/appcontrol-notify", event({ phone: "+201000000000" }), H);
check("phone field is refused", r.status === 400 && r.body.error === "content_field_rejected");
r = await post("/ingest/appcontrol-notify", event({ foo: "bar" }), H);
check("any unknown field is refused", r.status === 400 && String(r.body.error).startsWith("unknown_field"));
r = await post("/ingest/appcontrol-notify", event({ package: "com.whatsapp" }), H);
check("only WhatsApp Business is accepted", r.status === 403);
r = await post("/ingest/appcontrol-notify", event({ key: "not-hex" }), H);
check("bad dedupe key rejected", r.status === 400);
r = await post("/ingest/appcontrol-notify", event({ postedAt: new Date(Date.now() - 30 * 86400000).toISOString() }), H);
check("stale timestamp rejected", r.status === 400);
r = await post("/ingest/appcontrol-notify", event(), {});
check("missing credential is 401", r.status === 401);

// --- revocation
sqlite.prepare("UPDATE zoz_pro_notif_devices SET revoked_at = ?").run(nowIso);
r = await post("/ingest/appcontrol-notify", event({ key: "c".repeat(32) }), H);
check("revoked credential is 401", r.status === 401);
sqlite.prepare("UPDATE zoz_pro_notif_devices SET revoked_at = NULL").run();

// --- latency, in-process (handler time only)
const samples = [];
for (let i = 0; i < 500; i += 1) {
  const key = i.toString(16).padStart(32, "0");
  const started = performance.now();
  const res = await post("/ingest/appcontrol-notify", event({ key }), H);
  samples.push(performance.now() - started);
  if (res.status !== 200) { check(`latency sample ${i} failed`, false, JSON.stringify(res.body)); break; }
}
samples.sort((a, b) => a - b);
const pct = (p) => samples[Math.min(samples.length - 1, Math.floor((p / 100) * samples.length))];
console.log(`\nhandler latency over ${samples.length} ingests: p50 ${pct(50).toFixed(3)} ms, p95 ${pct(95).toFixed(3)} ms, max ${samples[samples.length - 1].toFixed(3)} ms`);

// --- latency, localhost HTTP round trip (no TLS, no mobile radio)
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const out = await worker.fetch({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
  res.writeHead(out.status, { "content-type": "application/json" });
  res.end(JSON.stringify(out.body));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

function postLocal(payload) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const req = http.request({ host: "127.0.0.1", port, path: "/ingest/appcontrol-notify", method: "POST", headers: { "content-type": "application/json", ...H }, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ ms: performance.now() - started, status: res.statusCode }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
}

const httpSamples = [];
for (let i = 0; i < 100; i += 1) {
  const out = await postLocal(event({ key: ("d" + i.toString(16)).padStart(32, "0") }));
  if (out.status !== 200) { check(`localhost sample ${i} failed`, false, String(out.status)); break; }
  httpSamples.push(out.ms);
}
httpSamples.sort((a, b) => a - b);
const hp = (p) => httpSamples[Math.min(httpSamples.length - 1, Math.floor((p / 100) * httpSamples.length))];
console.log(`localhost HTTP round trip over ${httpSamples.length} requests: p50 ${hp(50).toFixed(2)} ms, p95 ${hp(95).toFixed(2)} ms`);
await new Promise((resolve) => server.close(resolve));

process.exit(summary() === 0 ? 0 : 1);
