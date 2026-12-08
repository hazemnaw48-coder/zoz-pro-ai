/** Both planes on one D1: cross-plane auth, queue starvation, result storage, health. */
import { openDb, counter } from "./d1-shim.mjs";
import { createWorker } from "../src/router.mjs";

const { sqlite, db } = openDb();
const worker = createWorker({ db });
const { check, summary } = counter();

async function sha256(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const OWNER = "11111111-1111-4111-8111-111111111111";
const nowIso = new Date().toISOString();
const future = new Date(Date.now() + 5 * 60000).toISOString();
const code = "a".repeat(32);

sqlite.prepare("INSERT INTO zoz_pro_device_pairing_challenges (id, owner_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)")
  .run("ch-1", OWNER, await sha256(code), future, nowIso);
sqlite.prepare("INSERT INTO zoz_pro_notif_enroll_codes (id, code_hash, expires_at, created_at) VALUES (?,?,?,?)")
  .run("nc-1", await sha256("ENROLL01"), future, nowIso);
sqlite.prepare("INSERT INTO zoz_pro_engine_settings (key, value) VALUES ('notif_ingest_enabled','1')").run();

const post = (path, body, headers = {}) => worker.fetch({ method: "POST", path, body, headers });

// 1. both enrollments on one database
let r = await post("/functions/v1/zoz-pro-device-agent", { action: "pair_exchange", pairing_code: code, device_name: "vivo", app_version: "0.9.10" }, {});
check("device plane pairs", r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
const deviceToken = r.body.device_token;
const deviceId = r.body.device_id;
const DH = { "x-zoz-device-token": deviceToken };

r = await post("/device/enroll", { code: "ENROLL01", device_id: "dev-0123456789abcdef01234567" });
check("notification plane enrolls", r.status === 200 && typeof r.body.credential === "string");
const credential = r.body.credential;
const NH = { "x-zoz-device-credential": credential };

// 2. cross-plane separation
r = await post("/ingest/appcontrol-notify", { v: 1, event: "posted", package: "com.whatsapp.w4b", postedAt: nowIso, key: "a".repeat(32) }, DH);
check("a device token cannot post a notification event", r.status === 401);
r = await post("/functions/v1/zoz-pro-device-agent", { action: "heartbeat" }, NH);
check("a notification credential cannot call a device action", r.status === 401);
r = await post("/functions/v1/zoz-pro-device-agent", { action: "job_list" }, DH);
check("owner surface stays closed on the Worker", r.status === 501);

// 3. queue starvation: an ungranted job at the head must not block a granted one
await post("/functions/v1/zoz-pro-device-agent", { action: "enable_flow_automation" }, DH);
const insertJob = (id, capability, priority) => sqlite.prepare(
  "INSERT INTO zoz_pro_device_jobs (id, owner_id, device_id, capability_id, payload, status, priority, scheduled_at, created_at, updated_at) VALUES (?,?,?,?,?,'queued',?,?,?,?)",
).run(id, OWNER, deviceId, capability, JSON.stringify({ task_type: "flow_control_diagnostic" }), priority, nowIso, nowIso, nowIso);
insertJob("99999999-9999-4999-8999-999999999991", "device.ui_control", 1);
insertJob("99999999-9999-4999-8999-999999999992", "flow.generate_scene", 3);

r = await post("/functions/v1/zoz-pro-device-agent", { action: "poll_jobs" }, DH);
check("the granted job is delivered past the ungranted one", r.body.job && r.body.job.id === "99999999-9999-4999-8999-999999999992", JSON.stringify(r.body));
const stillQueued = sqlite.prepare("SELECT status FROM zoz_pro_device_jobs WHERE id = ?").get("99999999-9999-4999-8999-999999999991");
check("the ungranted job is not consumed or failed by mistake", stillQueued.status === "queued");

r = await post("/functions/v1/zoz-pro-device-agent", { action: "poll_jobs" }, DH);
check("with only an ungranted job left the phone is told why", r.body.job === null && r.body.blocked === "capability_not_granted", JSON.stringify(r.body));

// 4. a result larger than the cap is stored as valid JSON, never a truncated fragment
const jobId = "99999999-9999-4999-8999-999999999992";
const big = { note: "x".repeat(20000) };
r = await post("/functions/v1/zoz-pro-device-agent", { action: "complete_job", job_id: jobId, outcome: "succeeded", result: big }, DH);
check("completion accepted", r.status === 200 && r.body.status === "succeeded", JSON.stringify(r.body));
const stored = sqlite.prepare("SELECT result FROM zoz_pro_device_jobs WHERE id = ?").get(jobId).result;
let parsed = null;
try { parsed = JSON.parse(stored); } catch { parsed = null; }
check("oversized result is stored as parseable JSON", parsed !== null && parsed.truncated === true, String(stored).slice(0, 60));
check("the stored value records the real size", parsed && parsed.bytes === JSON.stringify(big).length);

// 5. health and counts
r = await worker.fetch({ method: "GET", path: "/health" });
check("health reports the plane and the switch", r.status === 200 && r.body.kill_switch === true, JSON.stringify(r.body));
r = await worker.fetch({ method: "GET", path: "/admin/stats" });
check("admin is 501, not open", r.status === 501);
const counts = {
  devices: sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_device_registry").get().n,
  notif: sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_devices").get().n,
};
check("both device rows exist side by side", Number(counts.devices) === 1 && Number(counts.notif) === 1);

process.exit(summary() === 0 ? 0 : 1);
