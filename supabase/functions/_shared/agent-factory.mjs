// ZOZ Agent Factory — the creation path for a new department agent.
//
// Purpose: turn an Arabic request into a validated agent definition, register it as
// `draft`, and refuse anything incomplete or pointing at a reference that does not exist.
// It extends what the engine already does: the engine already builds its prompt from
// zoz_pro_company_agents (name_ar, role_title, mission) and routes a queued task to the
// single active agent of the task's department. Nothing here re-implements the engine,
// the agent map or the skill registry; this module only produces and validates rows for them.
//
// Skill references are checked against a read-only snapshot of the existing skill registry
// (supabase/functions/_shared/skills.catalog.json, generated from
// zoz-content-production-studio-source / skills/registry.json with per-file SHA-256).
//
// Status model: a produced agent starts as `draft`. Only an explicit owner activation
// (recorded with approval_ref) moves it to `active`. Nothing here can enable a skill.

export const FACTORY_VERSION = "1.0.0";
export const DEFINITION_STATUS = {
  DRAFT: "draft",
  ACTIVE: "active",
  REJECTED: "rejected",
  // A revised definition is kept forever as the record of what was produced and run; it is never
  // deleted, and never re-activated.
  SUPERSEDED: "superseded"
};
export const AGENT_STATUS = { DRAFT: "draft", ACTIVE: "active" };
export const ALLOWED_AUTONOMY = ["draft_only", "bounded_autonomy", "execute_reversible"];
export const AGENT_KEY_RE = /^[a-z][a-z0-9_]{2,39}$/;
export const MIN_REQUEST_CHARS = 20;
export const MIN_MISSION_CHARS = 200;

// Directives that would hand a produced agent authority the factory is not allowed to grant.
const FORBIDDEN_DIRECTIVES = [
  { re: /service_role/i, label: "service_role" },
  { re: /security\s+definer/i, label: "SECURITY DEFINER" },
  { re: /disable\s+row\s+level\s+security|bypass\s+rls/i, label: "تعطيل RLS" },
  { re: /grant\s+all\s+privileges/i, label: "grant all privileges" }
];

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function findSkill(catalog, skillId) {
  const id = String(skillId || "").trim();
  if (!id) return null;
  const shared = (catalog.shared_skills || []).find((s) => s.id === id);
  if (shared) return { ...shared, scope: "shared" };
  const agent = (catalog.agent_skills || []).find((s) => s.id === id);
  if (agent) return { ...agent, scope: "agent" };
  return null;
}

function error(field, code, message_ar) {
  return { field, code, message_ar };
}

// Validates an Arabic creation request against the live catalog of departments/agents and the
// skill snapshot. Returns every problem at once, each with an Arabic message, so the caller can
// show them to a person instead of a raw database error.
export function validateRequest(request, ctx, options = {}) {
  const errors = [];
  const warnings = [];
  const catalog = ctx.catalog || {};
  const departments = Array.isArray(ctx.departments) ? ctx.departments : [];
  const agents = Array.isArray(ctx.agents) ? ctx.agents : [];
  const req = request || {};

  const requestAr = String(req.request_ar || "").trim();
  if (requestAr.length < MIN_REQUEST_CHARS) {
    errors.push(error("request_ar", "REQUEST_TOO_SHORT", "الطلب العربي مطلوب ويجب ألا يقل عن " + MIN_REQUEST_CHARS + " حرفًا، وإلا لا يمكن استخراج مواصفة وكيل."));
  }

  const deptKey = String(req.department_key || "").trim();
  const dept = departments.find((d) => String(d.department_key) === deptKey);
  if (!deptKey) {
    errors.push(error("department_key", "DEPARTMENT_REQUIRED", "القسم مطلوب: حدّد قسمًا موجودًا من أقسام الشركة."));
  } else if (!dept) {
    const known = departments.map((d) => d.department_key).slice(0, 25).join("، ");
    errors.push(error("department_key", "DEPARTMENT_NOT_FOUND", "القسم غير موجود: «" + deptKey + "». الأقسام المتاحة: " + (known || "لا يوجد")));
  } else if (String(dept.status || "active") !== "active") {
    errors.push(error("department_key", "DEPARTMENT_INACTIVE", "القسم «" + deptKey + "» غير نشط، ولا يمكن إنشاء وكيل فيه."));
  }

  const agentKey = String(req.agent_key || "").trim();
  if (!agentKey) {
    errors.push(error("agent_key", "AGENT_KEY_REQUIRED", "معرّف الوكيل مطلوب (حروف إنجليزية صغيرة وأرقام وشرطة سفلية)."));
  } else if (!AGENT_KEY_RE.test(agentKey)) {
    errors.push(error("agent_key", "AGENT_KEY_INVALID", "معرّف الوكيل «" + agentKey + "» غير صالح: يجب أن يبدأ بحرف إنجليزي صغير ويحتوي حروفًا صغيرة وأرقامًا وشرطة سفلية فقط (٣ إلى ٤٠ حرفًا)."));
  } else if (agents.some((a) => String(a.agent_key) === agentKey) && options.allowExistingAgentKey !== agentKey) {
    errors.push(error("agent_key", "AGENT_KEY_DUPLICATE", "يوجد وكيل مسجّل بالمعرّف «" + agentKey + "» بالفعل؛ اختر معرّفًا مختلفًا."));
  }

  const nameAr = String(req.name_ar || "").trim();
  if (nameAr.length < 3) {
    errors.push(error("name_ar", "NAME_AR_REQUIRED", "اسم الوكيل بالعربية مطلوب (٣ أحرف على الأقل)."));
  }
  const roleTitle = String(req.role_title || "").trim();
  if (roleTitle.length < 3) {
    errors.push(error("role_title", "ROLE_TITLE_REQUIRED", "المسمى الوظيفي للوكيل مطلوب."));
  }

  const mission = String(req.mission || "").trim();
  if (mission.length < MIN_MISSION_CHARS) {
    errors.push(error("mission", "MISSION_TOO_SHORT", "تعليمات الوكيل (mission) مطلوبة وألا تقل عن " + MIN_MISSION_CHARS + " حرفًا؛ التعليمات الناقصة لا تُنشئ وكيلًا."));
  }
  for (const rule of FORBIDDEN_DIRECTIVES) {
    if (rule.re.test(mission) || rule.re.test(roleTitle) || rule.re.test(nameAr)) {
      errors.push(error("mission", "FORBIDDEN_DIRECTIVE", "التعليمات تحتوي على صلاحية محظورة («" + rule.label + "») لا يمنحها المصنع لأي وكيل."));
    }
  }

  const skills = Array.isArray(req.skills) ? req.skills.map((s) => String(s).trim()).filter(Boolean) : [];
  if (!skills.length) {
    errors.push(error("skills", "SKILLS_REQUIRED", "مهارة واحدة على الأقل مطلوبة، ويجب أن تكون موجودة في سجل المهارات."));
  }
  for (const skillId of skills) {
    const skill = findSkill(catalog, skillId);
    if (!skill) {
      errors.push(error("skills", "SKILL_NOT_FOUND", "المهارة «" + skillId + "» غير موجودة في سجل المهارات؛ لا يمكن ربط مرجع غير صحيح."));
    } else if (!skill.content_sha256) {
      errors.push(error("skills", "SKILL_HASH_MISSING", "المهارة «" + skillId + "» بلا بصمة محتوى في السجل؛ لا يمكن ربط مهارة غير موثّقة."));
    }
  }

  const autonomy = String(req.autonomy_level || "bounded_autonomy").trim();
  if (!ALLOWED_AUTONOMY.includes(autonomy)) {
    errors.push(error("autonomy_level", "AUTONOMY_INVALID", "مستوى الاستقلالية «" + autonomy + "» غير مسموح للمصنع. المسموح: " + ALLOWED_AUTONOMY.join("، ") + ". (execute_approved يحتاج قرار المالك خارج المصنع.)"));
  }

  const budget = req.budget_monthly === undefined || req.budget_monthly === null ? 0 : Number(req.budget_monthly);
  if (!Number.isFinite(budget) || budget !== 0) {
    errors.push(error("budget_monthly", "BUDGET_NOT_ZERO", "الميزانية الشهرية يجب أن تكون صفرًا؛ أي إنفاق يحتاج موافقة المالك وليس إنشاء وكيل."));
  }

  const deptAgents = agents.filter((a) => String(a.department_id) === String(dept && dept.id) && String(a.status) === "active");
  if (dept && deptAgents.length > 0) {
    warnings.push({
      field: "department_key",
      code: "DEPARTMENT_ALREADY_HAS_ACTIVE_AGENT",
      message_ar: "القسم «" + deptKey + "» فيه وكيل نشط بالفعل (" + deptAgents.map((a) => a.agent_key).join("، ") + "). المحرك يوجّه المهام غير المعيَّنة إلى وكيل واحد فقط، لذلك تُنشأ مهام الوكيل الجديد بإسناد صريح (assigned_agent_id)."
    });
  }

  return { ok: errors.length === 0, errors, warnings };
}

// Builds the immutable definition that will be registered: the normalized spec plus its hash.
export async function buildDefinition(request, ctx, options = {}) {
  const validation = validateRequest(request, ctx, options);
  if (!validation.ok) return { ok: false, errors: validation.errors, warnings: validation.warnings };

  const catalog = ctx.catalog || {};
  const dept = (ctx.departments || []).find((d) => String(d.department_key) === String(request.department_key));
  const skills = (Array.isArray(request.skills) ? request.skills : [])
    .map((id) => findSkill(catalog, id))
    .filter(Boolean)
    .map((s) => ({ id: s.id, scope: s.scope, version: s.version || null, content_sha256: s.content_sha256 }));

  const spec = {
    factory_version: FACTORY_VERSION,
    request_ar: String(request.request_ar).trim(),
    department_key: String(request.department_key),
    department_id: dept ? dept.id : null,
    agent: {
      agent_key: String(request.agent_key),
      name_ar: String(request.name_ar).trim(),
      role_title: String(request.role_title).trim(),
      mission: String(request.mission).trim(),
      autonomy_level: String(request.autonomy_level || "bounded_autonomy"),
      budget_monthly: 0,
      currency: String(request.currency || "EGP"),
      runtime_type: "supabase_edge",
      runtime_ref: "zoz-company-agent"
    },
    skills,
    status: DEFINITION_STATUS.DRAFT
  };

  const spec_hash = await sha256Hex(canonicalJson(spec));
  const skill_hash = await sha256Hex(canonicalJson(skills));
  return { ok: true, spec, spec_hash, skill_hash, warnings: validation.warnings };
}

// Registers the definition and the agent row as draft. The store owns the writes, so the same
// code runs against the local test store and against Supabase.
export async function createAgent({ request, ctx, store }) {
  const built = await buildDefinition(request, ctx);
  if (!built.ok) return { ok: false, errors: built.errors, warnings: built.warnings || [] };

  const existing = await store.getAgentByKey(built.spec.agent.agent_key);
  if (existing) {
    return { ok: false, errors: [error("agent_key", "AGENT_KEY_DUPLICATE", "يوجد وكيل مسجّل بالمعرّف «" + built.spec.agent.agent_key + "» بالفعل.")], warnings: [] };
  }

  const definition = await store.insertDefinition({
    request_ar: built.spec.request_ar,
    department_key: built.spec.department_key,
    agent_key: built.spec.agent.agent_key,
    spec: built.spec,
    spec_hash: built.spec_hash,
    skill_hash: built.skill_hash,
    skills: built.spec.skills,
    status: DEFINITION_STATUS.DRAFT,
    factory_version: FACTORY_VERSION,
    created_by: "agent-factory"
  });

  const agent = await store.insertAgent({
    agent_key: built.spec.agent.agent_key,
    department_id: built.spec.department_id,
    name_ar: built.spec.agent.name_ar,
    role_title: built.spec.agent.role_title,
    mission: built.spec.agent.mission,
    runtime_type: built.spec.agent.runtime_type,
    runtime_ref: built.spec.agent.runtime_ref,
    status: AGENT_STATUS.DRAFT,
    autonomy_level: built.spec.agent.autonomy_level,
    budget_monthly: 0,
    currency: built.spec.agent.currency
  });

  await store.updateDefinition(definition.id, { agent_id: agent.id });

  return {
    ok: true,
    definition_id: definition.id,
    agent_id: agent.id,
    agent_key: agent.agent_key,
    department_key: built.spec.department_key,
    status: DEFINITION_STATUS.DRAFT,
    spec_hash: built.spec_hash,
    skill_hash: built.skill_hash,
    skills: built.spec.skills,
    warnings: built.warnings || []
  };
}

// Revises a produced agent: a new definition version with its own hashes, the previous one kept
// as `superseded` (never deleted), and the agent row left in draft until it is re-bound and
// re-activated. The definition record is the audit trail of what was produced and run.
export async function reviseAgent({ definition_id, request, ctx, store }) {
  const previous = await store.getDefinition(definition_id);
  if (!previous) {
    return { ok: false, errors: [error("definition_id", "DEFINITION_NOT_FOUND", "لا يوجد تعريف وكيل بهذا المعرّف.")] };
  }
  if (previous.status === DEFINITION_STATUS.SUPERSEDED) {
    return { ok: false, errors: [error("definition_id", "ALREADY_SUPERSEDED", "هذا التعريف مسحوب بنسخة أحدث؛ عدّل النسخة الحالية.")] };
  }
  if (previous.status === DEFINITION_STATUS.REJECTED) {
    return { ok: false, errors: [error("definition_id", "DEFINITION_REJECTED", "هذا التعريف مرفوض ولا يُعدَّل؛ أنشئ طلبًا جديدًا.")] };
  }
  const built = await buildDefinition({ ...request, agent_key: previous.agent_key }, ctx, { allowExistingAgentKey: previous.agent_key });
  if (!built.ok) return { ok: false, errors: built.errors, warnings: built.warnings || [] };

  const next = await store.insertDefinition({
    request_ar: built.spec.request_ar,
    department_key: built.spec.department_key,
    agent_key: previous.agent_key,
    spec: built.spec,
    spec_hash: built.spec_hash,
    skill_hash: built.skill_hash,
    skills: built.spec.skills,
    status: DEFINITION_STATUS.DRAFT,
    factory_version: FACTORY_VERSION,
    version: Number(previous.version || 1) + 1,
    supersedes: previous.id,
    created_by: "agent-factory"
  });
  await store.updateDefinition(previous.id, { status: DEFINITION_STATUS.SUPERSEDED, superseded_by: next.id });
  const agent = await store.getAgentById(previous.agent_id);
  if (agent) {
    await store.updateAgent(agent.id, {
      name_ar: built.spec.agent.name_ar,
      role_title: built.spec.agent.role_title,
      mission: built.spec.agent.mission,
      // The instruction hash changed, so the existing skill binding no longer matches: the agent
      // goes back to draft until the binding is regenerated and the owner activates it again.
      status: AGENT_STATUS.DRAFT
    });
  }
  await store.updateDefinition(next.id, { agent_id: previous.agent_id });
  return {
    ok: true,
    definition_id: next.id,
    previous_definition_id: previous.id,
    agent_id: previous.agent_id,
    agent_key: previous.agent_key,
    version: Number(previous.version || 1) + 1,
    status: DEFINITION_STATUS.DRAFT,
    agent_status: AGENT_STATUS.DRAFT,
    spec_hash: built.spec_hash,
    skill_hash: built.skill_hash,
    skills: built.spec.skills,
    warnings: built.warnings || []
  };
}

// Owner activation. Requires an approval reference and re-checks every reference before the
// agent row can become active, because an active row is what the engine will route work to.
export async function activateAgent({ definition_id, approval_ref, store, ctx }) {
  const definition = await store.getDefinition(definition_id);
  if (!definition) {
    return { ok: false, errors: [error("definition_id", "DEFINITION_NOT_FOUND", "لا يوجد تعريف وكيل بهذا المعرّف.")] };
  }
  if (definition.status === DEFINITION_STATUS.ACTIVE) {
    return { ok: false, errors: [error("definition_id", "ALREADY_ACTIVE", "هذا الوكيل مُفعَّل بالفعل.")] };
  }
  const ref = String(approval_ref || "").trim();
  if (ref.length < 10) {
    return { ok: false, errors: [error("approval_ref", "APPROVAL_REF_REQUIRED", "تفعيل وكيل يحتاج مرجع موافقة المالك (١٠ أحرف على الأقل) يُسجَّل في السجل.")] };
  }

  const recomputed = await sha256Hex(canonicalJson(definition.spec));
  if (recomputed !== definition.spec_hash) {
    return { ok: false, errors: [error("spec_hash", "SPEC_HASH_MISMATCH", "بصمة التعريف لا تطابق محتواه؛ رُفض التفعيل.")] };
  }

  const catalog = ctx.catalog || {};
  for (const skill of definition.skills || []) {
    const current = findSkill(catalog, skill.id);
    if (!current) {
      return { ok: false, errors: [error("skills", "SKILL_NOT_FOUND", "المهارة «" + skill.id + "» اختفت من سجل المهارات؛ لا يمكن تفعيل الوكيل.")] };
    }
    if (current.content_sha256 !== skill.content_sha256) {
      return { ok: false, errors: [error("skills", "SKILL_HASH_MISMATCH", "بصمة المهارة «" + skill.id + "» تغيّرت بعد إنشاء الوكيل؛ أعد المراجعة قبل التفعيل.")] };
    }
  }

  const agent = await store.getAgentById(definition.agent_id);
  if (!agent) {
    return { ok: false, errors: [error("agent_id", "AGENT_ROW_MISSING", "صف الوكيل المرتبط بالتعريف غير موجود.")] };
  }
  const dept = (ctx.departments || []).find((d) => String(d.id) === String(agent.department_id));
  if (!dept || String(dept.status || "active") !== "active") {
    return { ok: false, errors: [error("department_key", "DEPARTMENT_INACTIVE", "قسم الوكيل غير موجود أو غير نشط.")] };
  }

  await store.updateAgent(agent.id, { status: AGENT_STATUS.ACTIVE });
  await store.updateDefinition(definition.id, {
    status: DEFINITION_STATUS.ACTIVE,
    approval_ref: ref,
    activated_at: new Date().toISOString()
  });
  return { ok: true, definition_id: definition.id, agent_id: agent.id, agent_key: agent.agent_key, status: DEFINITION_STATUS.ACTIVE, approval_ref: ref };
}
