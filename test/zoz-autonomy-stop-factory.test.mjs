// Pause guard on the supabase-js based owner functions (screen/app factory, provisioning,
// factory build, managed-app-control). Synthetic: supabase-js is replaced by a recording fake,
// no network, no secrets. Needs node >= 22.18 (loads .ts) - skips explicitly otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";

const OWNER = "3361f235-cf85-4678-b7ab-87068f06c207";
const SPEC = {
  "zoz-screen-factory": { actions: { blocked: ["enqueue", "execute", "recover", "tick"], open: ["list"] }, mode: "body" },
  "zoz-managed-app-control": { actions: { blocked: ["approve", "create_worker_token", "enqueue", "register_app", "run_fieldops_worker", "set_autonomy", "worker_claim"], open: ["list", "list_apps", "worker_complete"] }, mode: "body" },
  "zoz-app-factory-source-write": { actions: { blocked: ["-"], open: [] }, mode: "single" },
  "zoz-app-factory-intake": { actions: { blocked: ["-"], open: [] }, mode: "single" },
  "zoz-app-factory-provision": { actions: { blocked: ["-"], open: [] }, mode: "single" },
  "zoz-factory-build": { actions: { blocked: ["-"], open: [] }, mode: "single" },
  "zoz-provision-private-repo": { actions: { blocked: ["-"], open: [] }, mode: "single" },
};

let state = { controls: "none" }; // none | paused | unpaused | unreadable
let work = [];
function builder(table) {
  const b = { table };
  const chain = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") {
        let res;
        if (table === "zoz_pro_agent_memory") {
          if (state.controls === "unreadable") res = { data: null, error: { message: "boom" } };
          else if (state.controls === "paused") res = { data: [{ content: { paused: true } }], error: null };
          else if (state.controls === "unpaused") res = { data: [{ content: { paused: false } }], error: null };
          else res = { data: [], error: null };
        } else {
          work.push("db:" + table);
          res = table === "zoz_pro_managed_app_worker_tokens" ? { data: { id: "t1", owner_id: OWNER, app_id: "a1", expires_at: null }, error: null } : { data: null, error: { message: "fake" } };
        }
        return (ok) => Promise.resolve(res).then(ok);
      }
      return () => chain;
    },
    apply() { return chain; },
  });
  return chain;
}
const fakeClient = () => ({
  auth: { getUser: async () => ({ data: { user: { id: OWNER, email: "hazemnaw48@gmail.com", email_confirmed_at: "2026-01-01" } }, error: null }) },
  from: (t) => builder(t),
  rpc: async (n) => { work.push("rpc:" + n); return { data: null, error: { message: "fake" } }; },
});

const [maj, min] = process.versions.node.split(".").map(Number);
const canLoad = maj > 22 || (maj === 22 && min >= 18);
const handlers = {};
let handlerNote = "";
if (canLoad) {
  globalThis.__fakeCreateClient = fakeClient;
  const handlerRef = { cur: null };
  globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "https://fake.invalid", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service", ZOZ_FACTORY_GITHUB_TOKEN: "gh" })[k] }, serve: (h) => { handlerRef.cur = h; } };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { work.push("fetch:" + String(u)); return new Response("{}", { status: 500 }); };
  const dir = path.join(os.tmpdir(), "zoz-factory-guard-" + process.pid); mkdirSync(dir, { recursive: true });
  for (const fn of Object.keys(SPEC)) {
    let src = readFileSync(new URL("../supabase/functions/" + fn + "/index.ts", import.meta.url), "utf8");
    src = src.replace(/^import\s*\{\s*createClient\s*\}\s*from\s*"[^"]*supabase-js[^"]*";?/m, "const createClient = (...a) => globalThis.__fakeCreateClient(...a);");
    src = src.replace(/^import\s+"jsr:[^"]*";?/m, "");
    const f = path.join(dir, fn + ".ts"); writeFileSync(f, src);
    try { await import(pathToFileURL(f).href); handlers[fn] = handlerRef.cur; } catch (e) { handlerNote += fn + ": " + e.message + "; "; }
  }
}
const t = canLoad ? test : test.skip;
if (!canLoad) test("factory stop-guard suite requires node >= 22.18", { skip: "handlers not loadable on this node" }, () => {});

async function call(fn, action, controls) {
  state = { controls }; work = [];
  const body = SPEC[fn].mode === "body" ? { action, worker_token: "w".repeat(40) } : { project_id: "11111111-1111-4111-8111-111111111111" };
  const res = await handlers[fn](new Request("https://fake.invalid/fn", { method: "POST", headers: { authorization: "Bearer user-token", "content-type": "application/json" }, body: JSON.stringify(body) }));
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, work: [...work] };
}

// worker_claim authenticates by token first (one read of the token row, no write); nothing else may run.
const allowedReads = (fn, action) => (fn === "zoz-managed-app-control" && action === "worker_claim" ? ["db:zoz_pro_managed_app_worker_tokens"] : []);

t("all seven functions load under the fake client", () => {
  assert.equal(handlerNote, "", handlerNote);
  for (const fn of Object.keys(SPEC)) assert.equal(typeof handlers[fn], "function", fn);
});

t("declared action lists cover every action name found in source (new actions fail this test until classified)", () => {
  for (const fn of ["zoz-screen-factory", "zoz-managed-app-control"]) {
    const src = readFileSync(new URL("../supabase/functions/" + fn + "/index.ts", import.meta.url), "utf8");
    const found = new Set([...src.matchAll(/action\s*===\s*"([a-z_0-9]+)"/g)].map((m) => m[1]));
    const declared = new Set([...SPEC[fn].actions.blocked, ...SPEC[fn].actions.open]);
    for (const a of found) assert.ok(declared.has(a), fn + " action not classified: " + a);
  }
});

for (const fn of Object.keys(SPEC)) {
  for (const action of SPEC[fn].actions.blocked) {
    t(fn + " / " + action + ": paused -> 423 and zero work", async () => {
      const r = await call(fn, action, "paused");
      assert.equal(r.status, 423, JSON.stringify(r.data));
      assert.equal(r.data.error, "autonomy_paused");
      assert.deepEqual(r.work, allowedReads(fn, action));
    });
    t(fn + " / " + action + ": controls unreadable -> 503 and zero work (fail closed)", async () => {
      const r = await call(fn, action, "unreadable");
      assert.equal(r.status, 503, JSON.stringify(r.data));
      assert.equal(r.data.error, "autonomy_controls_unreadable");
      assert.deepEqual(r.work, allowedReads(fn, action));
    });
    t(fn + " / " + action + ": not paused -> guard does not block", async () => {
      for (const c of ["none", "unpaused"]) {
        const r = await call(fn, action, c);
        assert.notEqual(r.status, 423);
        assert.notEqual(r.data.error, "autonomy_controls_unreadable");
      }
    });
  }
  for (const action of SPEC[fn].actions.open) {
    t(fn + " / " + action + ": stays available while paused", async () => {
      const r = await call(fn, action, "paused");
      assert.notEqual(r.status, 423, JSON.stringify(r.data));
    });
  }
}
