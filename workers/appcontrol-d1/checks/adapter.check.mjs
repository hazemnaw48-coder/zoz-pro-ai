/**
 * Local tests for the D1 adapter. Runs the real SQL against SQLite (node:sqlite), the same
 * engine D1 uses, through a shim that exposes the D1 prepared-statement API.
 * No network, no Cloudflare account, no Supabase.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createAdapter, sha256Hex } from "../src/adapter.mjs";

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

function d1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const make = (args) => ({
        first: async () => stmt.get(...args) ?? null,
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => {
          const r = stmt.run(...args);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      });
      const self = make([]);
      return { first: self.first, all: self.all, run: self.run, bind: (...args) => make(args) };
    },
  };
}

let failures = 0;
let passed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failures += 1; console.log(`FAIL  ${name} ${extra}`); }
}

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(SCHEMA);
const adapter = createAdapter({ db: d1(sqlite) });

const OWNER = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "UC9fr5B0SZZkmVAApfCqEO3w";
const CODE = "a".repeat(32);
const nowIso = new Date().toISOString();
const future = new Date(Date.now() + 5 * 60000).toISOString();

sqlite.prepare("INSERT INTO zoz_pro_device_pairing_challenges (id, owner_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)")
  .run("ch-1", OWNER, await sha256Hex(CODE), future, nowIso);
sqlite.prepare("INSERT INTO zoz_pro_managed_channels (owner_id, channel_id, display_name, is_active) VALUES (?,?,?,1)")
  .run(OWNER, CHANNEL, "Hazem Ahmed");
const PROPOSAL = "22222222-2222-4222-8222-222222222222";
const ASSET = "33333333-3333-4333-8333-333333333333";
sqlite.prepare("INSERT INTO zoz_pro_agent_work_items (id, owner_id, kind, status, spec, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
  .run(PROPOSAL, OWNER, "flow_production_proposal", "in_progress", JSON.stringify({ channel_id: CHANNEL }), nowIso, nowIso);
sqlite.prepare("INSERT INTO zoz_pro_video_intake_assets (id, owner_id, channel_id, status, created_at) VALUES (?,?,?,?,?)")
  .run(ASSET, OWNER, CHANNEL, "ready_for_review", nowIso);

// 1. pairing
let r = await adapter.handle("pair_exchange", { pairing_code: CODE, device_name: "vivo V2342", app_version: "0.9.10", app_package: "com.zozpro.flowbridge.auto2" }, {});
check("pair_exchange ok", r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
const deviceToken = r.body.device_token;
const deviceId = r.body.device_id;
check("pair_exchange returns a >=40 char device token", typeof deviceToken === "string" && deviceToken.length >= 40);
check("pair_exchange returns intake_token as a string (app calls getString)", typeof r.body.intake_token === "string");
check("pair_exchange grants only device.health_check", JSON.stringify(r.body.capabilities) === '["device.health_check"]', JSON.stringify(r.body.capabilities));
check("pair_exchange never returns a hash", !JSON.stringify(r.body).includes("token_hash"));

r = await adapter.handle("pair_exchange", { pairing_code: CODE }, {});
check("replayed pairing code rejected", r.status === 401 && r.body.ok === false, JSON.stringify(r.body));
r = await adapter.handle("pair_exchange", { pairing_code: "not-a-code" }, {});
check("malformed pairing code rejected", r.status === 400);

const H = { "x-zoz-device-token": deviceToken };

// 2. auth
r = await adapter.handle("heartbeat", { app_version: "0.9.10" }, {});
check("heartbeat without token is 401", r.status === 401);
r = await adapter.handle("heartbeat", { app_version: "0.9.10" }, { "x-zoz-device-token": "x".repeat(48) });
check("heartbeat with unknown token is 401", r.status === 401);
r = await adapter.handle("heartbeat", { app_version: "0.9.10" }, H);
check("heartbeat ok", r.status === 200 && r.body.status === "active", JSON.stringify(r.body));
const reg = sqlite.prepare("SELECT last_heartbeat_at, app_version FROM zoz_pro_device_registry WHERE id = ?").get(deviceId);
check("heartbeat persisted app_version", reg.app_version === "0.9.10");

// 3. capability grants
r = await adapter.handle("enable_flow_automation", {}, H);
check("enable_flow_automation adds flow.generate_scene", r.body.capabilities.includes("flow.generate_scene"), JSON.stringify(r.body));
r = await adapter.handle("enable_phone_control", { app_version: "0.9.10" }, H);
check("enable_phone_control adds device.ui_control and keeps flow", r.body.capabilities.includes("device.ui_control") && r.body.capabilities.includes("flow.generate_scene"), JSON.stringify(r.body));
check("enable_phone_control keeps the four-app scope", JSON.stringify(r.body.scope || []).includes("com.google.android.apps.youtube.creator"));

// 4. queue -> claim -> complete
r = await adapter.handle("request_flow_control_diagnostic", { flow_account_email: "a@b.com" }, H);
check("diagnostic job queued", r.status === 200 && /^[0-9a-f-]{36}$/i.test(r.body.job_id), JSON.stringify(r.body));
const jobId = r.body.job_id;
r = await adapter.handle("poll_jobs", {}, H);
check("poll_jobs returns the job", Boolean(r.body.job) && r.body.job.id === jobId, JSON.stringify(r.body));
check("job payload reaches the phone unchanged", r.body.job.payload.task_type === "flow_control_diagnostic");
check("first claim is attempt 1", r.body.job.attempt === 1);
const running = sqlite.prepare("SELECT status, attempts, lease_expires_at FROM zoz_pro_device_jobs WHERE id = ?").get(jobId);
check("claim marks running with a lease", running.status === "running" && running.lease_expires_at > nowIso);
r = await adapter.handle("poll_jobs", {}, H);
check("a claimed job is not handed out twice", r.body.job === null);
r = await adapter.handle("job_status", { job_id: jobId }, H);
check("job_status reports running", r.body.found === true && r.body.status === "running", JSON.stringify(r.body));
r = await adapter.handle("complete_job", { job_id: jobId, outcome: "succeeded", result: { ok: 1 } }, H);
check("complete_job succeeded", r.body.status === "succeeded" && r.body.requeued === false, JSON.stringify(r.body));
r = await adapter.handle("job_status", { job_id: jobId }, H);
check("job_status reflects completion", r.body.status === "succeeded");
r = await adapter.handle("complete_job", { job_id: jobId, outcome: "succeeded" }, H);
check("double completion is 404", r.status === 404);

// 5. server-side ui_control gate
sqlite.prepare("INSERT INTO zoz_pro_device_jobs (id, owner_id, device_id, capability_id, payload, status, scheduled_at, created_at, updated_at) VALUES (?,?,?,?,?,'queued',?,?,?)")
  .run("44444444-4444-4444-8444-444444444444", OWNER, deviceId, "device.ui_control",
    JSON.stringify({ target_package: "com.google.android.apps.youtube.creator", steps: [{ action: "tap", text: "Publish" }] }), nowIso, nowIso, nowIso);
r = await adapter.handle("poll_jobs", {}, H);
check("studio tap outside navigation is blocked", r.body.job === null && r.body.blocked === "studio_navigation_only", JSON.stringify(r.body));
const blocked = sqlite.prepare("SELECT status, error_code FROM zoz_pro_device_jobs WHERE id = ?").get("44444444-4444-4444-8444-444444444444");
check("blocked job is failed, not left queued", blocked.status === "failed" && blocked.error_code === "studio_navigation_only");

sqlite.prepare("INSERT INTO zoz_pro_device_jobs (id, owner_id, device_id, capability_id, payload, status, scheduled_at, created_at, updated_at) VALUES (?,?,?,?,?,'queued',?,?,?)")
  .run("55555555-5555-4555-8555-555555555555", OWNER, deviceId, "device.ui_control",
    JSON.stringify({ target_package: "com.zhiliaoapp.musically", steps: [{ action: "type_text", text: "my password is 1234", input_purpose: "comment" }] }), nowIso, nowIso, nowIso);
r = await adapter.handle("poll_jobs", {}, H);
check("sensitive text is blocked before delivery", r.body.blocked === "sensitive_or_nonbusiness_text_blocked", JSON.stringify(r.body));

// 5b. lease expiry requeues a job the phone never confirmed
const past = new Date(Date.now() - 60 * 60000).toISOString();
sqlite.prepare("INSERT INTO zoz_pro_device_jobs (id, owner_id, device_id, capability_id, payload, status, attempts, max_attempts, scheduled_at, lease_expires_at, created_at, updated_at) VALUES (?,?,?,?,?,'running',1,3,?,?,?,?)")
  .run("77777777-7777-4777-8777-777777777777", OWNER, deviceId, "flow.generate_scene", JSON.stringify({ task_type: "flow_control_diagnostic" }), past, past, nowIso, nowIso);
r = await adapter.handle("poll_jobs", {}, H);
check("expired lease is requeued and handed out again", Boolean(r.body.job) && r.body.job.id === "77777777-7777-4777-8777-777777777777" && r.body.job.attempt === 2, JSON.stringify(r.body));

// 6. app control request
r = await adapter.handle("request_app_control", { target_package: "com.instagram.android" }, H);
check("non-allowlisted app rejected", r.status === 403);
r = await adapter.handle("request_app_control", { target_package: "com.ss.android.tt.creator", section: "analytics" }, H);
check("studio analytics read queued read-only", r.status === 200 && r.body.read_only === true && /^[0-9a-f-]{36}$/i.test(r.body.job_id), JSON.stringify(r.body));

// 7. intake tokens
r = await adapter.handle("device_intake_token", { channel_id: "UCnope" }, H);
check("unknown channel rejected", r.status === 403);
r = await adapter.handle("device_intake_token", { channel_id: CHANNEL }, H);
check("intake token issued", r.status === 200 && r.body.intake_token.length >= 32, JSON.stringify(r.body));
check("intake token adds video.intake.upload", r.body.capabilities.includes("video.intake.upload"));
const firstSource = r.body.source_id;
r = await adapter.handle("device_intake_token", { channel_id: CHANNEL }, H);
const src = sqlite.prepare("SELECT id, is_active, secret_hash FROM zoz_pro_video_intake_sources ORDER BY created_at, id").all();
check("issuing a new token deactivates the previous source", src.length === 2 && src.filter((s) => s.is_active === 1).length === 1 && src.find((s) => s.id === firstSource).is_active === 0);
check("only the hash of the intake token is stored", src.every((s) => !s.secret_hash.includes(r.body.intake_token)));

// 8. production completion
r = await adapter.handle("production_intake_complete", { proposal_id: PROPOSAL, asset_id: "66666666-6666-4666-8666-666666666666", channel_id: CHANNEL }, H);
check("unknown asset rejected", r.status === 409);
r = await adapter.handle("production_intake_complete", { proposal_id: PROPOSAL, asset_id: ASSET, channel_id: CHANNEL }, H);
check("production completion ok and not published", r.status === 200 && r.body.production_status === "ready_for_review" && r.body.publication_performed === false, JSON.stringify(r.body));
const wi = sqlite.prepare("SELECT status, spec FROM zoz_pro_agent_work_items WHERE id = ?").get(PROPOSAL);
check("work item closed as completed", wi.status === "completed" && JSON.parse(wi.spec).intake_asset_id === ASSET);

// 9. local file intake (the app calls it; the Supabase function does not implement it)
r = await adapter.handle("register_local_file_intake", { permission_granted: true, app_version: "0.9.10" }, H);
check("register_local_file_intake accepted", r.status === 200 && r.body.registered === true, JSON.stringify(r.body));

// 10. boundaries
r = await adapter.handle("job_list", {}, H);
check("owner action answers 501, not a silent 200", r.status === 501 && r.body.error === "owner_auth_not_implemented");
r = await adapter.handle("drop_tables", {}, H);
check("unknown action is 404", r.status === 404);

// 11. revocation
sqlite.prepare("UPDATE zoz_pro_device_credentials SET revoked_at = ? WHERE device_id = ?").run(nowIso, deviceId);
r = await adapter.handle("heartbeat", {}, H);
check("revoked credential is 401", r.status === 401);
sqlite.prepare("UPDATE zoz_pro_device_credentials SET revoked_at = NULL WHERE device_id = ?").run(deviceId);
sqlite.prepare("UPDATE zoz_pro_device_registry SET device_status = 'revoked' WHERE id = ?").run(deviceId);
r = await adapter.handle("heartbeat", {}, H);
check("revoked device is 401 even with a live credential", r.status === 401);

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
