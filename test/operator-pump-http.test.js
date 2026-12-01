// Local end-to-end for the operator pump: a mock PostgREST (the database), the real handler behind a real HTTP server
// (the Edge Function stand-in), and a cron-style caller that posts with the Bearer secret (what net.http_post does).
// Nothing here touches the network: any fetch to a host other than the mock throws.
// The mock mirrors the migration's claim/complete/fail rules, including expired-lease recovery and the lease-owner guard,
// so these tests exercise the pump against the same contract the SQL implements (the SQL itself is proven in
// test/operator-pump-migration.test.js against a real Postgres).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { handle } from "../supabase/functions/zoz-operator-pump/pump-http.mjs";

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const J = (n, extra = {}) => ({ id: uid(n), payload: { sender_phone: "+201222748475", customer_message: `msg ${n}`, classification: "needs_context" }, status: "queued", attempts: 0, ...extra });
const LADDER = [30, 120, 600, 1800];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(10); }
  return false;
}

function startMockRest(state) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
    const url = new URL(req.url, "http://127.0.0.1");
    calls.push({ method: req.method, path: url.pathname, body });
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(data === undefined ? "" : JSON.stringify(data)); };
    const p = url.pathname;
    const now = () => Date.now();

    if (p === "/rest/v1/zoz_operator_kill") return send(200, [
      { scope: "all", engaged: state.kill.all }, { scope: "external_comms", engaged: state.kill.ext }, { scope: "spend", engaged: state.kill.spend },
    ]);
    if (p === "/rest/v1/rpc/zoz_operator_enqueue") {
      let n = 0;
      for (const j of state.jobs) if (!j.mirrored) { j.mirrored = true; n++; }
      return send(200, n);
    }
    if (p === "/rest/v1/rpc/zoz_operator_claim") {
      const limit = Math.max(1, Math.min(50, Number(body.p_limit) || 20));
      const cap = Number(body.p_max_attempts) || 4;
      const leaseMs = Math.max(30, Math.min(900, Number(body.p_lease_seconds) || 120)) * 1000;
      // expired lease with no attempts left -> dead letter (what the SQL claim does before it hands anything out)
      for (const j of state.jobs) {
        if (j.status === "leased" && j.leaseExpiresAt && j.leaseExpiresAt < now() && j.attempts >= cap) {
          j.status = "dead"; j.lastError = "lease_expired"; j.leaseOwner = null; j.leaseExpiresAt = null;
          if (!state.dead.some((d) => d.job_id === j.id)) state.dead.push({ job_id: j.id, attempts: j.attempts, last_error_code: "lease_expired" });
        }
      }
      const due = state.jobs.filter((j) => {
        const free = !j.leaseExpiresAt || j.leaseExpiresAt < now();
        if (j.status === "queued" || j.status === "failed") return free && (!j.nextAttemptAt || j.nextAttemptAt <= now());
        if (j.status === "leased") return Boolean(j.leaseExpiresAt) && j.leaseExpiresAt < now() && j.attempts < cap;
        return false;
      }).slice(0, limit);
      for (const j of due) { j.status = "leased"; j.leaseOwner = body.p_lease_owner; j.leaseExpiresAt = now() + leaseMs; j.attempts += 1; }
      state.claimed.push(...due.map((j) => j.id));
      return send(200, due);
    }
    if (p === "/rest/v1/rpc/zoz_operator_complete") {
      const job = state.jobs.find((j) => j.id === body.p_job_id);
      // A test can hold a complete call open to model a worker that is still working when its lease runs out.
      if (state.holdFor.has(String(body.p_job_id)) && state.holdRemaining > 0) {
        state.holdRemaining -= 1;
        await new Promise((r) => state.held.push(r));
      }
      if (!job) return send(200, "missing");
      if (job.status === "succeeded") return send(200, "duplicate");
      if (job.status === "dead") return send(200, "dead");
      if (body.p_lease_owner && (job.leaseOwner ?? "") !== body.p_lease_owner) return send(200, "lease_lost");
      if (state.failComplete.has(job.id)) return send(500, { message: "boom" });
      job.status = "succeeded"; job.leaseOwner = null; job.leaseExpiresAt = null;
      if (!state.outbox.some((o) => o.job_id === job.id)) state.outbox.push({ job_id: job.id, body: body.p_body, status: "draft", requires_owner_approval: true, send_blocked_reason: body.p_send_blocked_reason });
      if (!state.followups.some((f) => f.job_id === job.id)) state.followups.push({ job_id: job.id });
      return send(200, "succeeded");
    }
    if (p === "/rest/v1/rpc/zoz_operator_fail") {
      const job = state.jobs.find((j) => j.id === body.p_job_id);
      if (!job) return send(200, "missing");
      if (job.status === "succeeded") return send(200, "duplicate");
      if (job.status === "dead") return send(200, "dead");
      if (body.p_lease_owner && (job.leaseOwner ?? "") !== body.p_lease_owner) return send(200, "lease_lost");
      const cap = Number(body.p_max_attempts) || 4;
      job.leaseOwner = null; job.leaseExpiresAt = null;
      if (job.attempts >= cap) {
        job.status = "dead"; job.lastError = body.p_error;
        if (!state.dead.some((d) => d.job_id === job.id)) state.dead.push({ job_id: job.id, attempts: job.attempts, last_error_code: body.p_error });
        return send(200, "dead");
      }
      job.status = "failed";
      job.nextAttemptAt = now() + LADDER[Math.min(job.attempts, LADDER.length) - 1] * 1000;
      return send(200, "retry");
    }
    if (p === "/rest/v1/zoz_operator_runs") { state.runs.push(body); return send(201); }
    return send(404, { error: "no_route", path: p });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, calls })));
}

function startFn(env, deps = {}) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const request = new Request(`http://fn.local${req.url}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : buf });
    const response = await handle(request, env, deps);
    const text = await response.text();
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(text);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function harness(t, { jobs = [], kill = { all: false, ext: true, spend: true }, failComplete = [], holdFor = [], holdCount = 0, clock } = {}) {
  const state = {
    jobs: jobs.map((j) => ({ ...j })), kill, outbox: [], followups: [], dead: [], runs: [], claimed: [],
    failComplete: new Set(failComplete), holdFor: new Set(holdFor.map(String)), holdRemaining: holdCount, held: [],
  };
  const rest = await startMockRest(state);
  const hosts = [];
  const guardFetch = async (url, init) => {
    const u = new URL(String(url));
    hosts.push(u.host);
    if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error(`external request blocked in test: ${u.host}`);
    return fetch(url, init);
  };
  const servers = [];
  // Each worker is one Edge Function instance: same database, its own lease label.
  const addWorker = async (extra = {}) => {
    const env = { SUPABASE_URL: rest.url, SUPABASE_SERVICE_ROLE_KEY: "test-service-key", OPERATOR_PUMP_SECRET: "test-pump-secret", ...extra };
    const fn = await startFn(env, { fetchImpl: guardFetch, clock });
    servers.push(fn);
    const post = (body = {}, headers = {}) => fetch(`${fn.url}/`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { ...fn, post };
  };
  t.after(() => { rest.server.close(); servers.forEach((s) => s.server.close()); });
  const worker = await addWorker();
  const auth = { authorization: "Bearer test-pump-secret" };
  // Release one held complete call so it runs against whatever the database looks like right now.
  const release = () => { const r = state.held.shift(); if (r) r(); return Boolean(r); };
  return { state, rest, fn: worker, post: worker.post, addWorker, auth, hosts, release };
}

test("1. health reports outbound disabled and needs no auth", async (t) => {
  const h = await harness(t);
  const r = await fetch(`${h.fn.url}/?health=1`);
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.service, "zoz-operator-pump");
  assert.equal(j.outbound, "disabled");
  assert.equal(j.emergency_stop_default, true);
  assert.equal(j.auth_ready, true);
  assert.equal(j.limits.maxItemsCap, 50);
  assert.equal(h.rest.calls.length, 0, "health never touches the database");
});

test("2. no token or a wrong token is refused before any database call", async (t) => {
  const h = await harness(t);
  const none = await h.post({});
  assert.equal(none.status, 401);
  const wrong = await h.post({}, { authorization: "Bearer nope" });
  assert.equal(wrong.status, 401);
  assert.equal(h.rest.calls.length, 0);
});

test("3. emergency stop (seeded default) makes the pump inert", async (t) => {
  const h = await harness(t, { jobs: [J(1)], kill: { all: true, ext: true, spend: true } });
  const r = await h.post({}, h.auth);
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.stopped, "emergency_stop_all");
  assert.equal(j.claimed, 0);
  assert.ok(!h.rest.calls.some((c) => c.path.includes("claim")), "no claim under emergency stop");
  assert.equal(h.state.outbox.length, 0);
});

test("4. a normal run mirrors, claims, drafts and follows up without sending anything", async (t) => {
  const h = await harness(t, { jobs: [J(1), J(2)] });
  const r = await h.post({ limit: 5 }, h.auth);
  const j = await r.json();
  assert.equal(j.stopped, null);
  assert.equal(j.enqueued, 2);
  assert.equal(j.claimed, 2);
  assert.equal(j.succeeded, 2);
  assert.equal(j.outbox, 2);
  assert.equal(j.followups, 2);
  assert.equal(j.outbound, "disabled");
  assert.equal(h.state.outbox.length, 2);
  for (const o of h.state.outbox) {
    assert.equal(o.status, "draft");
    assert.equal(o.requires_owner_approval, true);
    assert.equal(o.send_blocked_reason, "external_comms_killed");
    assert.ok(!o.body.includes("201222748475"));
  }
  assert.equal(h.state.runs.length, 1, "one run row recorded");
  const enq = h.rest.calls.find((c) => c.path.endsWith("/rpc/zoz_operator_enqueue"));
  const clm = h.rest.calls.find((c) => c.path.endsWith("/rpc/zoz_operator_claim"));
  assert.equal(enq.body.p_max_age_seconds, 86400, "the mirror carries the age window");
  assert.equal(clm.body.p_stale_after_seconds, 86400, "the claim carries the staleness window");
  assert.equal(clm.body.p_max_attempts, 4);
  assert.ok(h.hosts.every((x) => x.startsWith("127.0.0.1")), "no external host was contacted");
});

test("5. a duplicate cron fire processes nothing twice", async (t) => {
  const h = await harness(t, { jobs: [J(1)] });
  await h.post({}, h.auth);
  const second = await (await h.post({}, h.auth)).json();
  assert.equal(second.claimed, 0);
  assert.equal(h.state.outbox.length, 1, "still exactly one draft");
  assert.equal(h.state.followups.length, 1);
});

test("6. two overlapping fires never process the same job (lease)", async (t) => {
  const h = await harness(t, { jobs: [J(1), J(2)] });
  const [a, b] = await Promise.all([h.post({}, h.auth), h.post({}, h.auth)]);
  const [ja, jb] = [await a.json(), await b.json()];
  assert.equal(ja.claimed + jb.claimed, 2, "each job claimed exactly once");
  assert.equal(h.state.outbox.length, 2);
  assert.equal(new Set(h.state.claimed).size, 2);
});

test("7. a failing job retries with backoff and dead-letters at the attempt limit", async (t) => {
  const h = await harness(t, { jobs: [J(1)], failComplete: [uid(1)] });
  const first = await (await h.post({}, h.auth)).json();
  assert.equal(first.failed, 1);
  assert.equal(first.dead, 0);
  assert.equal(h.state.jobs[0].status, "failed");
  assert.ok(h.state.jobs[0].nextAttemptAt > Date.now(), "it waits out the backoff");
  for (let i = 0; i < 3; i++) {
    h.state.jobs[0].nextAttemptAt = 0; // the backoff would have elapsed by the next cron tick
    await h.post({}, h.auth);
  }
  assert.equal(h.state.jobs[0].status, "dead");
  assert.equal(h.state.dead.length, 1);
  assert.equal(h.state.outbox.length, 0, "a dead job produces no draft");
});

test("8. the item limit caps a run and the runtime ceiling stops it early", async (t) => {
  const many = Array.from({ length: 6 }, (_, i) => J(i + 1));
  const capped = await harness(t, { jobs: many.map((j) => ({ ...j })) });
  const r1 = await (await capped.post({ limit: 2 }, capped.auth)).json();
  assert.equal(r1.claimed, 2);
  assert.equal(capped.state.outbox.length, 2);

  let tick = 0;
  const clock = () => { tick += 400; return tick; };
  const timed = await harness(t, { jobs: [J(101), J(102)], clock });
  const r2 = await (await timed.post({ max_runtime_ms: 1000 }, timed.auth)).json();
  assert.equal(r2.claimed, 2);
  assert.equal(r2.stopped, "runtime_limit");
  assert.equal(r2.succeeded, 1, "it stops starting new work at the ceiling");
});

test("9. a run that died after claiming is recovered once its lease expires", async (t) => {
  // The row a crashed run leaves behind: claimed, leased, never completed.
  const h = await harness(t, { jobs: [J(1, { mirrored: true, status: "leased", attempts: 1, leaseOwner: "crashed-worker", leaseExpiresAt: Date.now() + 60000 })] });

  const tooSoon = await (await h.post({}, h.auth)).json();
  assert.equal(tooSoon.claimed, 0, "a live lease is left alone");
  assert.equal(h.state.jobs[0].leaseOwner, "crashed-worker");

  h.state.jobs[0].leaseExpiresAt = Date.now() - 1000;
  const recovered = await (await h.post({}, h.auth)).json();
  assert.equal(recovered.claimed, 1, "the expired lease is reclaimed");
  assert.equal(recovered.succeeded, 1);
  assert.equal(h.state.jobs[0].attempts, 2, "the lost attempt is counted");
  assert.equal(h.state.outbox.length, 1, "one draft, not two");
});

test("10. a stalled worker cannot write after another worker takes over its expired lease", async (t) => {
  const h = await harness(t, { jobs: [J(1, { mirrored: true })], holdFor: [uid(1)], holdCount: 2 });
  const slow = await h.addWorker({ OPERATOR_PUMP_LEASE_OWNER: "slow-worker" });
  const fast = await h.addWorker({ OPERATOR_PUMP_LEASE_OWNER: "fast-worker" });

  const slowRun = slow.post({}, h.auth); // claims, then sits inside complete
  assert.ok(await waitFor(() => h.state.held.length === 1), "the slow worker is holding the job mid-write");
  assert.equal(h.state.jobs[0].leaseOwner, "slow-worker");

  h.state.jobs[0].leaseExpiresAt = Date.now() - 1000; // its lease runs out while it is still working
  const fastRun = fast.post({}, h.auth);
  assert.ok(await waitFor(() => h.state.held.length === 2), "the fast worker claimed and is writing");
  assert.equal(h.state.jobs[0].leaseOwner, "fast-worker", "the expired lease was taken over");
  assert.equal(h.state.jobs[0].attempts, 2);

  assert.ok(h.release(), "let the stalled worker's write through first");
  const slowResult = await (await slowRun).json();
  assert.equal(slowResult.succeeded, 0, "the stalled worker does not count a success");
  assert.ok(slowResult.errors.includes("lease_lost"), `stale write refused: ${JSON.stringify(slowResult.errors)}`);
  assert.equal(h.state.outbox.length, 0, "the stale write created nothing");

  assert.ok(h.release());
  const fastResult = await (await fastRun).json();
  assert.equal(fastResult.succeeded, 1);
  assert.equal(h.state.outbox.length, 1, "exactly one draft in the end");
  assert.equal(h.state.jobs[0].status, "succeeded");
});

test("11. an expired lease with no attempts left is dead-lettered, not handed out again", async (t) => {
  const h = await harness(t, { jobs: [J(1, { mirrored: true, status: "leased", attempts: 4, leaseOwner: "gone", leaseExpiresAt: Date.now() - 1000 })] });
  const r = await (await h.post({}, h.auth)).json();
  assert.equal(r.claimed, 0, "an exhausted expired lease is not re-claimed");
  assert.equal(h.state.jobs[0].status, "dead");
  assert.equal(h.state.dead.length, 1);
  assert.equal(h.state.dead[0].last_error_code, "lease_expired");
  assert.equal(h.state.outbox.length, 0, "a dead job produces no draft");
});
