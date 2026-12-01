// Local, offline end-to-end for the ZOZ operator pump (Edge Function shape).
// Starts a mock PostgREST (database) and the real handler behind a local HTTP server (the function), then drives it
// the way pg_cron + pg_net would: POST with the Bearer secret. Prints a JSON report. No network, no deploy, no cron.
// Usage: node scripts/operator-pump-e2e.mjs
import http from "node:http";
import { handle } from "../supabase/functions/zoz-operator-pump/pump-http.mjs";

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const job = (n) => ({ id: uid(n), payload: { sender_phone: "+201222748475", customer_message: `synthetic inbound ${n}`, classification: "needs_context" }, status: "queued", attempts: 0 });
const SECRET = "e2e-pump-secret";

function mockRest(state) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8"); let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch {}
    const p = new URL(req.url, "http://x").pathname; calls.push(p);
    const send = (s, d) => { res.writeHead(s, { "content-type": "application/json" }); res.end(d === undefined ? "" : JSON.stringify(d)); };
    if (p.endsWith("/zoz_operator_kill")) return send(200, [{ scope: "all", engaged: state.killAll }, { scope: "external_comms", engaged: true }, { scope: "spend", engaged: true }]);
    if (p.endsWith("/rpc/zoz_operator_enqueue")) { let n = 0; for (const j of state.jobs) if (!j.mirrored) { j.mirrored = true; n++; } return send(200, n); }
    if (p.endsWith("/rpc/zoz_operator_claim")) {
      const due = state.jobs.filter((j) => ["queued", "failed"].includes(j.status) && !j.leaseExpiresAt).slice(0, Math.min(50, Number(body.p_limit) || 20));
      for (const j of due) { j.status = "leased"; j.leaseExpiresAt = Date.now() + 60000; j.attempts += 1; }
      return send(200, due);
    }
    if (p.endsWith("/rpc/zoz_operator_complete")) {
      const j = state.jobs.find((x) => x.id === body.p_job_id); if (!j) return send(200, "missing");
      if (j.status === "succeeded") return send(200, "duplicate");
      j.status = "succeeded";
      state.outbox.push({ job_id: j.id, body: body.p_body, status: "draft", requires_owner_approval: true, send_blocked_reason: body.p_send_blocked_reason });
      state.followups.push({ job_id: j.id });
      return send(200, "succeeded");
    }
    if (p.endsWith("/rpc/zoz_operator_fail")) { const j = state.jobs.find((x) => x.id === body.p_job_id); if (!j) return send(200, "missing"); j.status = "failed"; j.leaseExpiresAt = null; return send(200, "retry"); }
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

const state = { jobs: [job(1), job(2)], killAll: true, outbox: [], followups: [], runs: [] };
const rest = await mockRest(state);
const env = { SUPABASE_URL: rest.url, SUPABASE_SERVICE_ROLE_KEY: "e2e-service-key", OPERATOR_PUMP_SECRET: SECRET };
const fn = await fnServer(env);
const post = (headers = { authorization: `Bearer ${SECRET}` }, body = {}) => fetch(`${fn.url}/`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

const health = await fetch(`${fn.url}/?health=1`).then((r) => r.json());
check("health: outbound disabled, auth ready", health.outbound === "disabled" && health.auth_ready === true, health);

const noAuth = await post({});
check("unauthenticated POST is refused", noAuth.status === 401, { status: noAuth.status });

const stopped = await post();
check("emergency stop makes the pump inert", stopped.body.stopped === "emergency_stop_all" && state.outbox.length === 0, { stopped: stopped.body.stopped });

state.killAll = false;
const first = await post({ authorization: `Bearer ${SECRET}` }, { limit: 10 });
check("cron fire 1 mirrors, claims and drafts", first.body.claimed === 2 && state.outbox.length === 2, { claimed: first.body.claimed, outbox: state.outbox.length });
check("every draft is owner-approval and blocked from sending", state.outbox.every((o) => o.requires_owner_approval === true && o.status === "draft" && o.send_blocked_reason === "external_comms_killed"), state.outbox.map((o) => o.send_blocked_reason));
check("follow-ups created per job", state.followups.length === 2, { followups: state.followups.length });
check("no draft contains the full sender number", state.outbox.every((o) => !String(o.body).includes("201222748475")), null);

const second = await post();
check("duplicate cron fire processes nothing twice", second.body.claimed === 0 && state.outbox.length === 2, { claimed: second.body.claimed, outbox: state.outbox.length });
check("run rows recorded", state.runs.length === 2, { runs: state.runs.length });
check("no external host contacted", fn.external.length === 0, fn.external);

report.summary = { jobs: state.jobs.length, outbox: state.outbox.length, followups: state.followups.length, runs: state.runs.length, restCalls: rest.calls.length };
report.ok = report.checks.every((c) => c.ok);
rest.server.close(); fn.server.close();
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
