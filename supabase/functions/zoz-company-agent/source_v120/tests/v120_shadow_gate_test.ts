// v120 shadow-gate tests. No network, no production: the store is a local fake.
// Run: node --experimental-strip-types --test tests/v120_shadow_gate_test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeTaskShadow } from "../task_close.ts";

const TASK = {
  id: "11111111-1111-1111-1111-111111111111",
  title: "shadow test task",
  agent_key: "operations_qa",
  assigned_agent_id: null,
  result: { deliverable_markdown: "# تقرير\n\nمحتوى كافٍ للاختبار." },
};
const NOW = "2026-12-19T00:00:00.000Z";

function fakeRest(calls: Array<{ method: string; path: string }>, opts: { fail?: boolean } = {}) {
  return async (path: string, init?: any) => {
    const method = String(init?.method || "GET").toUpperCase();
    calls.push({ method, path });
    if (opts.fail) throw new Error("db_down");
    if (method !== "GET") return [{ id: "written" }];
    return [];
  };
}

test("shadow keeps a legacy completion and records the enforced verdict beside it", async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const result = await closeTaskShadow({
    rest: fakeRest(calls), owner: "owner-1", task: TASK, legacyWouldComplete: true, now: NOW,
  });
  assert.equal(result.status, "completed", "legacy completion is unchanged");
  assert.equal(result.patch.status, "completed");
  assert.equal(result.record.mode, "shadow");
  assert.equal("enforce_decision" in result.record, true, "the enforced verdict is recorded");
  assert.equal("enforce_reason_code" in result.record, true);
  const writes = calls.filter((c) => c.method !== "GET");
  assert.deepEqual(writes, [], "shadow writes nothing");
});

test("shadow keeps a legacy non-completion: no patch, no status change", async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const result = await closeTaskShadow({
    rest: fakeRest(calls), owner: "owner-1", task: TASK, legacyWouldComplete: false, now: NOW,
  });
  assert.equal(result.status, "awaiting_owner");
  assert.deepEqual(result.patch, {}, "no completion patch in shadow");
  assert.equal(result.record.mode, "shadow");
  assert.deepEqual(calls.filter((c) => c.method !== "GET"), []);
});

test("shadow records what enforce would have decided about the deliverable", async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const result = await closeTaskShadow({
    rest: fakeRest(calls), owner: "owner-1", task: TASK, legacyWouldComplete: true, now: NOW,
  });
  assert.equal(result.deliverable.created, false, "no artifact row created");
  assert.equal(result.deliverable.error, "shadow_dry_run");
  assert.equal(result.deliverable.would_create?.sha256.length, 64, "the hash enforce would write is recorded");
  assert.equal(result.deliverable.would_create?.memory_key, "dept_deliverable_" + TASK.id);
});

test("an unreadable store is recorded fail-closed and never changes the outcome", async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const result = await closeTaskShadow({
    rest: fakeRest(calls, { fail: true }), owner: "owner-1", task: TASK, legacyWouldComplete: true, now: NOW,
  });
  assert.equal(result.status, "completed", "legacy outcome survives an unreadable store");
  assert.equal(result.patch.status, "completed");
  assert.equal(result.record.mode, "shadow");
  assert.equal(result.record.reason_code, "EXECUTION_READ_FAILED", "a read failure is its own code, never 'no evidence'");

  const blocked = await closeTaskShadow({
    rest: fakeRest([], { fail: true }), owner: "owner-1", task: TASK, legacyWouldComplete: false, now: NOW,
  });
  assert.equal(blocked.status, "awaiting_owner");
  assert.deepEqual(blocked.patch, {});
});

test("an unexpected error inside the gate falls back to the legacy outcome", async () => {
  const exploding = {
    get id(): string { throw new Error("gate_blew_up"); },
    title: "t",
    agent_key: "operations_qa",
    result: {},
  } as any;
  const result = await closeTaskShadow({
    rest: fakeRest([]), owner: "owner-1", task: exploding, legacyWouldComplete: true, now: NOW,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.patch.status, "completed");
  assert.equal(result.record.reason_code, "GATE_ERROR");
  assert.match(String((result.record as any).gate_error), /gate_blew_up/);
  const blocked = await closeTaskShadow({
    rest: fakeRest([]), owner: "owner-1", task: exploding, legacyWouldComplete: false, now: NOW,
  });
  assert.equal(blocked.status, "awaiting_owner");
  assert.deepEqual(blocked.patch, {});
});

test("v120 cannot be switched to enforce from the environment", () => {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  assert.match(source, /const DELIVERY_GATE_MODE: DeliveryMode = "shadow";/, "the mode is a constant");
  assert.doesNotMatch(source, /const DELIVERY_GATE_MODE = gateModeFromEnv/, "the mode never comes from the environment");
  assert.match(source, /const SHADOW_WRITES = false;/, "shadow writes nothing of its own");
  assert.equal((source.match(/closeTaskShadow\(/g) || []).length, 4, "all four close paths use the shadow wrapper");
  assert.equal((source.match(/await closeTask\(/g) || []).length, 0, "no close path calls the enforcing close directly");
});

test("the Workers AI path goes through the JSON guard, not the raw fetch", () => {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  assert.match(source, /runWorkersAiJson\(/);
  assert.match(source, /parseModelJsonReply/);
  assert.doesNotMatch(source, /"\/ai\/run\/" \+ encodeURIComponent/, "the encoded-model URL bug stays fixed");
});

test("shadow records the content contract beside the outcome", async () => {
  const shortTask = { ...TASK, result: { customer_result: "قصير", deliverable_markdown: "x" } };
  const result = await closeTaskShadow({ rest: fakeRest([]), owner: "owner-1", task: shortTask, legacyWouldComplete: true, now: NOW });
  assert.equal(result.status, "completed", "the legacy outcome is unchanged");
  const quality = (result.record as any).content_quality;
  assert.equal(quality.ok, false);
  assert.equal(quality.reason, "customer_result_too_short");
  assert.equal(quality.customer_result_chars, 4);
  assert.equal(quality.min_required, 250);
});

test("shadow records a long customer_result as passing the contract", async () => {
  const longTask = { ...TASK, result: { customer_result: "ن".repeat(260), deliverable_markdown: "x" } };
  const result = await closeTaskShadow({ rest: fakeRest([]), owner: "owner-1", task: longTask, legacyWouldComplete: true, now: NOW });
  const quality = (result.record as any).content_quality;
  assert.equal(quality.ok, true);
  assert.equal(quality.customer_result_chars, 260);
});
