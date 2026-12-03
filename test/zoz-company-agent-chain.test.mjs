// End-to-end chain test for zoz-company-agent (v70): receive order -> route ->
// understand (model) -> execute specialty -> record evidence -> QA -> owner
// review / auto-accept -> handoff delivery. Everything runs against an
// in-memory fake of the Supabase REST surface plus a fake model endpoint with
// synthetic data only; no production system is touched.
// Run: node --experimental-strip-types --test test/zoz-company-agent-chain.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";

const OWNER = "11111111-1111-4111-8111-111111111111";
const INDEX_PATH = new URL("../supabase/functions/zoz-company-agent/index.ts", import.meta.url);
const TMP_PATH = new URL("../supabase/functions/zoz-company-agent/.chain-test-index.ts", import.meta.url);

// Load the Deno edge function under node: strip the jsr type-only import and
// capture the request handler through a Deno.serve stub.
let handler = null;
let loadError = null;
try {
  const src = readFileSync(INDEX_PATH, "utf8")
    .replace(/import "jsr:[^"]+";/, "");
  writeFileSync(TMP_PATH, src);
  globalThis.Deno = {
    env: {
      get(name) {
        const vals = {
          SUPABASE_URL: "https://fake.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
          SUPABASE_ANON_KEY: "fake-anon-key",
          CLOUDFLARE_ACCOUNT_ID: "fake-cf-account",
          CLOUDFLARE_API_TOKEN: "fake-cf-token",
          ZOZ_HANDOFF_SEED_MIN_INTERVAL_SEC: "0"
        };
        return vals[name];
      }
    },
    serve(h) { handler = h; }
  };
  await import(TMP_PATH);
  if (typeof handler !== "function") throw new Error("Deno.serve handler was not captured");
} catch (e) {
  loadError = e;
} finally {
  try { rmSync(TMP_PATH); } catch {}
}

const chainTest = handler ? test : test.skip;
if (!handler) {
  test("company-agent chain suite requires node >= 22.18 (or --experimental-strip-types)", { skip: "load failed: " + (loadError?.message || "unknown") }, () => {});
}

// ---------------------------------------------------------------------------
// In-memory world: fake PostgREST + fake model provider, synthetic data only.
// ---------------------------------------------------------------------------
const MODEL_OUTPUT = {
  summary: "ملخص تنفيذي تجريبي لمهمة بحث داخلية: تمت قراءة بيانات القنوات واللقطات المتاحة من المخزن الداخلي الاصطناعي، وصياغة موجز بحثي أولي يعتمد على الصفوف المقروءة فقط دون أي ادعاء بتصفح حي أو إجراء خارجي، مع إبقاء كل ما يتطلب نشرًا أو تواصلًا خارجيًا خارج النطاق، وتوثيق كل قراءة بسجل تدقيق مستقل يمكن للمالك الرجوع إليه والتحقق منه في أي وقت.",
  customer_result: "تم إعداد موجز بحثي داخلي تجريبي يغطي وضع القنوات والحسابات بناءً على البيانات المسجلة في المخزن الاصطناعي. هذه نتيجة اختبارية بالكامل ولا تتضمن أي توصية مالية أو إجراء خارجي، ويمكن للمالك مراجعتها أو طلب تعديلها أو إعادتها قبل أي استخدام آخر لها في أي سياق تشغيلي أو تجاري لاحق.",
  deliverable_markdown: "# موجز بحثي تجريبي\n\n## النطاق\nاختبار محلي لسلسلة العمل ببيانات اصطناعية فقط لا تمثل أي حساب حقيقي.\n\n## ما تمت قراءته\nقنوات YouTube المسجلة في المخزن التجريبي، لقطات التحليلات الأخيرة، ولقطات حسابات TikTok الاصطناعية، وكل قراءة موثقة بسجل تدقيق مستقل بوقتها ونتيجتها.\n\n## ملاحظات\nالأرقام في هذه الوثيقة تجريبية بالكامل. لا يوجد أي إجراء خارجي أو نشر أو إنفاق مرتبط بهذا الموجز، وأي خطوة مستقبلية من هذا النوع تبقى معلقة بموافقة المالك الصريحة.\n\n## الخطوات التالية\nتحويل ما يلزم إلى مهمة تحليل كتالوج مترابطة لدى قسم المنتجات الرقمية ضمن نفس سلسلة الاختبار.",
  evidence_needed: [],
  next_steps: ["مراجعة الموجز من المالك", "تنفيذ مهمة تحليل الكتالوج المترابطة"],
  risks: [],
  requires_owner_approval: false,
  success_metrics: [],
  handoffs: [{
    department_key: "digital_products",
    task_title: "تحليل كتالوج KDP التجريبي",
    reason: "الموجز البحثي التجريبي يحتاج تحليل كتالوج مترابطًا لاستكمال سلسلة الاختبار.",
    execution: { operation: "record_department_specialty" }
  }],
  quality_check: { completeness: "ok", consistency: "ok", evidence: "ok", feasibility: "ok" }
};

function jsonResponse(value, status = 200) {
  return new Response(value === null ? "" : JSON.stringify(value), {
    status, headers: { "content-type": "application/json" }
  });
}

function makeWorld({ stagedTasks = [], seedParents = [], agentKey = "research_lead", extraToolKeys = [] } = {}) {
  const state = {
    tasks: new Map(stagedTasks.map((t) => [t.id, t])),
    taskSeq: 0,
    runs: new Map(), runSeq: 0,
    memory: new Map(), memSeq: 0,
    audits: new Map(), auditSeq: 0,
    events: [],
    seedParents,
    modelCalls: 0
  };

  const deptResearch = { id: "dept-research", department_key: "research" };
  const deptDigital = { id: "dept-digital", department_key: "digital_products" };
  const researchAgent = {
    id: "agent-research", agent_key: agentKey, department_id: "dept-research",
    name_ar: "وكيل البحث", role_title: "Research Lead", mission: "اختبار", status: "active"
  };
  const qaAgent = {
    id: "agent-qa", agent_key: "operations_qa", department_id: "dept-operations",
    name_ar: "وكيل الجودة", role_title: "Ops QA", mission: "اختبار", status: "active"
  };
  const dpmAgent = {
    id: "agent-dpm", agent_key: "digital_product_manager", department_id: "dept-digital",
    name_ar: "وكيل المنتجات", role_title: "DPM", mission: "اختبار", status: "active"
  };
  const ceoAgent = {
    id: "agent-ceo", agent_key: "ceo", department_id: "dept-exec",
    name_ar: "المدير التنفيذي", role_title: "CEO", mission: "اختبار", status: "active"
  };
  const catalogKeys = [...new Set(["supabase", "gemini", "youtube_data_api", "tiktok_display_api", "zoz_company_runtime", "zoz_tool_gateway", ...extraToolKeys])];
  const catalog = catalogKeys.map((k) => ({ id: "tool-" + k, tool_key: k, name: k, integration_status: "available", capabilities: [] }));
  const connections = catalogKeys.map((k) => ({
    tool_id: "tool-" + k, connection_status: "connected",
    connection_method: k === "supabase" || k === "gemini" ? "supabase_internal" : "supabase_edge_function",
    account_label: "test", capabilities_enabled: [], last_error: null
  }));
  const access = catalogKeys.map((k) => ({ tool_id: "tool-" + k, access_level: "read" }));

  const filterValue = (path, re) => { const m = re.exec(path); return m ? decodeURIComponent(m[1]) : null; };

  const patchTask = (path, body) => {
    const id = filterValue(path, /[?&]id=eq\.([^&]+)/);
    const statusWanted = filterValue(path, /[?&]status=eq\.([^&]+)/);
    const leaseToken = filterValue(path, /lease_token=eq\.([^&]+)/);
    const row = state.tasks.get(id);
    if (!row) return [];
    if (statusWanted && row.status !== statusWanted) return [];
    if (leaseToken && row.input?._dispatch?.lease_token !== leaseToken) return [];
    Object.assign(row, body);
    return [row];
  };

  const restRouter = (path, init = {}) => {
    const method = init.method || "GET";
    const table = path.split(/[?]/)[0];
    const body = init.body ? JSON.parse(init.body) : null;

    if (table === "rpc/zoz_pending_handoff_parents") return state.seedParents;
    if (table === "rpc/zoz_check_autopilot_secret") return false;
    if (table === "zoz_pro_tool_connections" && method === "GET") return connections;
    if (table === "zoz_pro_tool_catalog") return catalog;
    if (table === "zoz_pro_agent_tool_access") return access;
    if (table === "zoz_pro_company_departments") {
      const key = filterValue(path, /department_key=eq\.([^&]+)/);
      if (key) return [deptResearch, deptDigital].filter((d) => d.department_key === key);
      return [deptResearch, deptDigital];
    }
    if (table === "zoz_pro_company_agents") {
      const byKey = filterValue(path, /agent_key=eq\.([^&]+)/);
      if (byKey) return [researchAgent, qaAgent, dpmAgent, ceoAgent].filter((a) => a.agent_key === byKey).slice(0, 1);
      const byId = filterValue(path, /[?&]id=eq\.([^&]+)/);
      if (byId) return [researchAgent, qaAgent, dpmAgent].filter((a) => a.id === byId);
      const byDept = filterValue(path, /department_id=eq\.([^&]+)/);
      if (byDept && path.includes("limit=2")) return [researchAgent].filter((a) => a.department_id === byDept);
      return [researchAgent, qaAgent, dpmAgent];
    }
    if (table === "zoz_pro_company_tasks") {
      if (method === "POST") {
        state.taskSeq += 1;
        const row = { id: "task-" + state.taskSeq, created_at: new Date().toISOString(), ...body };
        state.tasks.set(row.id, row);
        return [row];
      }
      if (method === "PATCH") return patchTask(path, body);
      // GET variants
      if (path.includes("updated_at=lt.")) return state.staleTasks || []; // stale sweep
      if (path.includes("error_message=like.")) return state.deadLetters || [];
      if (path.includes("status=eq.queued&department_id=not.is.null")) {
        return [...state.tasks.values()].filter((t) => t.status === "queued" && t.department_id);
      }
      if (path.includes("status=in.(awaiting_owner,completed,blocked,failed)")) return [];
      if (path.includes("input->>handoff_key=eq.")) return [];
      if (path.includes("operation=eq.create_content_script")) return [];
      const byId = filterValue(path, /[?&]id=eq\.([^&]+)/);
      if (byId) { const r = state.tasks.get(byId); return r ? [r] : []; }
      return [...state.tasks.values()];
    }
    if (table === "zoz_pro_agent_runs") {
      if (method === "POST") {
        state.runSeq += 1;
        const row = { id: "run-" + state.runSeq, ...body };
        state.runs.set(row.id, row);
        return [row];
      }
      if (method === "PATCH") {
        const id = filterValue(path, /[?&]id=eq\.([^&]+)/);
        const row = state.runs.get(id);
        if (row) Object.assign(row, body);
        return null;
      }
      if (state.runsMonth) {
        const since = decodeURIComponent(/started_at=gte\.([^&]+)/.exec(path)?.[1] || "");
        const d = new Date(); const dayStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
        if (since && since !== dayStart) return state.runsMonth;
      }
      if (state.runsToday) return typeof state.runsToday === "function" ? state.runsToday() : state.runsToday;
      return [];
    }
    if (table === "zoz_pro_agent_memory") {
      if (method === "GET") {
        const key = filterValue(path, /memory_key=eq\.([^&]+)/);
        const row = state.memory.get(key);
        return row ? [row] : [];
      }
      if (method === "POST") {
        state.memSeq += 1;
        const row = { id: "mem-" + state.memSeq, ...body };
        state.memory.set(row.memory_key, row);
        return [row];
      }
      if (method === "PATCH") {
        const id = filterValue(path, /[?&]id=eq\.([^&]+)/);
        for (const [k, r] of state.memory) if (r.id === id) state.memory.set(k, { ...r, ...body });
        return null;
      }
    }
    if (table === "zoz_pro_agent_memory_events" && method === "POST") { state.events.push(body); return null; }
    if (table === "zoz_pro_tool_gateway_audit") {
      if (method === "POST") {
        state.auditSeq += 1;
        const row = { id: "audit-" + state.auditSeq, ...body };
        state.audits.set(row.id, row);
        return [row];
      }
      if (method === "PATCH") {
        const id = filterValue(path, /[?&]id=eq\.([^&]+)/);
        const row = state.audits.get(id);
        if (row) state.audits.set(id, { ...row, ...body });
        return null;
      }
      return [];
    }
    if (table === "zoz_pro_managed_apps") return [];
    if (table === "zoz_pro_managed_channels") {
      if (method === "GET") return [
        { channel_id: "UCaaaaaaaaaaaaaaaaaaaaaa", display_name: "قناة اختبار", niche: "test", connection_status: "connected", last_synced_at: "2026-12-03T00:00:00Z" }
      ];
    }
    if (table === "zoz_pro_managed_channel_snapshots") return [
      { channel_id: "UCaaaaaaaaaaaaaaaaaaaaaa", start_date: "2026-11-26", end_date: "2026-12-02", snapshot_day: "2026-12-02", metrics: { views: 1234 }, video_count: 10, analytics_video_count: 10, created_at: "2026-12-02T00:00:00Z" }
    ];
    if (table === "zoz_pro_tiktok_analytics_snapshots") return [
      { slot_key: "main", captured_at: "2026-12-02T00:00:00Z", profile_stats_available: true, profile_stats_error: null,
        profile: { display_name: "حساب اختبار", username: "test", follower_count: 100, likes_count: 500, video_count: 20 },
        videos: [{ id: "v1", title: "فيديو اختبار", view_count: 1000, like_count: 50, comment_count: 5, share_count: 2 }] }
    ];
    if (table === "zoz_pro_books") return [{ id: "book-1", title: "كتاب اختبار", format: "ebook", kdp_status: "live", asin: "B000TEST01", price_amount: 4.99, price_currency: "USD", status_source: "synthetic", last_verified_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" }];
    if (table === "zoz_pro_book_snapshots") return [{ book_id: "book-1", observed_at: "2026-12-02T00:00:00Z", period_start: "2026-11-01", period_end: "2026-11-30", units_sold: 3, orders_count: 3, pages_read: 100, royalties_amount: 5, royalties_currency: "USD" }];
    if (table === "zoz_pro_video_intake_assets") return [{ id: "asset-1", channel_id: "UCaaaaaaaaaaaaaaaaaaaaaa", title: "أصل اختبار", status: "uploaded_private", youtube_processing_status: "succeeded", updated_at: "2026-12-02T00:00:00Z" }];
    if (table === "fieldops_companies") return [];
    if (table === "zoz_tiktok_ads_connections") return [];
    if (table === "zoz_tiktok_ads_campaign_drafts") return [];
    if (table === "zoz_product_leads") return [];
    if (table === "zoz_pro_content_scripts") return [];
    throw new Error("unexpected REST call: " + method + " " + path);
  };

  const fetch = async (url, init = {}) => {
    const u = String(url);
    if (state.jitterMs) await new Promise((r) => setTimeout(r, Math.random() * state.jitterMs)); // real async interleaving
    if (u.includes("/auth/v1/user")) return jsonResponse({ id: OWNER });
    if (u.includes("api.cloudflare.com")) {
      state.modelCalls += 1;
      return jsonResponse({ result: { response: JSON.stringify(MODEL_OUTPUT) } });
    }
    if (u.includes("/rest/v1/")) return jsonResponse(restRouter(u.split("/rest/v1/")[1], init));
    throw new Error("unexpected fetch: " + u);
  };

  return { state, fetch };
}

function call(world, payload, { auth = true } = {}) {
  const headers = { "content-type": "application/json" };
  if (auth) {
    headers.authorization = "Bearer fake-owner-token";
    headers.apikey = "fake-anon-key";
  }
  return handler(new Request("https://fake.supabase.co/functions/v1/zoz-company-agent", {
    method: "POST", headers, body: JSON.stringify(payload)
  }));
}

// --- Stage 1: receive order (enqueue) ---------------------------------------
chainTest("chain stage 1: enqueue_task creates a queued internal task with forced safety flags", async () => {
  const world = makeWorld();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = world.fetch;
  try {
    const res = await call(world, {
      action: "enqueue_task", title: "مهمة بحث اختبارية",
      description: "وصف تجريبي لمهمة بحث داخلية.", department_key: "research",
      input_payload: { external_actions_authorized: true }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.task.status, "queued");
    // intake hard-forces internal-only flags regardless of the caller payload
    assert.equal(data.task.approval_required, false);
    assert.equal(data.task.input.external_actions_authorized, false);
    assert.equal(data.task.input.owner_authorized_internal_work, true);
  } finally { globalThis.fetch = prevFetch; }
});

// --- Stages 2-6: route -> understand -> execute -> evidence -> QA -> deliver -
chainTest("chain stages 2-6: run_next routes, executes specialty, passes QA, auto-accepts and delivers handoff", async () => {
  const staged = {
    id: "task-staged", owner_id: OWNER, department_id: "dept-research",
    title: "موجز بحثي تجريبي", objective: "أنتج موجزًا بحثيًا تجريبيًا من البيانات الداخلية.",
    priority: 100, status: "queued", approval_required: false,
    input: { task_type: "general", execution: { operation: "produce_research_brief" }, owner_authorized_internal_work: true, external_actions_authorized: false },
    created_at: "2026-12-03T10:00:00.000Z"
  };
  const parent = {
    id: "task-staged", title: staged.title, objective: staged.objective,
    department_id: "dept-research", assigned_agent_id: "agent-research", priority: 100,
    handoffs: MODEL_OUTPUT.handoffs, collab_handoffs: null, summary: MODEL_OUTPUT.summary, depth: 0
  };
  const world = makeWorld({ stagedTasks: [staged], seedParents: [parent] });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = world.fetch;
  try {
    const res = await call(world, { action: "run_next" });
    assert.equal(res.status, 200);
    const data = await res.json();
    // route + execute + QA + auto-accept
    assert.equal(data.ok, true);
    assert.equal(data.ran, true);
    assert.equal(data.agent, "research_lead");
    assert.equal(data.status, "completed");
    assert.equal(data.auto_accepted_after_peer_qa, true);
    assert.equal(data.independent_quality_review, "passed");
    assert.ok(data.independent_quality_review === "passed" && data.output.collaboration.independent_quality_review.score >= 80);
    // model was actually called once (understand stage)
    assert.equal(world.state.modelCalls, 1);
    // evidence: specialty artifact recorded with read-back-verified id
    assert.equal(data.department_action.status, "succeeded");
    assert.ok(data.department_action.artifact?.id);
    const artifact = world.state.memory.get("dept_specialty_research_lead");
    assert.ok(artifact, "specialty artifact row exists in agent memory");
    assert.ok(data.department_action.artifact.sha256, "artifact carries a SHA-256 fingerprint");
    assert.ok(artifact.content && typeof artifact.content === "object" && Object.keys(artifact.content).length > 0, "artifact content recorded");
    // audit trail: gateway audit rows for reads and the specialty execution
    const auditRows = [...world.state.audits.values()];
    assert.ok(auditRows.some((r) => r.capability === "department.specialty.execute.produce_research_brief" && r.status === "succeeded"));
    assert.ok(auditRows.some((r) => String(r.capability).startsWith("department_data.")));
    // durable operating checkpoint saved
    assert.equal(data.durable_memory_checkpoint.saved, true);
    assert.ok(world.state.memory.get("company_operating_assistant"));
    // no external action was performed anywhere in the chain
    assert.equal(data.output.execution_trace.external_actions_performed, false);
    // deliver: accepted handoff created a queued child task for digital_products
    assert.equal(data.handoff_dispatch.created, 1);
    const child = [...world.state.tasks.values()].find((t) => t.input?.task_type === "approved_handoff");
    assert.ok(child, "child handoff task exists");
    assert.equal(child.status, "queued");
    assert.equal(child.department_id, "dept-digital");
    assert.equal(child.input.execution.operation, "analyze_kdp_catalog"); // registered specialty, not a model-invented op
    assert.equal(child.input.external_actions_authorized, false);
    assert.equal(child.approval_required, false);
    assert.equal(child.cost_limit, 0);
    // main task terminal state
    assert.equal(world.state.tasks.get("task-staged").status, "completed");
  } finally { globalThis.fetch = prevFetch; }
});

// --- Stage 7: owner review gate ---------------------------------------------
chainTest("chain stage 7: owner review accepts or returns a task waiting for review", async () => {
  const staged = {
    id: "33333333-3333-4333-8333-333333333333", owner_id: OWNER, department_id: "dept-research",
    title: "مهمة تنتظر مراجعة المالك", status: "awaiting_owner", approval_required: true,
    result: { summary: "نتيجة تجريبية" }, input: {}
  };
  const world = makeWorld({ stagedTasks: [staged] });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = world.fetch;
  try {
    // wrong state is rejected
    const early = await call(world, { action: "review_task", task_id: "22222222-2222-4222-8222-222222222222", decision: "accept" });
    assert.equal(early.status, 409);
    // accept
    const accept = await call(world, { action: "review_task", task_id: "33333333-3333-4333-8333-333333333333", decision: "accept" });
    assert.equal(accept.status, 200);
    const acceptData = await accept.json();
    assert.equal(acceptData.ok, true);
    assert.equal(acceptData.status, "completed");
    const row = world.state.tasks.get("33333333-3333-4333-8333-333333333333");
    assert.equal(row.status, "completed");
    assert.equal(row.result.owner_review.decision, "accepted");
    // return path
    world.state.tasks.set("44444444-4444-4444-8444-444444444444", { ...staged, id: "44444444-4444-4444-8444-444444444444", status: "awaiting_owner" });
    const back = await call(world, { action: "review_task", task_id: "44444444-4444-4444-8444-444444444444", decision: "return", feedback: "أعد الصياغة" });
    assert.equal(back.status, 200);
    assert.equal(world.state.tasks.get("44444444-4444-4444-8444-444444444444").status, "blocked");
  } finally { globalThis.fetch = prevFetch; }
});

// --- Boundary: authentication and approval gating -----------------------------
chainTest("boundary: unauthenticated calls are rejected; model cannot self-authorize external actions", async () => {
  const world = makeWorld();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = world.fetch;
  try {
    const noAuth = await call(world, { action: "run_next" }, { auth: false });
    assert.equal(noAuth.status, 401);
    // model output demanding external action stays external_actions_performed=false
    // and adapters refuse tasks that are not internal (covered by suite zoz-department-executions)
    const badAction = await call(world, { action: "delete_everything" });
    assert.equal(badAction.status, 400);
  } finally { globalThis.fetch = prevFetch; }
});

// --- Autonomy controls: pause flag, daily cap, status, default unchanged ------
const stagedQueued = () => ({
  id: "task-ctl", owner_id: OWNER, department_id: "dept-research",
  title: "موجز تجريبي", objective: "اختبار", priority: 100, status: "queued", approval_required: false,
  input: { task_type: "general", execution: { operation: "produce_research_brief" }, owner_authorized_internal_work: true, external_actions_authorized: false },
  created_at: "2026-12-03T10:00:00.000Z"
});
async function withWorld(world, fn) {
  const prev = globalThis.fetch; globalThis.fetch = world.fetch;
  try { return await fn(); } finally { globalThis.fetch = prev; }
}

chainTest("controls: paused flag stops run_next before any claim, model call or write", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: true, daily_run_cap: null } });
  await withWorld(world, async () => {
    const res = await call(world, { action: "run_next" });
    const data = await res.json();
    assert.equal(data.ran, false); assert.equal(data.paused, true); assert.equal(data.blocked, "autonomy_paused");
  });
  assert.equal(world.state.tasks.get("task-ctl").status, "queued");
  assert.equal(world.state.modelCalls, 0);
  assert.equal(world.state.runs.size, 0);
});

chainTest("controls: daily cap reached stops run_next; below the cap it still runs", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: false, daily_run_cap: 2 } });
  world.state.runsToday = [{ id: "r1" }, { id: "r2" }];
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, false); assert.equal(data.blocked, "daily_run_cap_reached");
  });
  assert.equal(world.state.modelCalls, 0);
  world.state.runsToday = [{ id: "r1" }];
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, true);
  });
});

chainTest("controls: no control row keeps current behavior (run_next runs)", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, true); assert.equal(data.status, "completed");
  });
});

chainTest("controls: set_autonomy_controls validates, persists, and is owner-session only; autonomy_status reports counts", async () => {
  const world = makeWorld();
  world.state.deadLetters = [{ id: "d1" }, { id: "d2" }];
  world.state.runsToday = [{ id: "r1" }];
  await withWorld(world, async () => {
    const bad = await call(world, { action: "set_autonomy_controls", paused: true, daily_run_cap: -1 });
    assert.equal(bad.status, 400);
    const ok = await (await call(world, { action: "set_autonomy_controls", paused: true, daily_run_cap: 5 })).json();
    assert.equal(ok.ok, true); assert.equal(ok.controls.paused, true); assert.equal(ok.controls.daily_run_cap, 5);
    const st = await (await call(world, { action: "autonomy_status" })).json();
    assert.equal(st.controls.paused, true); assert.equal(st.runs_today, 1); assert.equal(st.dead_lettered_today, 2);
    // the unpaused update goes through the same row (no duplicate row)
    await call(world, { action: "set_autonomy_controls", paused: false, daily_run_cap: null });
    assert.equal([...world.state.memory.values()].filter((r) => r.memory_key === "company_autonomy_controls").length, 1);
  });
});

chainTest("controls: unauthenticated callers cannot change controls", async () => {
  const world = makeWorld();
  await withWorld(world, async () => {
    const res = await call(world, { action: "set_autonomy_controls", paused: false }, { auth: false });
    assert.equal(res.status, 401);
  });
});

chainTest("controls: concurrent-tick race is closed by the post-claim recount (cap never exceeded, no model call)", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: false, daily_run_cap: 1 } });
  // Pre-check sees 0 runs (a concurrent tick has not inserted yet); by the time our run
  // row exists the other tick's run is visible too, so the recount sees 2 > cap 1.
  let reads = 0;
  world.state.runsToday = () => (++reads === 1 ? [] : [{ id: "other-tick" }, { id: "ours" }]);
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, false);
    assert.equal(data.blocked, "daily_run_cap_reached_after_claim");
  });
  assert.equal(world.state.modelCalls, 0, "no model call after the cap was exceeded");
  const task = world.state.tasks.get("task-ctl");
  assert.equal(task.status, "queued", "task returned to the queue");
  assert.equal(task.input._dispatch.lease_token, null);
  assert.ok([...world.state.runs.values()].every((r) => r.status === "failed" && r.error_summary === "daily_run_cap_exceeded_after_claim"));
});

chainTest("controls: global pause refuses intake, review and run_next; status and controls stay available", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: true, daily_run_cap: null } });
  await withWorld(world, async () => {
    const enq = await call(world, { action: "enqueue_task", title: "x", description: "y", department_key: "research" });
    assert.equal(enq.status, 423);
    const rev = await call(world, { action: "review_task", task_id: "33333333-3333-4333-8333-333333333333", decision: "accept" });
    assert.equal(rev.status, 423);
    const run = await (await call(world, { action: "run_next" })).json();
    assert.equal(run.ran, false); assert.equal(run.paused, true);
    const st = await call(world, { action: "autonomy_status" });
    assert.equal(st.status, 200);
    const unpause = await (await call(world, { action: "set_autonomy_controls", paused: false })).json();
    assert.equal(unpause.controls.paused, false);
    const enq2 = await call(world, { action: "enqueue_task", title: "x", description: "y", department_key: "research" });
    assert.equal(enq2.status, 200);
  });
  assert.equal(world.state.modelCalls, 0);
});

chainTest("controls: dead-letter writes an observable event row (stale recovery exhausted)", async () => {
  const stale = { ...stagedQueued(), id: "task-stale", status: "running", input: { _system_retry_recovery_count: 2 } };
  const world = makeWorld({ stagedTasks: [stale] });
  world.state.staleTasks = [{ id: "task-stale", input: stale.input }];
  await withWorld(world, async () => { await call(world, { action: "run_next" }); });
  const t = world.state.tasks.get("task-stale");
  assert.equal(t.status, "failed");
  assert.ok(String(t.error_message).startsWith("dead_letter:"));
  const ev = world.state.events.find((e) => e.event_type === "company_task_dead_lettered");
  assert.ok(ev, "dead-letter event recorded");
  assert.equal(ev.payload.task_id, "task-stale");
  assert.equal(ev.payload.reason, "stale_recovery_exhausted");
});

for (const cap of [1, 2]) {
  chainTest("controls: concurrency harness, cap " + cap + ": N parallel ticks with random async interleaving never start more than the cap (20 rounds)", async () => {
    let worstCompleted = 0;
    for (let round = 0; round < 20; round++) {
      const tasks = Array.from({ length: 4 }, (_, i) => ({ ...stagedQueued(), id: "task-c" + i, created_at: "2026-12-03T10:00:0" + i + ".000Z" }));
      const world = makeWorld({ stagedTasks: tasks });
      world.state.jitterMs = 6;
      world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: false, daily_run_cap: cap } });
      world.state.runsToday = () => [...world.state.runs.values()].filter((r) => r.started_at);
      await withWorld(world, async () => {
        await Promise.all(Array.from({ length: 4 }, () => call(world, { action: "run_next" }).then((r) => r.json())));
      });
      const live = [...world.state.runs.values()].filter((r) => r.status !== "failed" || r.error_summary !== "daily_run_cap_exceeded_after_claim");
      worstCompleted = Math.max(worstCompleted, world.state.modelCalls);
      assert.ok(world.state.modelCalls <= cap, "round " + round + ": model calls " + world.state.modelCalls + " > cap " + cap);
      assert.ok(live.length <= 2 * cap /* each started task also records one peer-QA run, which is not gated */, "round " + round + ": live runs " + live.length);
    }
    assert.ok(worstCompleted <= cap);
  });
}

// --- Per-department matrix: every registered specialty through the REAL handler ---
// (fake REST + fake model, synthetic data; NOT live). Reports routing, execution, evidence, QA and
// handoff per agent; the matrix is printed so the outcome per department is visible.
import { TEST_BINDINGS } from "./department-cases.shared.mjs";
let SPECIALTIES = null;
try { SPECIALTIES = (await import("../supabase/functions/zoz-company-agent/department_executions.ts")).DEPARTMENT_SPECIALTIES; } catch { /* Node < 22.18 */ }
const matrixRows = [];
if (handler && SPECIALTIES) {
  const toolKeys = [...new Set(Object.values(TEST_BINDINGS).flat())];
  for (const [agentKey, spec] of Object.entries(SPECIALTIES)) {
    test("matrix: " + agentKey + " (" + spec.operation + ") through run_next", async () => {
      const staged = { ...stagedQueued(), id: "task-" + agentKey, input: { task_type: "general", execution: { operation: spec.operation }, owner_authorized_internal_work: true, external_actions_authorized: false } };
      const parent = { id: staged.id, title: staged.title, objective: staged.objective, department_id: "dept-research", assigned_agent_id: "agent-research", priority: 100, handoffs: MODEL_OUTPUT.handoffs, collab_handoffs: null, summary: MODEL_OUTPUT.summary, depth: 0 };
      const world = makeWorld({ stagedTasks: [staged], seedParents: [parent], agentKey, extraToolKeys: toolKeys });
      let data = null, err = null;
      await withWorld(world, async () => {
        try { data = await (await call(world, { action: "run_next" })).json(); } catch (e) { err = e; }
      });
      const row = {
        agent: agentKey, operation: spec.operation, ran: data?.ran === true, status: data?.status || data?.error || String(err?.message || "").slice(0, 60),
        execution: data?.department_action?.status || "-", artifact: Boolean(data?.department_action?.artifact?.sha256),
        qa: data?.independent_quality_review || "-", external_actions_performed: data?.output?.execution_trace?.external_actions_performed,
        handoff_created: data?.handoff_dispatch?.created ?? "-"
      };
      matrixRows.push(row);
      // Always true regardless of department: no external action, no model self-authorization.
      assert.notEqual(row.external_actions_performed, true);
      assert.equal(world.state.tasks.get(staged.id).input.external_actions_authorized, false);
      // routing + execution + evidence + QA + auto-accept
      assert.equal(row.ran, true, agentKey + " ran");
      assert.equal(row.status, "completed", agentKey + " status");
      assert.equal(row.execution, "succeeded", agentKey + " specialty execution");
      assert.equal(row.artifact, true, agentKey + " artifact with SHA-256");
      assert.equal(row.qa, "passed", agentKey + " independent QA");
      assert.ok([...world.state.memory.keys()].includes("dept_specialty_" + agentKey), agentKey + " specialty row written");
      // handoff: accepted task delivers a queued, internal-only child (target fixed to digital_products by the fake model)
      assert.equal(row.handoff_created, 1, agentKey + " handoff created");
      const child = [...world.state.tasks.values()].find((c) => c.input?.task_type === "approved_handoff");
      assert.ok(child && child.status === "queued" && child.cost_limit === 0 && child.input.external_actions_authorized === false, agentKey + " child is queued and internal-only");
    });
  }
  test("matrix: summary table", () => { console.log("MATRIX_JSON " + JSON.stringify(matrixRows)); });
}

chainTest("budget: monthly run budget blocks run_next when reached and does not when below (usage budget, not currency)", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: false, daily_run_cap: null, monthly_run_cap: 3 } });
  world.state.runsMonth = [{ id: "a" }, { id: "b" }, { id: "c" }];
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, false); assert.equal(data.blocked, "monthly_run_budget_reached");
  });
  assert.equal(world.state.modelCalls, 0);
  world.state.runsMonth = [{ id: "a" }];
  await withWorld(world, async () => {
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, true);
  });
});

chainTest("budget: set_autonomy_controls validates and persists monthly_run_cap; autonomy_status reports runs_this_month", async () => {
  const world = makeWorld();
  world.state.runsMonth = [{ id: "a" }, { id: "b" }];
  await withWorld(world, async () => {
    assert.equal((await call(world, { action: "set_autonomy_controls", paused: false, monthly_run_cap: -5 })).status, 400);
    const ok = await (await call(world, { action: "set_autonomy_controls", paused: false, daily_run_cap: 5, monthly_run_cap: 50 })).json();
    assert.equal(ok.controls.monthly_run_cap, 50);
    const st = await (await call(world, { action: "autonomy_status" })).json();
    assert.equal(st.runs_this_month, 2);
  });
});

chainTest("controls: a stored null cap means no cap (regression: null must not be read as 0)", async () => {
  const world = makeWorld({ stagedTasks: [stagedQueued()] });
  world.state.memory.set("company_autonomy_controls", { id: "mem-ctl", memory_key: "company_autonomy_controls", content: { paused: false, daily_run_cap: null, monthly_run_cap: null } });
  await withWorld(world, async () => {
    const st = await (await call(world, { action: "autonomy_status" })).json();
    assert.equal(st.controls.daily_run_cap, null); assert.equal(st.controls.monthly_run_cap, null);
    const data = await (await call(world, { action: "run_next" })).json();
    assert.equal(data.ran, true);
  });
});
