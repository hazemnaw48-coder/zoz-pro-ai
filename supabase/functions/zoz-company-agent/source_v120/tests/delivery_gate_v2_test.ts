// Independent tests for delivery gate v2 and the v115 wiring.
// No network, no production access: the store is a local fake.
import {
  decideDelivery, gateOutcome, gateModeFromEnv, sha256Hex, stableStringify,
  type DeliveryEvidence,
} from "../delivery_gate.ts";
import { applyDeliveryGate, collectDeliveryEvidence } from "../delivery_evidence.ts";
import { buildDeliverableCore, deliverableMemoryKey, readTextDeliverable, writeTextDeliverable } from "../deliverable_text.ts";
import { closeTask } from "../task_close.ts";
import { parseScoreFromSummary, resolveReviewScore, reviewScoreFromSummaryEnabled } from "../review_score.ts";
import { workersAiRunUrl } from "../workers_ai.ts";
import { runtimeLabel, UNKNOWN_RUNTIME } from "../runtime_label.ts";

let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log("PASS " + name); }
  else { failures.push(name + (detail ? " :: " + detail : "")); console.log("FAIL " + name + (detail ? " :: " + detail : "")); }
}
function eq(name: string, actual: unknown, expected: unknown) {
  check(name, actual === expected, "expected=" + String(expected) + " actual=" + String(actual));
}

const TASK = "11111111-1111-1111-1111-111111111111";
const RUN = "run-main";
const RREV = "run-review";
const ART = "art-1";
const MEM = "mem-1";
const OWNER = "owner-1";
const SHA = "a".repeat(64);

function base(over: Partial<DeliveryEvidence> = {}): DeliveryEvidence {
  const ev: DeliveryEvidence = {
    task_id: TASK,
    execution: { run_id: RUN, status: "succeeded" },
    deliverable: {
      artifact_id: ART, artifact_task_id: TASK, artifact_run_id: RUN,
      output_type: "deliverable_text", expected_output_type: "deliverable_text",
      artifact_agent_key: "finance",
      memory_id: MEM, memory_key: deliverableMemoryKey(TASK), memory_found: true,
      sha256: SHA, bytes_readable: true, recompute: "pass",
    },
    review: {
      review_run_id: RREV, review_of_run_id: RUN, reviewer_agent_id: "agent-review",
      reviewer_agent_key: "operations_qa", verdict: "passed", score: 92, required_fixes: [],
    },
    policy: {
      approval_required: false, external_actions_authorized: false, checkpoint_saved: true,
      checkpoint_evidence: "memory", checkpoint_task_id: TASK, checkpoint_run_id: RUN,
      task_agent_id: "agent-exec", task_agent_key: "finance",
    },
    override: null,
  };
  return { ...ev, ...over } as DeliveryEvidence;
}
const d = (ev: DeliveryEvidence) => decideDelivery(ev, "enforce", "2026-12-19T00:00:00Z");

// ---------------------------------------------------------------- happy path
{
  const r = d(base());
  eq("happy: decision", r.decision, "completed");
  eq("happy: code", r.reason_code, "ARTIFACT_OK");
  check("happy: every check true", Object.values(r.checks).every(Boolean), JSON.stringify(r.checks));
}

// ------------------------------------------------------- execution / policy
eq("exec: no run", d(base({ execution: null })).reason_code, "NO_RUN_RECORD");
eq("exec: read failed", d(base({ execution: { run_id: null, status: null, read_error: "timeout" } })).reason_code, "EXECUTION_READ_FAILED");
eq("exec: not succeeded", d(base({ execution: { run_id: RUN, status: "running" } })).reason_code, "EXECUTION_NOT_SUCCEEDED");
eq("policy: approval required", d(base({ policy: { ...base().policy, approval_required: true } })).reason_code, "APPROVAL_REQUIRED");
eq("policy: external actions", d(base({ policy: { ...base().policy, external_actions_authorized: true } })).reason_code, "EXTERNAL_ACTIONS_NOT_AUTHORIZED");
eq("policy: checkpoint flag without proof", d(base({ policy: { ...base().policy, checkpoint_saved: true, checkpoint_evidence: null } })).reason_code, "CHECKPOINT_UNVERIFIED");
eq("policy: checkpoint false", d(base({ policy: { ...base().policy, checkpoint_saved: false, checkpoint_evidence: null } })).reason_code, "CHECKPOINT_UNVERIFIED");
eq("policy: checkpoint read failed", d(base({ policy: { ...base().policy, checkpoint_read_error: "rls" } })).reason_code, "CHECKPOINT_READ_FAILED");
eq("policy: checkpoint belongs to another task", d(base({ policy: { ...base().policy, checkpoint_task_id: "other-task" } })).reason_code, "CHECKPOINT_TASK_MISMATCH");
eq("policy: checkpoint names no task", d(base({ policy: { ...base().policy, checkpoint_task_id: null } })).reason_code, "CHECKPOINT_TASK_MISMATCH");
eq("policy: checkpoint belongs to another run", d(base({ policy: { ...base().policy, checkpoint_run_id: "run-old" } })).reason_code, "CHECKPOINT_RUN_MISMATCH");
eq("policy: checkpoint names no run", d(base({ policy: { ...base().policy, checkpoint_run_id: null } })).reason_code, "CHECKPOINT_RUN_MISMATCH");

// -------------------------------------------------------------- deliverable
eq("artifact: none", d(base({ deliverable: null })).reason_code, "NO_ARTIFACT");
eq("artifact: store unreadable", d(base({ deliverable: { artifact_id: null, sha256: null, bytes_readable: false, recompute: "unavailable", store_read_error: "boom" } })).reason_code, "ARTIFACT_STORE_UNREADABLE");
eq("artifact: task mismatch", d(base({ deliverable: { ...base().deliverable!, artifact_task_id: "other-task" } })).reason_code, "ARTIFACT_TASK_MISMATCH");
eq("artifact: task null", d(base({ deliverable: { ...base().deliverable!, artifact_task_id: null } })).reason_code, "ARTIFACT_TASK_MISMATCH");
eq("artifact: run mismatch", d(base({ deliverable: { ...base().deliverable!, artifact_run_id: "run-old" } })).reason_code, "ARTIFACT_RUN_MISMATCH");
eq("artifact: run null", d(base({ deliverable: { ...base().deliverable!, artifact_run_id: null } })).reason_code, "ARTIFACT_RUN_MISMATCH");
eq("artifact: type mismatch", d(base({ deliverable: { ...base().deliverable!, output_type: "report" } })).reason_code, "ARTIFACT_TYPE_MISMATCH");
eq("artifact: type empty", d(base({ deliverable: { ...base().deliverable!, output_type: null, expected_output_type: null } })).reason_code, "ARTIFACT_TYPE_MISMATCH");
eq("artifact: written by another agent", d(base({ deliverable: { ...base().deliverable!, artifact_agent_key: "research_lead" } })).reason_code, "ARTIFACT_AGENT_MISMATCH");
eq("artifact: agent unknown", d(base({ deliverable: { ...base().deliverable!, artifact_agent_key: null } })).reason_code, "ARTIFACT_AGENT_MISMATCH");
eq("artifact: memory id missing", d(base({ deliverable: { ...base().deliverable!, memory_id: null } })).reason_code, "ARTIFACT_MEMORY_MISSING");
eq("artifact: memory unreadable", d(base({ deliverable: { ...base().deliverable!, memory_found: false } })).reason_code, "ARTIFACT_MEMORY_UNREADABLE");
eq("artifact: memory read error", d(base({ deliverable: { ...base().deliverable!, memory_read_error: "rls" } })).reason_code, "ARTIFACT_MEMORY_UNREADABLE");
eq("artifact: hash malformed", d(base({ deliverable: { ...base().deliverable!, sha256: "abc" } })).reason_code, "HASH_MALFORMED");
eq("artifact: bytes unreadable", d(base({ deliverable: { ...base().deliverable!, bytes_readable: false, recompute: "unavailable" } })).reason_code, "HASH_UNRECOMPUTABLE");
eq("artifact: hash mismatch", d(base({ deliverable: { ...base().deliverable!, recompute: "fail" } })).reason_code, "HASH_MISMATCH");

// ------------------------------------------------------------------- review
eq("review: read failed", d(base({ review: { review_run_id: null, review_of_run_id: null, verdict: null, score: null, required_fixes: [], read_error: "boom" } })).reason_code, "REVIEW_READ_FAILED");
eq("review: none", d(base({ review: null })).reason_code, "NO_REVIEW_RECORD");
eq("review: bound to another run", d(base({ review: { ...base().review!, review_of_run_id: "run-other" } })).reason_code, "REVIEW_NOT_BOUND");
eq("review: no binding", d(base({ review: { ...base().review!, review_of_run_id: null } })).reason_code, "REVIEW_NOT_BOUND");
eq("review: reviewer unknown", d(base({ review: { ...base().review!, reviewer_agent_id: null, reviewer_agent_key: null } })).reason_code, "REVIEW_REVIEWER_UNKNOWN");
eq("review: reviewer is executor key", d(base({ review: { ...base().review!, reviewer_agent_key: "finance" } })).reason_code, "REVIEW_SELF");
eq("review: reviewer is executor id", d(base({ review: { ...base().review!, reviewer_agent_id: "agent-exec" } })).reason_code, "REVIEW_SELF");
eq("review: review run is the main run", d(base({ review: { ...base().review!, review_run_id: RUN } })).reason_code, "REVIEW_SELF");
eq("review: score missing", d(base({ review: { ...base().review!, score: null } })).reason_code, "REVIEW_SCORE_MISSING");
eq("review: score low", d(base({ review: { ...base().review!, score: 79 } })).reason_code, "REVIEW_SCORE_LOW");
eq("review: revision needed", d(base({ review: { ...base().review!, verdict: "revision_needed" } })).reason_code, "REVIEW_REVISION_NEEDED");
eq("review: open fixes", d(base({ review: { ...base().review!, required_fixes: ["x"] } })).reason_code, "REVIEW_FIXES_OPEN");

// ----------------------------------------------------------------- override
const noArtifact = { deliverable: null };
const ov = (o: any) => base({ ...noArtifact, override: o } as any);
eq("override: with artifact refused", d(base({ override: { caller_is_owner: true, reason: "a real long reason" } })).reason_code, "ARTIFACT_PRESENT_NO_OVERRIDE_NEEDED");
eq("override: bulk", d(ov({ caller_is_owner: true, reason: "a real long reason", bulk: true })).reason_code, "OVERRIDE_BULK_FORBIDDEN");
eq("override: task_count>1", d(ov({ caller_is_owner: true, reason: "a real long reason", task_count: 3 })).reason_code, "OVERRIDE_BULK_FORBIDDEN");
eq("override: scheduler", d(ov({ caller_is_owner: true, reason: "a real long reason", scheduled: true })).reason_code, "OVERRIDE_FORBIDDEN_FOR_SCHEDULER");
eq("override: not owner", d(ov({ caller_is_owner: false, reason: "a real long reason" })).reason_code, "OVERRIDE_FORBIDDEN_NOT_OWNER");
eq("override: short reason", d(ov({ caller_is_owner: true, reason: "short" })).reason_code, "OVERRIDE_REASON_TOO_SHORT");
{
  const r = d(ov({ caller_is_owner: true, reason: "النص مكتمل وتم تسليمه يدويًا" }));
  eq("override: accepted", r.reason_code, "OWNER_OVERRIDE_NO_ARTIFACT");
  eq("override: completes", r.decision, "completed");
}

// ------------------------------------------------------------------- modes
{
  const shadowPass = gateOutcome(base(), "shadow", "2026-12-19T00:00:00Z", true);
  eq("shadow: legacy true keeps completing", (shadowPass.patch as any).status, "completed");
  eq("shadow: mode recorded", shadowPass.record.mode, "shadow");
  eq("shadow: enforce verdict recorded", shadowPass.record.enforce_decision, "completed");
  const shadowBlocked = gateOutcome(base({ deliverable: null }), "shadow", "2026-12-19T00:00:00Z", false);
  eq("shadow: legacy false keeps awaiting", Object.keys(shadowBlocked.patch).length, 0);
  eq("shadow: enforce code recorded", shadowBlocked.record.enforce_reason_code, "NO_ARTIFACT");
  const enforceBlocked = gateOutcome(base({ deliverable: null }), "enforce", "2026-12-19T00:00:00Z", true);
  eq("enforce: refuses despite legacy", Object.keys(enforceBlocked.patch).length, 0);
  eq("enforce: status untouched", (enforceBlocked.patch as any).status, undefined);
  const enforcePass = gateOutcome(base(), "enforce", "2026-12-19T00:00:00Z", false);
  eq("enforce: completes on proof", (enforcePass.patch as any).status, "completed");
  const strictBlocked = gateOutcome(base({ deliverable: null }), "shadow_strict", "2026-12-19T00:00:00Z", true);
  eq("shadow_strict: legacy completion is blocked", Object.keys(strictBlocked.patch).length, 0);
  eq("shadow_strict: mode recorded", strictBlocked.record.mode, "shadow_strict");
  eq("shadow_strict: legacy outcome still recorded", strictBlocked.record.legacy_would_complete, true);
  eq("shadow_strict: reason recorded", strictBlocked.record.enforce_reason_code, "NO_ARTIFACT");
  const strictPass = gateOutcome(base(), "shadow_strict", "2026-12-19T00:00:00Z", false);
  eq("shadow_strict: completes on proof", (strictPass.patch as any).status, "completed");
  eq("mode: default is shadow", gateModeFromEnv(null), "shadow");
  eq("mode: shadow_strict opt-in", gateModeFromEnv("shadow_strict"), "shadow_strict");
  eq("mode: enforce opt-in", gateModeFromEnv("ENFORCE"), "enforce");
  eq("mode: garbage stays shadow", gateModeFromEnv("on"), "shadow");
}

// =========================== integration over a fake store ===========================
type Row = Record<string, any>;

function makeStore(cfg: { runs?: Row[]; artifacts?: Row[]; memory?: Row[]; agents?: Row[]; fail?: Record<string, string>; failIf?: { contains: string; message: string }[] }) {
  const seed = (rows?: Row[]): Row[] => (rows || []).map((r) => ({ owner_id: OWNER, ...r }));
  const db: Record<string, Row[]> = {
    zoz_pro_agent_runs: seed(cfg.runs),
    zoz_pro_artifact_history: seed(cfg.artifacts),
    zoz_pro_agent_memory: seed(cfg.memory),
    zoz_pro_company_agents: seed(cfg.agents),
  };
  const fail = cfg.fail || {};
  const failIf = cfg.failIf || [];
  let seq = 0;
  const rest = async (path: string, init?: any) => {
    const [table, qs] = path.split("?");
    if (fail[table]) throw new Error(fail[table]);
    for (const rule of failIf) if (path.includes(rule.contains)) throw new Error(rule.message);
    const rows = db[table];
    if (!rows) throw new Error("unknown table " + table);
    if (init?.method === "POST") {
      const body = JSON.parse(init.body);
      const row = { id: (table === "zoz_pro_agent_memory" ? "mem-" : "art-") + (++seq), ...body };
      rows.push(row);
      return [row];
    }
    if (init?.method === "PATCH") {
      const params = new URLSearchParams(qs || "");
      const id = (params.get("id") || "").replace(/^eq\./, "");
      const body = JSON.parse(init.body);
      const row = rows.find((r) => String(r.id) === id);
      if (row) Object.assign(row, body);
      return [row];
    }
    const params = new URLSearchParams(qs || "");
    let out = rows.slice();
    for (const [k, v] of params.entries()) {
      if (["select", "order", "limit", "on_conflict"].includes(k)) continue;
      if (!v.startsWith("eq.")) continue;
      const want = v.slice(3);
      out = out.filter((r) => String(r[k] ?? "") === want);
    }
    const limit = Number(params.get("limit") || 0);
    return limit ? out.slice(0, limit) : out;
  };
  return { rest, db };
}

function task(over: Row = {}) {
  return {
    id: TASK, title: "t", owner_id: OWNER, approval_required: false,
    assigned_agent_id: "agent-exec", agent_key: "finance",
    input: {}, result: { durable_memory_checkpoint: { saved: true } }, ...over,
  };
}
function mainRun(over: Row = {}) { return { id: RUN, task_id: TASK, agent_id: "agent-exec", status: "succeeded", metadata: {}, ...over }; }
function reviewRun(over: Row = {}) {
  return { id: RREV, task_id: TASK, agent_id: "agent-review", status: "succeeded", metadata: { review_of_run_id: RUN, reviewer_agent: "operations_qa", verdict: "passed", score: 90, required_fixes: [] }, ...over };
}

async function fixtureWithArtifact(over: { runs?: Row[]; artifacts?: Row[]; memory?: Row[]; fail?: Record<string, string>; failIf?: { contains: string; message: string }[] } = {}) {
  const core = buildDeliverableCore({ taskId: TASK, agentKey: "finance", text: "النص", now: "2026-12-19T00:00:00Z" });
  const sha = await sha256Hex(stableStringify(core));
  const companyRow = { id: "mem-company", memory_key: "company_operating_assistant", content: { specialty: { scope: "company" } } };
  const checkpointRow = { id: "mem-checkpoint", memory_key: "dept_checkpoint_" + TASK, content: { saved: true, task_id: TASK, run_id: RUN, memory_type: "task_checkpoint" } };
  const memory = over.memory || [companyRow, checkpointRow, { id: MEM, memory_key: deliverableMemoryKey(TASK), content: { specialty: { ...core, sha256: sha } } }];
  const artifacts = over.artifacts || [{
    id: ART, task_id: TASK, run_id: RUN, memory_id: MEM, memory_key: deliverableMemoryKey(TASK), agent_key: "finance",
    output_type: "deliverable_text", artifact_sha256: sha, artifact_bytes: 10, records: 1,
    content: { ...core, sha256: sha }, generated_at: "2026-12-19T00:00:00Z",
  }];
  const store = makeStore({ runs: over.runs || [reviewRun(), mainRun()], artifacts, memory, fail: over.fail, failIf: over.failIf });
  return { store, sha, core };
}

{
  const { store } = await fixtureWithArtifact();
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", { now: "2026-12-19T00:01:00Z" });
  eq("integration: completes", (out.patch as any).status, "completed");
  eq("integration: code", out.record.reason_code, "ARTIFACT_OK");
  eq("integration: evidence source", out.record.mode, "enforce");
}
{
  const { store } = await fixtureWithArtifact({ fail: { zoz_pro_agent_runs: "network down" } });
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: runs unreadable is its own code", out.record.reason_code, "EXECUTION_READ_FAILED");
}
{
  const { store } = await fixtureWithArtifact({ fail: { zoz_pro_artifact_history: "503" } });
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: artifact store unreadable", out.record.reason_code, "ARTIFACT_STORE_UNREADABLE");
}
{
  const { store } = await fixtureWithArtifact({ failIf: [{ contains: "id=eq." + MEM, message: "rls denied" }] });
  store.db.zoz_pro_artifact_history[0].content = null;
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: memory unreadable", out.record.reason_code, "ARTIFACT_MEMORY_UNREADABLE");
}
{
  const { store } = await fixtureWithArtifact({ fail: { zoz_pro_agent_memory: "rls denied" } });
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: checkpoint read failure is distinct", out.record.reason_code, "CHECKPOINT_READ_FAILED");
}
{
  const { store, core } = await fixtureWithArtifact();
  // tamper with the memory row only: the hash must no longer reproduce
  store.db.zoz_pro_artifact_history[0].content = { ...core, summary: "edited after the fact", sha256: "b".repeat(64) };
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: tampered bytes fail", out.record.reason_code, "HASH_MISMATCH");
}
{
  // the newest artifact belongs to another run; the run-bound one must win
  const core = buildDeliverableCore({ taskId: TASK, agentKey: "finance", text: "x", now: "2026-12-19T00:00:00Z" });
  const sha = await sha256Hex(stableStringify(core));
  const store = makeStore({
    runs: [reviewRun(), mainRun()],
    memory: [{ id: MEM, content: { specialty: { ...core, sha256: sha } } }],
    artifacts: [
      { id: "art-new", task_id: TASK, run_id: "run-other", memory_id: MEM, output_type: "deliverable_text", artifact_sha256: sha, content: { ...core, sha256: sha }, generated_at: "2026-12-19T02:00:00Z" },
      { id: ART, task_id: TASK, run_id: RUN, memory_id: MEM, output_type: "deliverable_text", artifact_sha256: sha, content: { ...core, sha256: sha }, generated_at: "2026-12-19T00:00:00Z" },
    ],
  });
  const ev = await collectDeliveryEvidence(store.rest, OWNER, task(), {});
  eq("integration: bound artifact chosen", ev.deliverable?.artifact_id, ART);
  eq("integration: bound artifact run", ev.deliverable?.artifact_run_id, RUN);
}
{
  const { store } = await fixtureWithArtifact({ runs: [mainRun()] });
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: missing review run", out.record.reason_code, "NO_REVIEW_RECORD");
}
{
  const { store } = await fixtureWithArtifact({ runs: [reviewRun({ metadata: { review_of_run_id: RUN, reviewer_agent: "operations_qa", verdict: "passed" } }), mainRun()] });
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: review without score", out.record.reason_code, "REVIEW_SCORE_MISSING");
}
{
  const { store } = await fixtureWithArtifact();
  store.db.zoz_pro_agent_memory = store.db.zoz_pro_agent_memory.filter((r) => String(r.id) !== MEM);
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: memory row gone", out.record.reason_code, "ARTIFACT_MEMORY_UNREADABLE");
}
{
  const { store } = await fixtureWithArtifact();
  const out = await applyDeliveryGate(store.rest, OWNER, task({ result: {} }), "enforce", {});
  eq("integration: checkpoint not saved", out.record.reason_code, "CHECKPOINT_UNVERIFIED");
}
{
  // the artifact carries its own bytes; a memory row for another task must not fail it
  const { store, core } = await fixtureWithArtifact();
  const target = store.db.zoz_pro_agent_memory.find((r) => String(r.id) === MEM)!;
  target.content = { specialty: { ...core, task_id: "another-task", sha256: "c".repeat(64) } };
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: own bytes win over a foreign memory row", out.record.reason_code, "ARTIFACT_OK");
}
{
  // no stored bytes, and the memory row belongs to another task: unreadable, not a silent pass
  const { store, core } = await fixtureWithArtifact();
  store.db.zoz_pro_artifact_history[0].content = null;
  const target = store.db.zoz_pro_agent_memory.find((r) => String(r.id) === MEM)!;
  target.content = { specialty: { ...core, task_id: "another-task" } };
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "enforce", {});
  eq("integration: foreign memory row cannot stand in", out.record.reason_code, "ARTIFACT_MEMORY_UNREADABLE");
}
{
  const { store } = await fixtureWithArtifact();
  const out = await applyDeliveryGate(store.rest, OWNER, task(), "shadow", { legacyWouldComplete: true });
  eq("integration: shadow keeps behaviour", (out.patch as any).status, "completed");
  eq("integration: shadow records mode", out.record.mode, "shadow");
}

// =========================== deliverable_text ===========================
{
  const store = makeStore({});
  const w = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: RUN, text: "مخرج نصي كامل", now: "2026-12-19T00:00:00Z" });
  check("text: written", w.ok === true, JSON.stringify(w));
  eq("text: memory key", w.memory_key, deliverableMemoryKey(TASK));
  eq("text: readback verified", w.verified_readback, true);
  const back = await readTextDeliverable({ rest: store.rest, owner: OWNER, taskId: TASK });
  eq("text: readback from memory", back.recompute, "pass");
  eq("text: readback text", back.text, "مخرج نصي كامل");
  eq("text: run bound", back.run_id, RUN);
  eq("text: one history row", store.db.zoz_pro_artifact_history.length, 1);
  const again = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: RUN, text: "مخرج نصي كامل" });
  eq("text: idempotent", again.reused, true);
  eq("text: still one row", store.db.zoz_pro_artifact_history.length, 1);
}
{
  const store = makeStore({});
  await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: RUN, text: "نص" });
  store.db.zoz_pro_agent_memory[0].content = { specialty: { ...store.db.zoz_pro_agent_memory[0].content.specialty, output: { text: "تبديل" } } };
  const back = await readTextDeliverable({ rest: store.rest, owner: OWNER, taskId: TASK });
  eq("text: tampered memory fails re-hash", back.recompute, "fail");
  const again = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: RUN, text: "نص" });
  eq("text: invalid row is not reused", again.ok, false);
  eq("text: invalid row is reported", again.error, "existing_deliverable_invalid");
  eq("text: no second row written", store.db.zoz_pro_artifact_history.length, 1);
}
{
  const store = makeStore({ fail: { zoz_pro_artifact_history: "boom" } });
  const w = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: RUN, text: "نص" });
  check("text: never throws on store failure", w.ok === false, JSON.stringify(w));
  const back = await readTextDeliverable({ rest: store.rest, owner: OWNER, taskId: TASK });
  check("text: read failure is a code", String(back.error).startsWith("deliverable_store_unreadable"), String(back.error));
}
{
  const store = makeStore({});
  const w = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: task() as any, runId: null, text: "   " });
  eq("text: empty refused", w.error, "empty_deliverable");
  const bad = await writeTextDeliverable({ rest: store.rest, owner: OWNER, task: { id: "not-a-uuid" } as any, runId: null, text: "x" });
  eq("text: bad task id refused", bad.error, "invalid_task_id");
}

// =========================== close path (behavioural) ===========================
// These run the real closeTask: it decides, calls the gate and returns what the
// engine would write. No text matching, no greps.

async function closeFixture(over: { markdown?: string | null; checkpoint?: any; artifactAgent?: string } = {}) {
  const core = buildDeliverableCore({ taskId: TASK, agentKey: "finance", text: over.markdown || "نص", now: "2026-12-19T00:00:00Z" });
  const sha = await sha256Hex(stableStringify(core));
  const store = makeStore({
    runs: [reviewRun(), mainRun()],
    memory: [
      { id: "mem-company", memory_key: "company_operating_assistant", content: { specialty: { scope: "company" } } },
      over.checkpoint === null ? null : {
        id: "mem-checkpoint",
        memory_key: "dept_checkpoint_" + TASK,
        content: over.checkpoint || { saved: true, task_id: TASK, run_id: RUN, memory_type: "task_checkpoint" },
      },
      { id: MEM, memory_key: deliverableMemoryKey(TASK), content: { specialty: { ...core, sha256: sha } } },
    ].filter(Boolean) as Row[],
    artifacts: over.markdown === null ? [] : [{
      id: ART, task_id: TASK, run_id: RUN, memory_id: MEM, memory_key: deliverableMemoryKey(TASK),
      agent_key: over.artifactAgent || "finance", output_type: "deliverable_text",
      artifact_sha256: sha, artifact_bytes: 10, records: 1, content: { ...core, sha256: sha },
    }],
  });
  const t = task({ result: { durable_memory_checkpoint: { saved: true }, ...(over.markdown === null ? {} : { deliverable_markdown: over.markdown || "نص" }) } });
  return { store, task: t };
}
{
  const { store, task: t } = await closeFixture();
  const close = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "enforce", legacyWouldComplete: true, now: "2026-12-19T00:01:00Z", executionOkay: true });
  eq("close P1: completes on proof", close.status, "completed");
  eq("close P1: patch carries the status", close.patch["status"], "completed");
  eq("close P1: record says why", close.record.reason_code, "ARTIFACT_OK");
  eq("close P1: deliverable verified, not rewritten", close.deliverable.created, false);
  eq("close P1: bound to the producing run", close.run_id, RUN);
}
{
  // no artifact, legacy would complete: shadow keeps it, shadow_strict blocks it
  const { store, task: t } = await closeFixture({ markdown: null });
  const shadow = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow", legacyWouldComplete: true, now: "2026-12-19T00:01:00Z", executionOkay: true });
  eq("close shadow: legacy completion kept", shadow.status, "completed");
  eq("close shadow: mode recorded", shadow.record.mode, "shadow");
  const strict = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, now: "2026-12-19T00:01:00Z", executionOkay: true });
  eq("close shadow_strict: legacy completion blocked", strict.status, "awaiting_owner");
  eq("close shadow_strict: nothing written", Object.keys(strict.patch).length, 0);
  eq("close shadow_strict: reason", strict.record.enforce_reason_code, "NO_ARTIFACT");
  const enforced = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "enforce", legacyWouldComplete: true, now: "2026-12-19T00:01:00Z", executionOkay: true });
  eq("close enforce: refuses too", enforced.status, "awaiting_owner");
}
{
  // a failed department execution stays blocked, not awaiting
  const { store, task: t } = await closeFixture({ markdown: null });
  const close = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, executionOkay: false });
  eq("close: failed execution is blocked", close.status, "blocked");
}
{
  // owner override with no artifact completes, and is labelled as an override
  const { store, task: t } = await closeFixture({ markdown: null });
  const close = await closeTask({
    rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, executionOkay: true,
    override: { caller_is_owner: true, reason: "النص مكتمل وتم تسليمه يدويًا", scheduled: false, bulk: false, task_count: 1 },
  });
  eq("close P3: override completes", close.status, "completed");
  eq("close P3: override recorded", close.record.reason_code, "OWNER_OVERRIDE_NO_ARTIFACT");
}
{
  // a checkpoint row for another task blocks the close even with a valid artifact
  const { store, task: t } = await closeFixture({ checkpoint: { saved: true, task_id: "another-task", run_id: RUN } });
  const close = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, executionOkay: true });
  eq("close: foreign checkpoint blocks", close.status, "awaiting_owner");
  eq("close: foreign checkpoint reason", close.record.reason_code, "CHECKPOINT_TASK_MISMATCH");
}
{
  // no checkpoint row at all blocks the close
  const { store, task: t } = await closeFixture({ checkpoint: null });
  const close = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, executionOkay: true });
  eq("close: missing checkpoint blocks", close.record.reason_code, "CHECKPOINT_UNVERIFIED");
}
{
  // an artifact written by another agent blocks the close
  const { store, task: t } = await closeFixture({ artifactAgent: "research_lead" });
  const close = await closeTask({ rest: store.rest, owner: OWNER, task: t, mode: "shadow_strict", legacyWouldComplete: true, executionOkay: true });
  eq("close: foreign artifact agent blocks", close.record.reason_code, "ARTIFACT_AGENT_MISMATCH");
}

// =========================== review score reader ===========================
{
  const onlyMeta = resolveReviewScore({ metadata_score: 92, summary: "مراجعة: passed · 92/100", enabled: false });
  eq("score: metadata source", onlyMeta.source, "metadata");
  eq("score: metadata value", onlyMeta.score, 92);
  eq("score: same value is not a conflict", onlyMeta.conflict, false);

  const onlyText = resolveReviewScore({ metadata_score: null, summary: "مراجعة جودة مستقلة: passed · 98/100", enabled: false });
  eq("score: reader off keeps today's behaviour", onlyText.score, null);
  eq("score: reader off source is none", onlyText.source, "none");

  const enabled = resolveReviewScore({ metadata_score: null, summary: "مراجعة جودة مستقلة: passed · 98/100", enabled: true });
  eq("score: summary recovered when enabled", enabled.score, 98);
  eq("score: summary source recorded", enabled.source, "result_summary");

  const conflict = resolveReviewScore({ metadata_score: 80, summary: "passed · 98/100", enabled: true });
  eq("score: metadata wins a conflict", conflict.score, 80);
  eq("score: conflict recorded", conflict.conflict, true);
  eq("score: conflict keeps metadata source", conflict.source, "metadata");

  const none = resolveReviewScore({ metadata_score: null, summary: "passed · excellent work", enabled: true });
  eq("score: prose without a number is not a score", none.score, null);
  eq("score: prose reason", none.reason, "no_number");

  const ambiguous = resolveReviewScore({ metadata_score: null, summary: "passed · 98/100 ثم 72/100", enabled: true });
  eq("score: two different numbers are ambiguous", ambiguous.score, null);
  eq("score: ambiguous reason", ambiguous.reason, "ambiguous");

  eq("score: parser reads 98/100", parseScoreFromSummary("passed · 98/100").score, 98);
  eq("score: parser reads score: 88", parseScoreFromSummary("score: 88").score, 88);
  eq("score: parser rejects 150/100", parseScoreFromSummary("150/100").score, null);
  eq("score: parser rejects empty", parseScoreFromSummary("").score, null);

  eq("flag: off by default", reviewScoreFromSummaryEnabled(null), false);
  eq("flag: off stays off", reviewScoreFromSummaryEnabled("off"), false);
  eq("flag: on by name", reviewScoreFromSummaryEnabled("result_summary"), true);
}
{
  // end to end: a review whose score lives only in the summary passes when the reader is on
  const ev = base();
  ev.review = { ...ev.review!, score: 98, score_source: "result_summary", score_conflict: false };
  const out = decideDelivery(ev, "shadow", "2026-12-19T00:00:00Z");
  eq("score: summary-sourced review passes the gate", out.reason_code, "ARTIFACT_OK");
  eq("score: source travels with the decision", out.score_source, "result_summary");

  const missing = base();
  missing.review = { ...missing.review!, score: null, score_source: "none" };
  const refused = decideDelivery(missing, "shadow", "2026-12-19T00:00:00Z");
  eq("score: unreadable score still refuses", refused.reason_code, "REVIEW_SCORE_MISSING");
  eq("score: refusal records the source", refused.score_source, "none");
}
// =========================== Workers AI URL ===========================
{
  const ACCOUNT = "6e0ed46d7751a50e2ac8cc71e7c708f2";
  const MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
  const url = workersAiRunUrl(ACCOUNT, MODEL);
  eq("url: exact target", url, "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/ai/run/" + MODEL);
  check("url: model is not encoded", url.endsWith("/ai/run/@cf/meta/llama-3.1-8b-instruct-fp8-fast"), url);
  check("url: no %2F anywhere in the model segment", !url.slice(url.indexOf("/ai/run/")).includes("%2F"), url);
  check("url: no %40 in the model segment", !url.slice(url.indexOf("/ai/run/")).includes("%40"), url);
  check("url: account segment stays encoded", workersAiRunUrl("acc/1", MODEL).includes("/accounts/acc%2F1/ai/run/"), workersAiRunUrl("acc/1", MODEL));
  eq("url: leading slash trimmed", workersAiRunUrl(ACCOUNT, "/@cf/meta/x"), "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/ai/run/@cf/meta/x");
  eq("url: query and fragment removed", workersAiRunUrl(ACCOUNT, "@cf/meta/x?y=1#z"), "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/ai/run/@cf/meta/x");
  eq("url: spaces removed", workersAiRunUrl(ACCOUNT, " @cf/meta/x "), "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/ai/run/@cf/meta/x");
  check("url: default model builds cleanly", workersAiRunUrl(ACCOUNT, "@cf/meta/llama-3.1-8b-fast-v2").endsWith("/ai/run/@cf/meta/llama-3.1-8b-fast-v2"));
}
// =========================== runtime label ===========================
{
  const sha = "2b4c9dab07562fd855984a2a93d7800dcfc86495c2ea126f4a5b06697323544a";
  eq("label: derived from the bundle fingerprint", runtimeLabel(sha), "zoz-company-agent@2b4c9dab0756");
  eq("label: unknown when the fingerprint is missing", runtimeLabel(null), UNKNOWN_RUNTIME);
  eq("label: unknown for a malformed fingerprint", runtimeLabel("v115"), UNKNOWN_RUNTIME);
  eq("label: unknown for a short hash", runtimeLabel("2b4c9dab"), UNKNOWN_RUNTIME);
  eq("label: case does not matter", runtimeLabel(sha.toUpperCase()), "zoz-company-agent@2b4c9dab0756");
  check("label: never a hand-written version", !runtimeLabel(sha).includes("-v62") && !runtimeLabel(null).includes("-v62"));
  check("label: two different bundles never share a label", runtimeLabel(sha) !== runtimeLabel("a".repeat(64)));
}
console.log("\n" + passed + " passed, " + failures.length + " failed");
if (failures.length) {
  console.log("FAILURES:\n" + failures.join("\n"));
  Deno.exit(1);
}
