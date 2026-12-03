// Pause/stop guard on the scheduled and manual action paths of zoz-pro-agent and
// zoz-pro-youtube-analytics. Loads the real handlers under node with a Deno stub and a fake fetch.
// Synthetic only; no network. Needs node >= 22.18 or --experimental-strip-types (skips otherwise).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";

const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.test";
const FUNCS = {};
for (const name of ["zoz-pro-agent", "zoz-pro-youtube-analytics"]) {
  const src = new URL("../supabase/functions/" + name + "/index.ts", import.meta.url);
  const tmp = new URL("../supabase/functions/" + name + "/.stop-test-index.ts", import.meta.url);
  try {
    writeFileSync(tmp, readFileSync(src, "utf8").replace(/import "jsr:[^"]+";/, ""));
    let handler = null;
    globalThis.Deno = {
      env: { get: (k) => ({ SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake-service", SUPABASE_ANON_KEY: "fake-anon", ZOZ_OWNER_EMAIL: EMAIL })[k] },
      serve(h) { handler = h; }
    };
    await import(tmp.href);
    FUNCS[name] = handler;
  } catch (e) { FUNCS[name] = null; FUNCS[name + ":err"] = e; }
  finally { try { rmSync(tmp); } catch {} }
}

function fakeFetch(mode, calls) {
  return async (url) => {
    const u = String(url); calls.push(u);
    const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
    if (u.includes("zoz_check_autopilot_secret")) return j(true);
    if (u.includes("zoz_internal_owner_id")) return j(OWNER);
    if (u.includes("/auth/v1/user")) return j({ id: OWNER, email: EMAIL, email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (u.includes("zoz_pro_agent_memory") && u.includes("company_autonomy_controls")) {
      if (mode === "unreadable") return j({ message: "boom" }, 500);
      return j(mode === "paused" ? [{ content: { paused: true } }] : []);
    }
    return j([]); // anything else means work was attempted
  };
}
const workCalls = (calls) => calls.filter((u) => !/zoz_check_autopilot_secret|zoz_internal_owner_id|\/auth\/v1\/user|company_autonomy_controls/.test(u));

async function hit(name, { url, body, scheduled }, mode) {
  const calls = [];
  const prev = globalThis.fetch; globalThis.fetch = fakeFetch(mode, calls);
  try {
    const headers = { "content-type": "application/json" };
    if (scheduled) headers["x-zoz-autopilot-token"] = "tok"; else { headers.authorization = "Bearer user-token"; headers.apikey = "fake-anon"; }
    const res = await FUNCS[name](new Request(url, { method: "POST", headers, body: JSON.stringify(body || {}) }));
    return { status: res.status, data: await res.json().catch(() => ({})), calls };
  } finally { globalThis.fetch = prev; }
}

const t = (FUNCS["zoz-pro-agent"] && FUNCS["zoz-pro-youtube-analytics"]) ? test : test.skip;
if (!FUNCS["zoz-pro-agent"] || !FUNCS["zoz-pro-youtube-analytics"]) test("stop-guard suite requires node >= 22.18", { skip: "handlers not loadable on this node" }, () => {});

const PA = "https://fake.supabase.co/functions/v1/zoz-pro-agent";
const YT = (a) => "https://fake.supabase.co/functions/v1/zoz-pro-youtube-analytics?action=" + a;
const paths = [
  ["zoz-pro-agent", "scheduled autonomous_run", { url: PA, body: { action: "autonomous_run", scheduled: true }, scheduled: true }],
  ["zoz-pro-youtube-analytics", "scheduled autopilot_run", { url: YT("autopilot_run"), scheduled: true }],
  ["zoz-pro-youtube-analytics", "scheduled live_monitor_run", { url: YT("live_monitor_run"), scheduled: true }],
  ["zoz-pro-agent", "manual run_management_cycle", { url: PA, body: { action: "run_management_cycle" } }],
  ["zoz-pro-agent", "manual create_draft", { url: PA, body: { action: "create_draft" }, validatesFirst: true }],
  ["zoz-pro-agent", "manual dispatch_flow_prompt", { url: PA, body: { action: "dispatch_flow_prompt" } }],
  ["zoz-pro-agent", "manual books_monitor", { url: PA, body: { action: "books_monitor" } }],
  ["zoz-pro-agent", "manual update_book_record", { url: PA, body: { action: "update_book_record" }, validatesFirst: true }],
];
for (const [name, label, req] of paths) {
  t("paused: " + label + " is refused with no work performed", async () => {
    const r = await hit(name, req, "paused");
    assert.equal(r.data.paused, true, JSON.stringify(r.data));
    assert.equal(r.data.blocked, "autonomy_paused");
    assert.deepEqual(workCalls(r.calls), [], "no work calls while paused");
  });
  t("unreadable controls: " + label + " fails closed", async () => {
    const r = await hit(name, req, "unreadable");
    assert.equal(r.data.blocked, "autonomy_controls_unreadable");
    assert.deepEqual(workCalls(r.calls), []);
  });
  t("not paused: " + label + " proceeds past the guard (work is attempted)", async () => {
    const r = await hit(name, req, "open");
    assert.notEqual(r.data.blocked, "autonomy_paused");
    if (!req.validatesFirst) assert.ok(workCalls(r.calls).length > 0, "work attempted after the guard");
  });
}
t("paused: read-only analyze stays available on zoz-pro-agent", async () => {
  const r = await hit("zoz-pro-agent", { url: PA, body: { action: "analyze" } }, "paused");
  assert.notEqual(r.data.blocked, "autonomy_paused");
});
