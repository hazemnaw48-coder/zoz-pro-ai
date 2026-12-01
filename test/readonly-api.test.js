import test from "node:test";
import assert from "node:assert/strict";
import { handleReadOnlyApi, createStateSource, createSupabaseReadSource, parsePaging } from "../src/readonly-api.js";

function call(method, path, opts, headers = {}) {
  let out;
  const sendJson = (_r, status, body) => { out = { status, body }; };
  const url = new URL("http://x" + path);
  return handleReadOnlyApi({ method, headers }, {}, url, { ...opts, sendJson }).then((h) => ({ h, out }));
}
const state = { contacts: [{ id: "c1", status: "lead" }, { id: "c2", status: "customer" }], tasks: [{ id: "t1" }], approvals: [] };

test("state source lists, filters, pages", async () => {
  const source = createStateSource(async () => state);
  const a = await call("GET", "/api/readonly/contacts?status=customer", { source });
  assert.equal(a.out.body.total, 1); assert.equal(a.out.body.contacts[0].id, "c2");
  const s = await call("GET", "/api/readonly/summary", { source });
  assert.deepEqual(s.out.body.counts, { contacts: 2, tasks: 1, approvals: 0 });
});
test("non-GET is rejected and unrelated paths ignored", async () => {
  const source = createStateSource(async () => state);
  assert.equal((await call("POST", "/api/readonly/tasks", { source })).out.status, 405);
  assert.equal((await call("GET", "/api/tasks", { source })).h, false);
});
test("paging is clamped", () => {
  assert.equal(parsePaging(new URLSearchParams("limit=9999")).limit, 200);
  assert.equal(parsePaging(new URLSearchParams("limit=-1&offset=-5")).offset, 0);
});
test("supabase source only issues GET with caller JWT, never service key", async () => {
  const seen = [];
  const fetchImpl = async (u, init) => { seen.push({ u, init }); return { ok: true, status: 200, headers: { get: () => "0-0/7" }, json: async () => [{ id: 1 }] }; };
  const source = createSupabaseReadSource({ url: "https://p.supabase.co", anonKey: "anon", fetchImpl });
  const r = await call("GET", "/api/readonly/tasks?limit=5", { source }, { "x-owner-jwt": "jwt123" });
  assert.equal(r.out.status, 200); assert.equal(r.out.body.total, 7);
  assert.equal(seen.length, 1); assert.equal(seen[0].init.method, "GET");
  assert.equal(seen[0].init.headers.Authorization, "Bearer jwt123");
  assert.ok(!("body" in seen[0].init));
  const noJwt = await call("GET", "/api/readonly/tasks", { source });
  assert.equal(noJwt.out.status, 401); assert.equal(seen.length, 1);
});
test("upstream denial maps to status", async () => {
  const source = createSupabaseReadSource({ url: "https://p.supabase.co", anonKey: "a", fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.equal((await call("GET", "/api/readonly/approvals", { source }, { "x-owner-jwt": "j" })).out.status, 403);
});
