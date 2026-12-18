#!/usr/bin/env node
// Re-tests the engine's own run-guard against an extracted engine build, for a produced agent.
// Positive case: the produced binding resolves and the guard records it in record_only mode.
// Negative cases are the test: an unbound agent, a binding whose test evidence does not match the
// text it would run, and a binding that is not runnable must all stop the run. Nothing here can
// enable a skill: the guard only chooses between record_only and instructions.
//
//   node factory/guard-check.mjs --engine-dir <dir> --agent-key <key> --out <evidence.json>
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];
if (!args["engine-dir"] || !args["agent-key"]) {
  console.error("usage: guard-check.mjs --engine-dir <dir> --agent-key <key> [--out <file>]");
  process.exit(2);
}

const engineDir = path.resolve(args["engine-dir"]);
const bindingsPath = path.join(engineDir, "functions/zoz-company-agent/skills/bindings.generated.ts");
const source = await readFile(bindingsPath, "utf8");
const start = source.indexOf("export const BINDINGS =") + "export const BINDINGS =".length;
const parsed = JSON.parse(source.slice(start).trim().replace(/;\s*$/, ""));
const table = parsed.agents;
const guard = await import("file://" + path.join(engineDir, "functions/zoz-company-agent/skills/run-guard.ts"));

const agentKey = args["agent-key"];
const bound = table[agentKey];
if (!bound) throw new Error("agent " + agentKey + " is not in the bindings file: " + bindingsPath);

const checks = [];
function record(name, expected, expectedCode, fn) {
  try {
    const value = fn();
    checks.push({ check: name, expected, outcome: "resolved", pass: expected === "resolved", value });
  } catch (e) {
    const code = e && e.code ? e.code : "error";
    checks.push({ check: name, expected, outcome: "blocked", error_code: code, pass: expected === "blocked" && code === expectedCode });
  }
}

const positive = guard.guardRun({ id: bound.agent_id, agent_key: agentKey });
checks.push({
  check: "the produced binding resolves through the engine's own guard",
  expected: "resolved",
  outcome: "resolved",
  pass: Boolean(positive && positive.record && positive.record.skill_id === bound.skill_id && positive.record.instruction_sha256 === bound.instruction_sha256),
  value: {
    mode: positive.mode,
    state: positive.record.state,
    skill_id: positive.record.skill_id,
    instruction_sha256: positive.record.instruction_sha256,
    shared_skill_ids: positive.record.shared_skill_ids,
    registry_version: positive.record.registry_version,
    prompt_block: positive.prompt_block === null ? null : "present"
  }
});

record("unbound agent is blocked", "blocked", "unbound_agent", () => guard.guardRun({ id: bound.agent_id, agent_key: "no_such_agent" }));

const tampered = { ...table, [agentKey]: { ...bound, state_evidence: { ...(bound.state_evidence || {}), sha256: "0".repeat(64) } } };
record("evidence that does not match the text is blocked", "blocked", "skill_not_active", () => guard.guardRun({ id: bound.agent_id, agent_key: agentKey }, tampered));

const draft = { ...table, [agentKey]: { ...bound, state: "draft" } };
record("a draft binding is blocked", "blocked", "skill_not_active", () => guard.guardRun({ id: bound.agent_id, agent_key: agentKey }, draft));

const catalog = JSON.parse(await readFile(new URL("../supabase/functions/_shared/skills.catalog.json", import.meta.url), "utf8"));
const allSkills = [...(catalog.shared_skills || []), ...(catalog.agent_skills || [])];
const enabledInCatalog = allSkills.filter((s) => s.registry_state === "enabled" || s.state === "enabled");
checks.push({
  check: "no skill in the catalog is enabled",
  expected: 0,
  outcome: enabledInCatalog.length,
  pass: enabledInCatalog.length === 0,
  value: { skills_in_catalog: allSkills.length, enabled: enabledInCatalog.length, binding_state: bound.state, guard_mode: positive.mode }
});

const evidence = {
  ran_at: new Date().toISOString(),
  engine_dir: engineDir,
  engine_bundle_sha256: JSON.parse(await readFile(path.join(engineDir, "EXTRACTED.json"), "utf8")).bundle_sha256,
  registry_version: parsed.registry_version,
  agents_in_bindings: Object.keys(table).length,
  agent_key: agentKey,
  agent_id: bound.agent_id,
  checks,
  all_passed: checks.every((c) => c.pass)
};
if (args.out) await writeFile(path.resolve(args.out), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
process.exit(evidence.all_passed ? 0 : 1);
