// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// Run guard for the ZOZ company agent worker.
//
// The worker calls guardRun(agent) once, before it builds the prompt and before it writes the
// zoz_pro_agent_runs row. The guard resolves the agent's skill from the generated bindings and
// returns the audit record that goes into that row's metadata. It never edits prompt text: the
// worker keeps its roleBrief byte-identical until the owner activates the binding.
//
// A binding that is missing, untested, or whose test evidence does not match the text it would
// run stops the agent. There is no generic fallback.
import { SkillError, resolveAgentSkill, composeAgentInstructions, skillAuditRecord } from "./skill-loader.ts";
/**
 * Resolve the skill for one agent row. Throws SkillError, and the worker must treat that as a
 * stopped run carrying the error code, not as a reason to continue with a generic brief.
 */ export function guardRun(agent, table) {
  const agentKey = typeof agent?.agent_key === "string" ? agent.agent_key.trim() : "";
  if (!agentKey) throw new SkillError("unbound_agent", "Agent row has no agent_key", {
    agent_id: agent?.id ?? null
  });
  const resolved = resolveAgentSkill(agentKey, table);
  if (agent?.id && String(agent.id) !== resolved.agent_id) {
    throw new SkillError("bindings_incomplete", "Agent row id does not match the binding for " + agentKey, {
      agent_key: agentKey,
      row_id: String(agent.id),
      binding_id: resolved.agent_id
    });
  }
  const mode = resolved.state === "enabled" ? "instructions" : "record_only";
  return {
    mode,
    record: skillAuditRecord(agentKey, table),
    prompt_block: mode === "instructions" ? composeAgentInstructions(agentKey, table) : null
  };
}
/** The metadata object the worker merges into the zoz_pro_agent_runs row it already writes. */ export function runMetadata(base, run) {
  return {
    ...base,
    skill: {
      mode: run.mode,
      skill_id: run.record.skill_id,
      skill_version: run.record.skill_version,
      instruction_sha256: run.record.instruction_sha256,
      state: run.record.state,
      shared_skill_ids: run.record.shared_skill_ids,
      registry_version: run.record.registry_version,
      resolved_at: new Date().toISOString()
    }
  };
}
/** A stopped run still has to be visible: the worker records this instead of starting a run. */ export function blockedRunRecord(agent, error) {
  const code = error instanceof SkillError ? error.code : "skill_resolution_failed";
  return {
    agent_key: typeof agent?.agent_key === "string" ? agent.agent_key : null,
    agent_id: agent?.id ?? null,
    status: "blocked",
    error_code: code,
    error_message: error instanceof Error ? error.message : String(error),
    at: new Date().toISOString()
  };
}
/**
 * The load-audit row for one allowed resolution: agent, skill, version, hash, binding and decision.
 * The worker writes it to zoz_pro_skill_load_audit next to the run row, before it calls the model,
 * so a run that never finishes still shows which skill text it was given.
 */ export function loadAuditRow(runId, agent, run, bindingBasis = "role_text_match") {
  return {
    run_id: runId,
    agent_key: run.record.agent_key,
    agent_id: run.record.agent_id ?? agent?.id ?? null,
    skill_id: run.record.skill_id,
    skill_version: run.record.skill_version,
    instruction_sha256: run.record.instruction_sha256,
    binding_basis: bindingBasis,
    decision: "allowed",
    reason: "mode=" + run.mode + ";state=" + run.record.state,
    registry_version: run.record.registry_version
  };
}
/** A stopped run is audited too: no skill text was loaded, and the reason says why. */ export function deniedLoadRow(runId, agent, error) {
  const code = error instanceof SkillError ? error.code : "skill_resolution_failed";
  return {
    run_id: runId,
    agent_key: typeof agent?.agent_key === "string" ? agent.agent_key : "unknown",
    agent_id: agent?.id ?? null,
    skill_id: "none",
    skill_version: null,
    instruction_sha256: null,
    binding_basis: null,
    decision: "denied",
    reason: code,
    registry_version: null
  };
}
