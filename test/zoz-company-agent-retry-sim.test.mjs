// Scheduler retry / dead-letter / lease simulation (synthetic data, in-memory).
// Uses the REAL dispatch helpers from department_executions.ts; the sweep loop
// below is a model of the logic in index.ts, not the deployed handler.
// Run: node --experimental-strip-types --test test/zoz-company-agent-retry-sim.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

// The module is TypeScript: node >= 22.18 (or --experimental-strip-types) loads it. On
// older node (CI verify runs node 20) the suite skips explicitly instead of failing.
const M = await import("../supabase/functions/zoz-company-agent/department_executions.ts").catch(() => null);
const mtest = M ? test : test.skip;
if (!M) test("retry-sim requires node >= 22.18 (TypeScript import)", { skip: "department_executions.ts not loadable on this node" }, () => {});
const { readDispatch, buildDispatchLease, mergeDispatch, computeBackoffMs, attemptsExhausted,
  staleRecoveryExhausted, DEAD_LETTER_PREFIX, DISPATCH_MAX_ATTEMPTS, STALE_RECOVERY_MAX } = M || {};

const mk = (id) => ({ id, status: "queued", input: { synthetic: true }, error_message: null });
const eligible = (t, now) => t.status === "queued" && (!readDispatch(t.input).not_before || readDispatch(t.input).not_before <= new Date(now).toISOString());

function routeFailure(t, now) {
  const prior = readDispatch(t.input);
  const n = prior.attempts + 1;
  if (attemptsExhausted(n)) { t.status = "failed"; t.error_message = DEAD_LETTER_PREFIX + "no_active_agent_for_department"; return; }
  t.input = mergeDispatch(t.input, { ...prior, attempts: n, not_before: new Date(now + computeBackoffMs(n)).toISOString(), last_error: "x" });
}

mtest("route failure backs off exponentially, hides the task, then dead-letters after max attempts", () => {
  const t = mk("t1"); let now = Date.UTC(2026, 11, 3, 12);
  routeFailure(t, now);
  assert.equal(eligible(t, now), false);
  assert.equal(eligible(t, now + 60_000), true);
  now += 60_000; routeFailure(t, now);
  assert.equal(eligible(t, now + 119_000), false);
  now += 120_000; routeFailure(t, now);
  assert.equal(t.status, "failed");
  assert.ok(t.error_message.startsWith(DEAD_LETTER_PREFIX));
  assert.equal(DISPATCH_MAX_ATTEMPTS, 3);
  assert.equal(eligible(t, now + 1e9), false, "dead letter never re-queues");
});

mtest("stale running task is re-queued twice, then dead-lettered (no infinite loop)", () => {
  const t = { ...mk("t2"), status: "running" };
  let recoveries = 0, outcome = [];
  for (let i = 0; i < 5; i++) {
    if (t.status !== "running") break;
    if (staleRecoveryExhausted(recoveries)) { t.status = "failed"; t.error_message = DEAD_LETTER_PREFIX + "stale_recovery_exhausted"; outcome.push("dead"); break; }
    t.status = "queued"; recoveries++; outcome.push("requeued"); t.status = "running";
  }
  assert.deepEqual(outcome, ["requeued", "requeued", "dead"]);
  assert.equal(STALE_RECOVERY_MAX, 2);
});

mtest("duplicate worker with a recovered (old) lease cannot overwrite the new lease holder", () => {
  const row = { input: {}, result: null };
  const now = Date.UTC(2026, 11, 3, 12);
  const a = buildDispatchLease(row.input, now, () => "lease-A");
  row.input = mergeDispatch(row.input, a);
  const b = buildDispatchLease(row.input, now + 20 * 60_000, () => "lease-B"); // sweeper recovered, B took over
  row.input = mergeDispatch(row.input, b);
  const guardedWrite = (lease, result) => {
    if (readDispatch(row.input).lease_token !== lease.lease_token) return false; // models leaseGuardFilter
    row.result = result; return true;
  };
  assert.equal(guardedWrite(a, "from-A"), false);
  assert.equal(row.result, null);
  assert.equal(guardedWrite(b, "from-B"), true);
  assert.equal(row.result, "from-B");
  assert.equal(readDispatch(row.input).attempts, 2);
});
