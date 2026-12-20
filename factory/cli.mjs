#!/usr/bin/env node
// Agent factory CLI — creates, activates and queues work for a produced agent against the local
// store (safe environment). It uses the same module the edge function uses, so a definition that
// passes here passes the deployed path with the same rules.
//
//   node factory/cli.mjs create   --store <file> --request <request.json>
//   node factory/cli.mjs activate --store <file> --definition <id> --approval-ref "<text>"
//   node factory/cli.mjs task     --store <file> --definition <id> --title "<ar>" --objective "<ar>"
//   node factory/cli.mjs show     --store <file> --definition <id>
//   node factory/cli.mjs verify   --file <path>
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createAgent, activateAgent, reviseAgent, validateRequest, sha256Hex, canonicalJson } from "../supabase/functions/_shared/agent-factory.mjs";
import { createLocalStore } from "./local-store.mjs";

const argv = process.argv.slice(2);
const command = argv[0];
const args = {};
for (let i = 1; i < argv.length; i++) if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];

const catalogPath = new URL("../supabase/functions/_shared/skills.catalog.json", import.meta.url);
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));

if (!args.store && command !== "verify") {
  console.error("--store is required");
  process.exit(2);
}
const store = args.store ? createLocalStore({ file: path.resolve(args.store) }) : null;

async function ctx() {
  return { catalog, departments: await store.listDepartments(), agents: await store.listAgents() };
}

if (command === "seed-department") {
  const row = JSON.parse(await readFile(path.resolve(args.file), "utf8"));
  const existing = await store.getDepartmentByKey(row.department_key);
  if (existing) {
    console.log(JSON.stringify({ ok: true, existing: true, department: existing }, null, 2));
    process.exit(0);
  }
  const created = await store.insertDepartment(row);
  console.log(JSON.stringify({ ok: true, department: created }, null, 2));
  process.exit(0);
}

if (command === "create") {
  const request = JSON.parse(await readFile(path.resolve(args.request), "utf8"));
  const result = await createAgent({ request, ctx: await ctx(), store });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === "validate") {
  const request = JSON.parse(await readFile(path.resolve(args.request), "utf8"));
  const result = validateRequest(request, await ctx());
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === "revise") {
  const request = JSON.parse(await readFile(path.resolve(args.request), "utf8"));
  const result = await reviseAgent({ definition_id: args.definition, request, store, ctx: await ctx() });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === "activate") {
  const result = await activateAgent({ definition_id: args.definition, approval_ref: args["approval-ref"], store, ctx: await ctx() });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === "show") {
  const definition = await store.getDefinition(args.definition);
  console.log(JSON.stringify(definition, null, 2));
  process.exit(definition ? 0 : 1);
}

if (command === "task") {
  const definition = await store.getDefinition(args.definition);
  if (!definition) {
    console.error("definition not found");
    process.exit(1);
  }
  const agent = await store.getAgentById(definition.agent_id);
  if (!agent || agent.status !== "active") {
    console.error("agent is not active; activate it first (owner approval_ref required)");
    process.exit(1);
  }
  const task = await store.insertTask({
    title: args.title || "مهمة اختبار",
    objective: args.objective || "",
    department_id: agent.department_id,
    assigned_agent_id: agent.id,
    priority: Number(args.priority || 100),
    status: "queued",
    approval_required: false,
    cost_limit: 0,
    input: {
      task_type: "agent_factory_test",
      agent_definition_id: definition.id,
      agent_definition_spec_hash: definition.spec_hash,
      owner_authorized_internal_work: true,
      external_actions_authorized: false,
      ...(args.input ? JSON.parse(await readFile(path.resolve(args.input), "utf8")) : {})
    }
  });
  console.log(JSON.stringify({ ok: true, task_id: task.id, agent_id: agent.id, department_id: agent.department_id }, null, 2));
  process.exit(0);
}

if (command === "verify") {
  const content = await readFile(path.resolve(args.file));
  console.log(JSON.stringify({ file: path.resolve(args.file), bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") }, null, 2));
  process.exit(0);
}

if (command === "hash-spec") {
  const spec = JSON.parse(await readFile(path.resolve(args.file), "utf8"));
  console.log(JSON.stringify({ spec_hash: await sha256Hex(canonicalJson(spec)) }, null, 2));
  process.exit(0);
}

console.error("unknown command: " + command);
process.exit(2);
