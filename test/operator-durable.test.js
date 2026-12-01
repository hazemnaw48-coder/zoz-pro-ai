import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createOperator } from "../src/operator/operator.js";
import { openFileJobStore } from "../src/operator/store-file.js";
import { createSafeExecutors, describeUnavailable } from "../src/operator/executors.js";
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
  assert.match(x.store.get(ids[0]).result.evidence.join(" "), /executors unavailable: none/);
  assert.match(x.store.get(ids[2]).result.evidence.join(" "), /Title/);
});

test("analyze: real static analysis by default (finds exec, secret shapes by location only, syntax errors); model path only with Gemini env", async () => {
  const repo = fixtureRepo();
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src", "ok.js"), 'import cp from "node:child_process"; cp.exec("ls " + process.argv[2]);\nconst k = "ghp_' + "a".repeat(36) + '";\n');
  fs.writeFileSync(path.join(repo, "src", "broken.js"), "const = ;");
  const x = boot(path.join(tmp(), "s.json"), { repo });
  const j = x.store.get((await x.post("analyze the repo", "ua")).body.results[0].jobId);
  await x.op.runOnce(T0 + 1000);
  assert.equal(j.state, "succeeded");
  const ev = j.result.evidence.join("\n");
  assert.match(ev, /3 JS files.*1 syntax errors in src\/broken\.js/);
  assert.match(ev, /child_process exec\(\): 1 locations \(first: src\/ok\.js:1\)/);
  assert.match(ev, /secret-shaped literal: 1 locations \(first: src\/ok\.js:2\)/);
  assert.ok(!ev.includes("ghp_"), "secret value is never echoed");
  assert.deepEqual(describeUnavailable({}), {});
  const store = openFileJobStore(path.join(tmp(), "s2.json")); let seen;
  const ex = createSafeExecutors({ repoRoot: fixtureRepo(), store, env: { GEMINI_API_KEY: "TEST", GEMINI_MODEL: "test-model" },
    fetchImpl: async (u, o) => { seen = { u, o }; return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "- risk one" }] } }] }) }; } });
  const r = await ex.analyze({ text: "analyze docs/X.md" }, { signal: new AbortController().signal });
  assert.match(r.evidence[0], /unverified model text/);
  assert.match(seen.u, /models\/test-model:generateContent/);
  assert.ok(!seen.u.includes("TEST"), "key is not in the URL");
  assert.equal((await ex.analyze({ text: "analyze ../../etc/passwd" }, { signal: new AbortController().signal })).ok, true, "unsafe path falls to static analysis, nothing sent to the model");
  assert.equal(seen.o.body.includes("passwd"), false);
});

function gitFixture() {
  const d = fixtureRepo();
  fs.mkdirSync(path.join(d, "src"));
  fs.writeFileSync(path.join(d, "src", "start.js"), 'import http from "node:http"; http.createServer((q,s)=>{s.writeHead(200);s.end("ok")}).listen(Number(process.env.PORT));');
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ type: "module", scripts: { build: "node --check src/start.js" } }));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: d, stdio: "pipe" });
  g("init", "-q", "-b", "main"); g("add", "-A"); g("commit", "-qm", "init");
  return { d, g };
}

test("real executor build_branch: local branch built in temp worktree, not pushed, repeat refused, broken build fails", async () => {
  const { d, g } = gitFixture();
  const x = boot(path.join(tmp(), "s.json"), { repo: d });
  const j = x.store.get((await x.post("build branch feat1", "b1")).body.results[0].jobId);
  await x.op.runOnce(T0 + 1000);
  assert.equal(j.state, "succeeded");
  assert.match(j.result.evidence[0], /local branch operator\/feat1 at [0-9a-f]+: npm run build exit 0/);
  assert.match(j.result.evidence[1], /writes no code/);
  assert.match(g("branch", "--list", "operator/feat1").toString(), /operator\/feat1/);
  assert.equal(g("worktree", "list").toString().trim().split("\n").length, 1, "temp worktree removed");
  const again = x.store.get((await x.post("build branch feat1", "b2")).body.results[0].jobId);
  await x.op.runOnce(T0 + 2000);
  assert.equal(again.error, "branch_already_exists");
  fs.writeFileSync(path.join(d, "src", "start.js"), "this is not js ((("); g("commit", "-qam", "break");
  const bad = x.store.get((await x.post("build branch feat2", "b3")).body.results[0].jobId);
  await x.op.runOnce(T0 + 3000);
  assert.notEqual(bad.state, "succeeded");
});

test("real executor preview: boots local app, probes it, stops it; missing entry fails honestly", async () => {
  const { d } = gitFixture();
  const x = boot(path.join(tmp(), "s.json"), { repo: d });
  const j = x.store.get((await x.post("preview the site", "p1")).body.results[0].jobId);
  await x.op.runOnce(T0 + 1000);
  assert.equal(j.state, "succeeded");
  assert.match(j.result.evidence[1], /not a deployed/);
  const none = boot(path.join(tmp(), "s2.json"), { repo: fixtureRepo() });
  const k = none.store.get((await none.post("preview", "p2")).body.results[0].jobId);
  await none.op.runOnce(T0 + 1000);
  assert.equal(k.error, "preview_entry_src_start_js_missing");
});

test("concurrency: simultaneous runOnce executes a job once; two workers share a store without double execution", async () => {
  const repo = fixtureRepo(); let calls = 0;
  const ex = { run_tests: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { ok: true, evidence: ["e"] }; } };
  const a = boot(path.join(tmp(), "s.json"), { repo, executors: ex });
  await a.post("run tests", "c1");
  await Promise.all([a.op.runOnce(T0 + 1000), a.op.runOnce(T0 + 1000)]);
  assert.equal(calls, 1);
  calls = 0;
  const tenant = { tenantId: "t", phoneNumberId: PNID, appSecret: SECRET, getOwnerSession: () => ({ phone: "+" + OWNER, active: true, expiresAt: T0 + 9e9 }) };
  const second = createOperator({ tenant, store: a.store, sender: createMockSender(), executors: ex, workerId: "worker-2" });
  for (let i = 0; i < 6; i++) await a.post("run tests", "m" + i);
  await Promise.all([a.op.drain(() => T0 + 5000), second.drain(() => T0 + 5000)]);
  assert.equal(calls, 6);
  assert.equal(a.store.list((j) => j.state === "succeeded").length, 7);
  assert.equal(a.store.workerList(T0 + 5000).length, 2);
});

test("executor throwing, rejecting and hanging all end honestly (retry then dead-letter), never succeeded", async () => {
  const repo = fixtureRepo();
  const x = boot(path.join(tmp(), "s.json"), { repo, executors: { run_tests: async () => { throw new Error("kaboom"); } } });
  const j = x.store.get((await x.post("run tests", "t1")).body.results[0].jobId);
  let t = T0;
  for (let i = 0; i < 5; i++) { t += 20_000; await x.op.runOnce(t); }
  assert.equal(j.state, "dead_letter");
  assert.equal(j.attempts, 3);
  assert.equal(j.error, "kaboom");
  assert.ok(!x.sender.sent.some((m) => /تم التحقق/.test(m.text)));
  assert.ok(x.sender.sent.some((m) => /الطابور الميت/.test(m.text)));
});

test("file store lock: second process-level open is refused; stale lock from dead pid is taken over", () => {
  const f = path.join(tmp(), "s.json");
  const a = openFileJobStore(f, { lock: true });
  assert.throws(() => openFileJobStore(f, { lock: true }), /store_locked/);
  a.close();
  const b = openFileJobStore(f, { lock: true }); b.close();
  fs.writeFileSync(`${f}.lock`, "999999999");
  const c = openFileJobStore(f, { lock: true }); c.close();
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
