// SIMULATED_INSTINCT_CONSUMER: a local stand-in for "Instinct polls ZOZ on a schedule". It is NOT Instinct. It documents the polling
// transport spec a real scheduled consumer would follow:
//   POST /operator/notifications/pull {consumer, limit}  (Bearer read token)  -> {items:[{id,type,createdAt,body,sig,attempt}]}
//   verify sig = HMAC-SHA256(NOTIFY_SECRET, `${id}.${createdAt}.${body}`) ; skip ids already handled (delivery is at-least-once)
//   POST /operator/notifications/ack {id, consumer, result:{status,note}}  -> explicit acknowledgement (no ack = redelivery, then dead-letter)
// Latency of this transport = the poll interval. It is a scheduled poll, never an instant push.
import { verifyNotification } from "./notify.js";
export const SIM_LABEL = "SIMULATED_INSTINCT_CONSUMER";

export function createSimulatedConsumer({ base, token, secret, consumer = SIM_LABEL, fetchImpl = fetch, handle = null }) {
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const seen = new Set(), log = [];
  const post = async (p, b) => (await fetchImpl(base + p, { method: "POST", headers: h, body: JSON.stringify(b) })).json();
  async function pollOnce() {
    const { items = [] } = await post("/operator/notifications/pull", { consumer, limit: 20 });
    for (const n of items) {
      const at = Date.now();
      if (!verifyNotification(secret, n)) { log.push({ at, id: n.id, outcome: "rejected_bad_signature" }); continue; }   // not acked: stays pending/redelivers
      if (seen.has(n.id)) { log.push({ at, id: n.id, outcome: "duplicate_skipped_but_acked" }); await post("/operator/notifications/ack", { id: n.id, consumer, result: { status: "duplicate", note: "already handled" } }); continue; }
      const payload = JSON.parse(n.body);
      const res = handle ? await handle(payload, n) : { status: "ok", note: `${SIM_LABEL} received ${n.type} for ${payload.jobId ?? payload.event ?? "-"}` };
      seen.add(n.id); log.push({ at, id: n.id, type: n.type, attempt: n.attempt, outcome: "handled" });
      const a = await post("/operator/notifications/ack", { id: n.id, consumer, result: res });
      log.push({ at: Date.now(), id: n.id, outcome: a.ok ? "acked" : "ack_failed" });
    }
    return items.length;
  }
  return { pollOnce, log };
}
