// Provider Adapter layer. ZOZ owns the task, queue, state and decisions; a provider only EXECUTES one task and returns a result.
// Adapter contract: { id, label, kinds: string[], priority: number (lower first), invoke(job, {signal}) -> {ok, evidence?, error?, retryable?} }.
// Instinct and any model/agent engine are just adapters. Nothing in queue/operator/scheduler imports an Instinct module.
// Policy per provider: timeoutMs, retries (extra attempts inside one call, retryable errors only), circuit breaker
// (open after `failureThreshold` consecutive failures, half-open after `cooldownMs`).
import { killed } from "./kill.js";
import { allowedProviders, getAgent } from "./agents.js";

export const DEFAULT_POLICY = { timeoutMs: 60_000, retries: 1, retryDelayMs: 200, failureThreshold: 3, cooldownMs: 30_000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createProviderRegistry({ store, budget = null, clock = () => Date.now(), policy = {} } = {}) {
  const providers = new Map(), circuits = new Map();
  const circuit = (id) => circuits.get(id) ?? circuits.set(id, { failures: 0, openedAt: null, state: "closed" }).get(id);
  const pol = (p) => ({ ...DEFAULT_POLICY, ...policy, ...(p.policy ?? {}) });
  function register(p) {
    if (!p?.id || typeof p.invoke !== "function" || !Array.isArray(p.kinds)) throw new Error("invalid_provider");
    providers.set(p.id, { priority: 100, ...p });
    return api;
  }
  function circuitAllows(p) {
    const c = circuit(p.id);
    if (c.state === "open") { if (clock() - c.openedAt >= pol(p).cooldownMs) { c.state = "half_open"; store.event("circuit_half_open", { provider: p.id }); } else return false; }
    return true;
  }
  const onSuccess = (p) => { const c = circuit(p.id); if (c.state !== "closed") store.event("circuit_closed", { provider: p.id }); Object.assign(c, { failures: 0, state: "closed", openedAt: null }); };
  function onFailure(p, why) {
    const c = circuit(p.id); c.failures += 1;
    if (c.state === "half_open" || c.failures >= pol(p).failureThreshold) { if (c.state !== "open") store.event("circuit_open", { provider: p.id, why: String(why).slice(0, 80) }); Object.assign(c, { state: "open", openedAt: clock() }); }
  }
  function candidates(kind) {
    return [...providers.values()].filter((p) => p.kinds.includes(kind)).sort((a, b) => a.priority - b.priority);
  }
  async function attempt(p, job) {
    const { timeoutMs, retries, retryDelayMs } = pol(p);
    let last;
    for (let i = 0; i <= retries; i++) {
      const ac = new AbortController(); let t;
      const t0 = Date.now();
      try {
        last = await Promise.race([Promise.resolve(p.invoke(job, { signal: ac.signal })),
          new Promise((_, rej) => { t = setTimeout(() => { ac.abort(); rej(new Error("provider_timeout")); }, timeoutMs); })]);
      } catch (e) { last = { ok: false, error: String(e?.message ?? e).slice(0, 120), retryable: true, thrown: true }; }
      finally { clearTimeout(t); }
      store.event("provider_call", { jobId: job.id, provider: p.id, ok: Boolean(last?.ok), ms: Date.now() - t0, try: i + 1 });
      if (last?.ok || last?.retryable === false) return last;     // success, or a task-level (non-provider) failure
      if (i < retries) await sleep(retryDelayMs * 2 ** i);
    }
    return last;
  }
  // Pick providers in priority order; skip killed, circuit-open and over-budget ones; fail over on provider failure.
  async function execute(job) {
    const skipped = [];
    if (job.assignee) {
      const a = getAgent(store, job.assignee);
      if (!a || !a.enabled || !a.kinds.includes(job.kind)) return { ok: false, retryable: false, error: `assignee_invalid:${job.assignee}` };
    }
    const allow = allowedProviders(store, job);
    for (const p of candidates(job.kind)) {
      if (allow && !allow.includes(p.id)) continue;
      if (killed.provider(store, p.id)) { skipped.push(`${p.id}:killed`); continue; }
      if (!circuitAllows(p)) { skipped.push(`${p.id}:circuit_open`); continue; }
      if (p.available && !(await p.available())) { skipped.push(`${p.id}:unavailable`); continue; }
      const b = budget?.reserve(p.id, { units: p.unitsPerCall ?? 0, paymentCents: p.paymentCentsPerCall ?? 0 });
      if (b && !b.ok) { skipped.push(`${p.id}:${b.reason}`); continue; }
      const r = await attempt(p, job);
      if (r?.ok) { onSuccess(p); return { ...r, provider: p.id, evidence: [...(r.evidence ?? []), `provider: ${p.id}`] }; }
      if (r?.retryable === false) { onSuccess(p); return { ...r, provider: p.id }; }   // the task itself is invalid; another provider would not help
      onFailure(p, r?.error);
      skipped.push(`${p.id}:failed(${String(r?.error ?? "").slice(0, 40)})`);
      store.event("provider_failover", { jobId: job.id, from: p.id });
    }
    return { ok: false, retryable: true, error: `no_provider_available${job.assignee ? " for agent " + job.assignee : ""} [${skipped.join(", ") || "none_registered_for_" + job.kind}]` };
  }
  const api = { register, execute, candidates,
    status: () => [...providers.values()].map((p) => ({ id: p.id, label: p.label ?? p.id, kinds: p.kinds, priority: p.priority, killed: killed.provider(store, p.id), circuit: { ...circuit(p.id) } })) };
  return api;
}

// The local engine: ZOZ's own real safe executors (node --test, repo reads, static analysis...) as a provider.
export function createLocalEngineProvider(executors, { id = "local-executor", priority = 50 } = {}) {
  return { id, label: "ZOZ local executors (real, in-process)", kinds: Object.keys(executors), priority,
    invoke: (job, ctx) => executors[job.kind](job, ctx) };
}

// Instinct as an optional, detachable assistive provider. The transport is injected: this repo has NO live Instinct bridge,
// so unless the owner configures one, Instinct is simply not registered. Tests use a clearly labelled contract stub.
export function createInstinctProvider(transport, { id = "instinct", kinds = ["analyze", "report", "status"], priority = 10 } = {}) {
  if (typeof transport !== "function") throw new Error("instinct_transport_required");
  return { id, label: "Instinct (assistive, detachable)", kinds, priority, invoke: (job, ctx) => transport(job, ctx) };
}
