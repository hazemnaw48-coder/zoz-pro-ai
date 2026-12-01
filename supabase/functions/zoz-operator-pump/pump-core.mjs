// ZOZ operator pump — runtime-agnostic core (runs in Deno Edge Functions and in Node tests).
// Contract: mirror eligible ZOZ WhatsApp-inbound tasks into the operator's own queue, claim with a lease,
// produce ONE owner-facing draft per job plus a follow-up, retry with backoff, dead-letter after the limit.
// There is no outbound path in this file: no Graph call, no customer message, no spend. Sends are not implemented here at all.

export const PUMP_VERSION = "zoz-operator-pump/1";

export const LIMITS = Object.freeze({
  maxItems: 20,          // jobs handled per run
  maxItemsCap: 50,       // hard ceiling a caller cannot exceed
  maxRuntimeMs: 8000,    // stop starting new work after this
  leaseSeconds: 120,     // a claimed job is invisible to other runs for this long
  maxAttempts: 4,        // then dead-letter
  followupSeconds: 900,  // owner triage check-in after a job completes
  maxAgeSeconds: 86400,  // only mirror source tasks newer than this (a backlog is not a burst of owner notices)
  staleAfterSeconds: 86400, // a job whose source task is older than this is dead-lettered, not handed out
});

export const BACKOFF_SECONDS = Object.freeze([30, 120, 600, 1800]);

/** Retry delay for the attempt number that just failed (1-based). */
export function backoffSeconds(attempts) {
  const n = Math.max(1, Math.min(BACKOFF_SECONDS.length, Number(attempts) || 1));
  return BACKOFF_SECONDS[n - 1];
}

export function clampLimit(v, dflt = LIMITS.maxItems) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return dflt;
  return Math.min(LIMITS.maxItemsCap, Math.max(1, Math.floor(n)));
}

/** Kill state is explicit and fail-closed: a missing row means engaged. */
export function killFrom(rows) {
  const map = { all: true, external_comms: true, spend: true };
  for (const r of Array.isArray(rows) ? rows : []) {
    const scope = String(r?.scope ?? "");
    if (scope in map) map[scope] = r?.engaged !== false;
  }
  return { all: map.all, externalComms: map.external_comms, spend: map.spend };
}

/** Decide whether this run may do anything at all. `all` engaged = the pump is inert (the seeded default). */
export function decideRun({ kill, nowMs = Date.now(), startedMs = nowMs, limits = LIMITS }) {
  if (kill?.all !== false) return { run: false, reason: "emergency_stop_all" };
  if (nowMs - startedMs > limits.maxRuntimeMs) return { run: false, reason: "runtime_limit" };
  return { run: true, reason: null };
}

/** The owner-facing draft. Internal only: it is never addressed to a customer and never sent by this function. */
export function draftBodyFor(job) {
  const input = job?.payload ?? {};
  const phone = String(input.sender_phone ?? "").replace(/\D/g, "");
  const tail = phone ? `***${phone.slice(-4)}` : "***";
  const text = String(input.customer_message ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
  const label = String(input.classification ?? "needs_context");
  return `WhatsApp inbound ${tail} [${label}]: ${text || "(no text)"} — triage and decide; nothing has been sent.`;
}

export function followupKind() { return "owner_triage_check"; }

const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function makeRest({ supabaseUrl, serviceKey, fetchImpl = fetch, timeoutMs = 12000 }) {
  const base = String(supabaseUrl ?? "").replace(/\/$/, "");
  const key = String(serviceKey ?? "");
  const headers = () => {
    const h = { apikey: key, "content-type": "application/json" };
    if (!key.startsWith("sb_secret_")) h.authorization = `Bearer ${key}`;
    return h;
  };
  const call = async (path, init = {}) => {
    if (!base || !key) throw new Error("supabase_not_configured");
    const r = await fetchImpl(`${base}/rest/v1/${path}`, { ...init, headers: { ...headers(), ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text().catch(() => "");
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!r.ok) { const e = new Error(`rest_http_${r.status}`); e.status = r.status; e.body = String(text).slice(0, 200); throw e; }
    return data;
  };
  return { call };
}

export async function loadKill({ rest }) {
  const rows = await rest.call("zoz_operator_kill?select=scope,engaged&order=scope.asc");
  return killFrom(rows);
}

/**
 * One pump run. Pure decisions above; this only moves rows through the SQL functions in the proposed migration.
 * Returns a summary. It never sends anything: the outbox row it creates is a draft awaiting the owner.
 */
export async function runPump({
  supabaseUrl, serviceKey, fetchImpl = fetch, clock = () => Date.now(), nowMs,
  leaseOwner = "edge-cron", limits = LIMITS, items,
} = {}) {
  const t0 = clock();
  const startedMs = Number.isFinite(nowMs) ? nowMs : t0;
  const rest = makeRest({ supabaseUrl, serviceKey, fetchImpl });
  const summary = {
    version: PUMP_VERSION, at: new Date(startedMs).toISOString(), leaseOwner,
    stopped: null, enqueued: 0, claimed: 0, succeeded: 0, failed: 0, dead: 0,
    outbox: 0, followups: 0, skipped: 0, errors: [], outbound: "disabled",
    limits: { ...limits, requestedItems: items ?? null },
  };

  const kill = await loadKill({ rest });
  summary.kill = kill;
  const gate = decideRun({ kill, nowMs: clock(), startedMs, limits });
  if (!gate.run) { summary.stopped = gate.reason; summary.ms = clock() - t0; return summary; }

  const want = clampLimit(items, limits.maxItems);
  try {
    summary.enqueued = Number(await rest.call("rpc/zoz_operator_enqueue", { method: "POST", body: JSON.stringify({
      p_limit: want, p_max_age_seconds: limits.maxAgeSeconds,
    }) })) || 0;
  } catch (e) {
    summary.stopped = "enqueue_failed"; summary.errors.push(String(e?.message ?? e).slice(0, 120)); summary.ms = clock() - t0; return summary;
  }

  let jobs = [];
  try {
    jobs = await rest.call("rpc/zoz_operator_claim", { method: "POST", body: JSON.stringify({
      p_limit: want, p_lease_seconds: limits.leaseSeconds, p_lease_owner: leaseOwner, p_max_attempts: limits.maxAttempts,
      p_stale_after_seconds: limits.staleAfterSeconds,
    }) });
  } catch (e) {
    summary.stopped = "claim_failed"; summary.errors.push(String(e?.message ?? e).slice(0, 120)); summary.ms = clock() - t0; return summary;
  }
  jobs = Array.isArray(jobs) ? jobs : [];
  summary.claimed = jobs.length;

  for (const job of jobs) {
    if (clock() - startedMs > limits.maxRuntimeMs) { summary.stopped = "runtime_limit"; break; }
    const id = String(job?.id ?? "");
    if (!isUuid(id)) { summary.skipped++; summary.errors.push("invalid_job_id"); continue; }
    try {
      const body = draftBodyFor(job);
      const res = await rest.call("rpc/zoz_operator_complete", { method: "POST", body: JSON.stringify({
        p_job_id: id, p_body: body, p_followup_seconds: limits.followupSeconds,
        p_send_blocked_reason: kill.externalComms ? "external_comms_killed" : "outbound_not_implemented",
        p_lease_owner: leaseOwner,
      }) });
      const status = String(res ?? "");
      if (status === "succeeded") { summary.succeeded++; summary.outbox++; summary.followups++; }
      else if (status === "duplicate") summary.skipped++;
      // The lease was taken over by another run while this one was working: it must not write anything.
      else if (status === "lease_lost") { summary.skipped++; summary.errors.push("lease_lost"); }
      else if (status === "dead") { summary.skipped++; summary.errors.push("job_dead"); }
      else if (status === "missing") { summary.skipped++; summary.errors.push("job_missing"); }
      else { summary.failed++; summary.errors.push(`complete_${status || "unknown"}`); }
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 120);
      try {
        const outcome = String(await rest.call("rpc/zoz_operator_fail", { method: "POST", body: JSON.stringify({
          p_job_id: id, p_error: msg, p_max_attempts: limits.maxAttempts, p_lease_owner: leaseOwner,
        }) }) ?? "");
        if (outcome === "dead") summary.dead++;
        else if (outcome === "retry") summary.failed++;
        else if (outcome === "lease_lost") { summary.skipped++; summary.errors.push("lease_lost"); }
        else if (outcome === "duplicate") summary.skipped++;
        else if (outcome === "missing") { summary.skipped++; summary.errors.push("job_missing"); }
        else { summary.failed++; summary.errors.push(`fail_${outcome || "unknown"}`); }
      } catch { summary.failed++; summary.errors.push("fail_rpc_failed"); }
    }
  }

  try {
    await rest.call("zoz_operator_runs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      claimed: summary.claimed, succeeded: summary.succeeded, failed: summary.failed, dead: summary.dead,
      stopped_reason: summary.stopped, limits: summary.limits, lease_owner: leaseOwner, finished_at: new Date().toISOString(),
    }) });
  } catch { /* the run row is observability, never a reason to fail the pump */ }

  summary.ms = clock() - t0;
  return summary;
}
