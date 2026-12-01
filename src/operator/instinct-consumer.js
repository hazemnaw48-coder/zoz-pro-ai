// Instinct-side consumer for the ZOZ notification outbox.
// This is not a stand-in for Instinct: it is the code an Instinct-side poller runs. It verifies the producer's
// signature, dedupes by notification id, retries a failing handler with backoff, dead-letters locally after
// maxAttempts, acks every item it finished with the result it sends back, and heartbeats so the producer's health
// view shows it alive. Delivery is at-least-once, so the same id can arrive twice; the handler runs once.
//
// Transport is injected (see the two below). Latency is always the poll interval. Nothing here is a push.
//   httpTransport({ base, token })  POST /operator/notifications/pull|ack|heartbeat. Needs a URL the consumer can reach;
//                                   that reachable endpoint is the one open dependency for a real deployment.
//   fileSpoolTransport({ dir })     Stage 0: the producer writes signed envelope files into <dir>/queue, the consumer
//                                   writes <dir>/acks/<id>.json and <dir>/heartbeat.json. Works wherever both sides share
//                                   a folder. No URL, no host, no inbound webhook on the consumer side.
import fs from "node:fs";
import path from "node:path";
import { verifyNotification } from "./notify.js";

export const CONSUMER_VERSION = "instinct-consumer/1";

export function httpTransport({ base, token, consumer = "instinct", fetchImpl = fetch } = {}) {
  const root = String(base ?? "").replace(/\/$/, "");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const post = async (p, body) => {
    const r = await fetchImpl(`${root}${p}`, { method: "POST", headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`http_${r.status}`);
    return j;
  };
  return {
    kind: "http-pull",
    pull: async (limit) => (await post("/operator/notifications/pull", { consumer, limit })).items ?? [],
    ack: async (id, result) => { await post("/operator/notifications/ack", { id, consumer, result }); },
    heartbeat: async () => { await post("/operator/notifications/heartbeat", { consumer }); },
  };
}

export function fileSpoolTransport({ dir } = {}) {
  const root = String(dir ?? "");
  const queueDir = path.join(root, "queue");
  const ackDir = path.join(root, "acks");
  return {
    kind: "file-spool",
    pull: async (limit = 20) => {
      if (!fs.existsSync(queueDir)) return [];
      return fs.readdirSync(queueDir).filter((f) => f.endsWith(".json")).sort().slice(0, limit)
        .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(queueDir, f), "utf8")); } catch { return null; } })
        .filter(Boolean);
    },
    ack: async (id, result) => {
      fs.mkdirSync(ackDir, { recursive: true });
      fs.writeFileSync(path.join(ackDir, `${id}.json`), JSON.stringify({ id, result, at: Date.now() }));
    },
    heartbeat: async () => {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, "heartbeat.json"), JSON.stringify({ at: Date.now() }));
    },
  };
}

/**
 * @param {object} o
 * @param {object} o.transport  httpTransport or fileSpoolTransport
 * @param {string} o.secret     the producer's notification secret (verification only, never sent back)
 * @param {function} o.handle   async (payload, envelope) => { status, note }
 * @param {string} [o.statePath] durable state file; omit for in-memory
 */
export function createInstinctConsumer({ transport, secret, handle, statePath = null, consumer = "instinct",
  maxAttempts = 5, backoffBaseMs = 2000, now = () => Date.now() } = {}) {
  if (!transport || typeof transport.pull !== "function") throw new Error("transport_required");
  if (!secret) throw new Error("notify_secret_required");
  if (typeof handle !== "function") throw new Error("handler_required");

  const blank = () => ({ handled: {}, attempts: {}, nextAttemptAt: {}, dead: [], rejected: 0, handledCount: 0, lastHeartbeatAt: null, lastPollAt: null, seq: 0 });
  const load = () => {
    if (!statePath || !fs.existsSync(statePath)) return blank();
    try { return { ...blank(), ...JSON.parse(fs.readFileSync(statePath, "utf8")) }; } catch { return blank(); }
  };
  const state = load();
  const save = () => {
    if (!statePath) return;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state));
  };

  const log = [];
  const note = (entry) => { log.push({ at: now(), ...entry }); if (log.length > 500) log.shift(); };

  /** One poll. Returns what this cycle did, so a caller (or a test) can assert on it without reading the log. */
  async function pollOnce({ limit = 20 } = {}) {
    const out = { pulled: 0, handled: 0, duplicates: 0, rejected: 0, retried: 0, dead: 0, acked: 0, errors: [] };
    await transport.heartbeat();
    state.lastHeartbeatAt = now();
    let items = [];
    try { items = await transport.pull(limit); } catch (e) { out.errors.push(`pull_${String(e?.message ?? e).slice(0, 60)}`); save(); return out; }
    state.lastPollAt = now();
    out.pulled = items.length;

    for (const n of Array.isArray(items) ? items : []) {
      const id = String(n?.id ?? "");
      if (!id) { out.errors.push("missing_id"); continue; }
      // A bad signature is never handled and never acked: the producer keeps redelivering it and eventually
      // dead-letters it on its side, which is where a forged or corrupted envelope belongs.
      if (!verifyNotification(secret, n)) { out.rejected++; state.rejected += 1; note({ id, outcome: "rejected_bad_signature" }); continue; }
      if (state.handled[id]) {
        out.duplicates++;
        note({ id, outcome: "duplicate_skipped" });
        try { await transport.ack(id, { status: "duplicate", note: "already handled" }); out.acked++; } catch (e) { out.errors.push("ack_failed"); }
        continue;
      }
      // Local backoff: an item that just failed is skipped until its own delay elapses. It is not acked, so the
      // producer redelivers it too; whichever arrives first is handled once.
      if ((state.nextAttemptAt[id] ?? 0) > now()) { out.retried++; note({ id, outcome: "backoff_wait" }); continue; }
      const attempt = (state.attempts[id] ?? 0) + 1;
      state.attempts[id] = attempt;
      let result;
      try {
        const payload = JSON.parse(String(n.body ?? "{}"));
        result = (await handle(payload, n)) ?? { status: "ok" };
      } catch (e) {
        const err = String(e?.message ?? e).slice(0, 160);
        if (attempt >= maxAttempts) {
          state.dead.push({ id, type: n.type ?? null, attempts: attempt, error: err, at: now() });
          state.dead = state.dead.slice(-500);
          out.dead++;
          note({ id, outcome: "dead_letter", attempts: attempt, error: err });
          // Ack a dead letter with a failure result so the producer stops redelivering a poison item.
          try { await transport.ack(id, { status: "dead_letter", note: err }); out.acked++; } catch { out.errors.push("ack_failed"); }
        } else {
          out.retried++;
          state.nextAttemptAt[id] = now() + backoffBaseMs * 2 ** (attempt - 1);
          note({ id, outcome: "retry", attempts: attempt, error: err, retryInMs: state.nextAttemptAt[id] - now() });
        }
        continue;
      }
      state.handled[id] = { at: now(), status: String(result.status ?? "ok").slice(0, 20) };
      state.handledCount += 1;
      out.handled++;
      note({ id, outcome: "handled", type: n.type ?? null, attempt: n.attempt ?? null });
      try { await transport.ack(id, { status: String(result.status ?? "ok"), note: String(result.note ?? "").slice(0, 300) }); out.acked++; }
      catch (e) { out.errors.push("ack_failed"); }
    }
    save();
    return out;
  }

  /** Scheduled polling. Stops on the signal. This is the only cadence that exists: latency = intervalMs. */
  async function run({ intervalMs = 1000, signal = null, limit = 20, onCycle = null } = {}) {
    while (!signal?.aborted) {
      const r = await pollOnce({ limit });
      if (onCycle) onCycle(r);
      if (signal?.aborted) break;
      await new Promise((res) => { const t = setTimeout(res, intervalMs); signal?.addEventListener?.("abort", () => { clearTimeout(t); res(); }, { once: true }); });
    }
  }

  function health() {
    const at = state.lastHeartbeatAt;
    return {
      version: CONSUMER_VERSION, consumer, transport: transport.kind ?? "custom",
      handled: Object.keys(state.handled).length, dead: state.dead.length, rejected: state.rejected,
      lastPollAt: state.lastPollAt, lastHeartbeatAt: at,
      alive: at != null && now() - at <= 120_000, durable: Boolean(statePath), maxAttempts,
    };
  }

  return { pollOnce, run, health, state, log };
}
