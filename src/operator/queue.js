// Job store + queue: ids, states, idempotency, leases/timeouts, retries with backoff, dead-letter, worker heartbeat.
import { randomBytes } from "node:crypto";

export const JOB_STATES = [
  "needs_clarification", "awaiting_approval", "queued", "running", "retry_wait",
  "succeeded", "unverified", "failed", "dead_letter", "rejected", "expired", "cancelled",
];
const TERMINAL = new Set(["succeeded", "unverified", "failed", "dead_letter", "rejected", "expired", "cancelled", "needs_clarification"]);
export const isTerminal = (s) => TERMINAL.has(s);

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newCode() {
  const b = randomBytes(6);
  return Array.from(b, (x) => B32[x % B32.length]).join("");
}

export class JobStore {
  constructor({ maxAttempts = 3, timeoutMs = 60_000, backoffBaseMs = 5_000, staleWorkerMs = 120_000 } = {}) {
    this.jobs = new Map();
    this.byIdem = new Map();
    this.workers = new Map();
    this.audit = [];
    this.opts = { maxAttempts, timeoutMs, backoffBaseMs, staleWorkerMs };
    this.seq = 0;
  }
  log(entry) { this.audit.push(entry); }
  findByIdempotency(key) { const id = this.byIdem.get(key); return id ? this.jobs.get(id) : null; }
  create({ tenantId, idempotencyKey, text, klass, kind, kinds, state, now }) {
    if (idempotencyKey && this.byIdem.has(idempotencyKey)) return { job: this.findByIdempotency(idempotencyKey), duplicate: true };
    const id = `J-${String(++this.seq).padStart(4, "0")}`;
    const job = {
      id, tenantId, idempotencyKey, text, klass, kind, kinds: kinds ?? [kind], state,
      attempts: 0, maxAttempts: this.opts.maxAttempts, timeoutMs: this.opts.timeoutMs,
      nextRunAt: now, leaseExpiresAt: null, workerId: null, approval: null,
      result: null, error: null, createdAt: now, updatedAt: now, history: [{ at: now, state }],
    };
    this.jobs.set(id, job);
    if (idempotencyKey) this.byIdem.set(idempotencyKey, id);
    return { job, duplicate: false };
  }
  get(id) { return this.jobs.get(id) ?? null; }
  list(filter = () => true) { return [...this.jobs.values()].filter(filter); }
  setState(job, state, now, extra = {}) {
    Object.assign(job, extra, { state, updatedAt: now });
    job.history.push({ at: now, state, ...(extra.error ? { error: extra.error } : {}) });
    return job;
  }
  heartbeat(workerId, now) {
    this.workers.set(workerId, now);
    for (const j of this.jobs.values()) if (j.state === "running" && j.workerId === workerId) j.leaseExpiresAt = now + j.timeoutMs;
  }
  health(now) {
    const beats = [...this.workers.values()];
    const last = beats.length ? Math.max(...beats) : null;
    return {
      workerSeen: last !== null,
      lastHeartbeatAt: last,
      workerAlive: last !== null && now - last <= this.opts.staleWorkerMs,
      counts: Object.fromEntries(JOB_STATES.map((s) => [s, this.list((j) => j.state === s).length]).filter(([, n]) => n)),
    };
  }
  claim(workerId, now) {
    const ready = this.list((j) => (j.state === "queued" || j.state === "retry_wait") && j.nextRunAt <= now)
      .sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt - b.createdAt)[0];
    if (!ready) return null;
    ready.attempts += 1;
    return this.setState(ready, "running", now, { workerId, leaseExpiresAt: now + ready.timeoutMs });
  }
  // Failure path shared by executor errors and lease timeouts.
  fail(job, error, now, { retryable = true } = {}) {
    if (!retryable) return this.setState(job, "failed", now, { error, workerId: null, leaseExpiresAt: null });
    if (job.attempts >= job.maxAttempts) return this.setState(job, "dead_letter", now, { error, workerId: null, leaseExpiresAt: null });
    const delay = this.opts.backoffBaseMs * 2 ** (job.attempts - 1);
    return this.setState(job, "retry_wait", now, { error, nextRunAt: now + delay, workerId: null, leaseExpiresAt: null });
  }
  // Success is only "succeeded" with non-empty evidence; otherwise "unverified".
  complete(job, result, now) {
    const evidence = Array.isArray(result?.evidence) ? result.evidence.filter((e) => typeof e === "string" && e.trim()) : [];
    const base = { result: { ...result, evidence }, workerId: null, leaseExpiresAt: null, error: null };
    return this.setState(job, evidence.length ? "succeeded" : "unverified", now, base);
  }
  sweep(now) {
    const changed = [];
    for (const j of this.jobs.values()) {
      if (j.state === "running" && j.leaseExpiresAt !== null && j.leaseExpiresAt <= now) {
        this.fail(j, "timeout_or_lost_worker", now); changed.push(j);
      } else if (j.state === "awaiting_approval" && j.approval && j.approval.expiresAt <= now) {
        this.setState(j, "expired", now, { error: "approval_expired" }); changed.push(j);
      }
    }
    return changed;
  }
}
