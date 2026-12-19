// Collects delivery evidence from the stores. Reads only; never writes.
// Every failure is reported as a distinct code, never as "no evidence".
import {
  gateOutcome, stableStringify, verifyArtifact,
  type DeliveryEvidence, type GateOutcome, type DeliveryMode,
} from "./delivery_gate.ts";
import { resolveReviewScore, reviewScoreFromSummaryEnabled } from "./review_score.ts";

export type RestFn = (path: string, init?: any) => Promise<any>;

export interface CollectOptions {
  override?: any | null;
  /** force the review-score reader on/off; when absent the env flag decides (off by default) */
  reviewScoreFromSummary?: boolean;
  now?: string;
  /** the run that produced the output, when the caller already knows it */
  mainRun?: any | null;
  reviewRun?: any | null;
  /** when the caller already proved the checkpoint, it still must name its source */
  checkpointEvidence?: "result" | "memory" | null;
}

const enc = (v: string) => encodeURIComponent(String(v || ""));

/** The reader is off unless the environment asks for it by name. */
function scoreReaderEnabled(): boolean {
  try {
    return reviewScoreFromSummaryEnabled(Deno.env.get("ZOZ_REVIEW_SCORE_SOURCE"));
  } catch (_error) {
    return false; // no env permission: stay off
  }
}

export async function collectDeliveryEvidence(rest: RestFn, owner: string, task: any, opts: CollectOptions = {}): Promise<DeliveryEvidence> {
  const taskId = String(task?.id || "");
  const result = task?.result && typeof task.result === "object" ? task.result : {};

  // --- runs -----------------------------------------------------------------
  let runs: any[] | null = null;
  let runsError: string | null = null;
  if (opts.mainRun || opts.reviewRun) {
    runs = [opts.mainRun, opts.reviewRun].filter(Boolean);
  } else {
    try {
      const rows = await rest("zoz_pro_agent_runs?owner_id=eq." + enc(owner) + "&task_id=eq." + enc(taskId) +
        "&select=id,agent_id,status,model_provider,model_name,finished_at,metadata,result_summary&order=started_at.desc&limit=20");
      runs = Array.isArray(rows) ? rows : [];
    } catch (error) {
      runsError = error instanceof Error ? error.message : "runs_read_failed";
    }
  }
  const mainRun = runs ? (runs.find((r) => !(r?.metadata?.review_of_run_id)) || null) : null;
  const reviewRun = runs ? (runs.find((r) => r?.metadata?.review_of_run_id) || null) : null;

  const execution = runsError
    ? { run_id: null, status: null, read_error: runsError }
    : mainRun
      ? {
          run_id: String(mainRun.id || ""),
          status: String(mainRun.status || ""),
          provider_used: mainRun.model_provider || null,
          model_used: mainRun.model_name || null,
          finished_at: mainRun.finished_at || null,
          department_action_status: result?.execution_trace?.department_action?.status || null,
        }
      : null;

  // --- executor identity ----------------------------------------------------
  let taskAgentKey: string | null = task?.agent_key || null;
  let taskAgentId: string | null = task?.assigned_agent_id ? String(task.assigned_agent_id) : null;
  if (!taskAgentKey && taskAgentId) {
    try {
      const agents = await rest("zoz_pro_company_agents?id=eq." + enc(taskAgentId) + "&select=id,agent_key&limit=1");
      taskAgentKey = Array.isArray(agents) && agents[0] ? agents[0].agent_key : null;
    } catch (_error) { /* identity stays unknown; the review check will refuse a self-review by id */ }
  }

  // --- checkpoint -----------------------------------------------------------
  // The proof is a per-task checkpoint row that names this task and this run.
  // A global memory row is not evidence about any particular task.
  let checkpointSaved = false;
  let checkpointEvidence: "result" | "memory" | null = null;
  let checkpointReadError: string | null = null;
  let checkpointTaskId: string | null = null;
  let checkpointRunId: string | null = null;
  const checkpointKey = "dept_checkpoint_" + taskId;
  try {
    const rows = await rest("zoz_pro_agent_memory?owner_id=eq." + enc(owner) + "&memory_key=eq." + enc(checkpointKey) +
      "&select=id,memory_key,content&limit=1");
    const row = Array.isArray(rows) ? rows[0] : null;
    const content = row && row.content && typeof row.content === "object" ? row.content : null;
    if (content) {
      checkpointTaskId = content.task_id ? String(content.task_id) : null;
      checkpointRunId = content.run_id ? String(content.run_id) : null;
      const intended = result?.durable_memory_checkpoint?.saved === true;
      checkpointSaved = content.saved === true && intended;
      checkpointEvidence = checkpointSaved ? "memory" : null;
    }
  } catch (error) {
    checkpointSaved = false;
    checkpointEvidence = null;
    checkpointReadError = error instanceof Error ? error.message : "checkpoint_read_failed";
  }

  // --- artifact -------------------------------------------------------------
  // What this task was supposed to produce, when the engine recorded it.
  const expectedOutputType = String(
    task?.input?.execution?.output_type ||
    result?.execution_trace?.department_action?.output_type ||
    "",
  ).trim() || null;
  let deliverable: DeliveryEvidence["deliverable"] = null;
  try {
    const rows = await rest("zoz_pro_artifact_history?task_id=eq." + enc(taskId) + "&owner_id=eq." + enc(owner) +
      "&select=id,task_id,run_id,memory_id,memory_key,agent_key,output_type,artifact_sha256,artifact_bytes,records,content,generated_at" +
      "&order=generated_at.desc&limit=5");
    const list = Array.isArray(rows) ? rows : [];
    // Prefer the row bound to the run that produced the output; never "latest wins".
    const bound = execution?.run_id ? list.find((r) => String(r.run_id || "") === String(execution.run_id)) : null;
    const row = bound || list[0] || null;
    if (row) {
      let core: Record<string, unknown> | null = null;
      let source: "artifact_history" | "memory" | null = null;
      let memoryFound: boolean | null = null;
      let memoryReadError: string | null = null;
      let memoryTaskId: string | null = null;
      // The artifact's own bytes are the record of truth.
      if (row.content && typeof row.content === "object" && Object.keys(row.content).length > 0) {
        core = { ...row.content };
        source = "artifact_history";
      }
      // Memory is a fallback only when the row it names belongs to THIS task.
      if (row.memory_id) {
        try {
          const mem = await rest("zoz_pro_agent_memory?id=eq." + enc(row.memory_id) + "&select=id,memory_key,content&limit=1");
          const memRow = Array.isArray(mem) ? mem[0] : null;
          memoryFound = !!memRow;
          const specialty = memRow?.content?.specialty;
          if (specialty && typeof specialty === "object") {
            memoryTaskId = specialty.task_id ? String(specialty.task_id) : null;
            if (!core) {
              if (memoryTaskId && memoryTaskId === taskId) {
                core = { ...specialty };
                source = "memory";
              } else {
                memoryReadError = "memory_row_belongs_to_another_task";
              }
            }
          }
        } catch (error) {
          memoryFound = false;
          memoryReadError = error instanceof Error ? error.message : "memory_read_failed";
        }
      }
      if (core) delete core.sha256;
      const bytes = core ? stableStringify(core) : null;
      const recompute = await verifyArtifact(bytes, row.artifact_sha256);
      deliverable = {
        artifact_id: String(row.id || ""),
        artifact_task_id: row.task_id ? String(row.task_id) : null,
        artifact_run_id: row.run_id ? String(row.run_id) : null,
        output_type: row.output_type ? String(row.output_type) : null,
        artifact_agent_key: row.agent_key ? String(row.agent_key) : null,
        expected_output_type: expectedOutputType,
        memory_id: row.memory_id ? String(row.memory_id) : null,
        memory_key: row.memory_key ? String(row.memory_key) : null,
        memory_found: memoryFound,
        memory_read_error: memoryReadError,
        memory_task_id: memoryTaskId,
        sha256: row.artifact_sha256 ? String(row.artifact_sha256) : null,
        bytes: Number(row.artifact_bytes || 0),
        records: Number(row.records || 0),
        content_source: source,
        bytes_readable: bytes !== null,
        recompute,
      };
    }
  } catch (error) {
    deliverable = {
      artifact_id: null, sha256: null, bytes_readable: false, recompute: "unavailable",
      store_read_error: error instanceof Error ? error.message : "artifact_store_read_failed",
    };
  }

  // --- review ---------------------------------------------------------------
  let review: DeliveryEvidence["review"] = null;
  if (reviewRun) {
    const meta = reviewRun.metadata && typeof reviewRun.metadata === "object" ? reviewRun.metadata : {};
    const rawScore = typeof meta.score === "number" ? meta.score : (meta.score === null || meta.score === undefined ? null : Number(meta.score));
    // The score may also live in the run's own summary. The reader is off by
    // default; when it is on, the source travels with the decision.
    const resolved = resolveReviewScore({
      metadata_score: rawScore,
      summary: reviewRun.result_summary,
      enabled: opts.reviewScoreFromSummary === true || scoreReaderEnabled(),
    });
    review = {
      review_run_id: String(reviewRun.id || ""),
      review_of_run_id: meta.review_of_run_id ? String(meta.review_of_run_id) : null,
      reviewer_agent_id: reviewRun.agent_id ? String(reviewRun.agent_id) : null,
      reviewer_agent_key: meta.reviewer_agent ? String(meta.reviewer_agent) : null,
      verdict: meta.verdict ? String(meta.verdict) : null,
      score: resolved.score,
      score_source: resolved.source,
      score_conflict: resolved.conflict,
      required_fixes: Array.isArray(meta.required_fixes) ? meta.required_fixes : [],
    };
  } else if (runsError) {
    review = {
      review_run_id: null, review_of_run_id: null, verdict: null, score: null, required_fixes: [],
      read_error: runsError,
    };
  }

  return {
    task_id: taskId,
    execution,
    deliverable,
    review,
    policy: {
      approval_required: task?.approval_required === true,
      external_actions_authorized: task?.input?.external_actions_authorized === true,
      checkpoint_saved: checkpointSaved,
      checkpoint_evidence: opts.checkpointEvidence || checkpointEvidence,
      checkpoint_read_error: checkpointReadError,
      checkpoint_task_id: checkpointTaskId,
      checkpoint_run_id: checkpointRunId,
      task_agent_id: taskAgentId,
      task_agent_key: taskAgentKey,
    },
    override: opts.override || null,
  };
}

export async function applyDeliveryGate(rest: RestFn, owner: string, task: any, mode: DeliveryMode, opts: CollectOptions & { legacyWouldComplete?: boolean } = {}): Promise<GateOutcome> {
  const now = opts.now || new Date().toISOString();
  const evidence = await collectDeliveryEvidence(rest, owner, task, opts);
  return gateOutcome(evidence, mode, now, opts.legacyWouldComplete === true);
}
