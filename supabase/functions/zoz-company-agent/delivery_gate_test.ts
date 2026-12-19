import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  decideDelivery, gateOutcome, gateModeFromEnv, reviewBindingOk,
  sha256Hex, stableStringify, verifyArtifact, type DeliveryEvidence,
} from "./delivery_gate.ts";

const SHA = "a".repeat(64);

function ev(over: Partial<DeliveryEvidence> = {}): DeliveryEvidence {
  return {
    task_id: "11111111-1111-1111-1111-111111111111",
    execution: { run_id: "run-main", status: "succeeded", provider_used: "google", model_used: "m", finished_at: "t" },
    deliverable: { artifact_id: "art-1", artifact_type: "zoz_pro_agent_memory", memory_id: "mem-1", memory_key: "k", sha256: SHA, bytes: 10, records: 1, bytes_readable: true, recompute: "pass" },
    review: { review_run_id: "run-rev", verdict: "passed", score: 92, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "run-main" },
    policy: { approval_required: false, external_actions_authorized: false, checkpoint_saved: true, task_agent_key: "operations_qa" },
    artifact_store_readable: true,
    ...over,
  };
}

Deno.test("A1 specialty artifact completes", () => {
  const d = decideDelivery(ev());
  assertEquals(d.decision, "completed");
  assertEquals(d.reason_code, "ARTIFACT_OK");
});
Deno.test("A2 text deliverable completes", () => {
  const d = decideDelivery(ev({ deliverable: { artifact_id: "art-2", artifact_type: "deliverable_text", memory_id: "mem-2", memory_key: "k2", sha256: SHA, bytes: 4, records: 1, bytes_readable: true, recompute: "pass" } }));
  assertEquals(d.reason_code, "ARTIFACT_OK");
});
Deno.test("A3 score exactly 80 completes", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "run-rev", verdict: "passed", score: 80, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "run-main" } })).decision, "completed");
});
Deno.test("A4 no override used completes on evidence", () => {
  assertEquals(decideDelivery(ev({ override: null })).reason_code, "ARTIFACT_OK");
});
Deno.test("A5 latest review is decisive after a prior failure", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "run-rev2", verdict: "passed", score: 95, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "run-main" } })).decision, "completed");
});

Deno.test("R1 no artifact never completes even at score 100", () => {
  const d = decideDelivery(ev({ deliverable: null, review: { review_run_id: "run-rev", verdict: "passed", score: 100, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "run-main" } }));
  assertEquals(d.decision, "awaiting_owner");
  assertEquals(d.reason_code, "NO_ARTIFACT");
});
Deno.test("R2 hash mismatch blocks", () => {
  assertEquals(decideDelivery(ev({ deliverable: { artifact_id: "a", sha256: SHA, bytes_readable: true, recompute: "fail" } })).reason_code, "HASH_MISMATCH");
});
Deno.test("R3b unreadable bytes reason code", () => {
  assertEquals(decideDelivery(ev({ deliverable: { artifact_id: "a", sha256: SHA, bytes_readable: false, recompute: "unavailable" } })).reason_code, "HASH_UNRECOMPUTABLE");
});
Deno.test("R4 revision_needed blocks", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "r", verdict: "revision_needed", score: 75, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "run-main" } })).reason_code, "REVIEW_REVISION_NEEDED");
});
Deno.test("R5 open fixes block", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "r", verdict: "passed", score: 92, required_fixes: ["fix"], reviewer_agent: "ceo", review_of_run_id: "run-main" } })).reason_code, "REVIEW_FIXES_OPEN");
});
Deno.test("R6 failed execution blocks", () => {
  assertEquals(decideDelivery(ev({ execution: { run_id: "run-main", status: "failed" } })).reason_code, "EXECUTION_NOT_SUCCEEDED");
});
Deno.test("R7 external actions block", () => {
  assertEquals(decideDelivery(ev({ policy: { approval_required: false, external_actions_authorized: true, checkpoint_saved: true, task_agent_key: "operations_qa" } })).reason_code, "EXTERNAL_ACTIONS_NOT_AUTHORIZED");
});
Deno.test("R8 approval required blocks", () => {
  assertEquals(decideDelivery(ev({ policy: { approval_required: true, external_actions_authorized: false, checkpoint_saved: true, task_agent_key: "operations_qa" } })).reason_code, "APPROVAL_REQUIRED");
});
Deno.test("R9 unreadable artifact store fails closed", () => {
  assertEquals(decideDelivery(ev({ artifact_store_readable: false })).reason_code, "ARTIFACT_STORE_UNREADABLE");
});
Deno.test("R10 override with artifact present is refused", () => {
  assertEquals(decideDelivery(ev({ override: { caller_is_owner: true, reason: "سبب كافٍ للاختبار" } })).reason_code, "ARTIFACT_PRESENT_NO_OVERRIDE_NEEDED");
});
Deno.test("R11 bulk override refused", () => {
  assertEquals(decideDelivery(ev({ deliverable: null, override: { caller_is_owner: true, reason: "سبب كافٍ للاختبار", bulk: true } })).reason_code, "OVERRIDE_BULK_FORBIDDEN");
});
Deno.test("R12 scheduler override refused", () => {
  assertEquals(decideDelivery(ev({ deliverable: null, override: { caller_is_owner: true, reason: "سبب كافٍ للاختبار", scheduled: true } })).reason_code, "OVERRIDE_FORBIDDEN_FOR_SCHEDULER");
});
Deno.test("R13 short override reason refused", () => {
  assertEquals(decideDelivery(ev({ deliverable: null, override: { caller_is_owner: true, reason: "قصير" } })).reason_code, "OVERRIDE_REASON_TOO_SHORT");
});
Deno.test("R14 non-owner override refused", () => {
  assertEquals(decideDelivery(ev({ deliverable: null, override: { caller_is_owner: false, reason: "سبب كافٍ للاختبار" } })).reason_code, "OVERRIDE_FORBIDDEN_NOT_OWNER");
});
Deno.test("R15 owner override without artifact completes and is recorded", () => {
  const d = decideDelivery(ev({ deliverable: null, override: { caller_is_owner: true, reason: "سبب كافٍ للاختبار" } }));
  assertEquals(d.decision, "completed");
  assertEquals(d.reason_code, "OWNER_OVERRIDE_NO_ARTIFACT");
  assert(d.checks.owner_override_recorded === true);
});

Deno.test("R16 review not bound to the executed run blocks", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "r", verdict: "passed", score: 92, required_fixes: [], reviewer_agent: "ceo", review_of_run_id: "other-run" } })).reason_code, "REVIEW_NOT_BOUND");
});
Deno.test("R17 self-review blocks", () => {
  assertEquals(decideDelivery(ev({ review: { review_run_id: "r", verdict: "passed", score: 92, required_fixes: [], reviewer_agent: "operations_qa", review_of_run_id: "run-main" } })).reason_code, "REVIEW_NOT_BOUND");
});
Deno.test("R18 missing review blocks", () => {
  assertEquals(decideDelivery(ev({ review: null })).reason_code, "REVIEW_NOT_BOUND");
});
Deno.test("R19 malformed hash blocks", () => {
  assertEquals(decideDelivery(ev({ deliverable: { artifact_id: "a", sha256: "abc", bytes_readable: true, recompute: "pass" } })).reason_code, "HASH_MALFORMED");
});

Deno.test("integration: real bytes reproduce the fingerprint", async () => {
  const core = { agent_key: "operations_qa", operation: "run_ops_qa_sweep", output: { pass_count: 4 }, generated_at: "2026-12-18T23:45:07.639Z" };
  const bytes = stableStringify(core);
  const sha = await sha256Hex(bytes);
  assertEquals(await verifyArtifact(bytes, sha), "pass");
  assertEquals(await verifyArtifact(bytes + " ", sha), "fail");
  assertEquals(await verifyArtifact(null, sha), "unavailable");
  assertEquals(await verifyArtifact(bytes, "short"), "fail");
});

Deno.test("integration: artifact store failure blocks completion", () => {
  const d = decideDelivery(ev({ artifact_store_readable: false }), "enforce");
  const out = gateOutcome(ev({ artifact_store_readable: false }), "enforce");
  assertEquals(d.decision, "awaiting_owner");
  assertEquals(out.patch, {});
  assertEquals((out.record as any).reason_code, "ARTIFACT_STORE_UNREADABLE");
});

Deno.test("integration: hash mismatch blocks completion", async () => {
  const bytes = stableStringify({ a: 1 });
  const wrong = "b".repeat(64);
  assertEquals(await verifyArtifact(bytes, wrong), "fail");
  const out = gateOutcome(ev({ deliverable: { artifact_id: "a", sha256: wrong, bytes_readable: true, recompute: "fail" } }), "enforce");
  assertEquals(out.patch, {});
});

Deno.test("shadow mode preserves legacy behaviour and records the enforce verdict", () => {
  const blocked = gateOutcome(ev({ deliverable: null }), "shadow", new Date().toISOString(), true);
  assertEquals((blocked.patch as any).status, "completed"); // legacy would have completed
  assertEquals((blocked.record as any).enforce_decision, "awaiting_owner");
  assertEquals((blocked.record as any).enforce_reason_code, "NO_ARTIFACT");
  const noLegacy = gateOutcome(ev(), "shadow", new Date().toISOString(), false);
  assertEquals(noLegacy.patch, {});
});

Deno.test("enforce mode completes only with full evidence", () => {
  const out = gateOutcome(ev(), "enforce");
  assertEquals((out.patch as any).status, "completed");
  assertEquals((out.patch as any).completed_at !== undefined, true);
});

Deno.test("mode parsing defaults to shadow", () => {
  assertEquals(gateModeFromEnv(undefined), "shadow");
  assertEquals(gateModeFromEnv(""), "shadow");
  assertEquals(gateModeFromEnv("ENFORCE"), "enforce");
});

Deno.test("review binding requires distinct reviewer and matching run", () => {
  assert(reviewBindingOk(ev()));
  assertEquals(reviewBindingOk(ev({ review: null })), false);
});
