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
    this.processed = new Set();
    this.outbox = [];
    this.meta = {};
    this.events = [];
    this.eventSeq = 0;
    this.listeners = [];   // in-memory event subscribers (not persisted)
    this.onChange = null;
    this.opts = { maxAttempts, timeoutMs, backoffBaseMs, staleWorkerMs };
    this.seq = 0;
  }
  touch() { if (this.onChange) this.onChange(this); }
  log(entry) { this.audit.push(entry); if (this.audit.length > 2000) this.audit.splice(0, this.audit.length - 2000); this.touch(); }
  // Append-only event feed (what an external reader polls). Never carries message text or approval codes.
  event(type, data = {}, ts = Date.now()) {
    const e = { seq: ++this.eventSeq, ts, type, ...data };
    this.events.push(e);
    for (const f of this.listeners) { try { f(e); } catch {} }
    if (this.events.length > 5000) this.events.splice(0, this.events.length - 5000);
    this.touch();
    return e;
  }
  isProcessed(key) { return this.processed.has(key); }
  markProcessed(key) { this.processed.add(key); if (this.processed.size > 50_000) this.processed.delete(this.processed.values().next().value); this.touch(); }
  pushOutbox(entry) { this.outbox.push(entry); if (this.outbox.length > 500) this.outbox.shift(); this.touch(); }
  snapshot() {
    return { version: 1, seq: this.seq, jobs: [...this.jobs.values()], workers: [...this.workers], audit: this.audit,
      processed: [...this.processed], outbox: this.outbox, meta: this.meta, events: this.events, eventSeq: this.eventSeq };
  }
  restore(s) {
    if (!s || s.version !== 1) throw new Error("unsupported_snapshot");
    this.seq = s.seq; this.jobs = new Map(s.jobs.map((j) => [j.id, j]));
    this.byIdem = new Map(s.jobs.filter((j) => j.idempotencyKey).map((j) => [j.idempotencyKey, j.id]));
    this.workers = new Map(s.workers); this.audit = s.audit; this.processed = new Set(s.processed);
    this.outbox = s.outbox; this.meta = s.meta ?? {}; this.events = s.events ?? []; this.eventSeq = s.eventSeq ?? 0;
    return this;
  }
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
    this.event("job_created", { jobId: id, kind, state });
    return { job, duplicate: false };
  }
  get(id) { return this.jobs.get(id) ?? null; }
  list(filter = () => true) { return [...this.jobs.values()].filter(filter); }
  setState(job, state, now, extra = {}) {
    Object.assign(job, extra, { state, updatedAt: now });
    job.history.push({ at: now, state, ...(extra.error ? { error: extra.error } : {}) });
    this.event("job_state", { jobId: job.id, kind: job.kind, state, attempts: job.attempts, ...(extra.error ? { error: String(extra.error).slice(0, 120) } : {}) });   // event ts = real wall clock (measured), not the drain clock
    return job;
  }
  heartbeat(workerId, now) {
    this.workers.set(workerId, now);
    for (const j of this.jobs.values()) if (j.state === "running" && j.workerId === workerId) j.leaseExpiresAt = now + j.timeoutMs;
    this.touch();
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
  workerList(now) { return [...this.workers].map(([id, at]) => ({ id, lastBeatAt: at, alive: now - at <= this.opts.staleWorkerMs })); }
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
