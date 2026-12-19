// The close path, shared by every place a company task can end.
// Everything here is pure decision + injected REST, so it can be tested end to end
// without the engine and without production.
import type { GateRecord, DeliveryMode } from "./delivery_gate.ts";
import { applyDeliveryGate } from "./delivery_evidence.ts";
import { buildDeliverableCore, deliverableMemoryKey, readTextDeliverable, writeTextDeliverable } from "./deliverable_text.ts";
import { sha256Hex, stableStringify } from "./delivery_gate.ts";
import { assessContentQuality } from "./content_quality.mjs";

export type RestFn = (path: string, init?: any) => Promise<any>;

const enc = (v: unknown) => encodeURIComponent(String(v ?? ""));

/** The run that produced this task's output: newest run that is not a review run. */
export async function resolveProducingRunId(rest: RestFn, owner: string, taskId: string): Promise<string | null> {
  try {
    const rows = await rest("zoz_pro_agent_runs?owner_id=eq." + enc(owner) + "&task_id=eq." + enc(taskId) +
      "&select=id,metadata&order=started_at.desc&limit=20");
    const list = Array.isArray(rows) ? rows : [];
    const producing = list.find((r: any) => !(r?.metadata?.review_of_run_id)) || null;
    return producing?.id ? String(producing.id) : null;
  } catch (_error) {
    return null;
  }
}

/**
 * A text-only task gets a real, run-bound artifact before the gate looks at it.
 * An existing row is verified, never trusted by existence, and never replaced silently.
 */
export async function ensureTextDeliverable(rest: RestFn, owner: string, task: any, runId: string | null, dryRun = false) {
  const result = { created: false, verified: false, run_id: runId || null, error: null as string | null, would_create: null as null | { sha256: string; bytes: number; memory_key: string } };
  try {
    let boundRun = runId || null;
    if (!boundRun) {
      boundRun = await resolveProducingRunId(rest, owner, String(task?.id || ""));
      result.run_id = boundRun;
    }
    const existing = await rest("zoz_pro_artifact_history?task_id=eq." + enc(task?.id) + "&owner_id=eq." + enc(owner) +
      "&output_type=eq.deliverable_text&select=id&limit=1");
    if (Array.isArray(existing) && existing.length > 0) {
      const check = await readTextDeliverable({ rest, owner, taskId: String(task?.id || "") });
      result.verified = check.ok === true && check.recompute === "pass";
      if (!result.verified) result.error = check.error || "existing_deliverable_invalid";
      return result;
    }
    if (dryRun) {
      // Shadow: describe what enforce would write, and write nothing.
      const text = task?.result?.deliverable_markdown;
      if (typeof text === "string" && text.trim()) {
        const core = buildDeliverableCore({ taskId: String(task?.id || ""), agentKey: task?.agent_key || null, text, now: new Date().toISOString() });
        const bytes = stableStringify(core);
        result.would_create = { sha256: await sha256Hex(bytes), bytes: bytes.length, memory_key: deliverableMemoryKey(String(task?.id || "")) };
      }
      result.error = "shadow_dry_run";
      return result;
    }
    const text = task?.result?.deliverable_markdown;
    if (typeof text !== "string" || !text.trim()) return result;
    const written = await writeTextDeliverable({ rest, owner, task, runId: boundRun, text });
    result.created = written.ok === true;
    result.verified = written.ok === true && written.verified_readback === true;
    if (!written.ok) result.error = written.error || "deliverable_write_failed";
    return result;
  } catch (error) {
    result.error = error instanceof Error ? error.message : "deliverable_path_failed";
    return result;
  }
}

export interface CloseDeps {
  rest: RestFn;
  owner: string;
  task: any;
  mode: DeliveryMode;
  runId?: string | null;
  legacyWouldComplete: boolean;
  now?: string;
  override?: any | null;
  /** false when the department execution did not succeed; decides blocked vs awaiting_owner */
  executionOkay?: boolean;
  gateOpts?: { mainRun?: any; reviewRun?: any };
  /** shadow only: never write an artifact row, describe it instead */
  dryRun?: boolean;
}

export interface CloseResult {
  status: "completed" | "awaiting_owner" | "blocked";
  patch: Record<string, unknown>;
  record: GateRecord;
  run_id: string | null;
  deliverable: { created: boolean; verified: boolean; run_id: string | null; error: string | null; would_create?: { sha256: string; bytes: number; memory_key: string } | null };
}

/** One decision point for every close path. Completes only on evidence. */
export async function closeTask(deps: CloseDeps): Promise<CloseResult> {
  const runId = deps.runId ?? await resolveProducingRunId(deps.rest, deps.owner, String(deps.task?.id || ""));
  const deliverable = await ensureTextDeliverable(deps.rest, deps.owner, deps.task, runId, deps.dryRun === true);
  const outcome = await applyDeliveryGate(deps.rest, deps.owner, deps.task, deps.mode, {
    legacyWouldComplete: deps.legacyWouldComplete,
    now: deps.now,
    override: deps.override || null,
    ...(deps.gateOpts || {}),
  });
  const status: CloseResult["status"] = outcome.patch["status"] === "completed"
    ? "completed"
    : deps.executionOkay === false ? "blocked" : "awaiting_owner";
  return { status, patch: outcome.patch, record: outcome.record, run_id: runId, deliverable };
}

/**
 * v120 shadow close: the gate runs, records, and never decides.
 *
 * Two guarantees, both testable:
 *   1. the mode is "shadow" here, whatever the caller or the environment says;
 *   2. nothing the gate does — including a thrown error — can change the legacy
 *      outcome. On any failure the legacy patch is returned unchanged.
 */
export async function closeTaskShadow(deps: Omit<CloseDeps, "mode">): Promise<CloseResult> {
  // Content quality is measured here, on the result the task would save, and recorded
  // beside the legacy outcome. It never changes what the task does.
  const contentQuality = assessContentQuality(deps.task?.result);
  try {
    const result = await closeTask({ ...deps, mode: "shadow", dryRun: true });
    return { ...result, record: { ...result.record, content_quality: contentQuality } as GateRecord };
  } catch (error) {
    const now = deps.now || new Date().toISOString();
    const reason = String(error instanceof Error ? error.message : error).slice(0, 200);
    return {
      status: deps.legacyWouldComplete ? "completed" : deps.executionOkay === false ? "blocked" : "awaiting_owner",
      patch: deps.legacyWouldComplete
        ? { status: "completed", completed_at: now, error_message: null, updated_at: now }
        : {},
      record: {
        mode: "shadow",
        decision: deps.legacyWouldComplete ? "completed" : "blocked",
        reason_code: "GATE_ERROR",
        gate_error: reason,
        legacy_would_complete: deps.legacyWouldComplete,
        content_quality: contentQuality,
      } as unknown as GateRecord,
      run_id: deps.runId || null,
      deliverable: { created: false, verified: false, run_id: deps.runId || null, error: "gate_error" },
    };
  }
}
