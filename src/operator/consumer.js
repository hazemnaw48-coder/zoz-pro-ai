// LOCAL rule-based event consumer. It is NOT ChatGPT and NOT an LLM: it only proves the contract an external reader
// (a ChatGPT task, a cron, Make) would use: poll /operator/events with the bearer token, ack what it read, post a follow-up.
const TERMINAL = new Set(["succeeded", "failed", "dead_letter", "awaiting_approval"]);
const AR = { succeeded: "اكتمل", failed: "فشل", dead_letter: "توقف بعد محاولات متعددة", awaiting_approval: "بانتظار موافقتك" };

export function createConsumer({ base, token, fetchImpl = fetch, reader = "local-rule-consumer" }) {
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  let cursor = 0;
  const call = async (p, init) => { const r = await fetchImpl(base + p, { ...init, headers: h }); return r.json(); };
  async function pollOnce() {
    const { events, lastSeq } = await call(`/operator/events?after=${cursor}&limit=200`);
    if (!events.length) return { read: 0, followups: [] };
    cursor = events.at(-1).seq;
    const ack = await call("/operator/events/ack", { method: "POST", body: JSON.stringify({ upTo: cursor, reader }) });
    const followups = [];
    for (const e of events) {
      if (e.type !== "job_state" || !TERMINAL.has(e.state)) continue;
      const { job } = await call(`/operator/jobs/${e.jobId}`);
      const ev = job?.evidence?.[0] ? ` — ${String(job.evidence[0]).slice(0, 200)}` : "";
      const text = `متابعة تلقائية (${e.jobId}): ${AR[e.state]}${ev}`;
      followups.push({ jobId: e.jobId, ...(await call("/operator/followup", { method: "POST", body: JSON.stringify({ jobId: e.jobId, text }) })) });
    }
    return { read: events.length, ackSeq: ack.seq, lastSeq, followups };
  }
  return { pollOnce };
}
