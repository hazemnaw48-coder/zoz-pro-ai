// Supabase (PostgREST) store for the agent factory. Used only inside the edge function,
// server side, with the project service key; the key is never returned, logged or exposed.

export function createSupabaseStore({ url, serviceKey, fetchImpl = globalThis.fetch }) {
  async function rest(path, init = {}) {
    const response = await fetchImpl(url + "/rest/v1/" + path, {
      ...init,
      headers: {
        apikey: serviceKey,
        authorization: "Bearer " + serviceKey,
        "content-type": "application/json",
        ...(init.headers || {})
      }
    });
    const body = await response.text();
    if (!response.ok) throw new Error("database_" + response.status + ":" + body.slice(0, 300));
    return body ? JSON.parse(body) : null;
  }

  return {
    kind: "supabase",
    async listDepartments() {
      return await rest("zoz_pro_company_departments?select=id,department_key,name_ar,name_en,status,priority&order=priority.asc&limit=200") || [];
    },
    async listAgents() {
      return await rest("zoz_pro_company_agents?select=id,agent_key,department_id,name_ar,role_title,status,autonomy_level&limit=500") || [];
    },
    async getDepartmentByKey(key) {
      const rows = await rest("zoz_pro_company_departments?department_key=eq." + encodeURIComponent(key) + "&select=id,department_key,name_ar,status&limit=1");
      return Array.isArray(rows) ? rows[0] || null : null;
    },
    async getAgentByKey(key) {
      const rows = await rest("zoz_pro_company_agents?agent_key=eq." + encodeURIComponent(key) + "&select=id,agent_key,department_id,status&limit=1");
      return Array.isArray(rows) ? rows[0] || null : null;
    },
    async getAgentById(id) {
      const rows = await rest("zoz_pro_company_agents?id=eq." + encodeURIComponent(id) + "&select=id,agent_key,department_id,status&limit=1");
      return Array.isArray(rows) ? rows[0] || null : null;
    },
    async insertDepartment(row) {
      const rows = await rest("zoz_pro_company_departments", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async insertAgent(row) {
      const rows = await rest("zoz_pro_company_agents", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async updateAgent(id, patch) {
      const rows = await rest("zoz_pro_company_agents?id=eq." + encodeURIComponent(id), { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async insertDefinition(row) {
      const rows = await rest("zoz_pro_agent_definitions", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async getDefinition(id) {
      const rows = await rest("zoz_pro_agent_definitions?id=eq." + encodeURIComponent(id) + "&limit=1");
      return Array.isArray(rows) ? rows[0] || null : null;
    },
    async updateDefinition(id, patch) {
      const rows = await rest("zoz_pro_agent_definitions?id=eq." + encodeURIComponent(id), { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async insertTask(row) {
      const rows = await rest("zoz_pro_company_tasks", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      return Array.isArray(rows) ? rows[0] : null;
    },
    async getTask(id) {
      const rows = await rest("zoz_pro_company_tasks?id=eq." + encodeURIComponent(id) + "&limit=1");
      return Array.isArray(rows) ? rows[0] || null : null;
    }
  };
}
