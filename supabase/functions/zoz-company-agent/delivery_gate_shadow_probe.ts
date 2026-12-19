// Isolated probe: runs the real gate module over a read-only snapshot of production rows.
// It never writes anything; it prints what shadow would record and what enforce would do.
import { buildDeliveryEvidence, gateOutcome, stableStringify, verifyArtifact } from "./delivery_gate.ts";

const path = Deno.args[0];
const rows = JSON.parse(await Deno.readTextFile(path));
const counts: Record<string, number> = {};
const enforce: Record<string, number> = {};
let shadowCompletions = 0, enforceCompletions = 0;

for (const r of rows) {
  const recompute = r.artifact_id
    ? await verifyArtifact(stableStringify(r.artifact_core), r.artifact_sha256)
    : "unavailable";
  const artifact = r.artifact_id
    ? { readable: true, deliverable: { artifact_id: r.artifact_id, sha256: r.artifact_sha256, bytes_readable: true, recompute } }
    : { readable: true, deliverable: null };
  const task = {
    id: r.task_id,
    approval_required: r.approval_required,
    input: { external_actions_authorized: r.external_actions_authorized },
    result: { collaboration: { independent_quality_review: { status: r.verdict, score: r.score, required_fixes: new Array(r.fixes).fill("x") } } },
  };
  const mainRun = r.main_run_id ? { id: r.main_run_id, status: r.main_run_status } : null;
  const reviewRun = r.review_run_id ? { id: r.review_run_id, metadata: { review_of_run_id: r.review_of_run_id, reviewer_agent: r.reviewer_agent, verdict: r.verdict } } : null;
  const ev = buildDeliveryEvidence({ task, mainRun, reviewRun, artifact, checkpointSaved: true });
  const legacy = r.status === "completed";
  const shadow = gateOutcome(ev, "shadow", "probe", legacy);
  const forced = gateOutcome(ev, "enforce", "probe", legacy);
  const code = String((shadow.record as any).enforce_reason_code);
  counts[code] = (counts[code] || 0) + 1;
  if ((shadow.patch as any).status === "completed") shadowCompletions++;
  if ((forced.patch as any).status === "completed") enforceCompletions++;
  enforce[String(forced.record.reason_code)] = (enforce[String(forced.record.reason_code)] || 0) + 1;
}
console.log("rows", rows.length);
console.log("shadow: status changes =", shadowCompletions - rows.filter((r: any) => r.status === "completed").length, "(legacy preserved)");
console.log("shadow recorded enforce verdicts:", JSON.stringify(counts));
console.log("enforce would complete:", enforceCompletions, "of", rows.length);
console.log("enforce reasons:", JSON.stringify(enforce));
