// Delivery gate: the single decision point for moving a company task to `completed`.
//
// Rules (owner-approved scope, 2026-12-19):
//  - Every completion path (P1 main run, P2 post-review auto-accept, P3 explicit review
//    decision) asks this module; none of them writes `completed` itself.
//  - Three independent signals, never derived from each other:
//      1. execution  (the run really succeeded)
//      2. deliverable (an artifact exists AND its stored bytes reproduce its sha256)
//      3. review     (an independent reviewer run is bound to this task and this run)
//  - Fail closed: unreadable evidence never yields a completion.
//  - Modes: "shadow" records the decision and never completes; "enforce" completes only
//    when every check passes. Rollback = switch the mode back to shadow or redeploy the
//    previous bundle; no data is touched either way.

export type DeliveryMode = "shadow" | "enforce";

export type ReasonCode =
  | "ARTIFACT_OK"
  | "NO_ARTIFACT"
  | "HASH_MALFORMED"
  | "HASH_MISMATCH"
  | "HASH_UNRECOMPUTABLE"
  | "ARTIFACT_STORE_UNREADABLE"
  | "EXECUTION_NOT_SUCCEEDED"
  | "APPROVAL_REQUIRED"
  | "EXTERNAL_ACTIONS_NOT_AUTHORIZED"
  | "CHECKPOINT_MISSING"
  | "REVIEW_NOT_BOUND"
  | "REVIEW_REVISION_NEEDED"
  | "REVIEW_SCORE_LOW"
  | "REVIEW_FIXES_OPEN"
  | "OWNER_OVERRIDE_NO_ARTIFACT"
  | "ARTIFACT_PRESENT_NO_OVERRIDE_NEEDED"
  | "OVERRIDE_BULK_FORBIDDEN"
  | "OVERRIDE_FORBIDDEN_FOR_SCHEDULER"
  | "OVERRIDE_FORBIDDEN_NOT_OWNER"
  | "OVERRIDE_REASON_TOO_SHORT";

export interface ExecutionSignal {
  run_id: string | null;
  status: string | null;
  provider_used?: string | null;
  model_used?: string | null;
  finished_at?: string | null;
  department_action_status?: string | null;
}

export interface DeliverableSignal {
  artifact_id: string | null;
  artifact_type?: string | null;
  memory_id?: string | null;
  memory_key?: string | null;
  sha256: string | null;
  bytes?: number | null;
  records?: number | null;
  /** false when the stored bytes could not be read back for re-hashing */
  bytes_readable: boolean;
  /** "pass" only when the bytes were re-hashed and matched the recorded sha256 */
  recompute?: "pass" | "fail" | "unavailable";
}

export interface ReviewSignal {
  review_run_id: string | null;
  verdict: string | null;
  score: number | null;
  required_fixes: string[];
  reviewer_agent: string | null;
  /** the run this review reviewed; must equal execution.run_id */
  review_of_run_id: string | null;
}

export interface PolicySignal {
  approval_required: boolean;
  external_actions_authorized: boolean;
  checkpoint_saved: boolean;
  /** the agent that executed the task, used to prove the reviewer is someone else */
  task_agent_key?: string | null;
}

export interface OverrideSignal {
  caller_is_owner: boolean;
  reason: string;
  scheduled?: boolean;
  bulk?: boolean;
  task_count?: number;
}

export interface DeliveryEvidence {
  task_id: string;
  execution: ExecutionSignal | null;
  deliverable: DeliverableSignal | null;
  review: ReviewSignal | null;
  policy: PolicySignal;
  override?: OverrideSignal | null;
  artifact_store_readable?: boolean;
}

export interface DeliveryDecision {
  decision: "completed" | "awaiting_owner";
  reason_code: ReasonCode;
  checks: Record<string, boolean>;
  mode: DeliveryMode;
  decided_at: string;
}

export interface GateOutcome {
  /** patch merged into the task PATCH body; empty on refusal */
  patch: Record<string, unknown>;
  /** the record stored under result.delivery */
  record: DeliveryDecision & { legacy_would_complete?: boolean };
}

/** Deterministic JSON: object keys sorted, no whitespace (matches the engine's hashing). */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k])).join(",") + "}";
  }
  return "null";
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Re-hash stored bytes and compare with the recorded fingerprint. */
export async function verifyArtifact(bytes: string | null | undefined, expectedSha: string | null | undefined): Promise<"pass" | "fail" | "unavailable"> {
  if (typeof bytes !== "string") return "unavailable";
  if (!expectedSha || expectedSha.length !== 64) return "fail";
  const actual = await sha256Hex(bytes);
  return actual === expectedSha.toLowerCase() ? "pass" : "fail";
}

/** A review counts only when it is a separate run, of this task's run, by another agent. */
export function reviewBindingOk(ev: DeliveryEvidence): boolean {
  const r = ev.review;
  if (!r || !r.review_run_id || !r.review_of_run_id) return false;
  if (!ev.execution || !ev.execution.run_id) return false;
  if (r.review_of_run_id !== ev.execution.run_id) return false;
  const reviewer = String(r.reviewer_agent || "").trim();
  const agent = String(ev.policy?.task_agent_key || "").trim();
  if (!reviewer) return false;
  if (agent && reviewer === agent) return false;
  return true;
}

export function decideDelivery(ev: DeliveryEvidence, mode: DeliveryMode = "enforce", now = new Date().toISOString()): DeliveryDecision {
  const checks: Record<string, boolean> = {};
  const done = (code: ReasonCode): DeliveryDecision => ({
    decision: code === "ARTIFACT_OK" || code === "OWNER_OVERRIDE_NO_ARTIFACT" ? "completed" : "awaiting_owner",
    reason_code: code,
    checks,
    mode,
    decided_at: now,
  });

  if (ev.artifact_store_readable === false) return done("ARTIFACT_STORE_UNREADABLE");

  checks.execution_succeeded = !!ev.execution && ev.execution.status === "succeeded" && !!ev.execution.run_id;
  if (!checks.execution_succeeded) return done("EXECUTION_NOT_SUCCEEDED");

  checks.approval_not_required = ev.policy?.approval_required === false;
  if (!checks.approval_not_required) return done("APPROVAL_REQUIRED");

  checks.no_external_actions = ev.policy?.external_actions_authorized !== true;
  if (!checks.no_external_actions) return done("EXTERNAL_ACTIONS_NOT_AUTHORIZED");

  checks.checkpoint_saved = ev.policy?.checkpoint_saved === true;
  if (!checks.checkpoint_saved) return done("CHECKPOINT_MISSING");

  const d = ev.deliverable;
  const hasArtifact = !!d && !!d.artifact_id && !!d.sha256;

  if (ev.override) {
    const o = ev.override;
    if (hasArtifact) return done("ARTIFACT_PRESENT_NO_OVERRIDE_NEEDED");
    if (o.bulk || (o.task_count || 1) > 1) return done("OVERRIDE_BULK_FORBIDDEN");
    if (o.scheduled) return done("OVERRIDE_FORBIDDEN_FOR_SCHEDULER");
    if (!o.caller_is_owner) return done("OVERRIDE_FORBIDDEN_NOT_OWNER");
    if (String(o.reason || "").trim().length < 10) return done("OVERRIDE_REASON_TOO_SHORT");
    checks.owner_override_recorded = true;
    return done("OWNER_OVERRIDE_NO_ARTIFACT");
  }

  checks.artifact_present = hasArtifact;
  if (!hasArtifact) return done("NO_ARTIFACT");

  checks.hash_well_formed = String(d!.sha256).length === 64;
  if (!checks.hash_well_formed) return done("HASH_MALFORMED");

  checks.bytes_readable = d!.bytes_readable === true;
  if (!checks.bytes_readable) return done("HASH_UNRECOMPUTABLE");

  checks.hash_recomputed = d!.recompute === "pass";
  if (d!.recompute === "fail") return done("HASH_MISMATCH");
  if (!checks.hash_recomputed) return done("HASH_UNRECOMPUTABLE");

  checks.review_bound = reviewBindingOk(ev);
  if (!checks.review_bound) return done("REVIEW_NOT_BOUND");

  checks.review_passed = ev.review!.verdict === "passed";
  if (!checks.review_passed) return done("REVIEW_REVISION_NEEDED");

  checks.review_score_ok = Number(ev.review!.score || 0) >= 80;
  if (!checks.review_score_ok) return done("REVIEW_SCORE_LOW");

  checks.review_fixes_closed = !Array.isArray(ev.review!.required_fixes) || ev.review!.required_fixes.length === 0;
  if (!checks.review_fixes_closed) return done("REVIEW_FIXES_OPEN");

  return done("ARTIFACT_OK");
}

/**
 * Turn a decision into the PATCH body the caller applies.
 * Shadow mode never returns a completion patch; it only records the decision.
 */
export function gateOutcome(
  ev: DeliveryEvidence,
  mode: DeliveryMode,
  now = new Date().toISOString(),
  legacyWouldComplete = false,
): GateOutcome {
  const enforced = decideDelivery(ev, "enforce", now);
  const completionPatch = { status: "completed", completed_at: now, error_message: null, updated_at: now };

  if (mode === "shadow") {
    // Shadow keeps today's behaviour exactly and records what enforce would have decided.
    return {
      patch: legacyWouldComplete ? { ...completionPatch } : {},
      record: { ...decideDelivery(ev, "shadow", now), legacy_would_complete: legacyWouldComplete, enforce_decision: enforced.decision, enforce_reason_code: enforced.reason_code } as DeliveryDecision,
    };
  }
  if (enforced.decision !== "completed") return { patch: {}, record: enforced };
  return { patch: completionPatch, record: enforced };
}

export function gateModeFromEnv(value: string | null | undefined): DeliveryMode {
  return String(value || "").trim().toLowerCase() === "enforce" ? "enforce" : "shadow";
}

/** Pure mapping from raw rows to evidence. No network: the caller supplies what it read. */
export function buildDeliveryEvidence(input: {
  task: any;
  mainRun?: any | null;
  reviewRun?: any | null;
  artifact?: { readable: boolean; deliverable: DeliverableSignal | null };
  checkpointSaved: boolean;
  override?: OverrideSignal | null;
}): DeliveryEvidence {
  const task = input.task || {};
  const result = task.result && typeof task.result === "object" ? task.result : {};
  const priorQa = result?.collaboration?.independent_quality_review || {};
  const main = input.mainRun || null;
  const review = input.reviewRun || null;
  return {
    task_id: String(task.id || ""),
    execution: main
      ? {
          run_id: String(main.id || ""),
          status: String(main.status || ""),
          provider_used: main.model_provider || null,
          model_used: main.model_name || null,
          finished_at: main.finished_at || null,
          department_action_status: result?.execution_trace?.department_action?.status || null,
        }
      : null,
    deliverable: input.artifact?.deliverable ?? null,
    review: review
      ? {
          review_run_id: String(review.id || ""),
          verdict: String(review?.metadata?.verdict || priorQa?.status || ""),
          score: Number(priorQa?.score ?? NaN),
          required_fixes: Array.isArray(priorQa?.required_fixes) ? priorQa.required_fixes : [],
          reviewer_agent: review?.metadata?.reviewer_agent || priorQa?.reviewer_agent || null,
          review_of_run_id: review?.metadata?.review_of_run_id || null,
        }
      : null,
    policy: {
      approval_required: task.approval_required === true,
      external_actions_authorized: task?.input?.external_actions_authorized === true,
      checkpoint_saved: input.checkpointSaved === true,
      task_agent_key: task.agent_key || null,
    },
    override: input.override || null,
    artifact_store_readable: input.artifact?.readable !== false,
  };
}
