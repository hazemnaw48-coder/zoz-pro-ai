// Local PostgREST-compatible store for running the real engine code without a database.
// Supports the subset of query syntax the engine uses: eq/neq/in/lt/gt/is/not, select (incl.
// json paths and aliases), order, limit, POST/PATCH/DELETE with Prefer: return=representation,
// and canned rpc responses. Every request is logged so the run can be audited.
import { randomUUID } from "node:crypto";

export function createDb(seed = {}, opts = {}) {
  const tables = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((r) => ({ ...r }));
  const log = [];
  const nowIso = () => new Date().toISOString();

  function table(name) {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  }

  function readPath(row, path) {
    // e.g. "result->>summary" or "input->execution->>operation" or "col"
    const chain = path.split(/->>|->/);
    let v = row;
    for (const key of chain) {
      if (v == null) return undefined;
      v = v[key];
    }
    return v === undefined ? undefined : v;
  }

  function matchFilter(row, expr) {
    const idx = expr.indexOf("=");
    if (idx < 0) return true;
    const col = expr.slice(0, idx);
    const op = expr.slice(idx + 1);
    const val = readPath(row, col);
    if (op.startsWith("eq.")) return String(val ?? "") === op.slice(3);
    if (op.startsWith("neq.")) return String(val ?? "") !== op.slice(4);
    if (op.startsWith("lt.")) return val != null && String(val) < op.slice(3);
    if (op.startsWith("lte.")) return val != null && String(val) <= op.slice(4);
    if (op.startsWith("gt.")) return val != null && String(val) > op.slice(3);
    if (op.startsWith("gte.")) return val != null && String(val) >= op.slice(4);
    if (op === "is.null") return val === null || val === undefined;
    if (op === "not.is.null") return val !== null && val !== undefined;
    if (op.startsWith("in.(")) {
      const list = op.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, ""));
      return list.includes(String(val ?? ""));
    }
    if (op.startsWith("not.in.(")) {
      const list = op.slice(8, -1).split(",");
      return !list.includes(String(val ?? ""));
    }
    return true;
  }

  function project(row, select) {
    if (!select || select === "*") return { ...row };
    const out = {};
    for (const raw of select.split(",")) {
      const item = raw.trim();
      if (!item) continue;
      const aliasSplit = item.split(":");
      const alias = aliasSplit.length > 1 ? aliasSplit[0] : null;
      const path = aliasSplit.length > 1 ? aliasSplit[1] : item;
      const key = alias || path.replace(/->>?/g, "_");
      const value = path === "*" ? row : readPath(row, path);
      out[key] = value === undefined ? null : value;
    }
    return out;
  }

  function sortRows(rows, order) {
    if (!order) return rows;
    const specs = order.split(",").map((s) => {
      const [col, dir] = s.split(".");
      return { col, desc: dir === "desc" };
    });
    return [...rows].sort((a, b) => {
      for (const { col, desc } of specs) {
        const av = readPath(a, col);
        const bv = readPath(b, col);
        if (av === bv) continue;
        if (av == null) return desc ? 1 : -1;
        if (bv == null) return desc ? -1 : 1;
        const cmp = String(av) < String(bv) ? -1 : 1;
        return desc ? -cmp : cmp;
      }
      return 0;
    });
  }

  function json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  async function handle(method, path, init = {}) {
    const [rawTable, rawQuery = ""] = path.split("?");
    const params = new URLSearchParams(rawQuery);
    const body = init.body ? JSON.parse(init.body) : null;
    const prefer = (init.headers && (init.headers.Prefer || init.headers.prefer)) || "";
    const wantsRows = prefer.includes("return=representation");
    const entry = { at: nowIso(), method, table: rawTable, filters: {}, select: params.get("select"), body };
    for (const [k, v] of params.entries()) if (!["select", "order", "limit", "offset"].includes(k)) entry.filters[k] = v;
    log.push(entry);

    if (rawTable.startsWith("rpc/")) {
      const name = rawTable.slice(4);
      const canned = (opts.rpc && opts.rpc[name]) ?? null;
      return json(typeof canned === "function" ? canned(body) : canned);
    }

    const rows = table(rawTable);
    const filtered = () =>
      rows.filter((row) => {
        for (const [k, v] of params.entries()) {
          if (["select", "order", "limit", "offset"].includes(k)) continue;
          if (!matchFilter(row, `${k}=${v}`)) return false;
        }
        return true;
      });

    if (method === "GET") {
      let out = filtered();
      const order = params.get("order");
      if (order) out = sortRows(out, order);
      const limit = params.get("limit");
      if (limit) out = out.slice(0, Number(limit));
      return json(out.map((r) => project(r, params.get("select"))));
    }
    if (method === "POST") {
      const items = Array.isArray(body) ? body : [body];
      const created = items.map((item) => {
        const row = { id: item.id || randomUUID(), created_at: item.created_at || nowIso(), ...item };
        rows.push(row);
        return row;
      });
      return wantsRows ? json(created) : new Response(null, { status: 201 });
    }
    if (method === "PATCH") {
      const targets = filtered();
      for (const row of targets) Object.assign(row, body);
      return wantsRows ? json(targets) : new Response(null, { status: 204 });
    }
    if (method === "DELETE") {
      const targets = filtered();
      for (const row of targets) rows.splice(rows.indexOf(row), 1);
      return new Response(null, { status: 204 });
    }
    return json({ message: "unsupported" }, 400);
  }

  return { tables, log, handle, table };
}
