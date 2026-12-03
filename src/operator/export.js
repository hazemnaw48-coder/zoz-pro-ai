// Neutral export/import. Format "zoz-operator-export/1": plain JSON, no vendor types. Tables: jobs, events, outbox, audit, processed, meta.
// Approval codes are NEVER exported (redacted, also inside outbox text). Jobs that were awaiting approval cannot carry their code into
// another environment: on import they become `failed` (approval_lost_on_import) and must be re-requested: explicit, never silent.
// Also NDJSON per table for log tooling. Export and import ignore the kill switch (data access stays available).
import { createHash } from "node:crypto";
export const FORMAT = "zoz-operator-export/1";
const canon = (x) => JSON.stringify(x);
const sha = (t) => createHash("sha256").update(canon(t)).digest("hex");

export function exportBundle(store, { source = "zoz-operator", now = Date.now() } = {}) {
  const snap = JSON.parse(JSON.stringify(store.snapshot()));
  const codes = snap.jobs.map((j) => j.approval?.code).filter(Boolean);
  const scrub = (s) => codes.reduce((t, c) => String(t).split(c).join("[redacted]"), s);
  for (const j of snap.jobs) if (j.approval) delete j.approval.code;
  const tables = { jobs: snap.jobs, events: snap.events, outbox: snap.outbox.map((o) => ({ ...o, text: scrub(o.text) })), audit: snap.audit,
    processed: snap.processed, meta: { ...snap.meta, seq: snap.seq, eventSeq: snap.eventSeq } };
  return { format: FORMAT, exportedAt: new Date(now).toISOString(), source, counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, Array.isArray(v) ? v.length : 1])),
    checksums: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, sha(v)])), tables };
}
export const toNdjson = (bundle, table) => bundle.tables[table].map((r) => canon(r)).join("\n") + "\n";

export function importBundle(bundle, store, { allowNonEmpty = false } = {}) {
  if (bundle?.format !== FORMAT) throw new Error("unsupported_format");
  for (const [k, v] of Object.entries(bundle.tables ?? {})) if (sha(v) !== bundle.checksums?.[k]) throw new Error(`checksum_mismatch:${k}`);
  if (!allowNonEmpty && (store.jobs.size || store.events.length)) throw new Error("target_not_empty");
  const t = JSON.parse(JSON.stringify(bundle.tables)), { seq, eventSeq, ...meta } = t.meta;
  let lost = 0;
  for (const j of t.jobs) if (j.state === "awaiting_approval") { j.state = "failed"; j.error = "approval_lost_on_import"; j.history.push({ at: Date.now(), state: "failed", error: j.error }); lost++; }
  store.restore({ version: 1, seq, jobs: t.jobs, workers: [], audit: t.audit, processed: t.processed, outbox: t.outbox, meta, events: t.events, eventSeq });
  store.event("imported", { jobs: t.jobs.length, approvalsLost: lost, from: bundle.source });
  store.touch();
  return { jobs: t.jobs.length, events: t.events.length, approvalsLost: lost };
}
