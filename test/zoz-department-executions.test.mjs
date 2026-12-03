// Non-production execution tests for the department specialty adapters and
// dispatcher helpers. Everything here runs against an in-memory fake of the
// Supabase REST surface with synthetic data; no production system is touched.
// Run: node --experimental-strip-types --test test/zoz-department-executions.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The adapter module is TypeScript; node >= 22.18 (or --experimental-strip-types)
// loads it directly. On older node (CI verify runs node 20) the suite skips
// explicitly instead of failing; the source-level contract tests below still run.
const mod = await import("../supabase/functions/zoz-company-agent/department_executions.ts").catch(() => null);
const indexSrc = readFileSync(new URL("../supabase/functions/zoz-company-agent/index.ts", import.meta.url), "utf8");
import { TEST_BINDINGS, DATASET_TOOL, DEPARTMENT_CASES } from "./department-cases.shared.mjs";

// Mirrors DEPARTMENT_TOOL_BINDINGS in index.ts; a contract test below asserts
// the two stay in sync.


// Per-department synthetic ctx.data (same shapes loadDepartmentToolContext
// produces) plus the specialty assertions that prove the output is a real
// department-specific computation, not a pass-through.
function clean(v, max = 5000) {
  return String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

// In-memory fake of the PostgREST surface the adapter touches.
function makeFakeRest({ failReadback = false } = {}) {
  const calls = [];
  const memory = new Map();
  const audits = new Map();
  const events = [];
  let memorySeq = 0;
  let auditSeq = 0;
  let memoryWrites = 0;
  const rest = async (path, init = {}) => {
    const method = init.method || "GET";
    const table = path.split("?")[0];
    calls.push({ method, table });
    if (table === "zoz_pro_agent_memory" && method === "GET") {
      const key = /memory_key=eq\.([^&]+)/.exec(path)?.[1];
      const row = memory.get(decodeURIComponent(key || ""));
      if (!row || failReadback) return [];
      return [{ id: row.id, memory_key: row.memory_key, content: row.content, updated_at: row.updated_at }];
    }
    if (table === "zoz_pro_agent_memory" && method === "POST") {
      const body = JSON.parse(init.body);
      memorySeq += 1;
      memoryWrites += 1;
      memory.set(body.memory_key, { ...body, id: "mem-" + memorySeq });
      return null;
    }
    if (table === "zoz_pro_agent_memory" && method === "PATCH") {
      const id = /[?&]id=eq\.([^&]+)/.exec(path)?.[1];
      const body = JSON.parse(init.body);
      memoryWrites += 1;
      for (const [key, row] of memory) if (row.id === id) memory.set(key, { ...row, ...body });
      return null;
    }
    if (table === "zoz_pro_agent_memory_events" && method === "POST") {
      events.push(JSON.parse(init.body));
      return null;
    }
    if (table === "zoz_pro_tool_gateway_audit" && method === "POST") {
      auditSeq += 1;
      const row = { ...JSON.parse(init.body), id: "audit-" + auditSeq };
      audits.set(row.id, row);
      return [{ id: row.id }];
    }
    if (table === "zoz_pro_tool_gateway_audit" && method === "PATCH") {
      const id = /[?&]id=eq\.([^&]+)/.exec(path)?.[1];
      const row = audits.get(id);
      if (row) audits.set(id, { ...row, ...JSON.parse(init.body) });
      return null;
    }
    throw new Error("unexpected REST call: " + method + " " + path);
  };
  return { rest, calls, memory, audits, events, stats: () => ({ memoryWrites }) };
}

let idSeq = 0;
const nextTaskId = () => "00000000-0000-4000-8000-" + String(++idSeq).padStart(12, "0");
const FIXED_NOW = "2026-12-03T10:05:00.000Z";

function makeTask(agentKey, operation, overrides = {}) {
  return {
    id: nextTaskId(),
    title: "مهمة اختبار " + agentKey,
    approval_required: false,
    input: { execution: { operation } },
    ...overrides
  };
}

function buildCtx(agentKey, data) {
  const evidence = Object.keys(data).map((dataset) => ({
    tool_key: DATASET_TOOL[dataset] || "supabase",
    dataset,
    adapter: "test_adapter",
    records_read: Array.isArray(data[dataset]) ? data[dataset].length : 1,
    verified_at: "2026-12-03T10:00:00.000Z"
  }));
  return {
    runtime: "test",
    agent_key: agentKey,
    available_tools: (TEST_BINDINGS[agentKey] || ["gemini"]).map((key) => ({
      tool_key: key, tool_id: "tool-" + key, access_level: "read",
      adapter_mode: "test_adapter", connection_status: "connected"
    })),
    unavailable_tools: [],
    evidence,
    data,
    safety: { external_actions_performed: false }
  };
}

// When the module cannot load, these bindings are never called (the suite
// below registers a single skip), so a throwing placeholder is safe.
const M = mod || new Proxy({}, { get: () => () => { throw new Error("suite skipped"); } });
const {
  DEPARTMENT_SPECIALTIES, executeDepartmentSpecialty, operationForAgentKey, specialtyForAgentKey,
  readDispatch, buildDispatchLease, mergeDispatch, heartbeatPatch,
  computeBackoffMs, attemptsExhausted, staleRecoveryExhausted,
  notBeforeQueueFilter, leaseGuardFilter, DEAD_LETTER_PREFIX
} = M;

// Module-dependent tests skip explicitly when the TS module cannot load
// (node 20 CI verify job); indexSrc contract tests always run.
const mtest = mod ? test : test.skip;

if (!mod) {
  test("department specialty suite requires node >= 22.18 (or --experimental-strip-types)", { skip: "node 20 CI job runs contract tests only" }, () => {});
}

mtest("registry: 18 specialty agents registered; content_producer keeps create_content_script", () => {
  const keys = Object.keys(DEPARTMENT_SPECIALTIES);
  assert.equal(keys.length, 18);
  assert.ok(!keys.includes("content_producer"));
  assert.equal(operationForAgentKey("content_producer"), "create_content_script");
  assert.equal(specialtyForAgentKey("content_producer"), null);
  for (const key of keys) {
    const def = DEPARTMENT_SPECIALTIES[key];
    assert.equal(operationForAgentKey(key), def.operation);
    assert.ok(def.outputType.length > 3);
    assert.ok(def.datasets.length >= 1);
    for (const dataset of def.datasets) assert.ok(DATASET_TOOL[dataset], key + " dataset " + dataset + " has a tool mapping");
  }
});

test("test bindings match DEPARTMENT_TOOL_BINDINGS in index.ts", () => {
  const block = /DEPARTMENT_TOOL_BINDINGS\s*:\s*Record<string, string\[\]>\s*=\s*\{([\s\S]*?)\};/m.exec(indexSrc);
  assert.ok(block, "DEPARTMENT_TOOL_BINDINGS block found in index.ts");
  const actual = {};
  for (const m of block[1].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
    actual[m[1]] = m[2].split(",").map((x) => x.replace(/["'\s]/g, "")).filter(Boolean);
  }
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(TEST_BINDINGS).sort());
  for (const key of Object.keys(TEST_BINDINGS)) assert.deepEqual(actual[key], TEST_BINDINGS[key], key);
});

// One real specialty execution test per department: action -> specialty output
// -> artifact -> evidence -> audit -> status -> idempotent re-run.
for (const agentKey of Object.keys(DEPARTMENT_SPECIALTIES)) {
  mtest("specialty execution: " + agentKey + " -> " + DEPARTMENT_SPECIALTIES[agentKey].outputType, async () => {
    const def = DEPARTMENT_SPECIALTIES[agentKey];
    const kase = DEPARTMENT_CASES[agentKey];
    assert.ok(kase, "synthetic case registered for " + agentKey);
    const fake = makeFakeRest();
    const task = makeTask(agentKey, def.operation);
    const ctx = buildCtx(agentKey, kase.data);
    const deps = { rest: fake.rest, clean, nowIso: () => FIXED_NOW, randomId: () => "req-" + agentKey };
    const agent = { id: "agent-" + agentKey, agent_key: agentKey };

    const first = await executeDepartmentSpecialty(deps, { owner: "owner-1", agent, task, ctx });
    assert.equal(first.status, "succeeded", JSON.stringify(first));
    assert.equal(first.operation, def.operation);
    assert.equal(first.output_type, def.outputType);
    assert.ok(first.artifact?.id, "artifact id present");
    assert.match(first.artifact.sha256, /^[0-9a-f]{64}$/);
    assert.ok(first.artifact.records >= 1);

    // The stored artifact carries the specialty output and passes read-back.
    const stored = fake.memory.get("dept_specialty_" + agentKey);
    assert.ok(stored, "memory artifact stored");
    assert.equal(stored.content.memory_type, "department_specialty_output");
    assert.equal(stored.content.specialty.task_id, task.id);
    assert.equal(stored.content.specialty.output_type, def.outputType);
    assert.equal(stored.content.specialty.sha256, first.artifact.sha256);
    assert.ok(typeof stored.content.specialty.summary === "string" && stored.content.specialty.summary.length > 5);
    // The specialty computation itself is verified per department.
    kase.assert(stored.content.specialty.output);

    // Audit: exactly one capability row, closed as succeeded with read-back proof.
    const auditRows = [...fake.audits.values()];
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].capability, "department.specialty.execute." + def.operation);
    assert.equal(auditRows[0].status, "succeeded");
    assert.equal(auditRows[0].details.verified_readback, true);
    assert.equal(auditRows[0].details.output_type, def.outputType);
    assert.ok(fake.events.some((e) => e.event_type === "department_specialty_recorded"));

    // Idempotent re-run of the same task: no second write, same artifact.
    const again = await executeDepartmentSpecialty({ ...deps, randomId: () => "req-dup-" + agentKey }, { owner: "owner-1", agent, task, ctx });
    assert.equal(again.status, "succeeded");
    assert.equal(again.reused, true);
    assert.equal(again.artifact.id, first.artifact.id);
    assert.equal(fake.stats().memoryWrites, 1);
    assert.equal(fake.audits.size, 1, "no second audit row on reuse");
  });
}

mtest("approval boundary: owner-approval or external tasks are refused before any write", async () => {
  const def = DEPARTMENT_SPECIALTIES.ceo;
  const fake = makeFakeRest();
  const deps = { rest: fake.rest, clean };
  const ctx = buildCtx("ceo", DEPARTMENT_CASES.ceo.data);
  const gated = await executeDepartmentSpecialty(deps, {
    owner: "owner-1", agent: { id: "a", agent_key: "ceo" },
    task: makeTask("ceo", def.operation, { approval_required: true }), ctx
  });
  assert.equal(gated.status, "blocked");
  assert.equal(gated.error, "internal_draft_requires_non_external_task");
  const external = await executeDepartmentSpecialty(deps, {
    owner: "owner-1", agent: { id: "a", agent_key: "ceo" },
    task: makeTask("ceo", def.operation, { input: { execution: { operation: def.operation }, external_actions_authorized: true } }), ctx
  });
  assert.equal(external.status, "blocked");
  assert.equal(external.error, "internal_draft_requires_non_external_task");
  assert.equal(fake.stats().memoryWrites, 0, "no writes for refused tasks");
  assert.equal(fake.audits.size, 0, "no audit rows for refused tasks");
});

mtest("grant boundary: unregistered agent, unknown operation and missing tools are refused", async () => {
  const fake = makeFakeRest();
  const deps = { rest: fake.rest, clean };
  const unregistered = await executeDepartmentSpecialty(deps, {
    owner: "owner-1", agent: { id: "a", agent_key: "ghost_agent" },
    task: makeTask("ghost_agent", "produce_executive_brief"), ctx: buildCtx("ceo", DEPARTMENT_CASES.ceo.data)
  });
  assert.equal(unregistered.error, "specialty_not_registered_for_agent");
  const wrongOp = await executeDepartmentSpecialty(deps, {
    owner: "owner-1", agent: { id: "a", agent_key: "ceo" },
    task: makeTask("ceo", "delete_production_data"), ctx: buildCtx("ceo", DEPARTMENT_CASES.ceo.data)
  });
  assert.equal(wrongOp.error, "operation_not_allowlisted");
  const noTools = await executeDepartmentSpecialty(deps, {
    owner: "owner-1", agent: { id: "a", agent_key: "ceo" },
    task: makeTask("ceo", "produce_executive_brief"),
    ctx: { ...buildCtx("ceo", DEPARTMENT_CASES.ceo.data), available_tools: [] }
  });
  assert.equal(noTools.error, "no_available_department_tools");
  assert.equal(fake.stats().memoryWrites, 0);
});

mtest("data boundary: granted tools that returned nothing verifiable block honestly", async () => {
  const fake = makeFakeRest();
  const result = await executeDepartmentSpecialty({ rest: fake.rest, clean }, {
    owner: "owner-1", agent: { id: "a", agent_key: "finance_controller" },
    task: makeTask("finance_controller", "produce_finance_summary"),
    ctx: buildCtx("finance_controller", {})
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.error, "no_verified_department_data");
  assert.ok(result.datasets.every((d) => d.status === "not_collected"));
  assert.equal(fake.stats().memoryWrites, 0);
});

mtest("read-back failure marks the run failed with a failed audit row", async () => {
  const fake = makeFakeRest({ failReadback: true });
  const result = await executeDepartmentSpecialty({ rest: fake.rest, clean, nowIso: () => FIXED_NOW, randomId: () => "req-fail" }, {
    owner: "owner-1", agent: { id: "a", agent_key: "ceo" },
    task: makeTask("ceo", "produce_executive_brief"),
    ctx: buildCtx("ceo", DEPARTMENT_CASES.ceo.data)
  });
  assert.equal(result.status, "failed");
  assert.equal(result.error, "department_specialty_readback_verification_failed");
  const auditRows = [...fake.audits.values()];
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].status, "failed");
  assert.equal(auditRows[0].details.error, "department_specialty_readback_verification_failed");
});

// ----------------------------- dispatcher helpers -----------------------------

mtest("lease: builds a fresh lease with incremented attempts and ttl", () => {
  const lease = buildDispatchLease({ _dispatch: { attempts: 2, last_error: "x" } }, 1000000, () => "lease-1");
  assert.equal(lease.lease_token, "lease-1");
  assert.equal(lease.attempts, 3);
  assert.equal(lease.last_error, "x");
  assert.equal(Date.parse(lease.lease_expires_at) - 1000000, 15 * 60 * 1000);
});

mtest("backoff: exponential sequence capped at 15 minutes", () => {
  assert.equal(computeBackoffMs(1), 60 * 1000);
  assert.equal(computeBackoffMs(2), 120 * 1000);
  assert.equal(computeBackoffMs(3), 240 * 1000);
  assert.equal(computeBackoffMs(99), 15 * 60 * 1000);
});

mtest("thresholds: dispatch attempts and stale recoveries", () => {
  assert.equal(attemptsExhausted(2), false);
  assert.equal(attemptsExhausted(3), true);
  assert.equal(staleRecoveryExhausted(1), false);
  assert.equal(staleRecoveryExhausted(2), true);
  assert.equal(DEAD_LETTER_PREFIX, "dead_letter:");
});

mtest("not_before queue filter hides backed-off tasks and keeps plain tasks eligible", () => {
  const filter = notBeforeQueueFilter("2026-12-03T10:00:00.000Z");
  assert.ok(filter.includes("not_before.is.null"));
  assert.ok(filter.includes(encodeURIComponent("2026-12-03T10:00:00.000Z")));
});

mtest("lease guard filter targets only the lease holder", () => {
  const filter = leaseGuardFilter({ lease_token: "lease-9" });
  assert.ok(filter.includes("lease_token=eq.lease-9"));
});

mtest("readDispatch tolerates missing and partial markers", () => {
  assert.deepEqual(readDispatch(null), {
    lease_token: null, lease_expires_at: null, heartbeat_at: null,
    attempts: 0, not_before: null, last_error: null
  });
  assert.equal(readDispatch({ _dispatch: { attempts: "4" } }).attempts, 4);
});

mtest("mergeDispatch and heartbeatPatch preserve the task input", () => {
  const input = { execution: { operation: "produce_executive_brief" }, handoff_key: "h1" };
  const merged = mergeDispatch(input, { lease_token: "l", attempts: 1 });
  assert.equal(merged.execution.operation, "produce_executive_brief");
  assert.equal(merged.handoff_key, "h1");
  assert.equal(merged._dispatch.lease_token, "l");
  const beat = heartbeatPatch(input, { lease_token: "l", attempts: 1 }, "2026-12-03T10:00:00.000Z");
  assert.equal(beat.input._dispatch.heartbeat_at, "2026-12-03T10:00:00.000Z");
  assert.equal(beat.updated_at, "2026-12-03T10:00:00.000Z");
});

// --------------------- integration contract tests on index.ts ---------------------

test("index.ts wires the specialty adapter before the allowlist rejection", () => {
  const route = indexSrc.indexOf("executeDepartmentSpecialty({rest,clean}");
  const rejection = indexSrc.indexOf('error:"operation_not_allowlisted"', indexSrc.indexOf("executeCompanyDepartmentAction"));
  assert.ok(route > 0, "specialty adapter route present");
  assert.ok(route < rejection, "specialty adapter runs before the allowlist rejection");
  assert.ok(indexSrc.includes("specialtyForAgentKey(clean(agent?.agent_key,60))"));
});

test("index.ts handoff passes the registered specialty operation, never a model-invented one", () => {
  assert.ok(indexSrc.includes('"record_department_specialty"'), "generic marker documented for the model");
  assert.ok(indexSrc.includes("operationForAgentKey(targetAgentKey)"), "handoff resolves the registered operation server-side");
  assert.ok(!indexSrc.includes("record_department_digest"), "old generic digest fully removed");
});

test("dispatcher: queue fetch hides backed-off tasks and scans up to 5 for rotation", () => {
  assert.ok(indexSrc.includes("notBeforeQueueFilter(new Date().toISOString())"));
  assert.ok(indexSrc.includes("&limit=5"));
});

test("dispatcher: claim writes a lease; heartbeats and completion writes are lease-guarded", () => {
  assert.ok(indexSrc.includes("mergeDispatch(candidate.input, candidateLease)"));
  assert.ok(indexSrc.includes("leaseGuardFilter(lease)"));
  assert.ok(indexSrc.includes("heartbeatPatch(task.input, lease"));
});

test("dispatcher: dead-letter on exhausted stale recovery, routing failures and execution attempts", () => {
  assert.ok(indexSrc.includes('DEAD_LETTER_PREFIX+"stale_recovery_exhausted"'));
  assert.ok(indexSrc.includes('DEAD_LETTER_PREFIX + "no_active_agent_for_department"'));
  assert.ok(indexSrc.includes('DEAD_LETTER_PREFIX + "execution_attempts_exhausted: "'));
});
