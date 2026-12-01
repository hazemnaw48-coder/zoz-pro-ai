import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createOperator } from "../src/operator/operator.js";
import { openFileJobStore } from "../src/operator/store-file.js";
import { createSafeExecutors, UNAVAILABLE } from "../src/operator/executors.js";
import { createMockSender, createMetaSender } from "../src/operator/senders.js";

const OWNER = "15550001111", PNID = "TEST_PHONE_ID", SECRET = "test-app-secret";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const body = (text, id, from = OWNER, ts = T0) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: {
  metadata: { phone_number_id: PNID }, messages: [{ id, from, type: "text", timestamp: String(Math.floor(ts / 1000)), text: { body: text } }] } }] }] });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "op-"));
function fixtureRepo(failing = false) {
  const d = tmp(); fs.mkdirSync(path.join(d, "test")); fs.mkdirSync(path.join(d, "docs"));
  fs.writeFileSync(path.join(d, "test", "a.test.js"), `import t from "node:test"; import a from "node:assert/strict"; t("a",()=>a.equal(1,${failing ? 2 : 1})); t("b",()=>a.ok(true));`);
  fs.writeFileSync(path.join(d, "docs", "X.md"), "# Title\nline two\n");
  fs.writeFileSync(path.join(d, "package.json"), '{"type":"module"}');
  return d;
}
function boot(file, { repo, sender = createMockSender(), executors } = {}) {
  const store = openFileJobStore(file);
  const tenant = { tenantId: "t", phoneNumberId: PNID, appSecret: SECRET, verifyToken: "vt", getOwnerSession: () => ({ phone: "+" + OWNER, active: true, expiresAt: T0 + 9e9 }) };
  const op = createOperator({ tenant, store, sender, executors: executors ?? createSafeExecutors({ repoRoot: repo, store }) });
  const post = (text, id, now = T0, from) => { const raw = body(text, id, from, now); return op.handleWebhook({ rawBody: raw, headers: { "x-hub-signature-256": sign(raw) }, now }); };
  return { op, store, sender, post };
}

test("restart: queued job survives and runs after reboot; replay after restart is deduplicated", async () => {
  const file = path.join(tmp(), "s.json"), repo = fixtureRepo();
  let a = boot(file, { repo });
  const r = await a.post("run tests", "wamid.R1");
  const id = r.body.results[0].jobId;
  const b = boot(file, { repo });                       // process "restart"
  assert.equal(b.store.get(id).state, "queued");
  assert.equal((await b.post("run tests", "wamid.R1")).body.results[0].duplicate, true);
  assert.equal(b.store.list().length, 1);
  await b.op.runOnce(T0 + 1000);
  assert.equal(b.store.get(id).state, "succeeded");
  const c = boot(file, { repo });
  assert.equal(c.store.get(id).state, "succeeded");
  assert.equal((await c.post("run tests", "wamid.R1")).body.results[0].duplicate, true);
});

test("crash mid-run: lease survives restart, then expires and job is retried (not lost, not duplicated)", async () => {
  const file = path.join(tmp(), "s.json"), repo = fixtureRepo();
  const a = boot(file, { repo });
  const id = (await a.post("run tests", "wamid.C1")).body.results[0].jobId;
  a.store.claim("crashed-worker", T0 + 1000);           // worker dies here
  const b = boot(file, { repo });
  assert.equal(b.store.get(id).state, "running");
  assert.equal(await b.op.runOnce(T0 + 2000), null, "lease still valid, nothing claimable");
  await b.op.runOnce(T0 + 1000 + 60_001);               // sweep -> retry_wait (backoff 5s)
  assert.equal(b.store.get(id).state, "retry_wait");
  await b.op.runOnce(T0 + 1000 + 60_001 + 5000);
  assert.equal(b.store.get(id).state, "succeeded");
  assert.equal(b.store.get(id).attempts, 2);
});

test("approval survives restart; replayed approval is a no-op; TTL boundary is 30 min", async () => {
  const file = path.join(tmp(), "s.json"), repo = fixtureRepo();
  let ran = 0; const ex = { merge: async () => { ran++; return { ok: true, evidence: ["mock merge"] }; } };
  const a = boot(file, { repo, executors: ex });
  const job = a.store.get((await a.post("merge PR 5", "wamid.P1")).body.results[0].jobId);
  const code = job.approval.code;
  const b = boot(file, { repo, executors: ex });
  const t = T0 + 30 * 60_000 - 1000;                    // 29:59
  await b.post(`وافق ${code}`, "wamid.P2", t);
  assert.equal(b.store.get(job.id).state, "queued");
  await b.op.runOnce(t + 1000);
  assert.equal(ran, 1);
  await b.post(`وافق ${code}`, "wamid.P2", t + 2000);   // replay same wamid
  await b.post(`وافق ${code}`, "wamid.P3", t + 3000);   // new message, same code
  await b.op.runOnce(t + 4000);
  assert.equal(ran, 1, "executed exactly once");
  const c = boot(path.join(tmp(), "s2.json"), { repo, executors: ex });
  const j2 = c.store.get((await c.post("merge PR 6", "wamid.Q1")).body.results[0].jobId);
  await c.post(`وافق ${j2.approval.code}`, "wamid.Q2", T0 + 30 * 60_000);  // exactly 30:00 => expired
  assert.equal(j2.state, "expired");
  await c.op.runOnce(T0 + 31 * 60_000);
  assert.equal(ran, 1);
});

test("approval binds to exact job: code for A cannot run B; edited text invalidates", async () => {
  const repo = fixtureRepo(); const ran = [];
  const ex = { merge: async (j) => { ran.push(j.text); return { ok: true, evidence: ["m"] }; } };
  const a = boot(path.join(tmp(), "s.json"), { repo, executors: ex });
  const A = a.store.get((await a.post("merge PR 1", "w1")).body.results[0].jobId);
  const B = a.store.get((await a.post("merge PR 2", "w2")).body.results[0].jobId);
  await a.post(`approve ${A.approval.code}`, "w3");
  B.text = "merge PR 2"; A.text = "merge PR 1 and PR 2";   // tamper A after approval
  await a.op.drain(() => T0 + 5000);
  assert.deepEqual(ran, []);
  assert.equal(A.state, "failed");
  assert.equal(B.state, "awaiting_approval");
});

test("real executors: run_tests passes on fixture, fails honestly on failing tests, never reports success on failure", async () => {
  const good = boot(path.join(tmp(), "s.json"), { repo: fixtureRepo() });
  const j = good.store.get((await good.post("run tests test/a.test.js", "w1")).body.results[0].jobId);
  await good.op.runOnce(T0 + 1000);
  assert.equal(j.state, "succeeded");
  assert.match(j.result.evidence[0], /2 passed, 0 failed/);
  const bad = boot(path.join(tmp(), "s.json"), { repo: fixtureRepo(true) });
  const k = bad.store.get((await bad.post("run tests", "w2")).body.results[0].jobId);
  await bad.op.runOnce(T0 + 1000);
  assert.notEqual(k.state, "succeeded");
  assert.ok(!bad.sender.sent.some((m) => /تم التحقق/.test(m.text)));
  const miss = bad.store.get((await bad.post("run tests test/nope.test.js", "w3")).body.results[0].jobId);
  await bad.op.runOnce(T0 + 2000);
  assert.equal(miss.state, "failed");
});

test("real executors: status/report/followup/read work; read refuses paths outside README/docs", async () => {
  const x = boot(path.join(tmp(), "s.json"), { repo: fixtureRepo() });
  const ids = [];
  for (const [i, t] of ["status", "report", "read docs/X.md", "read ../../etc/passwd", "read docs/../package.json"].entries()) ids.push((await x.post(t, "r" + i)).body.results[0].jobId);
  ids.push((await x.post("follow up J-0001", "r9")).body.results[0].jobId);
  await x.op.drain(() => T0 + 1000);
  const st = ids.map((id) => x.store.get(id).state);
  assert.deepEqual(st, ["succeeded", "succeeded", "succeeded", "failed", "failed", "succeeded"]);
  assert.match(x.store.get(ids[0]).result.evidence.join(" "), /executors unavailable: analyze, build_branch, preview/);
  assert.match(x.store.get(ids[2]).result.evidence.join(" "), /Title/);
});

test("unavailable executors are explicit failures, not mocks", async () => {
  const x = boot(path.join(tmp(), "s.json"), { repo: fixtureRepo() });
  for (const [t, kind] of [["analyze the logs", "analyze"], ["build a branch for x", "build_branch"], ["preview the site", "preview"]]) {
    const j = x.store.get((await x.post(t, "u" + kind)).body.results[0].jobId);
    await x.op.runOnce(T0 + 1000);
    assert.equal(j.state, "failed");
    assert.match(j.error, /^executor_unavailable/);
    assert.ok(UNAVAILABLE[kind]);
    assert.match(x.sender.sent.at(-1).text, /executor_unavailable/);
  }
});

test("outbound adapters: mock is labelled; Meta adapter builds the right request and needs config", async () => {
  const x = boot(path.join(tmp(), "s.json"), { repo: fixtureRepo() });
  await x.post("status", "s1");
  assert.equal(x.op.outbox.at(-1).adapter, "MOCK_ADAPTER_NOT_WHATSAPP");
  assert.throws(() => createMetaSender({}), /not_configured/);
  let seen;
  const m = createMetaSender({ accessToken: "TEST", phoneNumberId: "123", graphVersion: "v21.0", fetchImpl: async (u, o) => { seen = { u, o }; return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.X" }] }) }; } });
  assert.equal(m.label, "META_CLOUD_API");
  const r = await m({ to: "+15550001111", text: "hi" });
  assert.equal(r.providerMessageId, "wamid.X");
  assert.equal(seen.u, "https://graph.facebook.com/v21.0/123/messages");
  assert.equal(JSON.parse(seen.o.body).to, "15550001111");
});

test("corrupt state file is quarantined, not crashed on", () => {
  const f = path.join(tmp(), "s.json"); fs.writeFileSync(f, "{not json");
  const s = openFileJobStore(f);
  assert.equal(s.list().length, 0);
  assert.ok(fs.readdirSync(path.dirname(f)).some((n) => n.includes("corrupt")));
});
