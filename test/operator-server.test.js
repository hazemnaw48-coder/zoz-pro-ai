import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";

const OWNER = "15550001111", PNID = "TEST_PHONE_ID", SECRET = "test-app-secret";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "op-srv-"));
Object.assign(process.env, {
  ZOZ_DATA_DIR: dir, ZOZ_CONTROL_TOKEN: "test-control-token", ZOZ_OPERATOR_ENABLED: "1",
  META_WHATSAPP_APP_SECRET: SECRET, META_WHATSAPP_VERIFY_TOKEN: "vt", META_WHATSAPP_PHONE_NUMBER_ID: PNID,
  ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER, ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z",
});
delete process.env.META_WHATSAPP_ACCESS_TOKEN;
const { server } = await import("../src/server.js");
const { resetOperatorForTests } = await import("../src/operator/mount.js");
const sign = (raw) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const body = (text, id, from = OWNER) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: {
  metadata: { phone_number_id: PNID }, messages: [{ id, from, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } }] } }] }] });

test("server mount: auth, signature, owner identity, replay, approval, e2e with MOCK adapter", async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const wh = (raw, sig) => fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: sig ? { "x-hub-signature-256": sig } : {} });
  const bearer = { authorization: "Bearer test-control-token" };
  try {
    assert.equal(await (await fetch(`${base}/operator/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42`)).text(), "42");
    assert.equal((await fetch(`${base}/operator/whatsapp?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=42`)).status, 403);
    // status/tick need the owner bearer token
    assert.equal((await fetch(base + "/operator/status")).status, 401);
    assert.equal((await fetch(base + "/operator/status", { headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await fetch(base + "/operator/tick", { method: "POST" })).status, 401);
    // signature
    const raw = body("status", "wamid.S1");
    assert.equal((await wh(raw)).status, 401);
    assert.equal((await wh(raw, "sha256=" + "a".repeat(64))).status, 401);
    // owner identity
    assert.equal((await wh(body("status", "wamid.S2", "15559998888"), sign(body("status", "wamid.S2", "15559998888")))).status, 200);
    let st = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.equal(Object.values(st.health.counts).reduce((a, b) => a + b, 0), 0, "stranger created no job");
    // valid owner command -> job -> executor -> evidence -> mock adapter
    assert.equal((await wh(raw, sign(raw))).status, 200);
    assert.equal((await wh(raw, sign(raw))).status, 200);   // replay
    st = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.equal(st.health.counts.succeeded, 1, "one job despite replay");
    assert.equal(st.outboundAdapter, "MOCK_ADAPTER_NOT_WHATSAPP");
    assert.deepEqual(Object.keys(st.unavailableExecutors), []);
    // sensitive stays unexecuted
    const m = body("merge PR 92", "wamid.M1");
    await wh(m, sign(m));
    st = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.equal(st.health.counts.awaiting_approval, 1);
    assert.equal((await fetch(base + "/operator/tick", { method: "POST", headers: bearer })).status, 200);
    st = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.equal(st.health.counts.awaiting_approval, 1);
    assert.ok(st.health.workerAlive);
  } finally { server.close(); }
});

test("panel endpoints: bearer-only, real job data, approval CODE never exposed, page served", async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bearer = { authorization: "Bearer test-control-token" };
  const wh = (raw) => fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": sign(raw) } });
  try {
    for (const p of ["jobs", "jobs/J-0001", "queue", "agents", "approvals", "outbox", "status"]) {
      assert.equal((await fetch(`${base}/operator/${p}`)).status, 401, p);
      assert.equal((await fetch(`${base}/operator/${p}`, { headers: { authorization: "Bearer nope" } })).status, 401, p);
    }
    await wh(body("delete old branches", "wamid.PANEL1"));
    await wh(body("report", "wamid.PANEL2"));
    const ap = await (await fetch(base + "/operator/approvals", { headers: bearer })).json();
    const pend = ap.pending.find((x) => x.text === "delete old branches");
    assert.ok(pend && pend.state === "awaiting_approval" && pend.approval.expiresAt > Date.now());
    const all = JSON.stringify(await (await fetch(base + "/operator/jobs", { headers: bearer })).json())
      + JSON.stringify(ap) + JSON.stringify(await (await fetch(base + "/operator/jobs/" + pend.id, { headers: bearer })).json());
    const code = JSON.parse(fs.readFileSync(path.join(dir, "operator-state.json"), "utf8")).jobs.find((j) => j.id === pend.id).approval.code;
    assert.ok(!all.includes(code), "approval code must not appear in any panel endpoint");
    const jobs = await (await fetch(base + "/operator/jobs?state=succeeded", { headers: bearer })).json();
    assert.ok(jobs.jobs.length >= 1 && jobs.jobs.every((j) => j.state === "succeeded" && j.evidence.length > 0));
    const q = await (await fetch(base + "/operator/queue", { headers: bearer })).json();
    assert.equal(typeof q.due, "number");
    const ag = await (await fetch(base + "/operator/agents", { headers: bearer })).json();
    assert.deepEqual(ag.executors.filter((e) => !e.available).map((e) => e.kind), []);
    assert.match(ag.executors.find((e) => e.kind === "analyze").limit, /STATIC analysis/);
    assert.ok(ag.executors.find((e) => e.kind === "preview").limit.includes("LOCAL"));
    assert.equal((await fetch(base + "/operator/jobs/J-9999", { headers: bearer })).status, 404);
    const ob = await (await fetch(base + "/operator/outbox", { headers: bearer })).json();
    assert.ok(ob.outbox.every((o) => o.adapter === "MOCK_ADAPTER_NOT_WHATSAPP"));
    const page = await fetch(base + "/operator.html");
    assert.equal(page.status, 200);
    const html = await page.text();
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => new Function(script));
    assert.ok(!html.includes("innerHTML"));
    assert.ok(html.includes("/operator/"));
  } finally { server.close(); }
});

test("operator is off by default: /operator/* is 404 and unused", async () => {
  const saved = process.env.ZOZ_OPERATOR_ENABLED; delete process.env.ZOZ_OPERATOR_ENABLED; resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/operator/status`)).status, 404);
  } finally { server.close(); process.env.ZOZ_OPERATOR_ENABLED = saved; resetOperatorForTests(); }
});

test("kill/export/providers endpoints: bearer-only; kill all stops execution, export still works, no approval code in export", async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const bearer = { authorization: "Bearer test-control-token", "content-type": "application/json" };
  const wh = (raw) => fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": sign(raw) } });
  try {
    for (const p of ["kill", "export", "providers"]) assert.equal((await fetch(`${base}/operator/${p}`)).status, 401, p);
    assert.equal((await fetch(base + "/operator/kill", { method: "POST", body: "{}" })).status, 401);
    const k = await fetch(base + "/operator/kill", { method: "POST", headers: bearer, body: JSON.stringify({ scope: "all" }) });
    assert.equal((await k.json()).kill.all, true);
    const before = (await (await fetch(base + "/operator/status", { headers: bearer })).json()).health.counts.succeeded ?? 0;
    const raw = body("status", "wamid.KILL1"); assert.equal((await wh(raw)).status, 200);
    const st = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.equal(st.health.counts.succeeded ?? 0, before, "nothing executed while killed");
    assert.ok(st.health.counts.queued >= 1, "job kept queued");
    const ex = await (await fetch(base + "/operator/export", { headers: bearer })).json();
    assert.equal(ex.format, "zoz-operator-export/1"); assert.ok(!JSON.stringify(ex).includes('"code"'));
    const nd = await fetch(base + "/operator/export?table=events&format=ndjson", { headers: bearer });
    assert.equal(nd.headers.get("content-type"), "application/x-ndjson");
    const pv = await (await fetch(base + "/operator/providers", { headers: bearer })).json();
    assert.equal(pv.providers[0].id, "local-executor"); assert.match(pv.note, /does not prevent external charges/);
    assert.equal((await (await fetch(base + "/operator/kill", { method: "POST", headers: bearer, body: JSON.stringify({ scope: "all", on: false }) })).json()).kill.all, false);
    assert.equal((await fetch(base + "/operator/assign", { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(base + "/operator/agents", { method: "POST", headers: bearer, body: JSON.stringify({ name: "ro", kinds: ["status"] }) })).status, 200);
    assert.equal((await fetch(base + "/operator/assign", { method: "POST", headers: bearer, body: JSON.stringify({ jobId: "J-9999", agent: "ro" }) })).status, 422);
    assert.equal((await (await fetch(base + "/operator/agents", { headers: bearer })).json()).named[0].name, "ro");
    await fetch(base + "/operator/tick", { method: "POST", headers: bearer });
    const st2 = await (await fetch(base + "/operator/status", { headers: bearer })).json();
    assert.ok((st2.health.counts.queued ?? 0) === 0 && st2.health.counts.succeeded > before, "resumes after un-kill");
    assert.equal((await fetch(base + "/operator/kill", { method: "POST", headers: bearer, body: JSON.stringify({ scope: "nope" }) })).status, 400);
  } finally { server.close(); }
});
