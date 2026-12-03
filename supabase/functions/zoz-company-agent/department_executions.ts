// Department execution adapters + dispatcher helpers for zoz-company-agent.
//
// Purpose (owner order 2026-12-03): give every registered department agent one
// safe, internal, verifiable operation ("record_department_digest") that uses
// only the tools already granted to that agent in zoz_pro_agent_tool_access,
// produces a real artifact (a zoz_pro_agent_memory row with read-back
// verification), records zoz_pro_tool_gateway_audit rows, and is idempotent per
// company task. No new tables, no migrations, no external side effects, no
// grant widening: the adapter only consumes the executor context that
// loadDepartmentToolContext already built from the agent's own grants.
//
// The dispatcher helpers (lease, heartbeat, backoff, dead-letter thresholds,
// not-before queue filter) are pure functions so they can be unit-tested
// outside the edge runtime with synthetic data.

export const DIGEST_OPERATION = "record_department_digest";
export const DIGEST_AUDIT_CAPABILITY = "department.digest.record";
export const DIGEST_MEMORY_KEY_PREFIX = "dept_digest_";

// Queue/dispatcher constants (task-level, stored inside the existing jsonb
// input._dispatch field; no schema change).
export const DISPATCH_MAX_ATTEMPTS = 3;
export const STALE_RECOVERY_MAX = 2;
export const LEASE_TTL_MS = 15 * 60 * 1000;
export const BACKOFF_BASE_MS = 60 * 1000;
export const BACKOFF_MAX_MS = 15 * 60 * 1000;
export const DEAD_LETTER_PREFIX = "dead_letter:";

// Which executor-context datasets each department's digest certifies. The
// datasets are the ones loadDepartmentToolContext reads through the agent's
// granted tools; an agent never sees another department's data here.
export const DEPARTMENT_DIGEST_DATASETS: Record<string, string[]> = {
  ceo: ["company_queue", "agent_runs", "gateway_audit", "youtube_channels", "tiktok_accounts", "amazon_kdp_report_store", "content_scripts"],
  research_lead: ["youtube_channels", "youtube_snapshots", "tiktok_accounts"],
  content_producer: ["content_calendar", "content_scripts", "production_intake", "youtube_channels"],
  digital_product_manager: ["amazon_kdp_report_store", "amazon_kdp_sales_snapshots"],
  publishing_manager: ["amazon_kdp_report_store", "amazon_kdp_sales_snapshots", "production_intake"],
  services_manager: ["content_scripts", "content_calendar", "company_queue"],
  software_engineer: ["github_repository", "notion_workspace", "company_queue", "agent_runs"],
  app_factory_engineer: ["github_repository", "company_queue", "agent_runs"],
  app_factory_product_designer: ["github_repository", "company_queue"],
  app_factory_ui_engineer: ["github_repository", "company_queue"],
  app_factory_backend_engineer: ["github_repository", "company_queue"],
  app_factory_build_engineer: ["github_repository", "agent_runs", "company_queue"],
  sales_agent: ["youtube_channels", "youtube_snapshots", "tiktok_accounts", "content_scripts"],
  paid_media_director: ["company_queue", "gateway_audit", "agent_runs"],
  tiktok_ads_operator: ["gateway_audit", "company_queue"],
  ads_performance_analyst: ["gateway_audit", "company_queue"],
  ads_compliance_reviewer: ["gateway_audit", "company_queue"],
  finance_controller: ["amazon_kdp_report_store", "amazon_kdp_sales_snapshots"],
  operations_qa: ["company_queue", "agent_runs", "gateway_audit"]
};

// The operation a department accepts in task.input.execution.operation when a
// handoff targets it. content_producer keeps its existing create_content_script
// adapter (in index.ts); every other department accepts the digest operation.
export function operationForAgentKey(agentKey: string): string {
  return agentKey === "content_producer" ? "create_content_script" : DIGEST_OPERATION;
}

export interface DigestDeps {
  rest: (path: string, init?: any) => Promise<any>;
  clean: (v: unknown, max?: number) => string;
  nowIso?: () => string;
  randomId?: () => string;
}

function stableStringify(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function countRecords(value: any): number {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    if (typeof value.total_seen === "number") return value.total_seen;
    if (value.read_error) return -1;
    return 1;
  }
  return 0;
}

function samplePreview(value: any, max = 4): any[] {
  const rows = Array.isArray(value) ? value : (value && Array.isArray(value.recent) ? value.recent : []);
  return rows.slice(0, max).map((row: any) => {
    if (!row || typeof row !== "object") return row;
    const out: Record<string, unknown> = {};
    for (const key of ["id", "channel_id", "title", "status", "name", "slot_key", "created_at", "updated_at"]) {
      if (row[key] !== undefined) out[key] = row[key];
    }
    return out;
  });
}

function computeHighlights(agentKey: string, data: Record<string, any>): Record<string, unknown> {
  const highlights: Record<string, unknown> = {};
  const queue = data.company_queue;
  if (queue && typeof queue === "object" && queue.by_status) {
    highlights.company_tasks_by_status = queue.by_status;
    highlights.company_tasks_seen = queue.total_seen ?? null;
  }
  const snapshots = data.amazon_kdp_sales_snapshots;
  if (Array.isArray(snapshots) && snapshots.length) {
    let units = 0, orders = 0, royalties = 0;
    const currencies = new Set<string>();
    for (const row of snapshots) {
      units += Number(row?.units_sold || 0);
      orders += Number(row?.orders || 0);
      royalties += Number(row?.royalties || 0);
      if (row?.currency) currencies.add(String(row.currency));
    }
    highlights.kdp_period_totals = {
      snapshots: snapshots.length, units_sold: units, orders,
      royalties: Math.round(royalties * 100) / 100, currencies: [...currencies].sort()
    };
  }
  const scripts = data.content_scripts;
  if (Array.isArray(scripts) && scripts.length) {
    const byStatus: Record<string, number> = {};
    for (const row of scripts) {
      const key = String(row?.status || "unknown");
      byStatus[key] = (byStatus[key] || 0) + 1;
    }
    highlights.content_scripts_by_status = byStatus;
  }
  const channels = data.youtube_channels;
  if (Array.isArray(channels) && channels.length) {
    highlights.youtube_channels_active = channels.length;
    highlights.youtube_channels_connected = channels.filter((x: any) => x?.status === "connected").length;
  }
  const tiktok = data.tiktok_accounts;
  if (Array.isArray(tiktok) && tiktok.length) {
    highlights.tiktok_slots_seen = tiktok.length;
    highlights.tiktok_profile_stats_available = tiktok.filter((x: any) => x?.profile_stats_available === true).length;
  }
  if (agentKey === "operations_qa" || agentKey === "ceo" || agentKey === "paid_media_director") {
    const audit = data.gateway_audit;
    if (Array.isArray(audit) && audit.length) {
      highlights.gateway_audit_recent_statuses = audit.reduce((acc: Record<string, number>, row: any) => {
        const key = String(row?.status || "unknown");
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});
    }
  }
  return highlights;
}

// Executes the allow-listed internal department operation. Returns the same
// envelope as the create_content_script adapter in index.ts so the QA and
// task-completion logic treats every department uniformly.
export async function executeDepartmentDigest(deps: DigestDeps, params: {
  owner: string; agent: any; task: any; ctx: any;
}): Promise<any> {
  const { rest, clean } = deps;
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const randomId = deps.randomId || (() => crypto.randomUUID());
  const { owner, agent, task, ctx } = params;
  const agentKey = clean(agent?.agent_key, 60);
  const input = task?.input && typeof task.input === "object" ? task.input : {};
  const requested = clean(input.execution?.operation, 80);
  if (requested !== DIGEST_OPERATION) {
    return { requested: true, status: "blocked", error: "operation_not_allowlisted" };
  }
  const plannedDatasets = DEPARTMENT_DIGEST_DATASETS[agentKey];
  if (!plannedDatasets) {
    return { requested: true, status: "blocked", error: "digest_not_registered_for_agent" };
  }
  if (task?.approval_required !== false || input.external_actions_authorized === true) {
    return { requested: true, status: "blocked", error: "internal_draft_requires_non_external_task" };
  }
  const availableTools = Array.isArray(ctx?.available_tools) ? ctx.available_tools : [];
  if (!availableTools.length) {
    return { requested: true, status: "blocked", error: "no_available_department_tools" };
  }

  const taskId = clean(task?.id, 40);
  const data = ctx?.data && typeof ctx.data === "object" ? ctx.data : {};
  const evidenceRows = Array.isArray(ctx?.evidence) ? ctx.evidence : [];
  const datasets: any[] = [];
  const sampleSource: Record<string, unknown> = {};
  for (const dataset of plannedDatasets) {
    const value = data[dataset];
    const evidence = evidenceRows.find((x: any) => clean(x?.dataset, 80) === dataset && x?.verified_at);
    if (value === undefined || value === null) {
      datasets.push({ dataset, status: "not_collected", records_read: 0 });
      continue;
    }
    if (value && typeof value === "object" && value.read_error) {
      datasets.push({ dataset, status: "read_error", error: clean(value.read_error, 180), records_read: -1 });
      continue;
    }
    const records = countRecords(value);
    datasets.push({
      dataset,
      status: "read",
      records_read: records,
      tool_key: clean(evidence?.tool_key, 60) || null,
      adapter: clean(evidence?.adapter, 80) || null,
      verified_at: evidence?.verified_at || null
    });
    sampleSource[dataset] = samplePreview(value);
  }
  const readDatasets = datasets.filter((x) => x.status === "read");
  if (!readDatasets.length) {
    return {
      requested: true, status: "blocked", error: "no_verified_department_data",
      detail: "None of the department's granted tools returned verifiable data for this run.",
      datasets
    };
  }

  const startedAt = nowIso();
  const digestCore = {
    task_id: taskId,
    agent_key: agentKey,
    generated_at: startedAt,
    datasets,
    highlights: computeHighlights(agentKey, data),
    samples: sampleSource
  };
  const digestSha256 = await sha256Hex(stableStringify(digestCore));
  const digest = { ...digestCore, sha256: digestSha256 };
  const memoryKey = DIGEST_MEMORY_KEY_PREFIX + agentKey;
  const anchorTool = availableTools.find((x: any) => x.tool_key === "zoz_company_runtime") || availableTools[0];

  // Idempotency: a prior artifact for this exact task is reused, never duplicated.
  const priorRows = await rest(
    "zoz_pro_agent_memory?owner_id=eq." + encodeURIComponent(owner) +
    "&memory_key=eq." + encodeURIComponent(memoryKey) +
    "&select=id,memory_key,content,updated_at&limit=1"
  );
  const prior = Array.isArray(priorRows) ? priorRows[0] : null;
  if (prior?.id && clean(prior?.content?.digest?.task_id, 40) === taskId) {
    return {
      requested: true, status: "succeeded", reused: true,
      operation: DIGEST_OPERATION, tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: clean(prior?.content?.digest?.request_id, 80) || "recovered",
      artifact: {
        type: "zoz_pro_agent_memory", id: prior.id, memory_key: memoryKey,
        sha256: clean(prior?.content?.digest?.sha256, 80) || digestSha256,
        records: readDatasets.reduce((acc, x) => acc + x.records_read, 0),
        verified_at: prior.updated_at || startedAt
      }
    };
  }

  const requestId = randomId();
  let auditId = "";
  try {
    const auditRows = await rest("zoz_pro_tool_gateway_audit", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        owner_id: owner, agent_id: agent?.id || null,
        tool_id: anchorTool?.tool_id || null,
        tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
        capability: DIGEST_AUDIT_CAPABILITY, status: "running", request_id: requestId,
        details: {
          company_task_id: taskId, agent_key: agentKey,
          datasets: datasets.map((x) => ({ dataset: x.dataset, status: x.status, records_read: x.records_read })),
          started_at: startedAt
        }
      })
    });
    auditId = clean(Array.isArray(auditRows) ? auditRows[0]?.id : "", 40);
    if (!auditId) throw new Error("execution_audit_start_record_missing");

    const content = {
      memory_type: "department_operational_digest",
      version: 1,
      digest: { ...digest, request_id: requestId },
      last_task: { task_id: taskId, agent_key: agentKey, at: startedAt },
      updated_at: startedAt
    };
    if (prior?.id) {
      await rest("zoz_pro_agent_memory?id=eq." + encodeURIComponent(String(prior.id)) + "&owner_id=eq." + encodeURIComponent(owner), {
        method: "PATCH",
        body: JSON.stringify({
          title: "ZOZ Pro — موجز تشغيل القسم: " + agentKey,
          content, status: "active", updated_at: startedAt
        })
      });
    } else {
      await rest("zoz_pro_agent_memory", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          owner_id: owner, memory_key: memoryKey, project: "ZOZ Pro",
          title: "ZOZ Pro — موجز تشغيل القسم: " + agentKey,
          content, status: "active", updated_at: startedAt
        })
      });
    }

    // Read-back verification: the artifact only counts when the stored row
    // carries this task's digest marker and hash.
    const verifyRows = await rest(
      "zoz_pro_agent_memory?owner_id=eq." + encodeURIComponent(owner) +
      "&memory_key=eq." + encodeURIComponent(memoryKey) +
      "&select=id,memory_key,content,updated_at&limit=1"
    );
    const verified = Array.isArray(verifyRows) ? verifyRows[0] : null;
    if (!verified?.id ||
        clean(verified?.content?.digest?.task_id, 40) !== taskId ||
        clean(verified?.content?.digest?.sha256, 80) !== digestSha256) {
      throw new Error("department_digest_readback_verification_failed");
    }

    await rest("zoz_pro_agent_memory_events", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        owner_id: owner, memory_key: memoryKey,
        event_type: "department_digest_recorded",
        payload: { task_id: taskId, agent_key: agentKey, request_id: requestId, sha256: digestSha256, verified_at: verified.updated_at }
      })
    }).catch(() => null);

    const finishedAt = nowIso();
    await rest("zoz_pro_tool_gateway_audit?id=eq." + encodeURIComponent(auditId) + "&owner_id=eq." + encodeURIComponent(owner), {
      method: "PATCH",
      body: JSON.stringify({
        status: "succeeded",
        details: {
          company_task_id: taskId, agent_key: agentKey, artifact_memory_id: verified.id,
          memory_key: memoryKey, sha256: digestSha256, verified_readback: true,
          started_at: startedAt, finished_at: finishedAt
        }
      })
    });
    return {
      requested: true, status: "succeeded",
      operation: DIGEST_OPERATION, tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: requestId,
      artifact: {
        type: "zoz_pro_agent_memory", id: verified.id, memory_key: memoryKey,
        sha256: digestSha256,
        records: readDatasets.reduce((acc, x) => acc + x.records_read, 0),
        verified_at: verified.updated_at || finishedAt
      }
    };
  } catch (error) {
    const message = clean(error instanceof Error ? error.message : "department_digest_execution_failed", 260);
    if (auditId) {
      await rest("zoz_pro_tool_gateway_audit?id=eq." + encodeURIComponent(auditId) + "&owner_id=eq." + encodeURIComponent(owner), {
        method: "PATCH",
        body: JSON.stringify({
          status: "failed",
          details: { company_task_id: taskId, agent_key: agentKey, request_id: requestId, error: message, started_at: startedAt, finished_at: nowIso() }
        })
      }).catch(() => null);
    }
    return {
      requested: true, status: "failed",
      operation: DIGEST_OPERATION, tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: requestId, error: message
    };
  }
}

// ---------------------------------------------------------------------------
// Dispatcher helpers (pure; used by run_next in index.ts and unit-tested here)
// ---------------------------------------------------------------------------

export interface DispatchState {
  lease_token: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  attempts: number;
  not_before: string | null;
  last_error: string | null;
}

export function readDispatch(input: any): DispatchState {
  const raw = input && typeof input === "object" && input._dispatch && typeof input._dispatch === "object"
    ? input._dispatch : {};
  return {
    lease_token: typeof raw.lease_token === "string" ? raw.lease_token : null,
    lease_expires_at: typeof raw.lease_expires_at === "string" ? raw.lease_expires_at : null,
    heartbeat_at: typeof raw.heartbeat_at === "string" ? raw.heartbeat_at : null,
    attempts: Math.max(0, Number(raw.attempts) || 0),
    not_before: typeof raw.not_before === "string" ? raw.not_before : null,
    last_error: typeof raw.last_error === "string" ? raw.last_error : null
  };
}

export function buildDispatchLease(input: any, nowMs: number, randomId?: () => string): DispatchState {
  const prior = readDispatch(input);
  const id = randomId || (() => crypto.randomUUID());
  return {
    lease_token: id(),
    lease_expires_at: new Date(nowMs + LEASE_TTL_MS).toISOString(),
    heartbeat_at: new Date(nowMs).toISOString(),
    attempts: prior.attempts + 1,
    not_before: null,
    last_error: prior.last_error
  };
}

export function mergeDispatch(input: any, dispatch: DispatchState): Record<string, unknown> {
  const base = input && typeof input === "object" ? input : {};
  return { ...base, _dispatch: dispatch };
}

export function heartbeatPatch(input: any, dispatch: DispatchState, nowIsoValue: string): Record<string, unknown> {
  const next = { ...dispatch, heartbeat_at: nowIsoValue };
  return { input: mergeDispatch(input, next), updated_at: nowIsoValue };
}

export function computeBackoffMs(failures: number): number {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, n - 1));
}

export function attemptsExhausted(attempts: number): boolean {
  return attempts >= DISPATCH_MAX_ATTEMPTS;
}

export function staleRecoveryExhausted(recoveries: number): boolean {
  return recoveries >= STALE_RECOVERY_MAX;
}

// PostgREST filter fragment that hides tasks whose dispatch backoff is still in
// the future. Tasks without a _dispatch marker stay eligible.
export function notBeforeQueueFilter(nowIsoValue: string): string {
  return "&or=(input->_dispatch->>not_before.is.null,input->_dispatch->>not_before.lte." + encodeURIComponent(nowIsoValue) + ")";
}

// Lease guard appended to completion writes so a worker whose lease was
// recovered by the stale-task sweeper cannot clobber the new owner's work.
export function leaseGuardFilter(dispatch: DispatchState): string {
  return "&input->_dispatch->>lease_token=eq." + encodeURIComponent(dispatch.lease_token || "");
}
