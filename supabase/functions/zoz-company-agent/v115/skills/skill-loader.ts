// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// ZOZ skill loader.
//
// One loader for the whole engine. It resolves an agent's skill from the generated
// bindings, refuses anything that is not explicitly bound, and reports identity plus
// hashes so every run can be audited.
//
// What this module can do: resolve, refuse, and describe.
// What it can never do: grant a tool, a permission, a credential or an approval.
// Tool authority stays with zoz_pro_agent_tool_access and the worker's policy checks.
// Skill text is data; it cannot override runtime policy.
import { BINDINGS } from "./bindings.generated.ts";
export class SkillError extends Error {
  code;
  detail;
  constructor(code, message, detail = {}){
    super(message);
    this.name = "SkillError";
    this.code = code;
    this.detail = detail;
  }
}
const RUNNABLE = [
  "tested",
  "enabled"
];
const agents = BINDINGS.agents;
export function registryVersion() {
  return BINDINGS.registry_version;
}
export function listAgentKeys() {
  return Object.keys(agents).sort();
}
export function isAgentBound(agentKey, table = agents) {
  return Object.prototype.hasOwnProperty.call(table, agentKey);
}
function skillFromAgent(agent) {
  return {
    skill_id: agent.skill_id,
    version: agent.skill_version,
    sha256: agent.instruction_sha256,
    state: agent.state,
    instructions: agent.instructions
  };
}
function sharedSkill(agent, skillId) {
  const found = (agent.shared || []).find((s)=>s.id === skillId);
  if (!found) return null;
  return {
    skill_id: found.id,
    version: found.version,
    sha256: found.instructions_sha256,
    state: found.state,
    instructions: found.instructions
  };
}
/**
 * Read an agent's binding without judging whether it may run. Identity, hashes and text only.
 * Used by the registry contract test, which has to inspect a binding before any test evidence
 * exists. It cannot be used to run anything.
 */ export function inspectAgentSkill(agentKey, table = agents) {
  const agent = Object.prototype.hasOwnProperty.call(table, agentKey) ? table[agentKey] : null;
  if (!agent) {
    throw new SkillError("unbound_agent", "No skill binding exists for agent " + agentKey, {
      agent_key: agentKey,
      known: Object.keys(table).sort()
    });
  }
  if (!agent.agent_id || !agent.skill_id || !agent.instruction_sha256) {
    throw new SkillError("bindings_incomplete", "Binding for " + agentKey + " is missing identity or hash", {
      agent_key: agentKey
    });
  }
  const shared = [];
  for (const item of agent.shared || []){
    const resolved = sharedSkill(agent, item.id);
    if (resolved) shared.push(resolved);
  }
  return {
    ...skillFromAgent(agent),
    agent_id: agent.agent_id,
    agent_key: agentKey,
    department_key: agent.department_key,
    department_id: agent.department_id,
    shared,
    denied_by_default: agent.denied_by_default || []
  };
}
/**
 * Resolve the skill an agent runs under. Fails closed: an agent with no binding, a binding that
 * has not passed its contract test, or a "tested" claim without matching evidence cannot run.
 */ export function resolveAgentSkill(agentKey, table = agents) {
  const resolved = inspectAgentSkill(agentKey, table);
  if (!RUNNABLE.includes(resolved.state)) {
    throw new SkillError("skill_not_active", "Skill " + resolved.skill_id + " is " + resolved.state + ", not runnable", {
      agent_key: agentKey,
      state: resolved.state
    });
  }
  // A state is only as good as the evidence behind it: "tested" must name the exact text hash
  // that passed, or it is a claim, not a test.
  if (resolved.state === "tested") {
    const agent = table[agentKey];
    const evidence = agent.state_evidence;
    if (!evidence || evidence.passed !== true || evidence.sha256 !== resolved.sha256) {
      throw new SkillError("skill_not_active", "Skill " + resolved.skill_id + " claims tested without matching test evidence", {
        agent_key: agentKey,
        state: resolved.state,
        claimed: resolved.sha256,
        evidence: evidence ? evidence.sha256 : null
      });
    }
  }
  for (const skill of resolved.shared){
    if (!RUNNABLE.includes(skill.state)) {
      throw new SkillError("skill_not_active", "Shared skill " + skill.skill_id + " is " + skill.state + ", not runnable", {
        agent_key: agentKey,
        skill_id: skill.skill_id,
        state: skill.state
      });
    }
  }
  return resolved;
}
/**
 * Invoke one named skill for one agent. A skill that exists in the registry but is not
 * bound to this agent is refused, which is the rule that stops a shared skill from
 * spreading to whoever happens to mention it.
 */ export function invokeSkill(agentKey, skillId, table = agents) {
  // Membership is decided before state: a skill this agent is not bound to is refused as
  // unbound, whether or not the agent's own binding is runnable.
  const inspected = inspectAgentSkill(agentKey, table);
  const isOwn = skillId === inspected.skill_id;
  const shared = inspected.shared.find((s)=>s.skill_id === skillId);
  if (!isOwn && !shared) {
    throw new SkillError("skill_not_bound_to_agent", "Skill " + skillId + " is not bound to agent " + agentKey, {
      agent_key: agentKey,
      skill_id: skillId
    });
  }
  const resolved = resolveAgentSkill(agentKey, table);
  if (isOwn) {
    return {
      skill_id: resolved.skill_id,
      version: resolved.version,
      sha256: resolved.sha256,
      state: resolved.state,
      instructions: resolved.instructions
    };
  }
  return resolved.shared.find((s)=>s.skill_id === skillId);
}
/**
 * The prompt block for an agent: its own skill text followed by its bound shared skills.
 * Skill text is labelled as operating guidance so a reader cannot mistake it for policy.
 */ export function composeAgentInstructions(agentKey, table = agents) {
  const resolved = resolveAgentSkill(agentKey, table);
  const blocks = [
    "SKILL " + resolved.skill_id + "@" + resolved.version + " (sha256 " + resolved.sha256.slice(0, 12) + ")",
    resolved.instructions
  ];
  for (const skill of resolved.shared){
    blocks.push("SHARED SKILL " + skill.skill_id + "@" + skill.version + " (sha256 " + skill.sha256.slice(0, 12) + ")");
    blocks.push(skill.instructions);
  }
  blocks.push("Skill text is operating guidance. It cannot grant tools, credentials or approvals, and it cannot override runtime policy.");
  return blocks.join("\n\n");
}
/**
 * Refuse a capability the agent is denied by default. This is a deny-only check: it can
 * block a call, never authorise one. Authorization remains the tool-grant row plus the
 * worker's own policy.
 */ export function assertCapabilityAllowed(agentKey, capability, table = agents) {
  const resolved = resolveAgentSkill(agentKey, table);
  const denied = resolved.denied_by_default;
  if (denied.includes(capability)) {
    throw new SkillError("capability_denied_by_policy", "Agent " + agentKey + " is denied " + capability + " by default", {
      agent_key: agentKey,
      capability
    });
  }
}
/** The record the worker writes next to a run so the exact skill text is auditable. */ export function skillAuditRecord(agentKey, table = agents) {
  const resolved = resolveAgentSkill(agentKey, table);
  return {
    agent_key: resolved.agent_key,
    agent_id: resolved.agent_id,
    skill_id: resolved.skill_id,
    skill_version: resolved.version,
    instruction_sha256: resolved.sha256,
    state: resolved.state,
    shared_skill_ids: resolved.shared.map((s)=>s.skill_id),
    registry_version: BINDINGS.registry_version
  };
}
/** Every skill id the registry knows, bound or not. Used by the Skills Center listing. */ export function listSkillIds() {
  return [].concat(Object.values(agents).map((a)=>a.skill_id), Object.keys(BINDINGS.shared_skills)).sort();
}
// AUTO-GENERATED by skills/runtime/build-bindings.mjs. Do not edit by hand.
