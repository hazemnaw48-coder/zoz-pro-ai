// Event router: per-route permission separation, dedupe, audit, signed synthetic Meta payloads (messages + statuses). Local only, MOCK sender.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";

const OWNER = "15550001111", CUST = "15552223333", SUP = "15554445555", PN = "PN_ROUTER", S = "router-secret", ISECRET = "ing";
Object.assign(process.env, { ZOZ_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "op-rt-")), ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1",
  META_WHATSAPP_APP_SECRET: S, META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: PN, ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER,
  ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z", ZOZ_OPERATOR_SUPPORT_PHONES: "+" + SUP, ZOZ_OPERATOR_INGEST_SECRET: ISECRET });
delete process.env.META_WHATSAPP_ACCESS_TOKEN;
const { server } = await import("../src/server.js");
const { resetOperatorForTests } = await import("../src/operator/mount.js");
const { can, ROUTES, extractEvents } = await import("../src/operator/router.js");

const payload = ({ messages = [], statuses = [], pn = PN, field = "messages" }) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: pn }, messages, statuses } }] }] });
const msg = (id, from, text) => ({ id, from, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } });
const sign = (raw, secret = S) => ({ "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(raw).digest("hex") });

test("permission table: only owner_command may create jobs, approve or reply (pure)", () => {
  for (const r of Object.keys(ROUTES)) for (const a of ["createJobs", "approve", "reply"]) assert.equal(can(r, a), r === "owner_command", `${r}.${a}`);
  assert.equal(can("nonexistent", "createJobs"), false);
  const ev = extractEvents(JSON.parse(payload({ messages: [msg("a", OWNER, "x")], statuses: [{ id: "s", status: "delivered", recipient_id: CUST }] })));
  assert.deepEqual(ev.map((e) => e.kind), ["message", "status"]);
});

test("router over HTTP: signed payloads route to separate lanes, dedupe, audit, no cross-lane power", async () => {
  resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok" };
  const post = (raw, h = sign(raw)) => fetch(base + "/operator/whatsapp", { method: "POST", body: raw, headers: h });
  const jobs = async () => (await (await fetch(base + "/operator/jobs", { headers: B })).json()).jobs;
  const outCount = async () => (await (await fetch(base + "/operator/outbox", { headers: B })).json()).outbox?.length ?? 0;
  try {
    assert.equal((await post(payload({ messages: [msg("w1", CUST, "status")] }), {})).status, 401, "unsigned rejected");
    assert.equal((await post(payload({ messages: [msg("w1", CUST, "status")] }), sign("x"))).status, 401, "wrong signature rejected");
    assert.equal((await jobs()).length, 0);

    // customer saying the owner's command word, plus a fake approval: nothing is created, nothing is answered
    const before = await outCount();
    const c = payload({ messages: [msg("c1", CUST, "status"), msg("c2", CUST, "approve J-0001 ABC123"), msg("c3", CUST, "deploy production")] });
    assert.equal((await post(c)).status, 200);
    assert.equal((await jobs()).length, 0, "customer lane creates no jobs");
    assert.equal(await outCount(), before, "customer lane triggers no outbound message");
    // support lane: same powers (none)
    assert.equal((await post(payload({ messages: [msg("s1", SUP, "status")] }))).status, 200);
    assert.equal((await jobs()).length, 0, "support lane creates no jobs");
    // delivery statuses: audit only
    assert.equal((await post(payload({ statuses: [{ id: "wamid.out1", status: "delivered", recipient_id: CUST }, { id: "wamid.out1", status: "read", recipient_id: CUST }] }))).status, 200);
    // other number: ignored
    assert.equal((await post(payload({ pn: "OTHER", messages: [msg("o1", OWNER, "status")] }))).status, 200);
    assert.equal((await jobs()).length, 0, "other number ignored even from the owner phone");

    // owner command: becomes a job
    assert.equal((await post(payload({ messages: [msg("ow1", OWNER, "status")] }))).status, 200);
    for (let i = 0; i < 20 && !(await jobs()).some((j) => j.state === "succeeded"); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await jobs()).length, 1, "only the owner lane produced a job");

    // dedupe: replay of every payload changes nothing
    for (const raw of [c, payload({ messages: [msg("s1", SUP, "status")] }), payload({ messages: [msg("ow1", OWNER, "status")] })]) await post(raw);
    await post(payload({ statuses: [{ id: "wamid.out1", status: "delivered", recipient_id: CUST }] }));
    assert.equal((await jobs()).length, 1, "replays create no second job");

    const rt = await (await fetch(base + "/operator/routes", { headers: B })).json();
    assert.equal(rt.counts.customer.received, 3); assert.equal(rt.counts.customer.duplicate, 3);
    assert.equal(rt.counts.support.received, 1); assert.equal(rt.counts.support.duplicate, 1);
    assert.equal(rt.counts.delivery_status.received, 2); assert.equal(rt.counts.delivery_status.duplicate, 1);
    assert.equal(rt.counts.owner_command.received, 2, "owner replay reaches handleMessage and is deduped there");
    const dump = JSON.stringify(rt);
    assert.ok(!dump.includes("deploy production") && !dump.includes("ABC123"), "message bodies are never stored in the route inbox");
    assert.ok(!dump.includes(CUST) && dump.includes("***3333"), "sender numbers are masked");
    assert.equal((await fetch(base + "/operator/routes")).status, 401, "route summary is bearer-only");

    // audit feed records route events
    const ev = await (await fetch(base + "/operator/events?limit=200", { headers: B })).json();
    assert.ok((ev.events ?? []).some((e) => e.type === "route_event" && e.route === "customer"), "route_event audit entries exist");
  } finally { server.close(); resetOperatorForTests(); }
});

test("ingest lanes: system_alert and instinct_notice are recorded for the owner, never run as commands, deduped", async () => {
  resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, B = { authorization: "Bearer tok" };
  const ing = (o) => { const raw = JSON.stringify({ messageId: "i1", from: OWNER, text: "deploy production now", receivedAt: Date.now() - 5, ...o }); const ts = Date.now();
    return fetch(base + "/operator/ingest", { method: "POST", body: raw, headers: { "x-zoz-timestamp": String(ts), "x-zoz-signature": "sha256=" + createHmac("sha256", ISECRET).update(`${ts}.${raw}`).digest("hex") } }); };
  const jobsN = async () => (await (await fetch(base + "/operator/jobs", { headers: B })).json()).jobs.length;
  const n0 = await jobsN();   // file store persists across the previous test: compare, do not assume empty
  try {
    for (const source of ["system_alert", "instinct_notice"]) { assert.equal((await ing({ source })).status, 200); assert.equal((await ing({ source })).status, 200); }
    assert.equal(await jobsN(), n0, "alert/notice lanes never create jobs, even with command-looking text");
    const rt = await (await fetch(base + "/operator/routes", { headers: B })).json();
    assert.equal(rt.counts.system_alert.received, 1); assert.equal(rt.counts.system_alert.duplicate, 1);
    assert.equal(rt.counts.instinct_notice.received, 1); assert.equal(rt.counts.instinct_notice.duplicate, 1);
  } finally { server.close(); resetOperatorForTests(); }
});
