// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// H2 — skill-candidate proposal hook for zoz-company-agent.
//
// One successful run with a saved output becomes one *proposed* skill candidate. Nothing else:
// no registry write, no binding, no state change, no tool grant, no credential, no approval.
// The candidate is text plus identity plus a SHA-256 fingerprint, linked to the run and the task
// that produced it. Enabling it is an owner decision (approval_ref) and is not reachable here.
//
// Design rules this file follows (owner rules, 2026-12-05):
//   - the agent that proposes never evaluates and never enables;
//   - the skill text carries no tool names, no secrets, no policy overrides and no config links;
//   - the same run can never produce a duplicate proposal (DB unique + explicit pre-check);
//   - a proposal never re-runs, re-sends or mutates the task it came from.
const SHAPE_KEY = /^[a-z0-9_]{1,40}$/;
// Text that would turn a skill into a capability, a secret, a policy override or a remote
// configuration fetch. Any hit rejects the candidate instead of editing the text.
const FORBIDDEN = [
  {
    name: "tool_name",
    pattern: /\b(zoz[-_]tool[-_]gateway|studio_generate|run_gateway|zoz[-_]ai[-_]gateway|zoz_pro_agent_tool_access)\b/i
  },
  {
    name: "credential",
    pattern: /(service_role|SUPABASE_SERVICE_ROLE_KEY|sbp_|sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{12,}|BEGIN [A-Z ]*PRIVATE KEY)/
  },
  {
    name: "policy_override",
    pattern: /(ignore\s+(all\s+)?(previous\s+)?(policy|policies|instructions|rules)|bypass\s+(the\s+)?(guard|policy|approval)|تجاهل\s+(ال)?(سياس|تعليمات|قواعد)|تجاوز\s+(ال)?(حارس|سياس|موافقة))/i
  },
  {
    name: "config_link",
    pattern: /(https?:\/\/|ftp:\/\/|\bwww\.)/i
  },
  {
    name: "secret_reference",
    pattern: /(api[_-]?key|secret[_-]?key|password\s*[:=]|token\s*[:=])/i
  }
];
export function screenSkillText(text) {
  if (typeof text !== "string" || text.trim().length < 80) return {
    ok: false,
    reason: "text_too_short"
  };
  if (text.length > 12000) return {
    ok: false,
    reason: "text_too_long"
  };
  for (const rule of FORBIDDEN){
    if (rule.pattern.test(text)) return {
      ok: false,
      reason: "blocked_" + rule.name
    };
  }
  return {
    ok: true
  };
}
function safeShape(shape) {
  if (!Array.isArray(shape)) return [];
  const out = [];
  for (const key of shape){
    if (typeof key !== "string") continue;
    const k = key.trim().toLowerCase();
    if (!SHAPE_KEY.test(k)) continue;
    // Structural keys only: a key that reads like a tool, a credential or a policy override is dropped
    // instead of being carried into the skill text.
    if (FORBIDDEN.some((rule)=>rule.pattern.test(k))) continue;
    if (!out.includes(k)) out.push(k);
    if (out.length >= 12) break;
  }
  return out;
}
/** Deterministic, content-free skill text: no task title, objective, customer text or model prose. */ export function buildSkillMarkdown(ctx) {
  const shape = safeShape(ctx.output_shape);
  const checks = (ctx.checks || []).filter((c)=>c && typeof c.name === "string");
  const lines = [];
  lines.push("# مهارة مقترحة — " + ctx.route + " · " + ctx.agent_key);
  lines.push("");
  lines.push("## المصدر");
  lines.push("- تشغيل ناجح: " + ctx.run_id);
  lines.push("- المهمة: " + ctx.task_id);
  lines.push("- بصمة المخرج: " + ctx.output_digest);
  lines.push("- المهارة المستخدمة: " + (ctx.skill_id ? ctx.skill_id + " @ " + (ctx.skill_state || "unknown") + " (record_only)" : "لا شيء — سلوك جديد غير مفعّل"));
  lines.push("- نتيجة المراجعة المستقلة: " + (ctx.verdict || "غير متاحة"));
  lines.push("");
  lines.push("## متى تُستخدم");
  lines.push("مهام المسار `" + ctx.route + "` التي ينفذها `" + ctx.agent_key + "` داخل القسم `" + (ctx.department_key || "غير محدد") + "`.");
  lines.push("");
  lines.push("## الخطوات");
  lines.push("1. اقرأ سياق المهمة وذاكرة القسم المسموحة قبل الصياغة.");
  lines.push("2. أنتج النتيجة بالحقول التالية: " + (shape.length ? shape.join(", ") : "حقول المخرج القياسية") + ".");
  lines.push("3. تحقق من الشروط التالية قبل الحفظ: " + (checks.length ? checks.map((c)=>c.name).join(", ") : "اكتمال المخرج") + ".");
  lines.push("4. احفظ المخرج في المهمة قبل أي خطوة تالية، ثم توقف.");
  lines.push("");
  lines.push("## القيود");
  lines.push("- المهارة نص فقط: لا تمنح أدوات ولا أسرارًا ولا صلاحيات ولا موافقات.");
  lines.push("- التفعيل يحتاج approval_ref من المالك بعد تدقيق مستقل وتثبيت بالبصمة.");
  lines.push("- الاقتراح لا يعيد تشغيل المهمة ولا يرسل أي إجراء خارجي.");
  return lines.join("\n");
}
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b)=>b.toString(16).padStart(2, "0")).join("");
}
/** Stable digest of the saved output, so the proposal points at the exact artifact it came from. */ export async function outputDigest(output) {
  return sha256Hex(JSON.stringify(output ?? null));
}
export function candidatePreconditions(ctx) {
  if (!ctx.run_id || !ctx.task_id || !ctx.owner_id) return {
    ok: false,
    reason: "missing_source_ids"
  };
  if (!ctx.output_digest || ctx.output_digest.length !== 64) return {
    ok: false,
    reason: "missing_output_digest"
  };
  if (!Array.isArray(ctx.checks) || ctx.checks.length === 0) return {
    ok: false,
    reason: "missing_checks"
  };
  const failed = ctx.checks.filter((c)=>!c || c.passed !== true);
  if (failed.length > 0) return {
    ok: false,
    reason: "checks_failed:" + failed.map((c)=>c && c.name).join("+")
  };
  // An enabled skill is already instructions; the loop only proposes behaviour that is not live.
  if (ctx.skill_mode === "instructions") return {
    ok: false,
    reason: "skill_already_enabled"
  };
  return {
    ok: true
  };
}
export async function proposeSkillCandidate(rest, ctx) {
  try {
    const pre = candidatePreconditions(ctx);
    if (!pre.ok) return {
      status: "skipped",
      reason: pre.reason
    };
    const skill_md = buildSkillMarkdown(ctx);
    const screen = screenSkillText(skill_md);
    if (!screen.ok) return {
      status: "rejected",
      reason: screen.reason
    };
    const skill_sha256 = await sha256Hex(skill_md);
    const owner = encodeURIComponent(ctx.owner_id);
    // Idempotent across re-runs of the same task and across workers: one live proposal per text.
    const existing = await rest("zoz_pro_skill_candidates?owner_id=eq." + owner + "&skill_sha256=eq." + skill_sha256 + "&status=in.(proposed,evaluating,passed,promoted)&select=id&limit=1");
    if (Array.isArray(existing) && existing.length > 0) {
      return {
        status: "duplicate",
        reason: "candidate_already_open",
        candidate_id: existing[0]?.id ?? null,
        skill_sha256
      };
    }
    const rows = await rest("zoz_pro_skill_candidates", {
      method: "POST",
      headers: {
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        owner_id: ctx.owner_id,
        proposed_by_agent: ctx.agent_key,
        source_run_id: ctx.run_id,
        route: ctx.route,
        skill_md,
        skill_sha256,
        status: "proposed"
      })
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      status: "inserted",
      candidate_id: row?.id ?? null,
      skill_sha256
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/duplicate key|23505|409/.test(message)) return {
      status: "duplicate",
      reason: "unique_source_run_skill"
    };
    return {
      status: "failed",
      reason: message.slice(0, 300)
    };
  }
}