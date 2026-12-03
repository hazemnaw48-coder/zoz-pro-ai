// Named agents and job delegation, owned by ZOZ (store.meta.agents, durable, exported). An agent = a name, the job kinds it may
// take, and optionally the only providers it may use. Delegation is a ZOZ decision recorded on the job (`assignee`) with an event.
// It never bypasses the approval gate: a sensitive job stays gated whoever it is assigned to.
import { killed } from "./kill.js";
const reg = (store) => (store.meta.agents ??= {});
const NAME = /^[a-z][\w-]{1,30}$/;
const OPEN = new Set(["queued", "retry_wait", "awaiting_approval"]);

export function defineAgent(store, { name, kinds, providers = null, enabled = true }) {
  if (!NAME.test(String(name))) throw new Error("invalid_agent_name");
  if (!Array.isArray(kinds) || !kinds.length || kinds.some((k) => typeof k !== "string")) throw new Error("kinds_required");
  if (providers !== null && !(Array.isArray(providers) && providers.every((p) => typeof p === "string"))) throw new Error("invalid_providers");
  reg(store)[name] = { name, kinds: [...new Set(kinds)], providers, enabled: Boolean(enabled) };
  store.event("agent_defined", { agent: name, kinds, providers }); store.touch();
  return reg(store)[name];
}
export const getAgent = (store, name) => reg(store)[name] ?? null;
export const listAgents = (store) => Object.values(reg(store)).map((a) => ({ ...a, killed: killed.agent(store, a.name), open: store.list((j) => j.assignee === a.name && !["succeeded", "failed", "dead_letter", "expired", "unverified"].includes(j.state)).length }));

export function assignJob(store, jobId, agentName, { by = "owner" } = {}) {
  const job = store.get(jobId), agent = getAgent(store, agentName);
  if (!job) return { ok: false, error: "job_not_found" };
  if (!agent) return { ok: false, error: "agent_not_found" };
  if (!agent.enabled) return { ok: false, error: "agent_disabled" };
  if (!agent.kinds.includes(job.kind)) return { ok: false, error: "agent_cannot_take_kind" };
  if (!OPEN.has(job.state)) return { ok: false, error: `job_not_assignable_in_state_${job.state}` };
  const from = job.assignee ?? null; job.assignee = agentName;
  store.event("job_assigned", { jobId, agent: agentName, from, by }); store.touch();
  return { ok: true, jobId, agent: agentName };
}
// Providers a job may use: the assignee's allow-list when set, else any.
export function allowedProviders(store, job) {
  const a = job.assignee ? getAgent(store, job.assignee) : null;
  return a?.providers ?? null;
}
