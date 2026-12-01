// Verifies docs/operator/proposed_migration_zoz_operator_jobs.sql against a REAL Postgres engine (PGlite, in-process WASM).
// PGlite is not a repo dependency: set PGLITE_PATH to its dist/index.js. Without it these tests skip (reported as skipped).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const PATHS = [process.env.PGLITE_PATH, "/tmp/pgl/node_modules/@electric-sql/pglite/dist/index.js"].filter(Boolean);
let PGlite = null;
for (const p of PATHS) { try { ({ PGlite } = await import(p)); break; } catch {} }
const sql = fs.readFileSync(new URL("../docs/operator/proposed_migration_zoz_operator_jobs.sql", import.meta.url), "utf8");
const opts = { skip: PGlite ? false : "PGlite not available (set PGLITE_PATH)" };
const ins = (db, id, extra = {}) => db.query(
  "insert into zoz_operator_jobs (id, tenant_id, idempotency_key, text, klass, kind, state, next_run_at, result) values ($1,'t',$2,'run tests','safe','run_tests',$3,$4,$5) returning id",
  [id, extra.idem ?? id, extra.state ?? "queued", extra.next ?? new Date(Date.now() - 1000).toISOString(), extra.result ?? null]);

test("migration applies cleanly on Postgres and enables RLS with no policies", opts, async () => {
  const db = new PGlite(); await db.exec(sql.replace(/public\./g, ""));
  const r = await db.query("select relname, relrowsecurity from pg_class where relname in ('zoz_operator_jobs','zoz_operator_events') order by 1");
  assert.deepEqual(r.rows.map((x) => x.relrowsecurity), [true, true]);
  assert.equal((await db.query("select count(*)::int n from pg_policies where tablename like 'zoz_operator%'")).rows[0].n, 0);
  await db.exec(sql.replace(/public\./g, ""));   // idempotent re-apply
});

test("constraints: idempotency unique, valid states only, 'succeeded' requires evidence", opts, async () => {
  const db = new PGlite(); await db.exec(sql.replace(/public\./g, ""));
  await ins(db, "J-0001", { idem: "t:wamid.1" });
  await assert.rejects(ins(db, "J-0002", { idem: "t:wamid.1" }), /unique|duplicate/i);
  await assert.rejects(ins(db, "J-0003", { state: "done" }), /check/i);
  await assert.rejects(ins(db, "J-0004", { state: "succeeded" }), /check/i);
  await assert.rejects(ins(db, "J-0005", { state: "succeeded", result: JSON.stringify({ evidence: [] }) }), /check/i);
  await ins(db, "J-0006", { state: "succeeded", result: JSON.stringify({ evidence: ["tests: 3 passed"] }) });
});

test("claim function: due jobs only, one winner per job, attempts and lease set, empty when nothing due", opts, async () => {
  const db = new PGlite(); await db.exec(sql.replace(/public\./g, ""));
  await ins(db, "J-0001"); await ins(db, "J-0002", { next: new Date(Date.now() + 3600_000).toISOString() });
  const a = (await db.query("select * from zoz_operator_claim('w1')")).rows;
  assert.equal(a.length, 1); assert.equal(a[0].id, "J-0001"); assert.equal(a[0].state, "running"); assert.equal(a[0].attempts, 1);
  assert.ok(new Date(a[0].lease_expires_at) > new Date());
  assert.equal((await db.query("select * from zoz_operator_claim('w2')")).rows.length, 0, "running job and future job are not claimable");
  await db.query("update zoz_operator_jobs set state='retry_wait', next_run_at=now() - interval '1 second' where id='J-0001'");
  const b = (await db.query("select * from zoz_operator_claim('w2')")).rows;
  assert.equal(b[0].attempts, 2); assert.equal(b[0].worker_id, "w2");
});
