// ZOZ -> consumer notification outbox (event-driven, at-least-once). A ZOZ event (job finished, approval needed, ops alert) becomes a
// signed, idempotent notification. Delivery is either PUSH through an injected transport or PULL (the consumer leases items on its own
// schedule). The consumer must ACK explicitly (with a result); unacked items are redelivered, then dead-lettered after maxAttempts, and can be
// replayed. Honest limits: pull latency = the consumer's poll interval; nothing here is an instant push into Instinct or ChatGPT.
// Durable in store.meta.notify (survives restart, exported). Payloads never carry command text or approval codes.
import { createHmac, timingSafeEqual } from "node:crypto";

const J_TERMINAL = new Set(["succeeded", "failed", "dead_letter", "unverified", "expired", "rejected"]);
const sign = (secret, id, createdAt, body) => "sha256=" + createHmac("sha256", secret).update(`${id}.${createdAt}.${body}`).digest("hex");
export function verifyNotification(secret, n) {
  if (!secret || typeof n?.sig !== "string" || !/^sha256=[a-f0-9]{64}$/.test(n.sig)) return false;
  const a = Buffer.from(n.sig.slice(7), "hex"), b = Buffer.from(sign(secret, n.id, n.createdAt, n.body).slice(7), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createNotifier(store, { secret, maxAttempts = 5, backoffBaseMs = 2000, ackTimeoutMs = 30_000, consumerAliveMs = 120_000 } = {}) {
  if (!secret) throw new Error("notify_secret_required");
  const st = () => (store.meta.notify ??= { seq: 0, items: [], consumer: null });
  const wire = (it) => ({ id: it.id, type: it.type, createdAt: it.createdAt, body: it.body, sig: it.sig, attempt: it.attempts });
  function enqueue(type, payload, dedupeKey, now = Date.now()) {
    const s = st(); const hit = s.items.find((i) => i.dedupeKey === dedupeKey);
    if (hit) return { item: hit, duplicate: true };
    const id = `N-${String(++s.seq).padStart(5, "0")}`, body = JSON.stringify(payload);
    const it = { id, type, dedupeKey, createdAt: now, body, sig: sign(secret, id, now, body), state: "pending", attempts: 0, nextAttemptAt: now, ackDeadline: null, deliveredAt: null, ackedAt: null, result: null, lastError: null };
    s.items.push(it); if (s.items.length > 2000) s.items.splice(0, s.items.length - 2000);
    store.event("notification_created", { id, ntype: type }); store.touch();
    return { item: it, duplicate: false };
  }
  // Map ZOZ events to notifications (own notification_* events are never mapped: no loops).
  store.listeners.push((e) => {
    if (e.type === "job_state" && J_TERMINAL.has(e.state)) {
      const j = store.get(e.jobId);
      enqueue("job_update", { jobId: e.jobId, kind: e.kind, state: e.state, error: e.error ?? null, evidence: String(j?.result?.evidence?.[0] ?? "").slice(0, 200) || null, provider: j?.result?.provider ?? null, assignee: j?.assignee ?? null }, `job:${e.jobId}:${e.state}`, e.ts);
    } else if (e.type === "job_created" && e.state === "awaiting_approval") {
      enqueue("approval_needed", { jobId: e.jobId, kind: e.kind }, `appr:${e.jobId}`, e.ts);
    } else if (["budget_alert", "budget_stop", "circuit_open"].includes(e.type)) {
      enqueue("ops_alert", { event: e.type, id: e.id ?? e.provider ?? null }, `ops:${e.type}:${e.id ?? e.provider ?? ""}:${new Date(e.ts).toISOString().slice(0, 13)}`, e.ts);
    }
  });
  const isDue = (it, now) => (it.state === "pending" && it.nextAttemptAt <= now) || (it.state === "delivered" && it.ackDeadline <= now);
  // Marks one delivery attempt. Returns the wire item, or null if the item just ran out of attempts (dead-lettered).
  function begin(it, now) {
    if (it.attempts >= maxAttempts) { it.state = "dead"; store.event("notification_dead", { id: it.id, attempts: it.attempts }); store.touch(); return null; }
    it.attempts += 1; it.state = "delivered"; it.deliveredAt = now; it.ackDeadline = now + ackTimeoutMs;
    store.event("notification_delivered", { id: it.id, attempt: it.attempts }); return wire(it);
  }
  // PULL: the consumer leases due items.
  function lease(now = Date.now(), limit = 20) {
    const out = [];
    for (const it of st().items) { if (out.length >= limit) break; if (isDue(it, now)) { const w = begin(it, now); if (w) out.push(w); } }
    store.touch(); return out;
  }
  // PUSH: deliver through transport.deliver(wire) -> {ok}. Failure => exponential backoff; exhaustion => dead-letter.
  async function dispatch(transport, now = Date.now()) {
    let sent = 0;
    for (const it of st().items.filter((i) => isDue(i, now))) {
      const w = begin(it, now); if (!w) continue;
      let r; try { r = await transport.deliver(w); } catch (e) { r = { ok: false, error: String(e?.message ?? e) }; }
      if (r?.ok) sent++;
      else { it.state = "pending"; it.ackDeadline = null; it.lastError = String(r?.error ?? "deliver_failed").slice(0, 120); it.nextAttemptAt = now + backoffBaseMs * 2 ** (it.attempts - 1); store.event("notification_retry", { id: it.id, attempt: it.attempts }); }
    }
    store.touch(); return { sent };
  }
  function ack(id, { result = null, consumer = "consumer" } = {}, now = Date.now()) {
    const it = st().items.find((i) => i.id === id);
    if (!it) return { ok: false, error: "not_found" };
    st().consumer = { id: String(consumer).slice(0, 40), lastSeenAt: now };
    if (it.state === "acked") return { ok: true, duplicate: true };
    if (it.state === "dead") return { ok: false, error: "dead_letter_replay_first" };
    it.state = "acked"; it.ackedAt = now; it.ackDeadline = null;
    it.result = result == null ? null : { status: String(result.status ?? "ok").slice(0, 20), note: String(result.note ?? "").slice(0, 300) };
    store.event("notification_acked", { id, ms: now - it.createdAt, status: it.result?.status ?? null }); store.touch();
    return { ok: true };
  }
  function replay(id, now = Date.now()) {
    const it = st().items.find((i) => i.id === id);
    if (!it) return { ok: false, error: "not_found" };
    if (it.state !== "dead") return { ok: false, error: "only_dead_letters_can_be_replayed" };
    Object.assign(it, { state: "pending", attempts: 0, nextAttemptAt: now, ackDeadline: null, lastError: null });
    store.event("notification_replayed", { id }); store.touch(); return { ok: true };
  }
  function heartbeat(consumer = "consumer", now = Date.now()) { st().consumer = { id: String(consumer).slice(0, 40), lastSeenAt: now }; store.touch(); }
  function health(now = Date.now()) {
    const items = st().items, by = (s) => items.filter((i) => i.state === s);
    const pend = by("pending"), c = st().consumer;
    return { counts: { pending: pend.length, delivered_unacked: by("delivered").length, acked: by("acked").length, dead: by("dead").length },
      oldestPendingAgeMs: pend.length ? now - Math.min(...pend.map((i) => i.createdAt)) : 0,
      consumer: c ? { id: c.id, lastSeenAt: c.lastSeenAt, alive: now - c.lastSeenAt <= consumerAliveMs } : null, maxAttempts, ackTimeoutMs };
  }
  const view = (it) => ({ id: it.id, type: it.type, state: it.state, attempts: it.attempts, createdAt: it.createdAt, deliveredAt: it.deliveredAt, ackedAt: it.ackedAt, nextAttemptAt: it.nextAttemptAt, lastError: it.lastError, result: it.result });
  return { enqueue, lease, dispatch, ack, replay, heartbeat, health, list: (state) => st().items.filter((i) => !state || i.state === state).map(view), verify: (n) => verifyNotification(secret, n) };
}
