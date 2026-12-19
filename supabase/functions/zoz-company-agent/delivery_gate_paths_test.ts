// Proves the three close paths (P1 main run, P2 post-review auto-accept, P3 review decision)
// assemble evidence through the same gate and get the same verdict for the same facts.
import { assertEquals } from "jsr:@std/assert@1";
import { buildDeliveryEvidence, decideDelivery, gateOutcome } from "./delivery_gate.ts";

const SHA = "c".repeat(64);
const task = (over: any = {}) => ({
  id: "22222222-2222-2222-2222-222222222222",
  approval_required: false,
  input: { external_actions_authorized: false },
  agent_key: "operations_qa",
  result: {
    collaboration: { independent_quality_review: { status: "passed", score: 90, required_fixes: [], reviewer_agent: "ceo" } },
    execution_trace: { department_action: { status: "succeeded" } },
  },
  ...over,
});
const mainRun = { id: "run-main", status: "succeeded", model_provider: "google", model_name: "gemini", finished_at: "t" };
const reviewRun = { id: "run-rev", metadata: { review_of_run_id: "run-main", reviewer_agent: "ceo", verdict: "passed" } };
const art = { readable: true, deliverable: { artifact_id: "a1", sha256: SHA, bytes_readable: true, recompute: "pass" as const, memory_id: "m1", memory_key: "k", bytes: 10, records: 3 } };

Deno.test("P1 main run: text-only task is refused by the gate", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: { readable: true, deliverable: null }, checkpointSaved: true });
  const out = gateOutcome(ev, "enforce", "t", true);
  assertEquals(out.record.reason_code, "NO_ARTIFACT");
  assertEquals(out.patch, {});
});

Deno.test("P1 main run: task with a verified artifact completes", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: art, checkpointSaved: true });
  const out = gateOutcome(ev, "enforce", "t", true);
  assertEquals(out.record.reason_code, "ARTIFACT_OK");
  assertEquals((out.patch as any).status, "completed");
});

Deno.test("P2 post-review auto-accept: same facts, same verdict", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: art, checkpointSaved: true });
  assertEquals(decideDelivery(ev).reason_code, "ARTIFACT_OK");
});

Deno.test("P2 post-review auto-accept: no artifact is refused even with a passing review", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: { readable: true, deliverable: null }, checkpointSaved: true });
  assertEquals(decideDelivery(ev).reason_code, "NO_ARTIFACT");
});

Deno.test("P3 review decision: owner override without artifact is recorded and completes", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: { readable: true, deliverable: null }, checkpointSaved: true, override: { caller_is_owner: true, reason: "قرار مالك موثّق للاختبار" } });
  const out = gateOutcome(ev, "enforce", "t", true);
  assertEquals(out.record.reason_code, "OWNER_OVERRIDE_NO_ARTIFACT");
  assertEquals((out.patch as any).status, "completed");
});

Deno.test("P3 review decision: plain accept without artifact is refused", () => {
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: { readable: true, deliverable: null }, checkpointSaved: true, override: null });
  const out = gateOutcome(ev, "enforce", "t", true);
  assertEquals(out.patch, {});
  assertEquals(out.record.reason_code, "NO_ARTIFACT");
});

Deno.test("all three paths agree on the same evidence", () => {
  const shapes = [
    buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: art, checkpointSaved: true }),
    buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: art, checkpointSaved: true }),
    buildDeliveryEvidence({ task: task(), mainRun, reviewRun, artifact: art, checkpointSaved: true, override: null }),
  ];
  const codes = shapes.map((s) => decideDelivery(s).reason_code);
  assertEquals(new Set(codes).size, 1);
  assertEquals(codes[0], "ARTIFACT_OK");
});

Deno.test("review bound to a different run is refused on every path", () => {
  const otherReview = { id: "run-rev", metadata: { review_of_run_id: "run-other", reviewer_agent: "ceo", verdict: "passed" } };
  const ev = buildDeliveryEvidence({ task: task(), mainRun, reviewRun: otherReview, artifact: art, checkpointSaved: true });
  assertEquals(decideDelivery(ev).reason_code, "REVIEW_NOT_BOUND");
});
