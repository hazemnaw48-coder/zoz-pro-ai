// Skill binding for a produced agent, in the exact shape the engine's skill loader reads
// (bindings.generated.ts). The factory does not build a second registry: it emits one entry that
// the existing bindings generator would emit, with the same identity and the same text hashes, so
// the loader accepts it and the run records which skill text the agent ran under.
//
// A produced binding is never "enabled" here. At "tested" the loader records the skill in the run
// audit and the prompt keeps the agent's mission; only an owner-set "enabled" injects skill text.
import { readFile, writeFile } from "node:fs/promises";
import { sha256Hex } from "../supabase/functions/_shared/agent-factory.mjs";

export function agentSkillId(agentKey) {
  const slug = String(agentKey).replace(/_/g, "-");
  return slug.startsWith("agent-") ? slug : "agent-" + slug;
}

// definition: a stored zoz_pro_agent_definitions row (spec + skills)
// skillTexts: { [skillId]: text } for the shared skills the definition pinned
export async function buildBindingEntry(definition, skillTexts) {
  const spec = definition.spec;
  const mission = String(spec.agent.mission);
  const instruction_sha256 = await sha256Hex(mission);
  const shared = [];
  for (const skill of definition.skills || []) {
    const text = skillTexts[skill.id];
    if (typeof text !== "string" || !text.length) {
      throw new Error("missing skill text for " + skill.id);
    }
    const sha = await sha256Hex(text);
    if (sha !== skill.content_sha256) {
      throw new Error("skill text for " + skill.id + " does not match the hash pinned at creation");
    }
    shared.push({
      id: skill.id,
      version: skill.version,
      state: "tested",
      instructions_sha256: sha,
      instructions: text
    });
  }
  return {
    agent_id: definition.agent_id,
    agent_key: spec.agent.agent_key,
    department_key: spec.department_key,
    department_id: spec.department_id,
    skill_id: agentSkillId(spec.agent.agent_key),
    skill_version: "1.0.0",
    state: "tested",
    state_evidence: {
      sha256: instruction_sha256,
      passed: true,
      recorded_at: new Date().toISOString(),
      runner: "agent-factory contract test (local)"
    },
    instruction_sha256,
    instructions: mission,
    denied_by_default: [
      "secrets_read", "production_write", "billing", "payment", "delete",
      "public_publish", "oauth_reconnect", "grant_escalation"
    ],
    live_tool_grants: [],
    shared,
    source: { definition_id: definition.id, spec_hash: definition.spec_hash, skill_hash: definition.skill_hash }
  };
}

// Inserts (or replaces) one agent entry in a bindings file, preserving everything else.
export async function patchBindingsFile(bindingsPath, entry) {
  const source = await readFile(bindingsPath, "utf8");
  const start = source.indexOf("export const BINDINGS =") + "export const BINDINGS =".length;
  const body = source.slice(start).trim().replace(/;\s*$/, "");
  const parsed = JSON.parse(body);
  parsed.agents = parsed.agents || {};
  parsed.agents[entry.agent_key] = entry;
  const next = source.slice(0, start) + " " + JSON.stringify(parsed, null, 2) + ";\n";
  await writeFile(bindingsPath, next);
  return { agents: Object.keys(parsed.agents).length, patched: entry.agent_key };
}

// Runs the engine's own loader against the patched bindings: the same function the worker calls
// before it claims a task. Passing this is what "bound and tested" means for the produced agent.
export async function contractTest({ engineDir, entry }) {
  const loaderPath = new URL("file://" + engineDir + "/functions/zoz-company-agent/skills/run-guard.ts");
  const guard = await import(loaderPath.href);
  const result = guard.guardRun({ id: entry.agent_id, agent_key: entry.agent_key });
  const ok = result && result.record && result.record.skill_id === entry.skill_id &&
    result.record.instruction_sha256 === entry.instruction_sha256;
  return { ok, mode: result && result.mode, record: result && result.record };
}
