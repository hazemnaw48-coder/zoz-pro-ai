// Independent tests for delivery gate v2 and the v115 wiring.
// No network, no production access: the store is a local fake.
import {
  decideDelivery, gateOutcome, gateModeFromEnv, sha256Hex, stableStringify,
  type DeliveryEvidence,
} from "../delivery_gate.ts";
import { applyDeliveryGate, collectDeliveryEvidence } from "../delivery_evidence.ts";
import { buildDeliverableCore, deliverableMemoryKey, readTextDeliverable, writeTextDeliverable } from "../deliverable_text.ts";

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
      memory_id: MEM, memory_key: deliverableMemoryKey(TASK), memory_found: true,
      sha256: SHA, bytes_readable: true, recompute: "pass",
    },
    review: {
      review_run_id: RREV, review_of_run_id: RUN, reviewer_agent_id: "agent-review",
      reviewer_agent_key: "operations_qa", verdict: "passed", score: 92, required_fixes: [],
    },
    policy: {
      approval_required: false, external_actions_authorized: false, checkpoint_saved: true,
      checkpoint_evidence: "memory", task_agent_id: "agent-exec", task_agent_key: "finance",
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

// -------------------------------------------------------------- deliverable
eq("artifact: none", d(base({ deliverable: null })).reason_code, "NO_ARTIFACT");
eq("artifact: store unreadable", d(base({ deliverable: { artifact_id: null, sha256: null, bytes_readable: false, recompute: "unavailable", store_read_error: "boom" } })).reason_code, "ARTIFACT_STORE_UNREADABLE");
eq("artifact: task mismatch", d(base({ deliverable: { ...base().deliverable!, artifact_task_id: "other-task" } })).reason_code, "ARTIFACT_TASK_MISMATCH");
eq("artifact: task null", d(base({ deliverable: { ...base().deliverable!, artifact_task_id: null } })).reason_code, "ARTIFACT_TASK_MISMATCH");
eq("artifact: run mismatch", d(base({ deliverable: { ...base().deliverable!, artifact_run_id: "run-old" } })).reason_code, "ARTIFACT_RUN_MISMATCH");
eq("artifact: run null", d(base({ deliverable: { ...base().deliverable!, artifact_run_id: null } })).reason_code, "ARTIFACT_RUN_MISMATCH");
eq("artifact: type mismatch", d(base({ deliverable: { ...base().deliverable!, output_type: "report" } })).reason_code, "ARTIFACT_TYPE_MISMATCH");
eq("artifact: type empty", d(base({ deliverable: { ...base().deliverable!, output_type: null, expected_output_type: null } })).reason_code, "ARTIFACT_TYPE_MISMATCH");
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
  eq("mode: default is shadow", gateModeFromEnv(null), "shadow");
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
  const memory = over.memory || [companyRow, { id: MEM, memory_key: deliverableMemoryKey(TASK), content: { specialty: { ...core, sha256: sha } } }];
  const artifacts = over.artifacts || [{
    id: ART, task_id: TASK, run_id: RUN, memory_id: MEM, memory_key: deliverableMemoryKey(TASK),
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

// =========================== wiring coverage ===========================
{
  const src = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  const gateCalls = (src.match(/applyDeliveryGate\(rest/g) || []).length;
  eq("wiring: every close path calls the gate", gateCalls, 4);
  eq("wiring: no autoAccepted completion left", (src.match(/autoAccepted \? "completed"/g) || []).length, 0);
  check("wiring: P1 status follows the gate", src.includes('status: gateCompletes ? "completed" : !executionOkay ? "blocked" : "awaiting_owner"'));
  check("wiring: P1 seeds handoffs only when the gate completes", src.includes("const handoffDispatch = gateCompletes ?"));
  check("wiring: review run carries the score", src.includes("score: qualityReview.score,") && src.includes("required_fixes: qualityReview.required_fixes"));
  eq("wiring: no direct completed write", (src.match(/status:\s*"completed"/g) || []).length, 0);
  check("wiring: P1 binds the review to the producing run", src.includes("review_of_run_id: mainRunForGate?.id || null"));
  check("wiring: P1 does not assume the checkpoint", !src.includes("checkpointSaved: true"));
  check("wiring: a missing run id is resolved from the producing run", src.includes("const producing = list.find((r) => !(r?.metadata?.review_of_run_id)) || null;"));
  check("wiring: P2 auto-accept goes through the gate", src.includes("legacyWouldComplete: true, now: acceptedAt"));
  check("wiring: P3 owner accept goes through the gate", src.includes("if (decision === \"accept\") await ensureTextDeliverable(owner, task, null)"));
  eq("wiring: text deliverable on every close path", (src.match(/await ensureTextDeliverable\(/g) || []).length >= 4, true);
}

console.log("\n" + passed + " passed, " + failures.length + " failed");
if (failures.length) {
  console.log("FAILURES:\n" + failures.join("\n"));
  Deno.exit(1);
}
