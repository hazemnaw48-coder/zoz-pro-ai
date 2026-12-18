#!/usr/bin/env node
// Binds a produced agent's skills in an extracted engine build and runs the engine's own run-guard
// against the result. This is the local equivalent of regenerating bindings.generated.ts and
// deploying the engine; in production that regeneration + deploy is a separate owner-approved step.
//
//   node factory/bind-skills.mjs --store <file> --definition <id> --engine-dir <dir> \
//     --skills-dir <dir> --out <evidence.json>
//
// --skills-dir holds one file per bound skill id: <skill-id>.md
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createLocalStore } from "./local-store.mjs";
import { buildBindingEntry, patchBindingsFile, contractTest } from "./bindings.mjs";

const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];

const store = createLocalStore({ file: path.resolve(args.store) });
const definition = await store.getDefinition(args.definition);
if (!definition) throw new Error("definition not found");

const skillTexts = {};
for (const skill of definition.skills || []) {
  skillTexts[skill.id] = await readFile(path.join(args["skills-dir"], skill.id + ".md"), "utf8");
}

const entry = await buildBindingEntry(definition, skillTexts);
const bindingsPath = path.join(args["engine-dir"], "functions/zoz-company-agent/skills/bindings.generated.ts");
const patched = await patchBindingsFile(bindingsPath, entry);
const test = await contractTest({ engineDir: path.resolve(args["engine-dir"]), entry });

const evidence = {
  bound_at: new Date().toISOString(),
  definition_id: definition.id,
  agent_key: entry.agent_key,
  agent_id: entry.agent_id,
  skill_id: entry.skill_id,
  state: entry.state,
  instruction_sha256: entry.instruction_sha256,
  shared: entry.shared.map((s) => ({ id: s.id, version: s.version, instructions_sha256: s.instructions_sha256 })),
  skill_hash: definition.skill_hash,
  agents_in_bindings_after_patch: patched.agents,
  contract_test: test
};
if (args.out) await writeFile(path.resolve(args.out), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
process.exit(test.ok ? 0 : 1);
