// ZOZ owns the task; Instinct is a detachable provider. Local only. The Instinct adapter here uses a CONTRACT STUB transport
// (labelled), not live Instinct. The alternate engine in the continuity test is REAL: ZOZ's own executors (node --test, status).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobStore } from "../src/operator/queue.js";
import { openFileJobStore } from "../src/operator/store-file.js";
import { openPgJobStore } from "../src/operator/store-pg.js";
import { createOperator } from "../src/operator/operator.js";
import { createSafeExecutors } from "../src/operator/executors.js";
import { createMockSender } from "../src/operator/senders.js";
import { createProviderRegistry, createLocalEngineProvider, createInstinctProvider } from "../src/operator/providers.js";
import { createBudget } from "../src/operator/budget.js";
import { createScheduler } from "../src/operator/scheduler.js";
import { defineAgent, assignJob, listAgents } from "../src/operator/agents.js";
import { setKill } from "../src/operator/kill.js";
import { exportBundle, importBundle, toNdjson } from "../src/operator/export.js";

let PGlite = null; try { ({ PGlite } = await import("@electric-sql/pglite")); } catch {}
const mkJob = (s, kind, key, text = kind) => s.create({ tenantId: "t", idempotencyKey: key, text, klass: "safe", kind, state: "queued", now: Date.now() }).job;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "op-prov-"));
const fakeClock = (t = 1_000_000) => { const c = () => c.t; c.t = t; return c; };

test("1. core modules have no Instinct dependency", () => {
  for (const f of ["queue", "operator", "scheduler", "store-file", "store-pg", "export", "kill", "budget", "agents", "policy", "executors"]) {
    const src = fs.readFileSync(new URL(`../src/operator/${f}.js`, import.meta.url), "utf8");
    assert.ok(!/instinct/i.test(src.replace(/\/\/.*$/gm, "")), `${f}.js must not reference Instinct in code`);
  }
});

test("2. failover, retry, timeout, circuit breaker (open -> half-open -> closed)", async () => {
  const store = new JobStore(), clock = fakeClock();
  let aCalls = 0, aMode = "throw";
  const reg = createProviderRegistry({ store, clock, policy: { retries: 1, retryDelayMs: 1, timeoutMs: 50, failureThreshold: 2, cooldownMs: 1000 } });
  reg.register({ id: "A", kinds: ["status"], priority: 1, invoke: async () => { aCalls++; if (aMode === "throw") throw new Error("boom"); if (aMode === "hang") return new Promise(() => {}); return { ok: true, evidence: ["a ok"] }; } });
  reg.register({ id: "B", kinds: ["status"], priority: 2, invoke: async () => ({ ok: true, evidence: ["b ok"] }) });
  const j = mkJob(store, "status", "k");
  let r = await reg.execute(j);
  assert.equal(r.provider, "B"); assert.equal(aCalls, 2, "retried once inside the call");
  r = await reg.execute(j);   // second failure -> breaker opens
  assert.equal(reg.status().find((p) => p.id === "A").circuit.state, "open");
  const before = aCalls; r = await reg.execute(j);
  assert.equal(aCalls, before, "open circuit: provider not called"); assert.equal(r.provider, "B");
  aMode = "ok"; clock.t += 1500;   // cooldown passed -> half-open probe succeeds -> closed
  r = await reg.execute(j); assert.equal(r.provider, "A");
  assert.equal(reg.status().find((p) => p.id === "A").circuit.state, "closed");
  aMode = "hang"; clock.t += 0; r = await reg.execute(j);
  assert.equal(r.provider, "B", "hung provider times out and fails over");
  assert.ok(store.events.some((e) => e.type === "provider_failover") && store.events.some((e) => e.type === "circuit_open"));
});

test("2b. a task-level failure (retryable:false) does not fail over or trip the breaker; no provider -> explicit error", async () => {
  const store = new JobStore();
  const reg = createProviderRegistry({ store });
  let b = 0;
  reg.register({ id: "A", kinds: ["read"], priority: 1, invoke: async () => ({ ok: false, retryable: false, error: "bad_target" }) });
  reg.register({ id: "B", kinds: ["read"], priority: 2, invoke: async () => { b++; return { ok: true, evidence: ["x"] }; } });
  const r = await reg.execute(mkJob(store, "read", "k"));
  assert.equal(r.error, "bad_target"); assert.equal(b, 0);
  const n = await reg.execute(mkJob(store, "preview", "k2"));
  assert.match(n.error, /no_provider_available/);
});

test("3. budget: payment cap defaults to 0, alert before exhaustion, auto-stop at limit, day rollover; durable", () => {
  const store = new JobStore(), clock = fakeClock(Date.parse("2026-12-01T10:00:00Z"));
  const b = createBudget(store, { clock });
  assert.equal(b.reserve("x", { paymentCents: 1 }).reason, "payment_cap_zero_or_exceeded");
  assert.equal(b.reserve("x").ok, true);
  b.setLimits("y", { callsPerDay: 5, alertAt: 0.6 });
  for (let i = 0; i < 2; i++) assert.ok(b.reserve("y").ok);
  assert.ok(!store.events.some((e) => e.type === "budget_alert"));
  assert.ok(b.reserve("y").ok); assert.ok(store.events.some((e) => e.type === "budget_alert" && e.id === "y"), "alert at 60% (3 of 5)");
  assert.ok(b.reserve("y").ok); assert.ok(b.reserve("y").ok);
  assert.equal(b.reserve("y").reason, "budget_exhausted", "stopped at the limit");
  assert.ok(store.events.some((e) => e.type === "budget_stop"));
  const restored = new JobStore().restore(JSON.parse(JSON.stringify(store.snapshot())));
  assert.equal(createBudget(restored, { clock }).reserve("y").reason, "budget_exhausted", "limit state survives restart");
  clock.t += 86_400_000; assert.ok(b.reserve("y").ok, "new UTC day resets usage");
  b.setLimits("z", { paymentCentsPerDay: 100 }); assert.ok(b.reserve("z", { paymentCents: 100 }).ok); assert.ok(!b.reserve("z", { paymentCents: 1 }).ok);
});

test("3b. budget exhaustion makes the registry skip that provider and fail over", async () => {
  const store = new JobStore(), budget = createBudget(store);
  budget.setLimits("A", { callsPerDay: 1 });
  const reg = createProviderRegistry({ store, budget });
  reg.register({ id: "A", kinds: ["status"], priority: 1, invoke: async () => ({ ok: true, evidence: ["a"] }) });
  reg.register({ id: "B", kinds: ["status"], priority: 2, invoke: async () => ({ ok: true, evidence: ["b"] }) });
  assert.equal((await reg.execute(mkJob(store, "status", "1"))).provider, "A");
  assert.equal((await reg.execute(mkJob(store, "status", "2"))).provider, "B");
  reg.register({ id: "P", kinds: ["analyze"], priority: 1, paymentCentsPerCall: 5, invoke: async () => ({ ok: true, evidence: ["paid"] }) });
  assert.match((await reg.execute(mkJob(store, "analyze", "3"))).error, /payment_cap/, "a paid provider is never called with the default cap of 0");
});

test("4. kill switch: all / provider / agent / scheduler / external comms; export stays available", async () => {
  const store = new JobStore(), clock = Date.now;
  const calls = [];
  const reg = createProviderRegistry({ store });
  reg.register({ id: "A", kinds: ["status", "read"], priority: 1, invoke: async (j) => { calls.push("A:" + j.kind); return { ok: true, evidence: ["a"] }; } });
  reg.register({ id: "B", kinds: ["status", "read"], priority: 2, invoke: async (j) => { calls.push("B:" + j.kind); return { ok: true, evidence: ["b"] }; } });
  const op = createOperator({ tenant: { getOwnerSession: () => ({ phone: "+1555", active: true, expiresAt: 9e15 }) }, engine: reg, sender: createMockSender(), store });
  store.meta.lastOwnerInboundAt = Date.now();
  mkJob(store, "status", "s1"); setKill(store, { scope: "provider", target: "A" });
  await op.drain(Date.now); assert.deepEqual(calls, ["B:status"], "killed provider skipped");
  mkJob(store, "read", "r1"); setKill(store, { scope: "agent", target: "read" });
  await op.drain(Date.now); assert.equal(calls.length, 1, "killed agent kind not executed");
  const held = store.list((j) => j.kind === "read")[0]; assert.equal(held.state, "queued"); assert.equal(held.attempts, 0, "no attempt consumed");
  setKill(store, { scope: "agent", target: "read", on: false });
  setKill(store, { scope: "all" }); mkJob(store, "status", "s2");
  await op.drain(Date.now); assert.equal(store.get("J-0003").state, "queued", "all killed: nothing runs, job kept");
  const bundle = exportBundle(store); assert.ok(bundle.tables.jobs.length >= 3, "export works while all is killed");
  const sched = createScheduler(store); sched.add({ id: "hb", kind: "status", everyMs: 1000, startAt: 0 });
  assert.equal(sched.tick(10_000).skipped, "scheduler_killed");
  setKill(store, { scope: "all", on: false }); setKill(store, { scope: "external_comms" });
  const e = await op.say(null, Date.now(), "hello");
  assert.equal(e.status, "blocked_by_kill");
  setKill(store, { scope: "external_comms", on: false });
  await op.drain(Date.now); assert.equal(store.get("J-0003").state, "succeeded", "resumes after un-kill");
  assert.throws(() => setKill(store, { scope: "bogus" }));
});

test("scheduler: idempotent per slot, restart-safe, no burst after downtime", () => {
  const file = path.join(tmp(), "s.json");
  const a = openFileJobStore(file); const sa = createScheduler(a);
  sa.add({ id: "hb", kind: "status", everyMs: 1000, startAt: 5000 });
  assert.equal(sa.tick(4000).created.length, 0);
  assert.equal(sa.tick(5000).created.length, 1); assert.equal(sa.tick(5000).created.length, 0, "double tick: no duplicate");
  const b = openFileJobStore(file); const sb = createScheduler(b);
  assert.equal(sb.tick(5500).created.length, 0, "restart: no duplicate");
  assert.equal(sb.tick(60_000).created.length, 1, "after long downtime only the latest slot runs");
  assert.equal(b.list().length, 2);
});

test("5. export is neutral, checksummed, redacts approval codes; imports into a fresh file store and a Postgres store", async () => {
  const src = openFileJobStore(path.join(tmp(), "a.json"));
  const j = mkJob(src, "status", "k1"); src.setState(j, "succeeded", Date.now(), { result: { evidence: ["ok"] } });
  const sens = src.create({ tenantId: "t", idempotencyKey: "k2", text: "merge PR 9", klass: "sensitive", kind: "merge", state: "awaiting_approval", now: Date.now() }).job;
  sens.approval = { code: "SECRETCODE9", status: "pending", actionHash: "h", expiresAt: Date.now() + 9e5 };
  src.pushOutbox({ at: 1, jobId: sens.id, text: "reply with SECRETCODE9 to approve", status: "sent" });
  const bundle = exportBundle(src);
  const wire = JSON.stringify(bundle);
  assert.ok(!wire.includes("SECRETCODE9"), "approval code never leaves in an export");
  assert.equal(bundle.format, "zoz-operator-export/1");
  assert.equal(toNdjson(bundle, "events").trim().split("\n").length, bundle.tables.events.length);
  // alternate environment 1: fresh file store
  const dst = openFileJobStore(path.join(tmp(), "b.json"));
  const rep = importBundle(JSON.parse(wire), dst);
  assert.equal(rep.jobs, 2); assert.equal(rep.approvalsLost, 1);
  assert.equal(dst.get(j.id).state, "succeeded"); assert.equal(dst.get(sens.id).error, "approval_lost_on_import");
  assert.equal(dst.create({ tenantId: "t", idempotencyKey: "k1", text: "x", klass: "safe", kind: "status", state: "queued", now: 1 }).duplicate, true, "idempotency survives import");
  assert.throws(() => importBundle(JSON.parse(wire), dst), /target_not_empty/);
  const bad = JSON.parse(wire); bad.tables.jobs[0].text = "tampered"; assert.throws(() => importBundle(bad, new JobStore()), /checksum_mismatch/);
  // alternate environment 2: Postgres (PGlite)
  if (PGlite) {
    const pg = await openPgJobStore(new PGlite()); importBundle(JSON.parse(wire), pg); await pg.flush();
    assert.equal(pg.get(j.id).state, "succeeded");
  }
});

test("6. Instinct adapter disabled -> REAL alternate engine runs safe tasks; no loss, no duplicate; re-enable keeps state", async () => {
  const file = path.join(tmp(), "state.json");
  let store = openFileJobStore(file);
  const stubCalls = [];
  const instinct = createInstinctProvider(async (job) => { stubCalls.push(job.id); return { ok: true, evidence: [`CONTRACT_STUB (not live Instinct) handled ${job.kind}`] }; }, { kinds: ["status", "run_tests"], priority: 1 });
  const build = (s) => {
    const executors = createSafeExecutors({ repoRoot: process.cwd(), store: s, env: {} });
    const reg = createProviderRegistry({ store: s, policy: { retryDelayMs: 1 } });
    reg.register(instinct); reg.register(createLocalEngineProvider(executors));
    const op = createOperator({ tenant: { getOwnerSession: () => ({ phone: "+1555", active: true, expiresAt: 9e15 }) }, engine: reg, sender: createMockSender(), store: s });
    return { op, reg };
  };
  let { op } = build(store);
  mkJob(store, "status", "m1"); await op.drain(Date.now);
  assert.equal(store.get("J-0001").result.provider, "instinct");
  // DISABLE Instinct entirely; queue 3 jobs incl. a real node --test run
  setKill(store, { scope: "provider", target: "instinct" });
  mkJob(store, "status", "m2"); mkJob(store, "run_tests", "m3", "run tests test/operator.test.js"); mkJob(store, "status", "m4");
  mkJob(store, "status", "m2");   // replay of m2: idempotency must not duplicate
  await op.drain(Date.now);
  const jobs = store.list();
  assert.equal(jobs.length, 4, "no duplicate created by the replay");
  assert.ok(jobs.every((j) => j.state === "succeeded"), JSON.stringify(jobs.map((j) => [j.id, j.state, j.error])));
  assert.deepEqual(jobs.slice(1).map((j) => j.result.provider), ["local-executor", "local-executor", "local-executor"]);
  assert.ok(jobs[2].result.evidence.some((e) => /node --test .*\d+ passed, 0 failed/.test(e)), "real tests actually ran");
  assert.deepEqual(stubCalls, ["J-0001"], "disabled Instinct was never called");
  // crash/restart from disk, then RE-ENABLE Instinct: state intact, new work goes to Instinct again
  store.close?.(); store = openFileJobStore(file); ({ op } = build(store));
  assert.equal(store.list().length, 4); assert.ok(store.list().every((j) => j.state === "succeeded"));
  setKill(store, { scope: "provider", target: "instinct", on: false });
  mkJob(store, "status", "m5"); await op.drain(Date.now);
  assert.equal(store.get("J-0005").result.provider, "instinct");
  assert.equal(new Set(store.list().map((j) => j.id)).size, 5);
  assert.ok(store.events.filter((e) => e.type === "job_state" && e.state === "succeeded").length === 5, "each job succeeded exactly once");
  store.close?.();
});

test("7. delegation: job -> named agent; allow-listed providers only; kill by agent name; sensitive gate not bypassed; durable + exported", async () => {
  const file = path.join(tmp(), "d.json"); let store = openFileJobStore(file);
  const calls = [];
  const mk = (s) => { const reg = createProviderRegistry({ store: s });
    reg.register({ id: "A", kinds: ["status", "read"], priority: 1, invoke: async (j) => { calls.push("A:" + j.id); return { ok: true, evidence: ["a"] }; } });
    reg.register({ id: "B", kinds: ["status", "read"], priority: 2, invoke: async (j) => { calls.push("B:" + j.id); return { ok: true, evidence: ["b"] }; } });
    return createOperator({ tenant: { getOwnerSession: () => ({ phone: "+1555", active: true, expiresAt: 9e15 }) }, engine: reg, sender: createMockSender(), store: s }); };
  let op = mk(store);
  defineAgent(store, { name: "reader-bot", kinds: ["read"], providers: ["B"] });
  assert.throws(() => defineAgent(store, { name: "Bad Name", kinds: ["read"] }));
  const j1 = mkJob(store, "read", "r1"), j2 = mkJob(store, "status", "s1"), j3 = mkJob(store, "read", "r2");
  assert.equal(assignJob(store, j1.id, "ghost").error, "agent_not_found");
  assert.equal(assignJob(store, j2.id, "reader-bot").error, "agent_cannot_take_kind");
  assert.equal(assignJob(store, "J-9999", "reader-bot").error, "job_not_found");
  assert.ok(assignJob(store, j1.id, "reader-bot").ok); assert.ok(assignJob(store, j3.id, "reader-bot").ok);
  setKill(store, { scope: "agent", target: "reader-bot" });
  await op.drain(Date.now);
  assert.equal(store.get(j3.id).state, "queued", "killed named agent: its jobs are held"); assert.deepEqual(calls, ["A:" + j2.id], "unassigned job unaffected");
  setKill(store, { scope: "agent", target: "reader-bot", on: false });
  store.close?.(); store = openFileJobStore(file); op = mk(store);   // restart: assignment + agent definition are durable
  assert.equal(store.get(j1.id).assignee, "reader-bot"); assert.equal(listAgents(store)[0].open, 2);
  calls.length = 0; await op.drain(() => Date.now() + 31_000);   // held jobs were re-queued 30 s ahead
  assert.deepEqual(calls.sort(), ["B:" + j1.id, "B:" + j3.id].sort(), "allow-list: assigned jobs only ever use provider B");
  assert.equal(assignJob(store, j1.id, "reader-bot").error, "job_not_assignable_in_state_succeeded");
  const b = exportBundle(store); assert.equal(b.tables.jobs.find((j) => j.id === j1.id).assignee, "reader-bot"); assert.ok(b.tables.meta.agents["reader-bot"]);
  assert.ok(store.events.some((e) => e.type === "job_assigned" && e.agent === "reader-bot"));
  // sensitive jobs stay gated even when assigned
  defineAgent(store, { name: "ops", kinds: ["merge"] });
  const sens = store.create({ tenantId: "t", idempotencyKey: "m", text: "merge PR 1", klass: "sensitive", kind: "merge", state: "awaiting_approval", now: Date.now() }).job;
  assert.ok(assignJob(store, sens.id, "ops").ok); await op.drain(Date.now);
  assert.equal(store.get(sens.id).state, "awaiting_approval", "no execution without owner approval");
  // provider unavailable for an agent -> explicit error naming the agent
  defineAgent(store, { name: "locked", kinds: ["status"], providers: ["nope"] });
  const j4 = mkJob(store, "status", "s9"); assignJob(store, j4.id, "locked"); await op.drain(Date.now);
  assert.match(String(store.get(j4.id).error), /no_provider_available for agent locked/);
  store.close?.();
});
