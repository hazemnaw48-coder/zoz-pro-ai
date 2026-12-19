// Delivery gate v2 — the single decision point for moving a company task to `completed`.
//
// Three independent signals, none derived from another:
//   1. execution   — the run that produced the output really succeeded, and reading runs did not fail
//   2. deliverable — an artifact row bound to THIS task and THIS run, whose stored bytes reproduce its hash
//   3. review      — a separate reviewer run, of this task's run, by an agent other than the executor,
//                    carrying its own verdict and score
// Plus a policy signal whose checkpoint part must be proven, never assumed.
//
// Fail closed: a missing signal and an unreadable signal are different codes, and both block.
// Modes: "shadow" records the enforced verdict but keeps today's completion behaviour;
//        "enforce" completes only when every check passes.

export type DeliveryMode = "shadow" | "enforce";

export type ReasonCode =
  | "ARTIFACT_OK"
  | "OWNER_OVERRIDE_NO_ARTIFACT"
  | "EXECUTION_NOT_SUCCEEDED"
  | "EXECUTION_READ_FAILED"
  | "NO_RUN_RECORD"
  | "APPROVAL_REQUIRED"
  | "EXTERNAL_ACTIONS_NOT_AUTHORIZED"
  | "CHECKPOINT_UNVERIFIED"
  | "CHECKPOINT_READ_FAILED"
  | "ARTIFACT_STORE_UNREADABLE"
  | "NO_ARTIFACT"
  | "ARTIFACT_TASK_MISMATCH"
  | "ARTIFACT_RUN_MISMATCH"
  | "ARTIFACT_TYPE_MISMATCH"
  | "ARTIFACT_MEMORY_MISSING"
  | "ARTIFACT_MEMORY_UNREADABLE"
  | "HASH_MALFORMED"
  | "HASH_MISMATCH"
  | "HASH_UNRECOMPUTABLE"
  | "REVIEW_READ_FAILED"
  | "NO_REVIEW_RECORD"
  | "REVIEW_NOT_BOUND"
  | "REVIEW_REVIEWER_UNKNOWN"
  | "REVIEW_SELF"
  | "REVIEW_SCORE_MISSING"
  | "REVIEW_REVISION_NEEDED"
  | "REVIEW_SCORE_LOW"
  | "REVIEW_FIXES_OPEN"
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
  /** set when the runs could not be read at all */
  read_error?: string | null;
}

export interface DeliverableSignal {
  artifact_id: string | null;
  artifact_task_id?: string | null;
  artifact_run_id?: string | null;
  output_type?: string | null;
  memory_id?: string | null;
  memory_key?: string | null;
  /** the memory row named by memory_id was actually read */
  memory_found?: boolean | null;
  /** set when the memory row named by memory_id could not be read */
  memory_read_error?: string | null;
  /** the task the memory row belongs to, when the row says so */
  memory_task_id?: string | null;
  /** the output type this task was supposed to produce, when known */
  expected_output_type?: string | null;
  sha256: string | null;
  bytes?: number | null;
  records?: number | null;
  /** where the bytes were read from */
  content_source?: "artifact_history" | "memory" | null;
  bytes_readable: boolean;
  recompute?: "pass" | "fail" | "unavailable";
  /** set when the artifact store could not be read at all */
  store_read_error?: string | null;
}

export interface ReviewSignal {
  review_run_id: string | null;
  review_of_run_id: string | null;
  reviewer_agent_id?: string | null;
  reviewer_agent_key?: string | null;
  verdict: string | null;
  score: number | null;
  required_fixes: string[];
  read_error?: string | null;
}

export interface PolicySignal {
  approval_required: boolean;
  external_actions_authorized: boolean;
  checkpoint_saved: boolean;
  /** what proved the checkpoint: the task result, the memory row, or nothing */
  checkpoint_evidence?: "result" | "memory" | null;
  /** set when the memory row that should prove the checkpoint could not be read */
  checkpoint_read_error?: string | null;
  task_agent_id?: string | null;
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
}

export interface DeliveryDecision {
  decision: "completed" | "awaiting_owner";
  reason_code: ReasonCode;
  checks: Record<string, boolean>;
  mode: DeliveryMode;
  decided_at: string;
}

export type GateRecord = DeliveryDecision & {
  legacy_would_complete?: boolean;
  enforce_decision?: "completed" | "awaiting_owner";
  enforce_reason_code?: ReasonCode;
};

export interface GateOutcome {
  patch: Record<string, unknown>;
  record: GateRecord;
}

export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
  }
  return "null";
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyArtifact(bytes: string | null | undefined, expectedSha: string | null | undefined): Promise<"pass" | "fail" | "unavailable"> {
  if (typeof bytes !== "string") return "unavailable";
  if (!expectedSha || expectedSha.length !== 64) return "fail";
  const actual = await sha256Hex(bytes);
  return actual === expectedSha.toLowerCase() ? "pass" : "fail";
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

  // 1) execution
  const ex = ev.execution;
  if (ex?.read_error) return done("EXECUTION_READ_FAILED");
  if (!ex || !ex.run_id) return done("NO_RUN_RECORD");
  checks.execution_succeeded = ex.status === "succeeded";
  if (!checks.execution_succeeded) return done("EXECUTION_NOT_SUCCEEDED");

  // 2) policy
  checks.approval_not_required = ev.policy?.approval_required === false;
  if (!checks.approval_not_required) return done("APPROVAL_REQUIRED");
  checks.no_external_actions = ev.policy?.external_actions_authorized !== true;
  if (!checks.no_external_actions) return done("EXTERNAL_ACTIONS_NOT_AUTHORIZED");
  if (ev.policy?.checkpoint_read_error) return done("CHECKPOINT_READ_FAILED");
  checks.checkpoint_proven = ev.policy?.checkpoint_saved === true && !!ev.policy?.checkpoint_evidence;
  if (!checks.checkpoint_proven) return done("CHECKPOINT_UNVERIFIED");

  const d = ev.deliverable;
  const hasArtifact = !!d && !!d.artifact_id && !!d.sha256;

  // 3) owner override (never invents an artifact; refused when one exists)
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

  // 4) deliverable
  if (d?.store_read_error) return done("ARTIFACT_STORE_UNREADABLE");
  checks.artifact_present = hasArtifact;
  if (!hasArtifact) return done("NO_ARTIFACT");

  checks.artifact_task_matches = String(d!.artifact_task_id || "") === String(ev.task_id);
  if (!checks.artifact_task_matches) return done("ARTIFACT_TASK_MISMATCH");
  checks.artifact_run_matches = !!d!.artifact_run_id && String(d!.artifact_run_id) === String(ex.run_id);
  if (!checks.artifact_run_matches) return done("ARTIFACT_RUN_MISMATCH");
  const actualType = String(d!.output_type || "").trim();
  const expectedType = String(d!.expected_output_type || "").trim();
  checks.artifact_type_ok = expectedType ? actualType === expectedType : actualType.length > 0;
  if (!checks.artifact_type_ok) return done("ARTIFACT_TYPE_MISMATCH");
  checks.artifact_memory_present = !!d!.memory_id;
  if (!checks.artifact_memory_present) return done("ARTIFACT_MEMORY_MISSING");
  if (d!.memory_read_error) return done("ARTIFACT_MEMORY_UNREADABLE");
  checks.artifact_memory_readable = d!.memory_found === true;
  if (!checks.artifact_memory_readable) return done("ARTIFACT_MEMORY_UNREADABLE");

  checks.hash_well_formed = String(d!.sha256).length === 64;
  if (!checks.hash_well_formed) return done("HASH_MALFORMED");
  checks.bytes_readable = d!.bytes_readable === true;
  if (!checks.bytes_readable) return done("HASH_UNRECOMPUTABLE");
  checks.hash_recomputed = d!.recompute === "pass";
  if (d!.recompute === "fail") return done("HASH_MISMATCH");
  if (!checks.hash_recomputed) return done("HASH_UNRECOMPUTABLE");

  // 5) review
  const r = ev.review;
  if (r?.read_error) return done("REVIEW_READ_FAILED");
  if (!r || !r.review_run_id) return done("NO_REVIEW_RECORD");
  checks.review_of_this_run = String(r.review_of_run_id || "") === String(ex.run_id);
  if (!checks.review_of_this_run) return done("REVIEW_NOT_BOUND");
  checks.review_run_is_separate = String(r.review_run_id) !== String(ex.run_id);
  if (!checks.review_run_is_separate) return done("REVIEW_SELF");
  const reviewerKey = String(r.reviewer_agent_key || "").trim();
  const reviewerId = String(r.reviewer_agent_id || "").trim();
  if (!reviewerKey && !reviewerId) return done("REVIEW_REVIEWER_UNKNOWN");
  const sameKey = reviewerKey && ev.policy?.task_agent_key && reviewerKey === ev.policy.task_agent_key;
  const sameId = reviewerId && ev.policy?.task_agent_id && reviewerId === String(ev.policy.task_agent_id);
  checks.reviewer_differs_from_executor = !sameKey && !sameId;
  if (!checks.reviewer_differs_from_executor) return done("REVIEW_SELF");

  checks.review_has_score = typeof r.score === "number" && Number.isFinite(r.score);
  if (!checks.review_has_score) return done("REVIEW_SCORE_MISSING");
  checks.review_passed = r.verdict === "passed";
  if (!checks.review_passed) return done("REVIEW_REVISION_NEEDED");
  checks.review_score_ok = Number(r.score) >= 80;
  if (!checks.review_score_ok) return done("REVIEW_SCORE_LOW");
  checks.review_fixes_closed = !Array.isArray(r.required_fixes) || r.required_fixes.length === 0;
  if (!checks.review_fixes_closed) return done("REVIEW_FIXES_OPEN");

  return done("ARTIFACT_OK");
}

export function gateOutcome(ev: DeliveryEvidence, mode: DeliveryMode, now = new Date().toISOString(), legacyWouldComplete = false): GateOutcome {
  const enforced = decideDelivery(ev, "enforce", now);
  const completionPatch = { status: "completed", completed_at: now, error_message: null, updated_at: now };
  if (mode === "shadow") {
    // Shadow keeps today's behaviour exactly; the enforced verdict is recorded beside it.
    return {
      patch: legacyWouldComplete ? { ...completionPatch } : {},
      record: { ...decideDelivery(ev, "shadow", now), legacy_would_complete: legacyWouldComplete, enforce_decision: enforced.decision, enforce_reason_code: enforced.reason_code } as GateRecord,
    };
  }
  if (enforced.decision !== "completed") return { patch: {}, record: enforced };
  return { patch: completionPatch, record: enforced };
}

export function gateModeFromEnv(value: string | null | undefined): DeliveryMode {
  return String(value || "").trim().toLowerCase() === "enforce" ? "enforce" : "shadow";
}
