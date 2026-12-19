// The close path, shared by every place a company task can end.
// Everything here is pure decision + injected REST, so it can be tested end to end
// without the engine and without production.
import type { GateRecord, DeliveryMode } from "./delivery_gate.ts";
import { applyDeliveryGate } from "./delivery_evidence.ts";
import { readTextDeliverable, writeTextDeliverable } from "./deliverable_text.ts";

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
export async function ensureTextDeliverable(rest: RestFn, owner: string, task: any, runId: string | null) {
  const result = { created: false, verified: false, run_id: runId || null, error: null as string | null };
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
}

export interface CloseResult {
  status: "completed" | "awaiting_owner" | "blocked";
  patch: Record<string, unknown>;
  record: GateRecord;
  run_id: string | null;
  deliverable: { created: boolean; verified: boolean; run_id: string | null; error: string | null };
}

/** One decision point for every close path. Completes only on evidence. */
export async function closeTask(deps: CloseDeps): Promise<CloseResult> {
  const runId = deps.runId ?? await resolveProducingRunId(deps.rest, deps.owner, String(deps.task?.id || ""));
  const deliverable = await ensureTextDeliverable(deps.rest, deps.owner, deps.task, runId);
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
