// Unit tests for engine-chat-core.js (the ZOZ engine chat page logic).
// Run with: node --test tests/engine-chat.test.js
// No network, no production data: every fixture here is synthetic.

import test from "node:test";
import assert from "node:assert/strict";
import {
  suggestDepartment,
  canonicalStringify,
  sha256Hex,
  verifySpecialtyHash,
  statusLabel,
  isTerminalStatus,
  formatBytes,
  formatDuration,
  safeFilename,
  pickArtifact,
  artifactSource,
  buildDownload,
  classifyEngineResponse,
  outcomeOfTask,
  errorCopy,
  nextPollDelay,
  executionForDepartment,
  buildTaskInput,
  DEPARTMENT_OPERATIONS,
  DEPARTMENTS_NEEDING_TARGET,
  DEPARTMENT_FALLBACK
} from "../engine-chat-core.js";

const DEPARTMENTS = [
  { department_key: "executive", name_ar: "الإدارة التنفيذية" },
  { department_key: "content", name_ar: "الإنتاج الإعلامي" },
  { department_key: "publishing", name_ar: "دار النشر" },
  { department_key: "research", name_ar: "البحث والاستخبارات" }
];

test("department suggestion routes Arabic requests to the right department", () => {
  assert.equal(suggestDepartment("اكتب سكربت حلقة قصيرة عن وادي الحمامات", DEPARTMENTS).key, "content");
  assert.equal(suggestDepartment("جهّز فصل جديد لكتاب عن الفن المصري", DEPARTMENTS).key, "publishing");
  assert.equal(suggestDepartment("اعمل بحث عن المنافسين في السوق", DEPARTMENTS).key, "research");
});

test("department suggestion normalizes Arabic letter variants and diacritics", () => {
  assert.equal(suggestDepartment("أكتب سِكربت لحلقة", DEPARTMENTS).key, "content");
  assert.equal(suggestDepartment("كتابٌ جديد", DEPARTMENTS).key, "publishing");
});

test("department suggestion falls back to executive and resolves the Arabic name", () => {
  const guess = suggestDepartment("سلام عليكم", DEPARTMENTS);
  assert.equal(guess.key, "executive");
  assert.equal(guess.name_ar, "الإدارة التنفيذية");
  assert.equal(guess.matched, false);
  assert.ok(DEPARTMENT_FALLBACK.length >= 10);
});

test("canonical stringify sorts keys and keeps array order, like the engine", () => {
  assert.equal(canonicalStringify({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  assert.equal(canonicalStringify(null), "null");
  assert.equal(canonicalStringify("نص"), '"نص"');
  assert.equal(canonicalStringify(3.5), "3.5");
  // Key order in the input must not change the digest.
  assert.equal(canonicalStringify({ x: 1, y: 2 }), canonicalStringify({ y: 2, x: 1 }));
});

test("sha256 matches known vectors", async () => {
  assert.equal(await sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("specialty fingerprint verifies against the recorded hash and detects tampering", async () => {
  const core = {
    task_id: "11111111-2222-3333-4444-555555555555",
    agent_key: "operations_qa",
    operation: "run_ops_qa_sweep",
    output_type: "ops_qa_report",
    generated_at: "2026-12-19T00:00:00.000Z",
    summary: "مسح تشغيلي",
    output: { pass_count: 4, fail_count: 1, findings: ["run_failure_rate_below_25pct"] },
    datasets: [{ dataset: "company_tasks", status: "read", records_read: 56 }]
  };
  const recorded = await sha256Hex(canonicalStringify(core));
  const stored = { ...core, sha256: recorded, request_id: "req-1" };

  const ok = await verifySpecialtyHash(stored);
  assert.equal(ok.status, "match");
  assert.equal(ok.recorded, recorded);

  const tampered = { ...stored, summary: "مسح تشغيلي معدّل" };
  const bad = await verifySpecialtyHash(tampered);
  assert.equal(bad.status, "mismatch");

  assert.equal((await verifySpecialtyHash({ task_id: "x" })).status, "unavailable");
  assert.equal((await verifySpecialtyHash(null)).status, "unavailable");
});

test("status labels and terminal detection cover every engine status", () => {
  assert.equal(statusLabel("queued"), "في الطابور");
  assert.equal(statusLabel("running"), "قيد التنفيذ");
  assert.equal(statusLabel("awaiting_owner"), "جاهزة لمراجعتك");
  assert.equal(statusLabel("something_new"), "something_new");
  for (const s of ["awaiting_owner", "completed", "blocked", "failed", "cancelled"]) assert.ok(isTerminalStatus(s), s);
  for (const s of ["queued", "running", ""]) assert.ok(!isTerminalStatus(s), s);
});

test("formatting helpers stay readable", () => {
  assert.equal(formatBytes(512), "512 بايت");
  assert.equal(formatBytes(2048), "2.0 كيلوبايت");
  assert.equal(formatDuration(45000), "45 ثانية");
  assert.equal(formatDuration(125000), "2 دقيقة و5 ثانية");
  assert.equal(safeFilename('تقرير: "الشهر/الأول"', "x.json"), "تقرير-الشهر-الأول");
  assert.equal(safeFilename("", "x.json"), "x.json");
});

const TASK_WITH_ARTIFACT = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  title: "طلب من الشات",
  status: "awaiting_owner",
  error_message: null,
  result: {
    summary: "تقرير تشغيلي جاهز",
    deliverable_markdown: "# تقرير\nنص",
    next_steps: ["مراجعة المالك"],
    risks: ["بيانات ناقصة"],
    independent_quality_review: { status: "passed", score: 88, reviewer_agent: "operations_qa" },
    execution_trace: {
      department_action: {
        requested: true,
        status: "succeeded",
        operation: "run_ops_qa_sweep",
        artifact: {
          type: "zoz_pro_agent_memory",
          id: "99999999-8888-7777-6666-555555555555",
          memory_key: "dept_specialty_operations_qa",
          sha256: "a".repeat(64),
          records: 56,
          verified_at: "2026-12-19T00:10:00.000Z"
        }
      }
    }
  }
};

test("artifact extraction reads the department action artifact", () => {
  const artifact = pickArtifact(TASK_WITH_ARTIFACT);
  assert.equal(artifact.type, "zoz_pro_agent_memory");
  assert.equal(artifact.sha256, "a".repeat(64));
  assert.equal(artifact.records, 56);
  assert.equal(pickArtifact({ result: { execution_trace: { department_action: { requested: false, status: "not_requested" } } } }), null);
  assert.equal(pickArtifact({}), null);
  assert.equal(artifactSource(artifact).table, "zoz_pro_agent_memory");
  assert.equal(artifactSource({ type: "zoz_pro_content_scripts", id: "1" }).table, "zoz_pro_content_scripts");
  assert.equal(artifactSource({ type: "unknown_type", id: "1" }), null);
});

test("download payload carries the task, the artifact id and the engine fingerprint", () => {
  const artifact = pickArtifact(TASK_WITH_ARTIFACT);
  const file = buildDownload({ id: artifact.id, content: { hello: "world" } }, artifact, TASK_WITH_ARTIFACT);
  assert.match(file.filename, /-artifact\.json$/);
  const parsed = JSON.parse(file.text);
  assert.equal(parsed.task_id, TASK_WITH_ARTIFACT.id);
  assert.equal(parsed.artifact_id, artifact.id);
  assert.equal(parsed.engine_sha256, "a".repeat(64));
  assert.equal(parsed.record.content.hello, "world");
});

test("engine responses map to the Arabic error states the page shows", () => {
  assert.equal(classifyEngineResponse(401, { error: "Authentication required" }).code, "session_missing");
  assert.equal(classifyEngineResponse(401, { error: "Invalid user session" }).code, "session_expired");
  assert.equal(classifyEngineResponse(403, { error: "Company owner is not registered" }).code, "owner_unregistered");
  assert.equal(classifyEngineResponse(400, { ok: false, reason: "invalid_task_id" }).code, "invalid_task_id");
  assert.equal(classifyEngineResponse(400, { error: "title, description and department_key are required" }).code, "invalid_input");
  for (const reason of ["not_found", "not_queued", "not_before", "no_department", "already_claimed", "not_runnable"]) {
    const mapped = classifyEngineResponse(409, { ok: false, claimed: false, reason });
    assert.equal(mapped.kind, "conflict", reason);
    assert.equal(mapped.code, reason, reason);
  }
  assert.equal(classifyEngineResponse(409, { ok: false, ran: true, error: "dispatch_lease_lost_before_primary_save" }).code, "already_claimed");
  const skipped = classifyEngineResponse(200, { ok: true, ran: false, skipped: true, reason: "operator_kill_all_engaged" });
  assert.equal(skipped.kind, "skipped");
  assert.equal(skipped.code, "operator_lock");
  assert.equal(classifyEngineResponse(503, { ok: false, ran: true, status: "book_incomplete", retryable: true }).code, "provider_failure");
  assert.equal(classifyEngineResponse(500, { error: "Supabase environment is incomplete" }).kind, "failed");
  assert.equal(classifyEngineResponse(429, { error: "too many requests" }).code, "quota");
  const ok = classifyEngineResponse(200, { ok: true, task: { id: "t1" } });
  assert.equal(ok.kind, "ok");
  assert.equal(ok.task.id, "t1");
  for (const code of ["session_missing", "owner_unregistered", "operator_lock", "quota", "artifact_missing", "network"]) {
    assert.ok(errorCopy(code).title.length > 3, code);
  }
});

test("a finished task without a verified artifact is not a success", () => {
  assert.equal(outcomeOfTask(TASK_WITH_ARTIFACT).kind, "done");
  const noArtifact = { ...TASK_WITH_ARTIFACT, result: { summary: "نص", execution_trace: { department_action: { requested: false, status: "not_requested" } } } };
  assert.equal(outcomeOfTask(noArtifact).code, "artifact_missing");
  const blockedDepartment = {
    status: "awaiting_owner",
    result: { execution_trace: { department_action: { requested: true, status: "blocked", error: "no_verified_department_data" } } }
  };
  assert.equal(outcomeOfTask(blockedDepartment).code, "department_blocked");
  assert.equal(outcomeOfTask({ status: "failed", error_message: "x" }).kind, "failed");
  assert.equal(outcomeOfTask({ status: "running" }).kind, "pending");
  assert.equal(outcomeOfTask({ status: "blocked", result: { execution_trace: { department_action: { error: "owner_session_required" } } } }).code, "department_blocked");
});

test("polling backs off but keeps checking", () => {
  assert.equal(nextPollDelay(0), 2500);
  assert.equal(nextPollDelay(6), 4000);
  assert.equal(nextPollDelay(30), 6000);
  assert.ok(nextPollDelay(30) <= 6000);
});

test("every chat-capable department carries the engine operation that produces an artifact", () => {
  assert.equal(executionForDepartment("operations").operation, "run_ops_qa_sweep");
  assert.equal(executionForDepartment("finance").operation, "produce_finance_summary");
  assert.equal(executionForDepartment("executive").operation, "produce_executive_brief");
  assert.equal(executionForDepartment("content"), null);
  assert.equal(executionForDepartment("nope"), null);
  assert.deepEqual(DEPARTMENTS_NEEDING_TARGET, ["content"]);
  // Every operation name must be one the engine allow-lists (from department_executions.ts).
  const allowed = new Set([
    "produce_executive_brief", "produce_research_brief", "analyze_kdp_catalog", "assess_publishing_pipeline",
    "assess_services_demand", "produce_engineering_status", "assess_app_factory_pipeline",
    "draft_product_spec_outline", "draft_ui_implementation_plan", "draft_backend_implementation_plan",
    "assess_build_readiness", "produce_sales_brief", "review_paid_media_portfolio", "audit_ads_operations",
    "analyze_ads_performance", "review_ads_compliance", "produce_finance_summary", "run_ops_qa_sweep"
  ]);
  for (const [department, operation] of Object.entries(DEPARTMENT_OPERATIONS)) {
    assert.ok(allowed.has(operation), department + " -> " + operation);
  }
});

test("the task payload the page sends always requests the department step", () => {
  const payload = buildTaskInput({ departmentKey: "operations", now: "2026-12-19T00:00:00.000Z" });
  assert.equal(payload.source, "engine_chat_ui");
  assert.equal(payload.chat_request, true);
  assert.equal(payload.submitted_at, "2026-12-19T00:00:00.000Z");
  assert.deepEqual(payload.execution, { operation: "run_ops_qa_sweep" });
  const noStep = buildTaskInput({ departmentKey: "content", now: "2026-12-19T00:00:00.000Z" });
  assert.equal(noStep.execution, undefined);
});
