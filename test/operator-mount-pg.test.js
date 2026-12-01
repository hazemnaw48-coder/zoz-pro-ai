// Operator mounted on the Postgres store (PGlite stands in for Supabase/Postgres). Closed by default. Local only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";

let PGlite = null; try { ({ PGlite } = await import("@electric-sql/pglite")); } catch {}
const opts = { skip: PGlite ? false : "PGlite not installed: run npm install" };
const OWNER = "15550001111", PN = "PN", S = "app-secret";
const ENV = { ZOZ_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "op-mpg-")), ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1", ZOZ_OPERATOR_STORE: "postgres", ZOZ_OPERATOR_WORKER_INTERVAL_MS: "100",
  META_WHATSAPP_APP_SECRET: S, META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: PN, ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER, ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z" };
const wh = (id) => { const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: PN }, messages: [{ id, from: OWNER, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "status" } }] } }] }] });
  return { raw, sig: "sha256=" + createHmac("sha256", S).update(raw).digest("hex") }; };

test("closed by default; postgres store needs a database URL and the pg driver (explicit errors, nothing silent)", async () => {
  const { buildOperatorFromEnvAsync } = await import("../src/operator/mount.js");
  assert.equal(await buildOperatorFromEnvAsync({}), null);
  await assert.rejects(buildOperatorFromEnvAsync({ ...ENV }), /ZOZ_OPERATOR_DATABASE_URL missing/);
  await assert.rejects(buildOperatorFromEnvAsync({ ...ENV, ZOZ_OPERATOR_DATABASE_URL: "postgres://x" }), /pg_driver_not_installed/);
});

test("HTTP mount on the Postgres store: webhook -> worker loop -> durable in Postgres -> restart -> state intact; readiness lists blockers", opts, async () => {
  Object.assign(process.env, ENV); delete process.env.META_WHATSAPP_ACCESS_TOKEN;
  const { server } = await import("../src/server.js");
  const { buildOperatorFromEnvAsync, setOperatorForTests, resetOperatorForTests } = await import("../src/operator/mount.js");
  const db = new PGlite();
  resetOperatorForTests(); const op1 = await buildOperatorFromEnvAsync(process.env, { pgClient: db }); assert.equal(op1.storeKind, "postgres"); setOperatorForTests(op1);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok" };
  try {
    const a = wh("wamid.PG1"); assert.equal((await fetch(base + "/operator/whatsapp", { method: "POST", body: a.raw, headers: { "x-hub-signature-256": a.sig } })).status, 200);
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 100)); if ((await (await fetch(base + "/operator/status", { headers: B })).json()).health.counts.succeeded) break; }
    assert.equal((await (await fetch(base + "/operator/status", { headers: B })).json()).health.counts.succeeded, 1);
    const rd = await (await fetch(base + "/operator/readiness", { headers: B })).json();
    assert.equal(rd.store.kind, "postgres"); assert.equal(rd.outboundAdapter, "MOCK_ADAPTER_NOT_WHATSAPP"); assert.ok(rd.blockers.includes("no real WhatsApp sender configured"));
    assert.ok(!JSON.stringify(rd).includes("app-secret") && !JSON.stringify(rd).includes("tok\""), "readiness shows booleans only");
    assert.equal((await fetch(base + "/operator/readiness")).status, 401);
    await op1.store.flush();
    // restart: a second operator on the same database sees the same state and dedupes the replay
    resetOperatorForTests(); const op2 = await buildOperatorFromEnvAsync(process.env, { pgClient: db }); setOperatorForTests(op2);
    assert.equal(op2.store.list().length, 1); assert.equal(op2.store.list()[0].state, "succeeded");
    assert.equal((await fetch(base + "/operator/whatsapp", { method: "POST", body: a.raw, headers: { "x-hub-signature-256": a.sig } })).status, 200);
    assert.equal(op2.store.list().length, 1, "replay after restart creates no second job");
  } finally { server.close(); resetOperatorForTests(); delete process.env.ZOZ_OPERATOR_STORE; delete process.env.ZOZ_OPERATOR_WORKER_INTERVAL_MS; }
});

test("fail closed: a second writer on the same Postgres state stops claiming work and status reports storeFatal", opts, async () => {
  const { createOperator } = await import("../src/operator/operator.js");
  const { openPgJobStore } = await import("../src/operator/store-pg.js");
  const db = new PGlite(); const a = await openPgJobStore(db), b = await openPgJobStore(db);
  const mk = (s) => createOperator({ tenant: { getOwnerSession: () => null }, executors: { status: async () => ({ ok: true, evidence: ["ok"] }) }, store: s });
  const opA = mk(a), opB = mk(b);
  a.create({ tenantId: "t", idempotencyKey: "x", text: "status", klass: "safe", kind: "status", state: "queued", now: Date.now() }); await a.flush();
  b.create({ tenantId: "t", idempotencyKey: "y", text: "status", klass: "safe", kind: "status", state: "queued", now: Date.now() });
  await assert.rejects(b.flush(), /store_conflict/);
  assert.equal(b.fatal, "store_conflict");
  await opB.drain(Date.now); assert.equal(b.list().every((j) => j.state === "queued"), true, "stale instance claims nothing");
  await opA.drain(Date.now); assert.equal(a.list()[0].state, "succeeded", "the owning instance keeps working");
});
