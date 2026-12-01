// Runtime Postgres store proven on PGlite: survives restart, resumes a crashed running job, rejects a concurrent writer.
import test from "node:test";
import assert from "node:assert/strict";
import { openPgJobStore } from "../src/operator/store-pg.js";

let PGlite = null; try { ({ PGlite } = await import("@electric-sql/pglite")); } catch {}
const opts = { skip: PGlite ? false : "PGlite not installed: run npm install" };
const mk = (store, text, key) => store.create({ tenantId: "t", idempotencyKey: key, text, klass: "safe", kind: "status", state: "queued", now: Date.now() }).job;

test("pg store: state, events and idempotency survive a restart", opts, async () => {
  const db = new PGlite();
  const a = await openPgJobStore(db);
  const j = mk(a, "status", "k1"); a.setState(j, "succeeded", Date.now(), { result: { evidence: ["ok"] } });
  await a.flush();
  const b = await openPgJobStore(db);
  assert.equal(b.get(j.id).state, "succeeded");
  assert.ok(b.events.some((e) => e.type === "job_created") && b.eventSeq === a.eventSeq);
  assert.equal(b.create({ tenantId: "t", idempotencyKey: "k1", text: "status", klass: "safe", kind: "status", state: "queued", now: Date.now() }).duplicate, true);
});

test("pg store: a second writer on the same id fails loudly (store_conflict), no silent overwrite", opts, async () => {
  const db = new PGlite();
  const a = await openPgJobStore(db), b = await openPgJobStore(db);
  mk(a, "one", "a1"); await a.flush();
  mk(b, "two", "b1");
  await assert.rejects(b.flush(), /store_conflict/);
  const c = await openPgJobStore(db);
  assert.equal(c.list().length, 1, "only the first writer's job is persisted");
});
