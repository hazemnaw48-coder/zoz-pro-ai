// Local, offline end-to-end for the ZOZ operator pump (Edge Function shape).
// Starts a mock PostgREST (database) and the real handler behind a local HTTP server (the function), then drives it
// the way pg_cron + pg_net would: POST with the Bearer secret. Prints a JSON report. No network, no deploy, no cron.
// The mock follows the migration's claim/complete/fail rules, including expired-lease recovery (a crashed run) and
// the lease-owner guard, so the report covers the same contract the SQL implements.
// Usage: node scripts/operator-pump-e2e.mjs
import http from "node:http";
import { handle } from "../supabase/functions/zoz-operator-pump/pump-http.mjs";

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const job = (n, extra = {}) => ({ id: uid(n), mirrored: true, payload: { sender_phone: "+201222748475", customer_message: `synthetic inbound ${n}`, classification: "needs_context" }, status: "queued", attempts: 0, ...extra });
const SECRET = "e2e-pump-secret";
const LADDER = [30, 120, 600, 1800];

function mockRest(state) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8"); let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch {}
    const p = new URL(req.url, "http://x").pathname; calls.push(p);
    const now = () => Date.now();
    const send = (s, d) => { res.writeHead(s, { "content-type": "application/json" }); res.end(d === undefined ? "" : JSON.stringify(d)); };
    if (p.endsWith("/zoz_operator_kill")) return send(200, [{ scope: "all", engaged: state.killAll }, { scope: "external_comms", engaged: true }, { scope: "spend", engaged: true }]);
    if (p.endsWith("/rpc/zoz_operator_enqueue")) { let n = 0; for (const j of state.jobs) if (!j.mirrored) { j.mirrored = true; n++; } return send(200, n); }
    if (p.endsWith("/rpc/zoz_operator_claim")) {
      const cap = Number(body.p_max_attempts) || 4;
      const leaseMs = Math.max(30, Math.min(900, Number(body.p_lease_seconds) || 120)) * 1000;
      for (const j of state.jobs) {
        if (j.status === "leased" && j.leaseExpiresAt && j.leaseExpiresAt < now() && j.attempts >= cap) {
          j.status = "dead"; j.leaseOwner = null; j.leaseExpiresAt = null;
          if (!state.dead.some((d) => d.job_id === j.id)) state.dead.push({ job_id: j.id, attempts: j.attempts, last_error_code: "lease_expired" });
        }
      }
      const due = state.jobs.filter((j) => {
        const free = !j.leaseExpiresAt || j.leaseExpiresAt < now();
        if (j.status === "queued" || j.status === "failed") return free && (!j.nextAttemptAt || j.nextAttemptAt <= now());
        if (j.status === "leased") return Boolean(j.leaseExpiresAt) && j.leaseExpiresAt < now() && j.attempts < cap;
        return false;
      }).slice(0, Math.min(50, Number(body.p_limit) || 20));
      for (const j of due) { j.status = "leased"; j.leaseOwner = body.p_lease_owner; j.leaseExpiresAt = now() + leaseMs; j.attempts += 1; }
      return send(200, due);
    }
    if (p.endsWith("/rpc/zoz_operator_complete")) {
      const j = state.jobs.find((x) => x.id === body.p_job_id); if (!j) return send(200, "missing");
      if (j.status === "succeeded") return send(200, "duplicate");
      if (j.status === "dead") return send(200, "dead");
      if (body.p_lease_owner && (j.leaseOwner ?? "") !== body.p_lease_owner) return send(200, "lease_lost");
      if (state.failComplete.has(j.id)) return send(500, { message: "synthetic complete failure" });
      j.status = "succeeded"; j.leaseOwner = null; j.leaseExpiresAt = null;
      if (!state.outbox.some((o) => o.job_id === j.id)) state.outbox.push({ job_id: j.id, body: body.p_body, status: "draft", requires_owner_approval: true, send_blocked_reason: body.p_send_blocked_reason });
      if (!state.followups.some((f) => f.job_id === j.id)) state.followups.push({ job_id: j.id });
      return send(200, "succeeded");
    }
    if (p.endsWith("/rpc/zoz_operator_fail")) {
      const j = state.jobs.find((x) => x.id === body.p_job_id); if (!j) return send(200, "missing");
      if (j.status === "succeeded") return send(200, "duplicate");
      if (j.status === "dead") return send(200, "dead");
      if (body.p_lease_owner && (j.leaseOwner ?? "") !== body.p_lease_owner) return send(200, "lease_lost");
      const cap = Number(body.p_max_attempts) || 4;
      j.leaseOwner = null; j.leaseExpiresAt = null;
      if (j.attempts >= cap) {
        j.status = "dead";
        if (!state.dead.some((d) => d.job_id === j.id)) state.dead.push({ job_id: j.id, attempts: j.attempts, last_error_code: body.p_error });
        return send(200, "dead");
      }
      j.status = "failed"; j.nextAttemptAt = now() + LADDER[Math.min(j.attempts, LADDER.length) - 1] * 1000;
      return send(200, "retry");
    }
    if (p.endsWith("/zoz_operator_runs")) { state.runs.push(body); return send(201); }
    return send(404, { error: "no_route" });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, url: `http://127.0.0.1:${server.address().port}`, calls })));
}

function fnServer(env) {
  const external = [];
  const fetchImpl = async (url, init) => {
    const h = new URL(String(url)).hostname;
    if (h !== "127.0.0.1" && h !== "localhost") { external.push(h); throw new Error(`external request blocked: ${h}`); }
    return fetch(url, init);
  };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const response = await handle(new Request(`http://fn.local${req.url}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : body }), env, { fetchImpl });
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(await response.text());
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, url: `http://127.0.0.1:${server.address().port}`, external })));
}

const report = { at: new Date().toISOString(), checks: [], note: "LOCAL_SYNTHETIC — mock database, no Meta, no deploy, no cron" };
const check = (name, ok, detail) => { report.checks.push({ name, ok, detail }); return ok; };

const state = { jobs: [], killAll: true, outbox: [], followups: [], dead: [], runs: [], failComplete: new Set() };
const rest = await mockRest(state);
const envA = { SUPABASE_URL: rest.url, SUPABASE_SERVICE_ROLE_KEY: "e2e-service-key", OPERATOR_PUMP_SECRET: SECRET, OPERATOR_PUMP_LEASE_OWNER: "e2e-worker-a" };
const envB = { ...envA, OPERATOR_PUMP_LEASE_OWNER: "e2e-worker-b" };
const fn = await fnServer(envA);
const fnB = await fnServer(envB);
const post = (body = {}, headers = { authorization: `Bearer ${SECRET}` }, server = fn) =>
  fetch(`${server.url}/`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

const health = await fetch(`${fn.url}/?health=1`).then((r) => r.json());
check("health: outbound disabled, auth ready", health.outbound === "disabled" && health.auth_ready === true, health);

const noAuth = await post({}, {});
check("unauthenticated POST is refused", noAuth.status === 401, { status: noAuth.status });

state.jobs.push(job(1), job(2));
const stopped = await post();
check("emergency stop makes the pump inert", stopped.body.stopped === "emergency_stop_all" && state.outbox.length === 0, { stopped: stopped.body.stopped });

state.killAll = false;
const first = await post({ limit: 10 });
check("cron fire 1 mirrors, claims and drafts", first.body.claimed === 2 && state.outbox.length === 2, { claimed: first.body.claimed, outbox: state.outbox.length });
check("every draft is owner-approval and blocked from sending", state.outbox.every((o) => o.requires_owner_approval === true && o.status === "draft" && o.send_blocked_reason === "external_comms_killed"), state.outbox.map((o) => o.send_blocked_reason));
check("follow-ups created per job", state.followups.length === 2, { followups: state.followups.length });
check("no draft contains the full sender number", state.outbox.every((o) => !String(o.body).includes("201222748475")), null);

const second = await post();
check("duplicate cron fire processes nothing twice", second.body.claimed === 0 && state.outbox.length === 2, { claimed: second.body.claimed, outbox: state.outbox.length });
check("run rows recorded", state.runs.length === 2, { runs: state.runs.length });

// A crashed run: the row stays leased, nobody takes it while the lease is live, and it comes back when it expires.
state.jobs.push(job(3, { status: "leased", attempts: 1, leaseOwner: "crashed-worker", leaseExpiresAt: Date.now() + 60000 }));
const live = await post();
check("a live lease is left alone", live.body.claimed === 0 && state.jobs.find((j) => j.id === uid(3)).leaseOwner === "crashed-worker", { claimed: live.body.claimed });
state.jobs.find((j) => j.id === uid(3)).leaseExpiresAt = Date.now() - 1000;
const recovered = await post({}, undefined, fnB);
const j3 = state.jobs.find((j) => j.id === uid(3));
check("an expired lease is reclaimed by the next fire", recovered.body.claimed === 1 && j3.status === "succeeded", { claimed: recovered.body.claimed, status: j3.status });
check("the lost attempt is counted, not reset", j3.attempts === 2, { attempts: j3.attempts });
check("recovery writes exactly one draft", state.outbox.filter((o) => o.job_id === uid(3)).length === 1, null);

// An expired lease that has used up its attempts is buried instead of cycling forever.
state.jobs.push(job(4, { status: "leased", attempts: 4, leaseOwner: "gone", leaseExpiresAt: Date.now() - 1000 }));
const exhausted = await post();
check("an exhausted expired lease is dead-lettered, not re-claimed", exhausted.body.claimed === 0 && state.jobs.find((j) => j.id === uid(4)).status === "dead" && state.dead.length === 1, { claimed: exhausted.body.claimed, dead: state.dead.length });

// Retry ladder: a failing job waits out its backoff, then dead-letters at the cap with no draft.
state.jobs.push(job(5));
state.failComplete.add(uid(5));
const failing = await post();
const j5 = state.jobs.find((j) => j.id === uid(5));
check("a failing job retries with the first backoff rung", failing.body.failed === 1 && j5.status === "failed" && j5.nextAttemptAt - Date.now() > 20000, { failed: failing.body.failed, status: j5.status });
for (let i = 0; i < 3; i++) { j5.nextAttemptAt = 0; await post(); }
check("it dead-letters at the attempt limit", j5.status === "dead" && state.dead.length === 2, { status: j5.status, dead: state.dead.length });
check("a dead job produces no draft", !state.outbox.some((o) => o.job_id === uid(5)), null);

check("no external host contacted", fn.external.length === 0 && fnB.external.length === 0, [...fn.external, ...fnB.external]);

report.summary = { jobs: state.jobs.length, outbox: state.outbox.length, followups: state.followups.length, dead: state.dead.length, runs: state.runs.length, restCalls: rest.calls.length };
report.ok = report.checks.every((c) => c.ok);
rest.server.close(); fn.server.close(); fnB.server.close();
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
