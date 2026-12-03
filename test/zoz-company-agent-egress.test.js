import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../supabase/functions/zoz-company-agent/index.ts", import.meta.url), "utf8");
const seed = src.slice(src.indexOf("async function seedAcceptedCompanyHandoffs"), src.indexOf("let created = 0, existing = 0, skipped = 0;"));

test("handoff seeding fetches only the JSON fields it reads, not whole result/input blobs", () => {
  assert.match(seed, /result->owner_review->>decision=eq\.accepted/);
  assert.doesNotMatch(seed, /select=id,title,objective,department_id,assigned_agent_id,result,input,priority/);
  assert.match(seed, /handoffs:result->handoffs/);
  assert.match(seed, /input->execution->>operation=eq\.create_content_script/);
  assert.doesNotMatch(seed, /select=id,status,input&/);
});

test("only the scheduled run_next path is throttled; accept and QA paths always seed", () => {
  assert.equal((src.match(/seedAcceptedCompanyHandoffs\(owner, true\)/g) || []).length, 1);
  // v70 runs stale-task recovery and the managed-app worker before seeding; the
  // throttled call must still be the one inside the run_next handler.
  const runNext = src.slice(src.indexOf('if (action === "run_next")'));
  assert.match(runNext, /seedAcceptedCompanyHandoffs\(owner, true\)/);
  assert.match(seed, /throttle && minIntervalMs && Date\.now\(\) - lastHandoffSeedAt < minIntervalMs/);
  assert.match(seed, /ZOZ_HANDOFF_SEED_MIN_INTERVAL_SEC/);
});

test("run_next never picks a queued task without a department (avoids department_id=eq.null 400 loop)", () => {
  // The not_before backoff filter must not reintroduce the eq.null 400 loop.
  assert.match(src, /status=eq\.queued&department_id=not\.is\.null" \+ notBeforeQueueFilter/);
});
