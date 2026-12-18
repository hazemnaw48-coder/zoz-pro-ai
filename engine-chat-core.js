// ZOZ Pro — engine chat core logic.
// Pure functions only: no DOM, no network, no secrets. Imported by engine-chat.html
// and exercised directly by tests/engine-chat.test.js.
//
// The engine contract these helpers encode was read from the deployed
// `zoz-company-agent` source (project oxyzxbkwhafzaztraowc, version 111):
//   enqueue_task -> { ok, task }
//   run_task     -> 200 { ok, ran, task_id, status, department_action, ... }
//                   409 { ok:false, claimed:false, reason }
//                   200 { ok:true, ran:false, skipped:true, reason:"operator_kill_all_engaged" }
// The artifact fingerprint mirrors department_executions.ts (stableStringify + sha256 hex).

export const ENGINE_ACTIONS = Object.freeze(["status", "enqueue_task", "run_task", "review_task", "run_next"]);

// Used only until the live department list loads from the engine tables.
export const DEPARTMENT_FALLBACK = Object.freeze([
  { department_key: "executive", name_ar: "الإدارة التنفيذية" },
  { department_key: "research", name_ar: "البحث والاستخبارات" },
  { department_key: "content", name_ar: "الإنتاج الإعلامي" },
  { department_key: "publishing", name_ar: "دار النشر" },
  { department_key: "digital_products", name_ar: "المنتجات الرقمية" },
  { department_key: "services", name_ar: "الخدمات الرقمية" },
  { department_key: "software", name_ar: "التطبيقات والبرمجيات" },
  { department_key: "operations", name_ar: "العمليات والجودة" },
  { department_key: "finance", name_ar: "المالية والامتثال" },
  { department_key: "sales_marketing", name_ar: "المبيعات والتسويق" },
  { department_key: "paid_media", name_ar: "الإعلانات والنمو المدفوع" },
  { department_key: "app_factory", name_ar: "مصنع التطبيقات" }
]);

// Keyword -> department routing hints. Ordered: first match wins, so the more
// specific departments sit above the generic executive fallback.
const DEPARTMENT_HINTS = Object.freeze([
  { key: "content", terms: ["فيديو", "فيديوهات", "سكربت", "سيناريو", "حلقة", "حلقات", "يوتيوب", "يوتيوب", "مونتاج", "مشاهد", "تعليق صوتي", "thumbnail", "شورت", "ريلز", "قناة", "محتوى"] },
  { key: "publishing", terms: ["كتاب", "كتب", "تأليف", "فصل", "فصول", "kdp", "نشر كتاب", "مخطوطة", "غلاف"] },
  { key: "research", terms: ["بحث", "ابحث", "تحليل سوق", "منافس", "منافسين", "دراسة", "استخبارات", "مصادر"] },
  { key: "software", terms: ["كود", "برمجة", "إصلاح", "اصلاح", "خطأ", "بق", "api", "اختبار", "سكربت برمجي", "دالة"] },
  { key: "app_factory", terms: ["تطبيق", "شاشة", "واجهة", "تصميم واجهة", "apk", "أندرويد", "اندرويد"] },
  { key: "finance", terms: ["ميزانية", "تكلفة", "تكاليف", "أرباح", "ارباح", "مالية", "فاتورة", "إيراد", "ايراد"] },
  { key: "sales_marketing", terms: ["تسويق", "مبيعات", "عرض سعر", "عميل", "عملاء", "حملة تسويق", "بيع"] },
  { key: "paid_media", terms: ["إعلان مدفوع", "اعلان مدفوع", "إعلانات", "اعلانات", "حملة إعلانية", "تيك توك", "tiktok ads"] },
  { key: "services", terms: ["خدمة", "خدمات", "sop", "إجراء", "اجراء", "دعم فني"] },
  { key: "digital_products", terms: ["منتج رقمي", "منتج", "منتجات", "تسعير", "باقة"] },
  { key: "operations", terms: ["جودة", "مراجعة", "فحص", "تدقيق", "مخاطر", "تشغيل"] },
  { key: "executive", terms: ["خطة", "خطط", "استراتيجية", "أولويات", "اولويات", "قرار", "متابعة عامة"] }
]);

export function normalizeArabic(value) {
  return String(value == null ? "" : value)
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "") // harakat
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\u0640/g, "")
    .toLowerCase();
}

// Returns { key, name_ar, terms } for the best department, never null:
// with no keyword hit the request goes to the executive department, which is
// where the engine expects company-wide requests.
export function suggestDepartment(text, departments) {
  const list = Array.isArray(departments) && departments.length ? departments : DEPARTMENT_FALLBACK;
  const nameFor = (key) => (list.find((d) => d && d.department_key === key) || {}).name_ar || key;
  const haystack = normalizeArabic(text);
  if (!haystack.trim()) return { key: "executive", name_ar: nameFor("executive"), terms: [], matched: false };
  for (const hint of DEPARTMENT_HINTS) {
    const hit = hint.terms.filter((term) => haystack.includes(normalizeArabic(term)));
    if (hit.length) return { key: hint.key, name_ar: nameFor(hint.key), terms: hit, matched: true };
  }
  return { key: "executive", name_ar: nameFor("executive"), terms: [], matched: false };
}

// Department -> the allow-listed department operation the engine will execute.
// Read from DEPARTMENT_SPECIALTIES in department_executions.ts (deployed v111).
// A task without input.execution comes back department_action = not_requested and
// therefore produces no artifact, so the page always attaches the operation.
export const DEPARTMENT_OPERATIONS = Object.freeze({
  executive: "produce_executive_brief",
  research: "produce_research_brief",
  digital_products: "analyze_kdp_catalog",
  publishing: "assess_publishing_pipeline",
  services: "assess_services_demand",
  software: "produce_engineering_status",
  app_factory: "assess_app_factory_pipeline",
  app_factory_design: "draft_product_spec_outline",
  app_factory_ui: "draft_ui_implementation_plan",
  app_factory_backend: "draft_backend_implementation_plan",
  app_factory_build: "assess_build_readiness",
  sales_marketing: "produce_sales_brief",
  paid_media: "review_paid_media_portfolio",
  ads_operations: "audit_ads_operations",
  ads_analytics: "analyze_ads_performance",
  ads_compliance: "review_ads_compliance",
  finance: "produce_finance_summary",
  operations: "run_ops_qa_sweep"
});

// Departments whose artifact needs an owner-chosen target the chat page cannot read
// (zoz_pro_managed_channels is closed to the API), so they stay in company-office.
export const DEPARTMENTS_NEEDING_TARGET = Object.freeze(["content"]);

export function executionForDepartment(departmentKey) {
  const operation = DEPARTMENT_OPERATIONS[String(departmentKey || "")];
  return operation ? { operation } : null;
}

// The exact input_payload the page sends with enqueue_task.
export function buildTaskInput({ departmentKey, now, extra }) {
  const execution = executionForDepartment(departmentKey);
  const payload = {
    source: "engine_chat_ui",
    chat_request: true,
    submitted_at: now || new Date().toISOString()
  };
  if (execution) payload.execution = execution;
  if (extra && typeof extra === "object") Object.assign(payload, extra);
  return payload;
}

// Same algorithm as department_executions.ts: sorted keys, JSON.stringify for
// primitives and keys, array order preserved.
export function canonicalStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalStringify(value[k])).join(",") + "}";
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SPECIALTY_CORE_FIELDS = ["task_id", "agent_key", "operation", "output_type", "generated_at", "summary", "output", "datasets"];

// The engine records sha256 over the specialty core. Recompute it here so the
// page can say whether the stored fingerprint still matches its content.
// status: "match" | "mismatch" | "unavailable"
export async function verifySpecialtyHash(specialty) {
  if (!specialty || typeof specialty !== "object" || !specialty.sha256) {
    return { status: "unavailable", recorded: null, computed: null };
  }
  const core = {};
  for (const field of SPECIALTY_CORE_FIELDS) {
    if (field in specialty) core[field] = specialty[field];
  }
  if (!Object.keys(core).length) return { status: "unavailable", recorded: String(specialty.sha256), computed: null };
  const computed = await sha256Hex(canonicalStringify(core));
  const recorded = String(specialty.sha256);
  return { status: computed === recorded ? "match" : "mismatch", recorded, computed };
}

export const TASK_STATUS_LABELS = Object.freeze({
  queued: "في الطابور",
  running: "قيد التنفيذ",
  awaiting_owner: "جاهزة لمراجعتك",
  completed: "منتهية",
  blocked: "متوقفة",
  failed: "فشلت",
  cancelled: "ملغاة"
});

export function statusLabel(status) {
  const key = String(status || "").trim();
  return TASK_STATUS_LABELS[key] || (key ? key : "غير معروفة");
}

export function isTerminalStatus(status) {
  return ["awaiting_owner", "completed", "blocked", "failed", "cancelled"].includes(String(status || ""));
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return n + " بايت";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " كيلوبايت";
  return (n / (1024 * 1024)).toFixed(2) + " ميجابايت";
}

export function safeFilename(value, fallback = "artifact.json") {
  const base = String(value == null ? "" : value)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 90);
  return base || fallback;
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  if (total < 60) return total + " ثانية";
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + " دقيقة" + (seconds ? " و" + seconds + " ثانية" : "");
}

// The artifact the engine reports for this task, or null.
export function pickArtifact(task) {
  const action = task && task.result && task.result.execution_trace && task.result.execution_trace.department_action;
  const artifact = action && typeof action === "object" ? action.artifact : null;
  if (!artifact || typeof artifact !== "object" || !artifact.id) return null;
  const label = artifact.title || artifact.channel_name || (action && action.output_type) || artifact.memory_key || artifact.type || "أصل";
  return {
    type: String(artifact.type || ""),
    id: String(artifact.id),
    name: String(label),
    sha256: artifact.sha256 ? String(artifact.sha256) : null,
    records: Number.isFinite(Number(artifact.records)) ? Number(artifact.records) : null,
    verifiedAt: artifact.verified_at ? String(artifact.verified_at) : null,
    channelId: artifact.channel_id ? String(artifact.channel_id) : null,
    status: artifact.status ? String(artifact.status) : null
  };
}

// Where to read the artifact body from, given its type.
export function artifactSource(artifact) {
  if (!artifact) return null;
  if (artifact.type === "zoz_pro_agent_memory") {
    return { table: "zoz_pro_agent_memory", id: artifact.id, select: "id,memory_key,title,content,updated_at" };
  }
  if (artifact.type === "zoz_pro_content_scripts") {
    return { table: "zoz_pro_content_scripts", id: artifact.id, select: "id,channel_id,title,topic,status,hook,narration,shot_plan,production_package,generation_method,created_at" };
  }
  return null;
}

export function buildDownload(row, artifact, task) {
  const payload = {
    exported_at: new Date().toISOString(),
    task_id: task && task.id ? String(task.id) : null,
    task_title: task && task.title ? String(task.title) : null,
    artifact_type: artifact ? artifact.type : null,
    artifact_id: artifact ? artifact.id : null,
    engine_sha256: artifact && artifact.sha256 ? artifact.sha256 : null,
    record: row || null
  };
  const stem = safeFilename((artifact && artifact.name) || (task && task.title) || "artifact", "artifact");
  const ext = artifact && artifact.type === "zoz_pro_content_scripts" ? "content-script.json" : "artifact.json";
  return { filename: stem + "-" + ext, text: JSON.stringify(payload, null, 2) };
}

const ERROR_COPY = {
  session_missing: {
    title: "مفيش جلسة ZOZ Pro على المتصفح ده",
    detail: "الواجهة بتستخدم جلسة المالك المحفوظة في مركز ZOZ Pro. افتح مركز القنوات وسجّل الدخول مرة واحدة، وبعدها ارجع هنا.",
    action: "افتح مركز القنوات"
  },
  session_expired: {
    title: "الجلسة انتهت",
    detail: "الخادم رفض الجلسة الحالية. سجّل الدخول من جديد من مركز ZOZ Pro ثم أعد المحاولة.",
    action: "تسجيل الدخول من جديد"
  },
  owner_unregistered: {
    title: "الحساب مش مسجّل كمالك للشركة",
    detail: "المحرك رفض الطلب لأن الحساب الحالي غير موجود في سجل اتصالات الشركة. الطلب لم يُنشأ.",
    action: "راجع حساب المالك"
  },
  operator_lock: {
    title: "قفل التشغيل مفعّل",
    detail: "المحرك مش هيclaim أو ينفّذ أي مهمة وقفل التشغيل الشامل مفعّل. المهمة اتعملت في الطابور لكن مش هتتنفذ غير بعد رفع القفل بموافقة المالك.",
    action: "بلّغ المالك"
  },
  invalid_input: {
    title: "الطلب ناقص",
    detail: "المحرك محتاج عنوان ووصف وقسم صحيح. راجع النص واختار القسم من القائمة.",
    action: "عدّل الطلب"
  },
  invalid_task_id: {
    title: "معرّف المهمة غير صالح",
    detail: "الواجهة بعتت معرّف مهمة مش بصيغة UUID. أعد الإرسال من جديد.",
    action: "أعد الإرسال"
  },
  not_found: {
    title: "المهمة مش موجودة",
    detail: "المحرك مش لاقي المهمة دي تحت حسابك. يتيمه تتعمل مرة تانية.",
    action: "أعد الإرسال"
  },
  not_queued: {
    title: "المهمة مش في الطابور",
    detail: "المهمة اتclaimت أو اتنفذت بالفعل، فمفيش داعي لتشغيلها تاني. الواجهة هتتابع حالتها.",
    action: "متابعة الحالة"
  },
  not_before: {
    title: "المهمة في فترة تأجيل",
    detail: "المحرك أجّل المهمة بعد محاولة فاشلة، ومش هتقبل تشغيل قبل وقت التأجيل. جرّب بعد شوية.",
    action: "جرّب بعد شوية"
  },
  no_department: {
    title: "المهمة بدون قسم",
    detail: "المحرك مش هيشغّل مهمة من غير قسم مسؤول. اختار القسم وأعد الإرسال.",
    action: "اختار القسم"
  },
  already_claimed: {
    title: "المهمة اتclaimت بالفعل",
    detail: "دورة تانية في المحرك بدأت تنفيذ المهمة. الواجهة هتتابع نفس المهمة لحد النهاية.",
    action: "متابعة الحالة"
  },
  not_runnable: {
    title: "المهمة مش قابلة للتشغيل الآن",
    detail: "المحرك مش لاقي وكيل نشط مناسب للقسم، أو المهمة محتاجة بيانات تشغيل ناقصة. المهمة محفوظة في الطابور.",
    action: "راجع القسم"
  },
  provider_failure: {
    title: "فشل مزوّد الذكاء الاصطناعي",
    detail: "المحرك حاول ينفّذ ووصل لخطأ من المزوّد. المهمة محفوظة ويمكن إعادة تشغيلها.",
    action: "أعد المحاولة"
  },
  artifact_missing: {
    title: "المخرج غير موثّق",
    detail: "المهمة خلصت كلام بس مفيش أصل (artifact) بمعرّف وبصمة. المحرك مش بيعتبرها منتهية غير بأصل موثّق.",
    action: "راجع المهمة"
  },
  department_blocked: {
    title: "خطوة القسم اتوقفت",
    detail: "تنفيذ أداة القسم ما اكتملش (بيانات غير متاحة أو صلاحية ناقصة). المهمة محفوظة كمتوقفة.",
    action: "راجع السبب"
  },
  quota: {
    title: "حد الحصة أو الميزانية",
    detail: "المحرك رفض التنفيذ لحد حصة أو ميزانية (الحد الافتراضي للإنفاق صفر). المهمة محفوظة ومش هتتنفذ لحد ما المالك يعدّل الحد.",
    action: "راجع حد الإنفاق"
  },
  network: {
    title: "مفيش اتصال",
    detail: "الطلب ما وصلش للخادم. راجع الشبكة وأعد المحاولة؛ لو المهمة اتعملت بالفعل هتظهر في المتابعة.",
    action: "أعد المحاولة"
  },
  server: {
    title: "خطأ في الخادم",
    detail: "المحرك رجّع خطأ غير متوقع. التفاصيل تحت.",
    action: "أعد المحاولة"
  }
};

export function errorCopy(code) {
  return ERROR_COPY[code] || ERROR_COPY.server;
}

// Map a raw engine HTTP response to one normalized outcome.
// Returns { kind, code, http, retryable, detail, raw }.
export function classifyEngineResponse(httpStatus, body) {
  const data = body && typeof body === "object" ? body : {};
  const message = String(data.error || data.reason || "");
  const status = Number(httpStatus) || 0;
  const base = { http: status, raw: data, message };

  if (data.skipped === true && message === "operator_kill_all_engaged") {
    return { ...base, kind: "skipped", code: "operator_lock", retryable: false };
  }
  if (status === 401) {
    return { ...base, kind: "auth", code: /invalid user session/i.test(message) ? "session_expired" : "session_missing", retryable: false };
  }
  if (status === 403) {
    return { ...base, kind: "auth", code: /not registered/i.test(message) ? "owner_unregistered" : "session_expired", retryable: false };
  }
  if (status === 400) {
    if (message === "invalid_task_id") return { ...base, kind: "input", code: "invalid_task_id", retryable: true };
    return { ...base, kind: "input", code: "invalid_input", retryable: true };
  }
  if (status === 409) {
    const reason = message;
    if (["not_found", "not_queued", "not_before", "no_department", "already_claimed", "not_runnable"].includes(reason)) {
      return { ...base, kind: "conflict", code: reason, retryable: reason === "not_before" || reason === "not_runnable", status: data.status || null };
    }
    if (/dispatch_lease_lost/.test(message)) {
      return { ...base, kind: "conflict", code: "already_claimed", retryable: false };
    }
    if (message === "artifact_gate_failed") {
      return { ...base, kind: "conflict", code: "artifact_missing", retryable: false };
    }
    return { ...base, kind: "conflict", code: "not_runnable", retryable: true };
  }
  if (status === 429) {
    return { ...base, kind: "failed", code: "quota", retryable: true };
  }
  if (/quota|budget|cost_limit|rate limit|spend/i.test(message)) {
    return { ...base, kind: "failed", code: "quota", retryable: false };
  }
  if (status === 503) {
    return { ...base, kind: "failed", code: "provider_failure", retryable: data.retryable !== false };
  }
  if (status >= 500) {
    return { ...base, kind: "failed", code: "server", retryable: true };
  }
  if (status >= 200 && status < 300 && data.ok === true) {
    return { ...base, kind: "ok", code: "ok", retryable: false, task: data.task || null, status: data.status || null };
  }
  if (data.ok === false) {
    return { ...base, kind: "failed", code: "server", retryable: true };
  }
  return { ...base, kind: "ok", code: "ok", retryable: false, task: data.task || null, status: data.status || null };
}

// A finished task whose department step failed or produced no artifact is not a
// success, whatever its task status says.
export function outcomeOfTask(task) {
  if (!task || typeof task !== "object") return { kind: "unknown", code: "server" };
  const status = String(task.status || "");
  const action = (task.result && task.result.execution_trace && task.result.execution_trace.department_action) || null;
  const artifact = pickArtifact(task);
  if (status === "failed") return { kind: "failed", code: "provider_failure", detail: task.error_message || "" };
  if (status === "blocked") {
    const actionError = action && action.error ? String(action.error) : "";
    return {
      kind: "blocked",
      code: actionError === "no_verified_department_data" || actionError === "owner_session_required" ? "department_blocked" : "provider_failure",
      detail: actionError || task.error_message || ""
    };
  }
  if (status === "completed" || status === "awaiting_owner") {
    if (action && action.status && action.status !== "succeeded" && action.requested === true) {
      return { kind: "blocked", code: "department_blocked", detail: String(action.error || action.status) };
    }
    if (!artifact) return { kind: "blocked", code: "artifact_missing", detail: "" };
    return { kind: "done", code: "ok" };
  }
  return { kind: "pending", code: "ok" };
}

// What the engine returns for enqueue_task when the kill switch is engaged is a
// plain skip; the task row is not created, so the page must not wait for one.
export function nextPollDelay(attempt) {
  const n = Number(attempt) || 0;
  if (n < 5) return 2500;
  if (n < 20) return 4000;
  return 6000;
}
