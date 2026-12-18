#!/usr/bin/env node
// Executes the deployed edge function locally and proves the authorization path, not just its code:
// no session -> 401, another user's session -> 403, owner -> allowed, missing approval_ref -> 422.
//
//   node factory/function-smoke.mjs --store <file> --function-dir <dir> --out <evidence.json>
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadFunction } from "./local-engine/function-harness.mjs";

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];

const store = JSON.parse(await readFile(path.resolve(args.store), "utf8"));
const ownerId = "00000000-0000-4000-8000-000000000001";
const ownerEmail = "owner@local.invalid";
const { call, db } = await loadFunction({ functionDir: path.resolve(args["function-dir"]), store, ownerId, ownerEmail });

const checks = [];
async function check(name, expected, run) {
  const result = await run();
  checks.push({ check: name, expected, got: result.status, pass: result.status === expected, body: result.body });
  return result;
}

await check("no session -> 401", 401, () => call({ body: { action: "status" } }));
await check("another user's session -> 403", 403, () => call({ body: { action: "status" }, token: "intruder-token" }));
const status = await check("owner session -> 200", 200, () => call({ body: { action: "status" }, token: "owner-token" }));
await check("create with another user's session -> 403", 403, () => call({
  token: "intruder-token",
  body: { action: "create", request: { request_ar: "طلب غير مصرح به لإنشاء وكيل داخل النظام", department_key: "operations", agent_key: "intruder_agent", name_ar: "وكيل", role_title: "دور", mission: "x".repeat(220), skills: ["qa-engineer"] } }
}));
await check("create with a short mission -> 422", 422, () => call({
  token: "owner-token",
  body: { action: "create", request: { request_ar: "أريد وكيلًا يساعد قسم العمليات في مراجعة مواصفات الوكلاء الجديدة قبل تفعيلها ويكتب ملاحظاته بالعربية.", department_key: "operations", agent_key: "smoke_test_agent", name_ar: "وكيل اختبار الدخان", role_title: "وكيل اختبار", mission: "قصير جدًا", skills: ["qa-engineer"] } }
}));
const created = await check("create with owner session -> 200", 200, () => call({
  token: "owner-token",
  body: { action: "create", request: { request_ar: "أريد وكيلًا يساعد قسم العمليات في مراجعة مواصفات الوكلاء الجديدة قبل تفعيلها ويكتب ملاحظاته بالعربية.", department_key: "operations", agent_key: "smoke_test_agent", name_ar: "وكيل اختبار الدخان", role_title: "وكيل اختبار", mission: "راجع أي مواصفة وكيل جديدة قبل التفعيل، وتأكد من وضوح الاسم والدور، وأن التعليمات تحدد المخرجات والحدود وطريقة الإبلاغ، وأن كل مهارة مذكورة مصحوبة ببصمة محتوى مطابقة في سجل المهارات، وأن مستوى الاستقلالية ضمن المسموح، وأنه لا توجد صلاحيات محظورة. اكتب حكمًا عربيًا واضحًا مع قائمة النواقص وإصلاح لكل نقص، ولا تمنح صلاحيات ولا تفعّل مهارة ولا تنشر شيئًا.", skills: ["qa-engineer"], autonomy_level: "bounded_autonomy" } }
}));
await check("activate without approval_ref -> 422", 422, () => call({
  token: "owner-token",
  body: { action: "activate", definition_id: created.body && created.body.definition_id }
}));
await check("activate with another user's session -> 403", 403, () => call({
  token: "intruder-token",
  body: { action: "activate", definition_id: created.body && created.body.definition_id, approval_ref: "not the owner" }
}));

const evidence = {
  ran_at: new Date().toISOString(),
  function: "zoz-agent-factory",
  owner_identity_source: "verified JWT (auth/v1/user), never the request body",
  checks: checks.map((c) => ({ check: c.check, expected: c.expected, got: c.got, pass: c.pass })),
  rows_written_in_local_db: {
    definitions: (db.tables.zoz_pro_agent_definitions || []).length,
    agents: (db.tables.zoz_pro_company_agents || []).length
  },
  refused_writes: checks.filter((c) => c.expected >= 400 && c.got === c.expected).length,
  all_passed: checks.every((c) => c.pass)
};
if (args.out) await writeFile(path.resolve(args.out), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
process.exit(evidence.all_passed ? 0 : 1);
