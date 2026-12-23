// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// Peach enforcement module. This is the INTERNAL SERVER-SIDE GATEWAY PATH for worker calls: company-agent (service role, no owner JWT)
// reaches Peach only through runGatedPeachRead below. It is NOT the HTTP zoz-tool-gateway: that function authenticates an owner JWT
// (index.ts who(), line ~13-18, ~31) and cannot be called by the worker. No bypass, no fixed secret, no widening of the HTTP gateway.
//
// Agent scope is a fail-closed gate on the real schema: agents are global definitions, so scope is task owner + assigned agent + department match.
// Every read is authorized by queries that THIS module issues itself (callers pass no tool row and no grant row):
//   catalog   zoz_pro_tool_catalog      tool_key=peach_copilot, is_visible        -> exactly 1 row
//   task      zoz_pro_company_tasks     id=<task>, owner_id=<owner>, assigned_agent_id=<agent>   -> exactly 1 row   (tenant + agent binding)
//   grant     zoz_pro_agent_tool_access agent_id=<agent>, tool_id=<tool>, enabled=true -> exactly 1 row, and agent_id/tool_id in the row must equal
//   connection zoz_pro_tool_connections owner_id=<owner>, tool_id=<tool>             -> exactly 1 row, status connected
// then the capability gate, the call, and ONE audit row. If the audit write fails the data is withheld and the error is thrown.
import { TOOL_KEY, READ_OPS } from "./peach-adapter.mjs";

const q = encodeURIComponent;
const str = (v) => (typeof v === "string" && v.length > 0 ? v : "");
const one = (rows) => (Array.isArray(rows) && rows.length === 1 ? rows[0] : null);

/** AGENT SCOPE (fails closed), designed against the REAL schema (read-only information_schema check, project oxyzxbkwhafzaztraowc):
 *  zoz_pro_company_agents and zoz_pro_company_departments have NO owner_id: they are shared (global) definitions. Ownership is proven
 *  through the task and the owner-scoped connection, never through a column on the agent. The gate opens only if ALL hold:
 *    1. task: id = task.id AND owner_id = owner AND assigned_agent_id = agent.id (exactly one row, re-read from the database);
 *    2. the task has a department_id, the agent definition (re-read by id, exactly one row) has the SAME department_id, and the
 *       agent object passed by the caller, if it carries a department_id, has that same value;
 *    3. grant: zoz_pro_agent_tool_access row with exactly this agent_id + tool_id and enabled = true;
 *    4. connection: zoz_pro_tool_connections row with exactly this owner_id + tool_id and connection_status = connected.
 *  Any failure of 1 or 2 refuses with "agent_scope_unverified"; 3 and 4 have their own named refusals. No owner_id is invented on agents. */

/** Returns { ok:true, tool } or { ok:false, refusal }. Fails closed on any missing id, mismatch, 0 or >1 rows, or lookup error. */
export async function authorizePeachCall({ rest, owner, agent, task }) {
  const agentId = str(agent?.id), ownerId = str(owner), taskId = str(task?.id);
  if (!ownerId) return { ok: false, refusal: "owner_missing" };
  if (!agentId) return { ok: false, refusal: "agent_id_missing" };
  if (!taskId) return { ok: false, refusal: "task_id_missing" };
  try {
    const tool = one(await rest("zoz_pro_tool_catalog?tool_key=eq." + TOOL_KEY + "&is_visible=eq.true&select=id,tool_key"));
    if (!tool || !str(tool.id) || tool.tool_key !== TOOL_KEY) return { ok: false, refusal: "not_in_visible_catalog" };
    const t = one(await rest("zoz_pro_company_tasks?id=eq." + q(taskId) + "&owner_id=eq." + q(ownerId) + "&assigned_agent_id=eq." + q(agentId) + "&select=id,owner_id,assigned_agent_id,department_id"));
    if (!t || t.owner_id !== ownerId || t.assigned_agent_id !== agentId) return { ok: false, refusal: "tenant_or_agent_mismatch" };
    // agent definition is global (no owner column): scope = task.department_id equals the agent definition's department_id
    const def = one(await rest("zoz_pro_company_agents?id=eq." + q(agentId) + "&select=id,department_id"));
    const dep = str(t.department_id);
    if (!dep || !def || def.id !== agentId || str(def.department_id) !== dep || (agent.department_id !== undefined && str(agent.department_id) !== dep)) return { ok: false, refusal: "agent_scope_unverified" };
    const g = one(await rest("zoz_pro_agent_tool_access?agent_id=eq." + q(agentId) + "&tool_id=eq." + q(tool.id) + "&enabled=eq.true&select=agent_id,tool_id,enabled"));
    if (!g) return { ok: false, refusal: "grant_not_found" };
    if (!str(g.agent_id)) return { ok: false, refusal: "grant_missing_agent_id" };
    if (!str(g.tool_id)) return { ok: false, refusal: "grant_missing_tool_id" };
    if (g.agent_id !== agentId || g.tool_id !== tool.id) return { ok: false, refusal: "grant_agent_tool_mismatch" };
    if (g.enabled !== true) return { ok: false, refusal: "grant_disabled" };
    const c = one(await rest("zoz_pro_tool_connections?owner_id=eq." + q(ownerId) + "&tool_id=eq." + q(tool.id) + "&select=owner_id,tool_id,connection_status"));
    if (!c || c.owner_id !== ownerId || c.tool_id !== tool.id) return { ok: false, refusal: "connection_not_found_for_owner" };
    if (c.connection_status !== "connected") return { ok: false, refusal: "connection_not_connected" };
    return { ok: true, tool };
  } catch {
    return { ok: false, refusal: "authorization_lookup_failed" };
  }
}

export async function runGatedPeachRead({ session, request, rest, owner, agent, task, now = () => new Date().toISOString(), newId = () => crypto.randomUUID() }) {
  const op = String(request?.operation ?? "").slice(0, 60);
  const requestId = newId();
  const writeAudit = async (tool, row) => {
    try {
      await rest("zoz_pro_tool_gateway_audit", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
        owner_id: owner, agent_id: agent?.id || null, tool_id: tool?.id || null, tool_key: TOOL_KEY, request_id: requestId, ...row }) });
    } catch { throw new Error("audit_write_failed"); }
  };
  const refuse = async (tool, refusal, capability = "unknown") => {
    await writeAudit(tool, { capability: "peach." + capability, status: "failed", details: { task_id: task?.id || null, agent_key: agent?.agent_key || null, operation: op, refusal } });
    return { data: { read_refused: refusal }, evidence: { tool_key: TOOL_KEY, dataset: READ_OPS[op]?.dataset || "peach_unknown", status: "failed", error: refusal } };
  };
  const auth = await authorizePeachCall({ rest, owner, agent, task });
  if (!auth.ok) return refuse(null, auth.refusal);
  if (!session || !session.ok) return refuse(auth.tool, "peach_session_unavailable");
  const r = await session.client.read(op, request?.args || {});
  if (!r.ok) return refuse(auth.tool, r.refusal, r.capability);
  await writeAudit(auth.tool, { capability: "peach." + r.capability, status: "succeeded", details: { task_id: task?.id || null, agent_key: agent?.agent_key || null, operation: op, records_read: r.records.length } });
  const sample = r.records.slice(0, 10).map((x) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x).slice(0, 12).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 200) : v])) : x));
  return { data: { operation: op, records_read: r.records.length, sample }, evidence: { tool_key: TOOL_KEY, dataset: r.dataset, adapter: "supabase_vault_server_adapter", records_read: r.records.length, verified_at: now() } };
}

/** NOTE: a stored connection_status "connected" only records that the LAST probe succeeded. It is never a live session: every real read re-opens a session in the same run.
 *  The ONLY place that can write connection_status "connected". Returns { status, row_count, corrected }.
 *  - connected only if the probe succeeded, exactly one row matches (owner_id + tool_id) and the PATCH affects exactly one row;
 *  - 0 matching rows: nothing is written, row_count 0;
 *  - more than one matching row: every matching row is set not_connected (peach_probe_duplicate_rows), each by its id when rows carry
 *    an id, always with the owner_id and tool_id filter kept, and the number corrected is reported. Rows of other owners are never touched. */
export async function persistPeachProbe({ rest, owner, toolId, session, now = () => new Date().toISOString() }) {
  const filter = "zoz_pro_tool_connections?owner_id=eq." + q(owner) + "&tool_id=eq." + q(toolId);
  const patch = (extra, body) => rest(filter + extra, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(body) });
  const notConnected = (err) => ({ connection_status: "not_connected", last_checked_at: now(), last_error: String(err).slice(0, 180) });
  const result = (status, row_count, corrected = 0) => ({ status, row_count, corrected });
  if (!str(owner) || !str(toolId)) return result("not_connected", 0);
  let rows;
  try {
    rows = await rest(filter + "&select=*");
    if (!Array.isArray(rows)) return result("not_connected", -1);
    if (rows.length === 0) return result("not_connected", 0);
    if (rows.length > 1) {
      let corrected = 0;
      const body = notConnected("peach_probe_duplicate_rows");
      if (rows.every((r) => str(String(r?.id ?? "")))) {
        for (const r of rows) { const done = await patch("&id=eq." + q(String(r.id)), body); if (Array.isArray(done)) corrected += done.length; }
      } else {
        const done = await patch("", body); corrected = Array.isArray(done) ? done.length : 0;
      }
      return result("not_connected", rows.length, corrected);
    }
    if (session?.ok === true) {
      const done = await patch("", { connection_status: "connected", last_checked_at: now(), last_error: null });
      if (Array.isArray(done) && done.length === 1) return result("connected", 1, 1);
      await patch("", notConnected("peach_probe_row_count_mismatch")); // restore
      return result("not_connected", 1, 0);
    }
    const done = await patch("", notConnected("peach_probe_failed: " + (session?.reason || "unknown")));
    return result("not_connected", 1, Array.isArray(done) ? done.length : 0);
  } catch {
    return result("not_connected", rows ? rows.length : -1);
  }
}
2.0