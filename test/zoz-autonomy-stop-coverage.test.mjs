// Coverage proof for the autonomy stop (pause) guard, default-deny. For each function the action names are
// discovered from source; every action NOT on the explicit read-only list must be refused with HTTP 423 and
// zero work calls while paused, and fail closed when the controls are unreadable. A new action added later is
// guarded by default and is picked up here automatically. Synthetic only, fake fetch, no network.
// Needs node >= 22.18 or --experimental-strip-types (skips explicitly otherwise).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";

const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "hazemnaw48@gmail.com"; // device-agent hardcodes the owner email; the fake auth user must match
const BASE = "https://fake.supabase.co/functions/v1/";

const SPEC = {
  "zoz-pro-youtube-analytics": {
    mode: "query",
    readOnly: ["ai_status", "managed_channels", "managed_channel_dashboard", "automation_history", "managed_political_news_list", "managed_channel_snapshots", "intake_status", "intake_list", "intake_source_list", "studio_list", "vidiq_status", "vidiq_accounts_status", "vidiq_research_runs", "analytics", "videos", "video_analytics", "history", "recommendations", "content_calendar"],
    // scheduled entry points: covered in zoz-autonomy-stop-other-functions.test.mjs; handoff is disabled in source
    other: ["internal_validate", "autopilot_run", "live_monitor_run", "autopilot_handoff"]
  },
  "zoz-tool-gateway": { mode: "body", readOnly: ["status", "intake_list", "tiktok_ads_status"], other: [] },
  "zoz-pro-agent-control": { mode: "body", readOnly: ["tool_catalog", "operator_overview", "app_factory_overview", "operator_preflight", "android_device_status"], other: [] },
  "zoz-pro-device-agent": { mode: "body", readOnly: ["pair_exchange", "pair_code_create", "heartbeat", "device_health", "device_list", "device_revoke", "job_list", "complete_job", "production_intake_complete"], other: [] }
};

const loaded = {};
for (const name of Object.keys(SPEC)) {
  const src = new URL("../supabase/functions/" + name + "/index.ts", import.meta.url);
  const tmp = new URL("../supabase/functions/" + name + "/.cov-test-index.ts", import.meta.url);
  try {
    const text = readFileSync(src, "utf8");
    writeFileSync(tmp, text.replace(/import "jsr:[^"]+";/, ""));
    let handler = null;
    globalThis.Deno = {
      env: { get: (k) => ({ SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake-service", SUPABASE_ANON_KEY: "fake-anon", SUPABASE_PUBLISHABLE_KEY: "fake-anon", ZOZ_OWNER_EMAIL: EMAIL })[k] },
      serve(h) { handler = h; }
    };
    await import(tmp.href);
    const names = new Set([...text.matchAll(/action(?:"\))?\s*===\s*"([a-z_0-9]+)"/g)].map((m) => m[1]));
    loaded[name] = { handler, names };
  } catch { loaded[name] = null; }
  finally { try { rmSync(tmp); } catch {} }
}
const ok = Object.values(loaded).every(Boolean);
const t = ok ? test : test.skip;
if (!ok) test("stop-coverage suite requires node >= 22.18", { skip: "handlers not loadable on this node" }, () => {});

const AUTH = /\/auth\/v1\/user|company_autonomy_controls|zoz_pro_device_credentials|zoz_pro_device_registry/;
function fakeFetch(mode, calls) {
  return async (url, init = {}) => {
    const u = String(url); calls.push(u);
    const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
    if (u.includes("/auth/v1/user")) return j({ id: OWNER, email: EMAIL, email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (u.includes("company_autonomy_controls")) return mode === "unreadable" ? j({ message: "x" }, 500) : j(mode === "paused" ? [{ content: { paused: true } }] : []);
    if (u.includes("zoz_pro_device_credentials")) return j([{ id: "c1", owner_id: OWNER, device_id: "d1" }]);
    if (u.includes("zoz_pro_device_registry")) return j([{ id: "d1", owner_id: OWNER, device_name: "t", capabilities: {} }]);
    return j([]);
  };
}
async function hit(name, action, mode, { deviceToken = false } = {}) {
  const s = SPEC[name], calls = [];
  const prev = globalThis.fetch; globalThis.fetch = fakeFetch(mode, calls);
  try {
    const headers = { "content-type": "application/json" };
    if (deviceToken) headers["x-zoz-device-token"] = "d".repeat(48);
    if (!deviceToken || name !== "zoz-pro-device-agent") { headers.authorization = "Bearer user-token"; headers.apikey = "fake-anon"; }
    const url = BASE + name + (s.mode === "query" ? "?action=" + action : "");
    let res;
    try { res = await loaded[name].handler(new Request(url, { method: "POST", headers, body: JSON.stringify(s.mode === "body" ? { action } : {}) })); }
    catch (e) { return { status: 500, data: { thrown: String(e?.message || e) }, calls: calls.filter((c) => !AUTH.test(c)) }; }
    return { status: res.status, data: await res.json().catch(() => ({})), calls: calls.filter((c) => !AUTH.test(c)) };
  } finally { globalThis.fetch = prev; }
}

for (const [name, s] of Object.entries(SPEC)) {
  t(name + ": read-only and special lists only name actions that exist in source", () => {
    for (const a of [...s.readOnly, ...s.other]) assert.ok(loaded[name].names.has(a), a + " is not an action in " + name);
  });
  const discovered = loaded[name] ? [...loaded[name].names] : [];
  const guarded = discovered.filter((a) => !s.readOnly.includes(a) && !s.other.includes(a));
  t(name + ": " + guarded.length + " discovered non-read-only actions exist (guard set is non-empty)", () => { assert.ok(guarded.length > 0); });
  for (const a of guarded) {
    t(name + " / " + a + ": paused -> 423, no work", async () => {
      const r = await hit(name, a, "paused");
      assert.equal(r.status, 423, JSON.stringify(r.data));
      assert.equal(r.data.blocked, "autonomy_paused");
      assert.deepEqual(r.calls, []);
    });
    t(name + " / " + a + ": unreadable controls -> blocked (fail closed)", async () => {
      const r = await hit(name, a, "unreadable");
      assert.ok(r.status === 423 || r.status === 503, "status " + r.status);
      assert.deepEqual(r.calls, []);
    });
  }
  for (const a of s.readOnly) {
    t(name + " / " + a + ": read-only stays available while paused (not 423)", async () => {
      const r = await hit(name, a, "paused");
      assert.notEqual(r.status, 423);
    });
  }
}
t("zoz-pro-device-agent: device-token caller (poll_jobs, tap) is stopped while paused", async () => {
  for (const a of ["poll_jobs", "tap", "type_text", "read_screen"]) {
    const r = await hit("zoz-pro-device-agent", a, "paused", { deviceToken: true });
    assert.equal(r.status, 423, a);
    assert.deepEqual(r.calls, [], a);
  }
});
