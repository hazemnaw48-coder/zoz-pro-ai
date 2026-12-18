// zoz-agent-factory — the creation path for a new department agent.
//
// One job: take an Arabic creation request, validate it against the live departments/agents
// and the skill-registry snapshot, and register a `draft` agent row plus its hashed definition.
// It does not run tasks (the engine does that), does not deploy, and cannot enable a skill.
//
// Auth: verify_jwt is on. The caller must be the owner; the owner identity comes from the
// verified JWT, never from the request body. Writes use the project service key inside this
// function only — the key is never returned or accepted from a caller.
import { createAgent, activateAgent, reviseAgent, validateRequest, FACTORY_VERSION } from "../_shared/agent-factory.mjs";
import { createSupabaseStore } from "../_shared/agent-factory-supabase-store.mjs";
import { SKILLS_CATALOG } from "../_shared/skills.catalog.ts";

const URL_BASE = Deno.env.get("SUPABASE_URL") || "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const OWNER_ID = Deno.env.get("ZOZ_OWNER_ID") || "";
const OWNER_EMAIL = (Deno.env.get("ZOZ_OWNER_EMAIL") || "").toLowerCase();

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
  "content-type": "application/json; charset=utf-8"
};
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });

async function ownerFromJwt(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return { ok: false, error: "مطلوب تسجيل دخول المالك.", status: 401 };
  if (!URL_BASE || !ANON) return { ok: false, error: "إعداد الدالة ناقص (SUPABASE_URL/ANON).", status: 500 };
  const response = await fetch(URL_BASE + "/auth/v1/user", {
    headers: { apikey: ANON, authorization: "Bearer " + token }
  });
  if (!response.ok) return { ok: false, error: "جلسة غير صالحة.", status: 401 };
  const user = await response.json().catch(() => null);
  const id = String(user?.id || "");
  const email = String(user?.email || "").toLowerCase();
  if (!OWNER_ID && !OWNER_EMAIL) return { ok: false, error: "الدالة بلا هوية مالك مضبوطة (ZOZ_OWNER_ID/ZOZ_OWNER_EMAIL)؛ ترفض العمل.", status: 500 };
  const isOwner = (OWNER_ID && id === OWNER_ID) || (OWNER_EMAIL && email === OWNER_EMAIL);
  if (!isOwner) return { ok: false, error: "هذه العملية للمالك فقط.", status: 403 };
  return { ok: true, owner_id: id, owner_email: email };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "POST فقط." }, 405);
  if (!URL_BASE || !SERVICE) return reply({ ok: false, error: "إعداد الدالة ناقص (SUPABASE_URL/SERVICE)." }, 500);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return reply({ ok: false, error: "الجسم ليس JSON صالحًا." }, 400);
  }
  // A caller can never supply a credential; only the server-side env key is used.
  delete body.service_key;
  delete body.service_role_key;

  const auth = await ownerFromJwt(req);
  if (!auth.ok) return reply({ ok: false, error: auth.error }, auth.status);

  const store = createSupabaseStore({ url: URL_BASE, serviceKey: SERVICE });
  const action = String(body.action || "").trim();

  try {
    if (action === "status") {
      return reply({
        ok: true,
        factory_version: FACTORY_VERSION,
        catalog: {
          source: SKILLS_CATALOG.source,
          shared_skills: SKILLS_CATALOG.shared_skills.length,
          agent_skills: SKILLS_CATALOG.agent_skills.length
        },
        writes: ["zoz_pro_company_agents (status=draft)", "zoz_pro_agent_definitions"],
        department_policy: "a produced agent goes into an existing department; the factory is an internal capability, not a department",
        activation: "owner only, with approval_ref"
      });
    }

    if (action === "validate") {
      const ctx = { catalog: SKILLS_CATALOG, departments: await store.listDepartments(), agents: await store.listAgents() };
      const result = validateRequest(body.request || {}, ctx);
      return reply({ ok: result.ok, errors: result.errors, warnings: result.warnings }, result.ok ? 200 : 422);
    }

    if (action === "create") {
      const ctx = { catalog: SKILLS_CATALOG, departments: await store.listDepartments(), agents: await store.listAgents() };
      const result = await createAgent({ request: body.request || {}, ctx, store });
      return reply(result, result.ok ? 200 : 422);
    }

    if (action === "revise") {
      const ctx = { catalog: SKILLS_CATALOG, departments: await store.listDepartments(), agents: await store.listAgents() };
      const result = await reviseAgent({ definition_id: String(body.definition_id || ""), request: body.request || {}, store, ctx });
      return reply(result, result.ok ? 200 : 422);
    }

    if (action === "activate") {
      const ctx = { catalog: SKILLS_CATALOG, departments: await store.listDepartments(), agents: await store.listAgents() };
      const result = await activateAgent({ definition_id: String(body.definition_id || ""), approval_ref: String(body.approval_ref || ""), store, ctx });
      return reply(result, result.ok ? 200 : 422);
    }

    if (action === "get") {
      const definition = await store.getDefinition(String(body.definition_id || ""));
      if (!definition) return reply({ ok: false, error: "لا يوجد تعريف وكيل بهذا المعرّف." }, 404);
      return reply({ ok: true, definition });
    }

    return reply({ ok: false, error: "إجراء غير معروف: " + action }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "خطأ غير متوقع";
    return reply({ ok: false, error: "فشل الإجراء: " + message.slice(0, 300) }, 500);
  }
});
