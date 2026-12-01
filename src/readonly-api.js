// Read-only data path for CRM contacts, tasks and approvals.
// Two sources: the existing state snapshot (default) or Supabase REST using
// the caller's own JWT so RLS applies. This module only ever issues GET.
const RESOURCES = {
  contacts: { stateKey: "contacts", table: "zoz_pro_contacts" },
  tasks: { stateKey: "tasks", table: "zoz_pro_company_tasks" },
  approvals: { stateKey: "approvals", table: "zoz_pro_approvals" },
};
const MAX_LIMIT = 200, DEFAULT_LIMIT = 50;

export class ReadOnlyApiError extends Error {
  constructor(message, status, code) { super(message); this.name = "ReadOnlyApiError"; this.status = status; this.code = code; }
}

export function parsePaging(searchParams) {
  const raw = Number(searchParams.get("limit") ?? DEFAULT_LIMIT);
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, MAX_LIMIT) : DEFAULT_LIMIT;
  const rawOff = Number(searchParams.get("offset") ?? 0);
  const offset = Number.isInteger(rawOff) && rawOff >= 0 ? rawOff : 0;
  const status = searchParams.get("status");
  return { limit, offset, status: status && /^[a-z_]{1,40}$/.test(status) ? status : null };
}

export function createStateSource(loadState) {
  return {
    name: "state",
    async list(resource, { limit, offset, status }) {
      const state = await loadState();
      let rows = Array.isArray(state?.[RESOURCES[resource].stateKey]) ? state[RESOURCES[resource].stateKey] : [];
      if (status) rows = rows.filter((r) => r?.status === status);
      return { total: rows.length, rows: rows.slice(offset, offset + limit) };
    },
  };
}

export function createSupabaseReadSource({ url, anonKey, fetchImpl = globalThis.fetch, tables = {} }) {
  const origin = new URL(url);
  if (origin.protocol !== "https:") throw new ReadOnlyApiError("SUPABASE_URL must be https", 500, "config_invalid");
  return {
    name: "supabase",
    async list(resource, { limit, offset, status }, { bearer }) {
      if (!bearer) throw new ReadOnlyApiError("Owner JWT required", 401, "jwt_required");
      const table = tables[resource] ?? RESOURCES[resource].table;
      const q = new URLSearchParams({ select: "*", limit: String(limit), offset: String(offset), order: "created_at.desc" });
      if (status) q.set("status", `eq.${status}`);
      const res = await fetchImpl(`${origin.origin}/rest/v1/${table}?${q}`, {
        method: "GET",
        headers: { apikey: anonKey, Authorization: `Bearer ${bearer}`, Accept: "application/json", Prefer: "count=exact" },
      });
      if (res.status === 401 || res.status === 403) throw new ReadOnlyApiError("Supabase denied access", res.status, "access_denied");
      if (res.status === 404) throw new ReadOnlyApiError("Table not found", 502, "schema_missing");
      if (!res.ok) throw new ReadOnlyApiError("Supabase read failed", 502, "upstream_failed");
      const rows = await res.json();
      const m = /\/(\d+)$/.exec(res.headers?.get?.("content-range") ?? "");
      return { total: m ? Number(m[1]) : rows.length, rows };
    },
  };
}

// Returns true when handled. Mutating methods on these paths get 405.
export async function handleReadOnlyApi(req, res, url, { source, sendJson }) {
  const m = /^\/api\/readonly\/(contacts|tasks|approvals|summary)$/.exec(url.pathname);
  if (!m) return false;
  if (req.method !== "GET") { sendJson(res, 405, { error: "read_only", message: "This path is read-only." }); return true; }
  try {
    const ctx = { bearer: String(req.headers?.["x-owner-jwt"] ?? "").trim() || null };
    const paging = parsePaging(url.searchParams);
    if (m[1] === "summary") {
      const out = {};
      for (const r of Object.keys(RESOURCES)) out[r] = (await source.list(r, { limit: 1, offset: 0, status: null }, ctx)).total;
      sendJson(res, 200, { source: source.name, readOnly: true, counts: out });
      return true;
    }
    const { total, rows } = await source.list(m[1], paging, ctx);
    sendJson(res, 200, { source: source.name, readOnly: true, total, limit: paging.limit, offset: paging.offset, [m[1]]: rows });
  } catch (e) {
    if (e instanceof ReadOnlyApiError) sendJson(res, e.status, { error: e.code });
    else sendJson(res, 500, { error: "read_failed" });
  }
  return true;
}
