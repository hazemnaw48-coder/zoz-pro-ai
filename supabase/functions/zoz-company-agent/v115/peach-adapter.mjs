// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// Peach (CoPilot) as a ZOZ tool. READ-ONLY. Pure module (no Deno APIs): fetch, credential loader and rest are injected.
//
// EVIDENCE LABELS
//  VERIFIED   MCP URL https://app.trypeach.ai/api/mcp and OAuth metadata (GET .well-known/oauth-protected-resource and
//             oauth-authorization-server, 2026-12-04); unauthenticated POST returns 401 with
//             `WWW-Authenticate: Bearer realm="peach", resource_metadata=..., scope="mcp"` (captured: tests/fixtures/peach-mcp-401.json).
//  INFERRED   a Peach API key may be accepted as a Bearer value: the 401 body says "invalid or missing API key". NOT TESTED.
//  NOT TESTED initialize/tools/list/tools/call against an authenticated endpoint (no Peach credential exists for this code).
//  DOCUMENTED tool names come from https://docs.trypeach.ai/mcp ("exact tool list can vary by account"); they only count as available
//             when tools/list of the real endpoint contains them (see openPeachSession).
// IMPORTANT: a Peach OAuth token has the single scope "mcp". That scope also covers send/broadcast tools. This module can only call
// the read operations below, but the TOKEN ITSELF IS NOT READ-ONLY. Treat the stored credential as sensitive.

export const TOOL_KEY = "peach_copilot";
export const DEFAULT_MCP_URL = "https://app.trypeach.ai/api/mcp";
const PROTOCOL_VERSION = "2025-03-26";

/** Static gate table (single line; zoz-tool-gateway carries an identical copy, a test compares them).
 *  unknown = reported by the owner or documented, NOT verified against tools/list. Real availability comes from verifiedGates(). */
export const PEACH_CAPABILITY_GATES = {"messages.read":"unknown","contacts.search":"unknown","status.read":"unknown","media.read":"unknown","conversations.read":"gated:requires_peach_core","numbers.read":"gated:requires_peach_core","reply.send":"gated:owner_only_send_unimplemented","contacts.create":"gated:write_not_enabled","contacts.update":"gated:write_not_enabled","queued_replies.manage":"gated:write_not_enabled","media.upload":"gated:write_not_enabled","webhooks.read":"unknown","webhooks.create":"unknown","webhooks.update":"unknown","templates.read":"gated:feature_not_entitled","templates.write":"gated:feature_not_entitled","ai_agents":"gated:requires_peach_core","automations":"gated:requires_peach_core","pipelines":"gated:requires_peach_core","triggers":"gated:requires_peach_core","onboarding":"gated:requires_peach_core"};

/** gate(): ok only for "available". gated:<requirement> = named refusal. unknown = refusal "capability_unknown". */
export function gate(capability, gates = PEACH_CAPABILITY_GATES) {
  const raw = Object.prototype.hasOwnProperty.call(gates, capability) ? gates[capability] : null;
  if (raw === "available") return { ok: true, capability, state: "available" };
  if (raw === "unknown") return { ok: false, capability, state: "unknown", refusal: "capability_unknown" };
  if (typeof raw === "string" && raw.startsWith("gated:")) return { ok: false, capability, state: "gated", requirement: raw.slice(6), refusal: raw.slice(6) };
  return { ok: false, capability, state: "unknown", refusal: "unknown_capability" };
}

export function capabilityStates(gates = PEACH_CAPABILITY_GATES) {
  const out = { available: [], gated: {}, unknown: [] };
  for (const cap of Object.keys(gates)) {
    const g = gate(cap, gates);
    if (g.state === "available") out.available.push(cap);
    else if (g.state === "gated") (out.gated[g.requirement] ||= []).push(cap);
    else out.unknown.push(cap);
  }
  return out;
}

/** The ONLY operations the client can run. Tool names DOCUMENTED, availability decided by tools/list. */
export const READ_OPS = {
  list_conversations: { tool: "peach_list_conversations", capability: "conversations.read", dataset: "peach_conversations" }, // refused by Peach on CoPilot (owner-reported): stays gated
  list_messages: { tool: "peach_list_messages", requires: "conversation_id", capability: "messages.read", dataset: "peach_messages" },
  search_contacts: { tool: "peach_search_contacts", capability: "contacts.search", dataset: "peach_contacts" },
  list_numbers: { tool: "peach_list_coexistence_numbers", capability: "numbers.read", dataset: "peach_numbers" }, // refused by Peach on CoPilot (owner-reported): stays gated
  phone_status: { tool: "peach_get_phone_setup_status", capability: "status.read", dataset: "peach_phone_status" },
  list_media: { tool: "peach_list_media", capability: "media.read", dataset: "peach_media" }
};

/** Operations with a CONTRACT TEST built from a LIVE capture (fixture with source "live_capture"). EMPTY: no authenticated capture exists.
 *  A name in tools/list is discovery evidence only: it proves neither the input/output contract nor that the call is safe. */
export const CONTRACT_TESTED_CAPABILITIES = [];

/** Builds the contract-tested set from fixtures. Only fixtures marked source "live_capture" count; the DOCUMENTED tools fixture never does. */
export function contractTestedFrom(fixtures) {
  return (fixtures || []).filter((f) => f && f.source === "live_capture" && typeof f.capability === "string" && f.request_shape && f.result_shape).map((f) => f.capability);
}

/** Gates after tools/list: a candidate is "available" only if its tool is in tools/list AND its capability has a live-capture contract test.
 *  Otherwise gated: not_in_tools_list or contract_untested. Gates already gated/refused in the static table are never upgraded. */
export function verifiedGates(toolsSeen, base = PEACH_CAPABILITY_GATES, contractTested = CONTRACT_TESTED_CAPABILITIES) {
  const seen = new Set(toolsSeen || []); const tested = new Set(contractTested || []);
  const g = { ...base };
  for (const def of Object.values(READ_OPS)) {
    if (g[def.capability] !== "unknown") continue;
    g[def.capability] = !seen.has(def.tool) ? "gated:not_in_tools_list" : !tested.has(def.capability) ? "gated:contract_untested" : "available";
  }
  return g;
}

/** Operational guard on the token (scope "mcp" also covers send/broadcast): nothing opens a session, and no credential is even read,
 *  until the owner has reviewed the OAuth flow and set this exact approval value. No refresh-token logic or storage exists in this code:
 *  a refresh token, if ever issued, belongs only in the Vault. The API-key-as-Bearer idea is unproven and is not used. */
export const ACTIVATION_APPROVAL_VALUE = "owner_approved_oauth_review_v1";

/** Lowest-level call restriction, independent of tools/list: only these tools can ever be sent in tools/call, and anything that looks like a write is refused. */
export const CALLABLE_TOOLS = Object.freeze(Object.values(READ_OPS).map((d) => d.tool));
const WRITE_LOOKING = /(send|reply|create|update|upload|delete|launch|cancel|archive|broadcast|assign|enroll|move|trigger|configure|connect|expire|regenerate|submit|pause|start)/;

const clampInt = (v, lo, hi, d) => { const n = Number(v); return Number.isInteger(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const cleanStr = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const scrub = (msg, secret) => { let s = String(msg ?? ""); if (secret) s = s.split(secret).join("[redacted]"); return s.slice(0, 160); };

export function sanitizeArgs(op, args = {}) {
  const a = args && typeof args === "object" ? args : {};
  const out = { limit: clampInt(a.limit, 1, 50, 20) };
  if (op === "list_messages") { const id = cleanStr(a.conversation_id, 120); if (id) out.conversation_id = id; }
  if (op === "search_contacts") out.query = cleanStr(a.query, 120);
  if (a.since) out.since = cleanStr(a.since, 40);
  return out;
}

/** Tolerant extraction of a record list from an MCP tool result. Result SHAPE of real Peach tools is UNKNOWN (NOT TESTED). */
export function extractRecords(result) {
  let v = result;
  if (v && v.isError === true) return { records: [], parsed: false, tool_error: true };
  if (v && Array.isArray(v.content)) {
    const text = v.content.filter((c) => c && c.type === "text" && typeof c.text === "string").map((c) => c.text).join("");
    try { v = JSON.parse(text); } catch { return { records: [], parsed: false }; }
  }
  if (Array.isArray(v)) return { records: v, parsed: true };
  if (v && typeof v === "object") {
    for (const k of ["items", "data", "results", "conversations", "messages", "contacts", "numbers", "media"]) if (Array.isArray(v[k])) return { records: v[k], parsed: true };
    return { records: [v], parsed: true };
  }
  return { records: [], parsed: false };
}

/** Client with one method, read(). No send/reply/create/update/upload/webhook method exists. */
export function createPeachClient({ callTool, gates }) {
  return {
    async read(op, args = {}) {
      const def = Object.prototype.hasOwnProperty.call(READ_OPS, op) ? READ_OPS[op] : null;
      if (!def) return { ok: false, refusal: "unknown_operation", operation: String(op).slice(0, 60) };
      const g = gate(def.capability, gates);
      if (!g.ok) return { ok: false, refusal: g.refusal, capability: def.capability, operation: op };
      const clean = sanitizeArgs(op, args);
      if (def.requires && !clean[def.requires]) return { ok: false, refusal: "missing_" + def.requires, capability: def.capability, operation: op };
      let raw;
      try { raw = await callTool(def.tool, clean); }
      catch (e) { return { ok: false, refusal: "peach_call_failed", capability: def.capability, operation: op, error: cleanStr(e instanceof Error ? e.message : "error", 160) }; }
      const { records, parsed, tool_error } = extractRecords(raw);
      if (tool_error) return { ok: false, refusal: "peach_tool_error", capability: def.capability, operation: op };
      if (!parsed) return { ok: false, refusal: "peach_result_unparsed", capability: def.capability, operation: op };
      return { ok: true, operation: op, capability: def.capability, dataset: def.dataset, records };
    }
  };
}

/**
 * Opens a Peach MCP session. The credential is loaded EXACTLY ONCE here and lives only in this closure: it is never returned,
 * logged, stored in a task or placed in evidence. Sequence: initialize -> notifications/initialized -> tools/list. tools/call is
 * impossible before that (guard). Any failure returns { ok:false, reason } and the caller must leave the connection not_connected.
 * Authorization scheme: "Bearer <token>" (VERIFIED by the WWW-Authenticate header; whether an API key works as Bearer is INFERRED).
 * Refresh of an expired OAuth access token is NOT implemented (a 401 later simply fails the probe).
 */
export async function openPeachSession({ loadCredential, fetchImpl, activation = "", contractTested = CONTRACT_TESTED_CAPABILITIES, url = DEFAULT_MCP_URL, timeoutMs = 12000 }) {
  if (activation !== ACTIVATION_APPROVAL_VALUE) return { ok: false, reason: "activation_not_approved" }; // before any credential read
  let token = "";
  try { token = await loadCredential(); } catch { token = ""; }
  token = typeof token === "string" ? token.trim() : "";
  if (!token) return { ok: false, reason: "credential_missing" };
  let id = 0, sessionId = "", initialized = false;
  const rpc = async (method, params, { notification = false } = {}) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    if (initialized || method === "notifications/initialized") headers["mcp-protocol-version"] = PROTOCOL_VERSION;
    const body = notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: ++id, method, params };
    const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const sid = res.headers?.get?.("mcp-session-id");
    if (sid && !sessionId) sessionId = sid;
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error("unauthorized"), { code: "unauthorized" });
    if (!res.ok) throw Object.assign(new Error("http_" + res.status), { code: "http_" + res.status });
    if (notification) return null;
    const text = await res.text();
    let msg;
    try { msg = JSON.parse(text); } catch {
      const line = text.split("\n").find((l) => l.startsWith("data:"));
      try { msg = JSON.parse((line || "").slice(5)); } catch { throw Object.assign(new Error("response_unparsed"), { code: "response_unparsed" }); }
    }
    if (msg && msg.error) throw Object.assign(new Error("rpc_error_" + String(msg.error.code ?? "unknown")), { code: "rpc_error" });
    return msg ? msg.result : null;
  };
  try {
    const init = await rpc("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "zoz-company-agent", version: "1" } });
    if (!init || typeof init.protocolVersion !== "string") return { ok: false, reason: "handshake_invalid" };
    await rpc("notifications/initialized", {}, { notification: true });
    initialized = true;
    const names = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const list = await rpc("tools/list", cursor ? { cursor } : {});
      if (!list || !Array.isArray(list.tools)) return { ok: false, reason: "tools_list_invalid" };
      for (const t of list.tools) if (t && typeof t.name === "string") names.push(t.name);
      cursor = list.nextCursor;
      if (!cursor) break;
    }
    const gates = verifiedGates(names, PEACH_CAPABILITY_GATES, contractTested);
    const callTool = async (name, args) => {
      if (!initialized) throw new Error("session_not_initialized");
      if (!CALLABLE_TOOLS.includes(name) || WRITE_LOOKING.test(name.replace(/^peach_(list|get|search)_/, ""))) throw new Error("tool_not_callable");
      if (!names.includes(name)) throw new Error("tool_not_in_tools_list");
      const r = await rpc("tools/call", { name, arguments: args });
      return r;
    };
    return { ok: true, reason: "", tools_seen: names, gates, client: createPeachClient({ callTool, gates }) };
  } catch (e) {
    return { ok: false, reason: scrub(e?.code || (e instanceof Error ? e.message : "error"), token) };
  }
}

/** Discovery verdict. No credential is read here. Separates the authenticated session from read readiness:
 *  authenticated = the handshake and tools/list succeeded in this run; read_ready = at least one capability is available, which needs a
 *  live-capture contract test. ready (what discovery uses) equals read_ready. */
export function evaluatePeachTool({ tool, grant, session }) {
  const mode = "supabase_vault_server_adapter";
  const no = (reason, authenticated = false) => ({ ready: false, authenticated, read_ready: false, mode, reason });
  if (!tool) return no("not_in_visible_catalog");
  if (!grant) return no("agent_not_authorized");
  if (!session) return no("peach_not_requested_by_task");
  if (!session.ok) return no("peach_probe_failed: " + cleanStr(session.reason, 80));
  const caps = capabilityStates(session.gates);
  if (caps.available.length === 0) return no("connected_but_no_tested_capabilities", true);
  return { ready: true, authenticated: true, read_ready: true, mode, reason: "", access_level: "read_only", capabilities: caps };
}
