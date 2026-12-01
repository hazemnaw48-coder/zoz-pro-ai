// Applies the PROPOSED migration to a real Postgres (PGlite, WASM) and exercises its SQL functions.
// Local only: no Supabase project, no network, nothing applied to production. The live table
// zoz_pro_company_tasks is replaced by a minimal stub so the foreign key and the enqueue query resolve;
// the three Supabase roles are created so the GRANT/REVOKE statements run.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let PGlite = null; try { ({ PGlite } = await import("@electric-sql/pglite")); } catch {}
const opts = { skip: PGlite ? false : "PGlite not installed: run npm install" };

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = join(here, "..", "supabase", "migrations", "20261201160000_zoz_operator_pump.sql");
const MIGRATION = readFileSync(MIGRATION_PATH, "utf8");

const STUB = `
create role anon;
create role authenticated;
create role service_role;
create table public.zoz_pro_company_tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default '3361f235-cf85-4678-b7ab-87068f06c207',
  status text not null default 'queued',
  input jsonb not null default '{}'::jsonb,
  result jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz
);`;

const db = PGlite ? new PGlite() : null;
if (db) { await db.exec(STUB); await db.exec(MIGRATION); }

const q = async (sql, params) => (await db.query(sql, params)).rows;

async function reset() {
  await db.exec("truncate table zoz_operator_jobs, zoz_operator_outbox, zoz_operator_followups, zoz_operator_dead_letter, zoz_operator_runs, zoz_pro_company_tasks cascade;");
  await db.exec("update zoz_operator_kill set engaged = true;");
}

async function addTask({ msgId = null, status = "queued", source = "whatsapp_inbound", text = "where is my order", ageSeconds = 0 } = {}) {
  const input = { source, sender_phone: "+201222748475", customer_message: text, classification: "needs_context" };
  if (msgId) input.source_provider_message_id = msgId;
  const r = await q("insert into zoz_pro_company_tasks (status, input, created_at) values ($1, $2::jsonb, now() - make_interval(secs => $3)) returning id", [status, JSON.stringify(input), ageSeconds]);
  return r[0].id;
}

const enqueue = async (n = 50) => Number((await q("select zoz_operator_enqueue($1) as n", [n]))[0].n);
const claim = async ({ limit = 20, owner = "worker-a", lease = 120, maxAttempts = 4 } = {}) =>
  await q("select * from zoz_operator_claim($1, $2, $3, $4)", [limit, lease, owner, maxAttempts]);
const job = async (id) => (await q("select * from zoz_operator_jobs where id = $1", [id]))[0];
const count = async (t) => Number((await q(`select count(*) as n from ${t}`))[0].n);

test("1. the migration applies cleanly and seeds the kill switch engaged", opts, async () => {
  const kill = await q("select scope, engaged from zoz_operator_kill order by scope");
  assert.deepEqual(kill.map((r) => r.scope), ["all", "external_comms", "spend"]);
  assert.ok(kill.every((r) => r.engaged === true), "every scope starts engaged");

  const tables = await q("select relname, relrowsecurity from pg_class where relkind = 'r' and relname like 'zoz_operator_%' order by relname");
  assert.deepEqual(tables.map((t) => t.relname), [
    "zoz_operator_dead_letter", "zoz_operator_followups", "zoz_operator_jobs",
    "zoz_operator_kill", "zoz_operator_outbox", "zoz_operator_runs",
  ]);
  assert.ok(tables.every((t) => t.relrowsecurity === true), "RLS on for every pump table");

  const policies = await q("select count(*) as n from pg_policies where schemaname = 'public' and tablename like 'zoz_operator_%'");
  assert.equal(Number(policies[0].n), 0, "no policies: only the service role gets through");
});

test("2. only the service role may execute the pump functions or read its tables", opts, async () => {
  for (const [role, expected] of [["anon", false], ["authenticated", false], ["service_role", true]]) {
    const fn = await q("select has_function_privilege($1, 'public.zoz_operator_claim(integer,integer,text,integer,integer)', 'execute') as ok", [role]);
    assert.equal(fn[0].ok, expected, `${role} execute on zoz_operator_claim`);
    const tbl = await q("select has_table_privilege($1, 'public.zoz_operator_jobs', 'select') as ok", [role]);
    assert.equal(tbl[0].ok, expected, `${role} select on zoz_operator_jobs`);
  }
  for (const sig of ["zoz_operator_enqueue(integer,integer)", "zoz_operator_complete(uuid,text,integer,text,text)", "zoz_operator_fail(uuid,text,integer,text)"]) {
    const fn = await q(`select has_function_privilege('anon', 'public.${sig}', 'execute') as ok`);
    assert.equal(fn[0].ok, false, `anon must not execute ${sig}`);
  }
});

test("3. enqueue mirrors whatsapp_inbound tasks that are queued or already running, once, without starving behind them", opts, async () => {
  await reset();
  await addTask();
  await addTask();
  await addTask({ status: "running" });   // cron job 10 (zoz-company-agent) claims by owner+status with no source filter,
  await addTask({ source: "manual" });    // so a whatsapp_inbound task can already be 'running' when the pump looks

  assert.equal(await enqueue(50), 3, "queued and running whatsapp_inbound tasks are mirrored, other sources are not");
  assert.equal(await enqueue(50), 0, "a second mirror adds nothing");
  assert.equal(await count("zoz_operator_jobs"), 3);
  const j = (await q("select * from zoz_operator_jobs order by source_status limit 1"))[0];
  assert.equal(j.source, "whatsapp_inbound");
  assert.equal(j.status, "queued");
  assert.equal(j.attempts, 0);
  assert.ok(j.source_created_at instanceof Date, "the source task's age is carried on the job");
  const running = (await q("select * from zoz_operator_jobs where source_status = 'running'"));
  assert.equal(running.length, 1, "a task the worker already took is still mirrored");

  // Regression: a backlog of already-mirrored tasks used to fill the limit, so new rows were never reached.
  await reset();
  for (let i = 0; i < 3; i++) await addTask();
  assert.equal(await enqueue(2), 2);
  assert.equal(await enqueue(2), 1, "the third task is reached on the next call, not starved");
});

test("4. a duplicate provider message id is skipped instead of aborting the whole mirror", opts, async () => {
  await reset();
  await addTask({ msgId: "wamid.DUP" });
  await addTask({ msgId: "wamid.DUP" });
  assert.equal(await enqueue(50), 1, "one job, no error");
  assert.equal(await count("zoz_operator_jobs"), 1);
  const ids = await q("select provider_message_id from zoz_operator_jobs");
  assert.deepEqual(ids.map((r) => r.provider_message_id), ["wamid.DUP"]);
});

test("4b. a task older than the age window is not mirrored, and a stale job is dead-lettered instead of drafted", opts, async () => {
  await reset();
  await addTask({ ageSeconds: 3 * 86400 });
  await addTask();
  assert.equal(await enqueue(50), 1, "only the fresh task is mirrored");

  // A job whose source task has aged out (a long outage, or a backlog) must not become a late owner notice.
  await q("update zoz_operator_jobs set source_created_at = now() - interval '3 days'");
  const claimed = await claim({ owner: "worker-a" });
  assert.equal(claimed.length, 0, "a stale job is not handed out");
  const j = (await q("select * from zoz_operator_jobs limit 1"))[0];
  assert.equal(j.status, "dead");
  assert.equal(j.last_error_code, "stale_task");
  assert.equal(await count("zoz_operator_dead_letter"), 1);
  assert.equal(await count("zoz_operator_outbox"), 0);
});

test("4c. batch limits: enqueue takes at most its limit and claim never exceeds 50", opts, async () => {
  await reset();
  for (let i = 0; i < 60; i++) await addTask();
  assert.equal(await enqueue(5), 5, "enqueue honours the limit it was given");
  assert.equal(await enqueue(500), 55, "and mirrors the rest on the next call");
  assert.equal(await count("zoz_operator_jobs"), 60);

  const claimed = await claim({ limit: 500, owner: "worker-a" });
  assert.equal(claimed.length, 50, "claim caps at 50 even when asked for 500");
  assert.equal(new Set(claimed.map((r) => r.id)).size, 50, "no job is handed out twice in one claim");
  assert.equal((await claim({ limit: 500, owner: "worker-b" })).length, 10, "the remainder is claimed next");
});

test("4d. a task the company worker flipped to running before the pump looks still reaches the operator, and the pump never writes to it", opts, async () => {
  await reset();
  const taskId = await addTask();

  // Exactly what cron job 10 does: zoz-company-agent run_next selects by owner_id + status='queued' (no source filter),
  // then PATCHes that row to running. This happens before the pump's next tick.
  await q("update zoz_pro_company_tasks set status = 'running', started_at = now(), updated_at = now() where id = $1", [taskId]);
  const before = (await q("select to_jsonb(t) as row from zoz_pro_company_tasks t where id = $1", [taskId]))[0].row;

  assert.equal(await enqueue(50), 1, "a task already running is still mirrored");
  const job = (await q("select * from zoz_operator_jobs where source_task_id = $1", [taskId]))[0];
  assert.equal(job.source_status, "running", "the job records the status the worker left behind");
  assert.equal(job.payload.source, "whatsapp_inbound");

  const claimed = await claim({ owner: "operator-worker" });
  assert.equal(claimed.length, 1);
  const done = await q("select zoz_operator_complete($1, 'draft', 900, 'external_comms_killed', $2) as r", [job.id, "operator-worker"]);
  assert.equal(done[0].r, "succeeded");
  assert.equal(await count("zoz_operator_outbox"), 1, "the operator still produces its draft");

  const after = (await q("select to_jsonb(t) as row from zoz_pro_company_tasks t where id = $1", [taskId]))[0].row;
  assert.deepEqual(after, before, "the pump never changes the source task: same status, same timestamps, same payload");
  assert.equal(after.status, "running", "the company worker's claim is left exactly as it was");
});

test("5. claim leases a queued job once and leaves a live lease alone", opts, async () => {
  await reset();
  await addTask();
  await enqueue(50);

  const first = await claim({ owner: "worker-a" });
  assert.equal(first.length, 1);
  assert.equal(first[0].status, "leased");
  assert.equal(first[0].lease_owner, "worker-a");
  assert.equal(first[0].attempts, 1);

  assert.equal((await claim({ owner: "worker-b" })).length, 0, "a live lease is not claimable");
  const j = await job(first[0].id);
  assert.equal(j.lease_owner, "worker-a");
  assert.equal(j.attempts, 1);
});

test("6. an expired lease is reclaimed, a live lease is not (crash recovery)", opts, async () => {
  await reset();
  await addTask();
  await addTask();
  await enqueue(50);
  const held = await claim({ owner: "worker-a" });
  assert.equal(held.length, 2);
  const [crashed, live] = held;

  await q("update zoz_operator_jobs set lease_expires_at = now() - interval '1 second' where id = $1", [crashed.id]);

  const reclaimed = await claim({ owner: "worker-b" });
  assert.equal(reclaimed.length, 1, "only the expired lease is taken");
  assert.equal(reclaimed[0].id, crashed.id);
  assert.equal(reclaimed[0].lease_owner, "worker-b");
  assert.equal(reclaimed[0].attempts, 2, "the crashed attempt is counted");

  const stillLive = await job(live.id);
  assert.equal(stillLive.status, "leased");
  assert.equal(stillLive.lease_owner, "worker-a");
  assert.equal(stillLive.attempts, 1, "the live lease is untouched");

  const third = await claim({ owner: "worker-c" });
  assert.equal(third.length, 0, "nothing else is due");
});

test("7. an expired lease with no attempts left is dead-lettered, not reclaimed", opts, async () => {
  await reset();
  await addTask();
  await enqueue(50);
  const [j] = await claim({ owner: "worker-a", maxAttempts: 4 });
  await q("update zoz_operator_jobs set attempts = 4, lease_expires_at = now() - interval '1 second' where id = $1", [j.id]);

  const claimed = await claim({ owner: "worker-b", maxAttempts: 4 });
  assert.equal(claimed.length, 0, "an exhausted expired lease is not handed out again");
  const dead = await job(j.id);
  assert.equal(dead.status, "dead");
  assert.equal(dead.last_error_code, "lease_expired");
  assert.equal(dead.lease_owner, null);
  assert.equal(await count("zoz_operator_dead_letter"), 1);
  assert.equal(await count("zoz_operator_outbox"), 0, "a dead job produces no draft");
});

test("8. complete writes one draft and one follow-up, is idempotent, and refuses a stale worker", opts, async () => {
  await reset();
  await addTask();
  await enqueue(50);
  const [j] = await claim({ owner: "worker-a" });

  const stale = await q("select zoz_operator_complete($1, $2, 900, 'external_comms_killed', $3) as r", [j.id, "draft body", "worker-b"]);
  assert.equal(stale[0].r, "lease_lost");
  assert.equal(await count("zoz_operator_outbox"), 0, "a stale worker writes nothing");
  assert.equal((await job(j.id)).status, "leased", "the job stays with its real holder");

  const ok = await q("select zoz_operator_complete($1, $2, 900, 'external_comms_killed', $3) as r", [j.id, "draft body", "worker-a"]);
  assert.equal(ok[0].r, "succeeded");
  assert.equal(await count("zoz_operator_outbox"), 1);
  assert.equal(await count("zoz_operator_followups"), 1);
  const draft = (await q("select * from zoz_operator_outbox"))[0];
  assert.equal(draft.status, "draft");
  assert.equal(draft.requires_owner_approval, true);
  assert.equal(draft.send_blocked_reason, "external_comms_killed");
  const f = (await q("select * from zoz_operator_followups"))[0];
  assert.equal(f.status, "pending");
  assert.equal(f.kind, "owner_triage_check");

  const again = await q("select zoz_operator_complete($1, $2, 900, 'external_comms_killed', $3) as r", [j.id, "second body", "worker-a"]);
  assert.equal(again[0].r, "duplicate");
  assert.equal(await count("zoz_operator_outbox"), 1, "still exactly one draft");
  assert.equal((await job(j.id)).status, "succeeded");
});

test("9. fail backs off on the ladder, dead-letters at the cap, and never resurrects a finished job", opts, async () => {
  await reset();
  await addTask();
  await enqueue(50);
  const [j] = await claim({ owner: "worker-a", maxAttempts: 4 });

  const retry = await q("select zoz_operator_fail($1, 'boom', 4, $2) as r", [j.id, "worker-a"]);
  assert.equal(retry[0].r, "retry");
  const afterFail = await job(j.id);
  assert.equal(afterFail.status, "failed");
  assert.equal(afterFail.lease_owner, null);
  const secs = Number((await q("select extract(epoch from (next_attempt_at - now())) as s from zoz_operator_jobs where id = $1", [j.id]))[0].s);
  assert.ok(secs > 20 && secs < 40, `first backoff is about 30s, got ${secs}`);
  assert.equal((await claim({ owner: "worker-b" })).length, 0, "a backing-off job is not due yet");

  // the ladder itself
  const ladder = [];
  for (const attempts of [1, 2, 3, 4]) {
    await q("update zoz_operator_jobs set status = 'leased', attempts = $2, lease_owner = 'worker-a', lease_expires_at = now() + interval '60 seconds' where id = $1", [j.id, attempts]);
    const r = await q("select zoz_operator_fail($1, 'boom', 4, $2) as r", [j.id, "worker-a"]);
    const row = await job(j.id);
    ladder.push({ attempts, result: r[0].r, next: row.next_attempt_at });
    if (r[0].r === "retry") {
      const s = Number((await q("select extract(epoch from (next_attempt_at - now())) as s from zoz_operator_jobs where id = $1", [j.id]))[0].s);
      assert.ok(Math.abs(s - [30, 120, 600][attempts - 1]) < 5, `rung ${attempts} waits ${[30, 120, 600][attempts - 1]}s, got ${s}`);
    }
  }
  assert.deepEqual(ladder.map((x) => x.result), ["retry", "retry", "retry", "dead"]);
  assert.equal((await job(j.id)).status, "dead");
  assert.equal(await count("zoz_operator_dead_letter"), 1);

  const deadFail = await q("select zoz_operator_fail($1, 'again', 4, null) as r", [j.id]);
  assert.equal(deadFail[0].r, "dead", "a dead job stays dead");

  // a succeeded job is not turned back into a retry by a late fail
  await reset();
  await addTask();
  await enqueue(50);
  const [k] = await claim({ owner: "worker-a" });
  await q("select zoz_operator_complete($1, 'body', 900, 'external_comms_killed', $2)", [k.id, "worker-a"]);
  const late = await q("select zoz_operator_fail($1, 'late', 4, $2) as r", [k.id, "worker-a"]);
  assert.equal(late[0].r, "duplicate");
  assert.equal((await job(k.id)).status, "succeeded");
});

test("10. the file contains no live schedule and touches no existing table", opts, async () => {
  for (const line of MIGRATION.split("\n")) {
    const t = line.trim();
    if (t.includes("cron.schedule") || t.includes("vault.create_secret") || t.includes("net.http_post")) {
      assert.ok(t.startsWith("--"), `schedule line must stay commented: ${t.slice(0, 60)}`);
    }
  }
  assert.ok(!/alter\s+table\s+(if\s+exists\s+)?public\.zoz_pro_company_tasks/i.test(MIGRATION), "the source task table is not altered");
  assert.ok(!/create\s+table\s+(if\s+not\s+exists\s+)?public\.(?!zoz_operator_)/i.test(MIGRATION), "only zoz_operator_* tables are created");
  assert.match(MIGRATION, /PROPOSED MIGRATION — NOT APPLIED/);
});
