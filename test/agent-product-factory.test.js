import test from "node:test";
import assert from "node:assert/strict";
import {
  FactoryStore, defineProduct, validateTemplate, createVersion, transitionVersion, recordEval,
  installProduct, putMemory, getMemory, memoryNamespaceOf, recordUsage,
  requestApproval, decideApproval, mayRunSensitive, auditTrail,
} from "../src/agent-product-factory.js";

const T = { skills: ["answer_faq"], tools: ["knowledge_search"], scopes: ["customer.chat.read"], promptTemplate: "You are a support agent.", limits: { callsPerDay: 50, costCentsPerDay: 0 } };

function setup() {
  const s = new FactoryStore();
  const p = defineProduct(s, { ownerId: "owner-1", name: "Support Agent", slug: "support-agent", template: T });
  return { s, p };
}
function published(s, p, version = "1.0.0") {
  const v = createVersion(s, { productId: p.id, version, definition: T });
  transitionVersion(s, { versionId: v.id, to: "review", actor: "owner-1" });
  transitionVersion(s, { versionId: v.id, to: "approved", actor: "owner-1" });
  recordEval(s, { versionId: v.id, suite: "acceptance", passed: 9, failed: 0 });
  transitionVersion(s, { versionId: v.id, to: "published", actor: "owner-1" });
  return v;
}

test("product definition: validates template, slug, uniqueness", () => {
  const { s, p } = setup();
  assert.equal(p.status, "draft");
  assert.throws(() => defineProduct(s, { ownerId: "owner-1", name: "X2", slug: "support-agent", template: T }), /duplicate_slug/);
  assert.throws(() => defineProduct(s, { ownerId: "owner-1", name: "Bad", slug: "Bad Slug!", template: T }), /invalid_slug/);
  assert.throws(() => validateTemplate({ scopes: [] }), /scopes_required/);
  assert.throws(() => validateTemplate({ skills: "nope", scopes: ["a"] }), /invalid_skills/);
});

test("versions: lifecycle order, publish needs a passing eval, single published", () => {
  const { s, p } = setup();
  const v1 = createVersion(s, { productId: p.id, version: "1.0.0", definition: T });
  assert.throws(() => transitionVersion(s, { versionId: v1.id, to: "published", actor: "o" }), /bad_transition/);
  transitionVersion(s, { versionId: v1.id, to: "review", actor: "o" });
  transitionVersion(s, { versionId: v1.id, to: "approved", actor: "o" });
  assert.throws(() => transitionVersion(s, { versionId: v1.id, to: "published", actor: "o" }), /eval_required/);
  recordEval(s, { versionId: v1.id, suite: "acceptance", passed: 2, failed: 1 });
  assert.throws(() => transitionVersion(s, { versionId: v1.id, to: "published", actor: "o" }), /eval_required/);
  recordEval(s, { versionId: v1.id, suite: "acceptance", passed: 9, failed: 0 });
  transitionVersion(s, { versionId: v1.id, to: "published", actor: "o" });
  const v2 = published(s, p, "1.1.0");
  assert.equal(v2.status, "published");
  assert.equal(s.versions.get(v1.id).status, "retired");
});

test("setup/delivery: installs only from published versions, with snapshotted limits", () => {
  const { s, p } = setup();
  const draft = createVersion(s, { productId: p.id, version: "0.1.0", definition: T });
  assert.throws(() => installProduct(s, { productId: p.id, versionId: draft.id, customerRef: "c1" }), /only_published/);
  const v = published(s, p);
  const i = installProduct(s, { productId: p.id, versionId: v.id, customerRef: "customer-a" });
  assert.equal(i.status, "active");
  assert.deepEqual(i.limits, { callsPerDay: 50, costCentsPerDay: 0 });
});

test("memory isolation: two customers never see each other's data", () => {
  const { s, p } = setup();
  const v = published(s, p);
  const a = installProduct(s, { productId: p.id, versionId: v.id, customerRef: "customer-a" });
  const b = installProduct(s, { productId: p.id, versionId: v.id, customerRef: "customer-b" });
  assert.notEqual(memoryNamespaceOf(s, a.id), memoryNamespaceOf(s, b.id));
  putMemory(s, { installId: a.id, key: "tone", value: { style: "formal" } });
  assert.deepEqual(getMemory(s, { installId: a.id, key: "tone" }), { style: "formal" });
  assert.equal(getMemory(s, { installId: b.id, key: "tone" }), null);
});

test("usage and cost limits: per-day call cap, cost cap defaults to zero", () => {
  const { s, p } = setup();
  const v = published(s, p);
  const i = installProduct(s, { productId: p.id, versionId: v.id, customerRef: "customer-a" });
  assert.equal(recordUsage(s, { installId: i.id, calls: 50 }).ok, true);
  assert.equal(recordUsage(s, { installId: i.id, calls: 1 }).reason, "calls_cap_exceeded");
  assert.equal(recordUsage(s, { installId: i.id, calls: 1, costCents: 1 }).reason, "cost_cap_zero_or_exceeded");
  assert.equal(recordUsage(s, { installId: i.id, calls: 1, day: "2000-01-02" }).ok, true); // new day resets
});

test("approvals: sensitive actions need an approved decision; audit is append-only and complete", () => {
  const { s, p } = setup();
  const v = published(s, p);
  const i = installProduct(s, { productId: p.id, versionId: v.id, customerRef: "customer-a" });
  assert.equal(mayRunSensitive(s, { installId: i.id, action: "external_send" }), false);
  const a = requestApproval(s, { installId: i.id, action: "external_send" });
  assert.equal(mayRunSensitive(s, { installId: i.id, action: "external_send" }), false);
  decideApproval(s, { approvalId: a.id, approve: true, decidedBy: "owner-1" });
  assert.equal(mayRunSensitive(s, { installId: i.id, action: "external_send" }), true);
  assert.equal(mayRunSensitive(s, { installId: i.id, action: "delete_data" }), false);
  assert.throws(() => requestApproval(s, { installId: i.id, action: "read" }), /not_a_sensitive/);
  const trail = auditTrail(s, { installId: i.id });
  assert.deepEqual(trail.map((e) => e.action), ["install_created", "approval_requested", "approval_approved"]);
  const all = auditTrail(s, { productId: p.id });
  assert.ok(all.length >= 5);
  assert.ok(!Object.getOwnPropertyNames(Object.getPrototypeOf(s)).some((m) => /deleteAudit|editAudit/i.test(m)));
});
