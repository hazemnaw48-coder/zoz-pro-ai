// Agent Product Factory: turns agents into reusable, versioned, distributable products for customers.
// Independent track (owner directive 2026-12-03 03:18): NOT the Android app factory, NOT zoz_pro_company_agents.
// Pure domain logic with an injected store. No network, no db driver, no deploy: the schema ships as a migration
// file only (supabase/migrations/20261203010000_zoz_agent_product_factory.sql) and is not applied anywhere.

export const PRODUCT_STATES = ["draft", "published", "paused", "archived"];
export const VERSION_STATES = ["draft", "review", "approved", "published", "retired"];
export const SENSITIVE_INSTALL_ACTIONS = ["spend", "external_send", "data_export", "delete_data"];

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;

export class FactoryStore {
  constructor() {
    this.products = new Map(); this.versions = new Map(); this.installs = new Map();
    this.memory = new Map(); this.usage = new Map(); this.approvals = new Map(); this.audit = []; this.evals = [];
    this.seq = 0;
  }
  id(p) { return `${p}-${String(++this.seq).padStart(4, "0")}`; }
  log(entry) { this.audit.push({ at: new Date().toISOString(), ...entry }); return entry; }
}

/** 1. Product definition and template. */
export function defineProduct(store, { ownerId, name, slug, description = "", template }) {
  if (!ownerId) throw new Error("owner_required");
  if (!name || name.length < 2 || name.length > 120) throw new Error("invalid_name");
  if (!SLUG.test(String(slug))) throw new Error("invalid_slug");
  for (const p of store.products.values()) if (p.ownerId === ownerId && p.slug === slug) throw new Error("duplicate_slug");
  const t = validateTemplate(template);
  const product = { id: store.id("prod"), ownerId, name, slug, description, template: t, status: "draft", createdAt: new Date().toISOString() };
  store.products.set(product.id, product);
  store.log({ actor: ownerId, action: "product_defined", productId: product.id, detail: { slug } });
  return product;
}

/** 2. Skills/tools/scopes: the template declares exactly what the agent may do. Scopes are a closed allow-list. */
export function validateTemplate(t) {
  if (!t || typeof t !== "object") throw new Error("template_required");
  const skills = t.skills ?? [], tools = t.tools ?? [], scopes = t.scopes ?? [];
  for (const [k, v] of [["skills", skills], ["tools", tools], ["scopes", scopes]]) {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x.trim())) throw new Error(`invalid_${k}`);
  }
  if (!scopes.length) throw new Error("scopes_required");
  const limits = { callsPerDay: 100, costCentsPerDay: 0, ...(t.limits ?? {}) };
  if (!(limits.callsPerDay >= 1) || !(limits.costCentsPerDay >= 0)) throw new Error("invalid_limits");
  return { skills: [...new Set(skills)], tools: [...new Set(tools)], scopes: [...new Set(scopes)], promptTemplate: String(t.promptTemplate ?? "").slice(0, 8000), limits };
}

/** 5. Versions and updates: draft -> review -> approved -> published; retired ends a version. Only one published version per product. */
export function createVersion(store, { productId, version, definition, changelog = "" }) {
  const p = mustProduct(store, productId);
  if (!SEMVER.test(String(version))) throw new Error("invalid_semver");
  for (const v of store.versions.values()) if (v.productId === productId && v.version === version) throw new Error("duplicate_version");
  const def = validateTemplate({ ...p.template, ...(definition ?? {}) });
  const row = { id: store.id("ver"), productId, version, definition: def, changelog, status: "draft", createdAt: new Date().toISOString() };
  store.versions.set(row.id, row);
  store.log({ actor: p.ownerId, action: "version_created", productId, versionId: row.id, detail: { version } });
  return row;
}

export function transitionVersion(store, { versionId, to, actor }) {
  const v = mustVersion(store, versionId);
  const flow = { draft: ["review"], review: ["approved", "draft"], approved: ["published"], published: ["retired"] };
  if (!(flow[v.status] ?? []).includes(to)) throw new Error(`bad_transition:${v.status}->${to}`);
  // 6. Tests and evaluation gate: a version cannot be published before an eval suite passes on it.
  if (to === "published") {
    const ok = store.evals.some((e) => e.versionId === versionId && e.failed === 0 && e.passed > 0);
    if (!ok) throw new Error("eval_required_before_publish");
    for (const o of store.versions.values()) if (o.productId === v.productId && o.status === "published") o.status = "retired";
  }
  v.status = to;
  store.log({ actor, action: `version_${to}`, productId: v.productId, versionId, detail: { version: v.version } });
  return v;
}

/** 6. Evaluation results are recorded per version (the suite itself runs outside this module). */
export function recordEval(store, { versionId, suite, passed, failed }) {
  const v = mustVersion(store, versionId);
  if (!(passed >= 0) || !(failed >= 0) || passed + failed === 0) throw new Error("invalid_eval");
  const row = { id: store.id("eval"), productId: v.productId, versionId, suite: String(suite).slice(0, 80), passed, failed, ranAt: new Date().toISOString() };
  store.evals.push(row);
  store.log({ actor: "evaluator", action: "eval_recorded", productId: v.productId, versionId, detail: { suite: row.suite, passed, failed } });
  return row;
}

/** 4. Setup and delivery: an install is one customer's running copy of one published version. */
export function installProduct(store, { productId, versionId, customerRef }) {
  const p = mustProduct(store, productId);
  const v = mustVersion(store, versionId);
  if (v.productId !== productId) throw new Error("version_not_of_product");
  if (v.status !== "published") throw new Error("only_published_versions_installable");
  if (!customerRef || !String(customerRef).trim()) throw new Error("customer_required");
  // 3. Isolation: each install gets its own namespace; limits are snapshotted from the version at install time.
  const inst = { id: store.id("inst"), productId, versionId, customerRef: String(customerRef).slice(0, 120),
    namespace: store.id("ns"), status: "active", limits: { ...v.definition.limits }, createdAt: new Date().toISOString() };
  store.installs.set(inst.id, inst);
  store.log({ actor: p.ownerId, action: "install_created", productId, versionId, installId: inst.id, detail: { customerRef: inst.customerRef } });
  return inst;
}

/** 3. Memory and customer data isolation: every key lives under one install's namespace; cross-install access is refused. */
export function putMemory(store, { installId, key, value }) {
  const i = mustInstall(store, installId);
  if (!key || String(key).length > 200) throw new Error("invalid_key");
  store.memory.set(`${i.namespace}:${key}`, JSON.parse(JSON.stringify(value ?? null)));
  return { ok: true };
}
export function getMemory(store, { installId, key }) {
  const i = mustInstall(store, installId);
  const v = store.memory.get(`${i.namespace}:${key}`);
  return v === undefined ? null : v;
}
/** Cross-install reads are impossible by construction: the key is namespaced and there is no wildcard API. */
export function memoryNamespaceOf(store, installId) { return mustInstall(store, installId).namespace; }

/** 7. Usage and cost limits per install, per UTC day. Cost cap defaults to 0: any declared cost is refused. */
export function recordUsage(store, { installId, calls = 1, costCents = 0, day }) {
  const i = mustInstall(store, installId);
  if (i.status !== "active") return { ok: false, reason: "install_not_active" };
  const d = day ?? new Date().toISOString().slice(0, 10);
  const k = `${installId}:${d}`;
  const u = store.usage.get(k) ?? { calls: 0, costCents: 0 };
  if (costCents > 0 && u.costCents + costCents > i.limits.costCentsPerDay) {
    store.log({ actor: installId, action: "usage_refused", installId, detail: { reason: "cost_cap", costCents } });
    return { ok: false, reason: "cost_cap_zero_or_exceeded" };
  }
  if (u.calls + calls > i.limits.callsPerDay) {
    store.log({ actor: installId, action: "usage_refused", installId, detail: { reason: "calls_cap" } });
    return { ok: false, reason: "calls_cap_exceeded" };
  }
  u.calls += calls; u.costCents += costCents; store.usage.set(k, u);
  return { ok: true, calls: u.calls, costCents: u.costCents };
}

/** 8. Approval permissions: sensitive install actions need a pending->approved decision before execution. */
export function requestApproval(store, { installId, action, detail = {} }) {
  const i = mustInstall(store, installId);
  if (!SENSITIVE_INSTALL_ACTIONS.includes(action)) throw new Error("not_a_sensitive_action");
  const row = { id: store.id("appr"), installId: i.id, action, detail, status: "pending", requestedAt: new Date().toISOString(), decidedAt: null, decidedBy: null };
  store.approvals.set(row.id, row);
  store.log({ actor: installId, action: "approval_requested", installId, detail: { action } });
  return row;
}
export function decideApproval(store, { approvalId, approve, decidedBy }) {
  const a = store.approvals.get(approvalId);
  if (!a) throw new Error("approval_not_found");
  if (a.status !== "pending") throw new Error("approval_already_decided");
  a.status = approve ? "approved" : "rejected"; a.decidedAt = new Date().toISOString(); a.decidedBy = decidedBy ?? null;
  store.log({ actor: decidedBy ?? "unknown", action: `approval_${a.status}`, installId: a.installId, detail: { action: a.action, approvalId } });
  return a;
}
/** An action may run only with a matching approved decision. No approval, no run. */
export function mayRunSensitive(store, { installId, action }) {
  for (const a of store.approvals.values()) if (a.installId === installId && a.action === action && a.status === "approved") return true;
  return false;
}

/** 9. Audit log is append-only: this module exposes no edit or delete for store.audit. */
export function auditTrail(store, { installId = null, productId = null } = {}) {
  return store.audit.filter((e) => (!installId || e.installId === installId) && (!productId || e.productId === productId));
}

function mustProduct(store, id) { const p = store.products.get(id); if (!p) throw new Error("product_not_found"); return p; }
function mustVersion(store, id) { const v = store.versions.get(id); if (!v) throw new Error("version_not_found"); return v; }
function mustInstall(store, id) { const i = store.installs.get(id); if (!i) throw new Error("install_not_found"); return i; }
