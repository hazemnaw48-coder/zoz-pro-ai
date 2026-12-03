// Ingest path for WhatsApp-derived notices relayed by a trusted forwarder. Local, synthetic, MOCK adapter. Not Meta, not live.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";

const OWNER = "15550001111", PNID = "TEST_PHONE_ID", ISECRET = "ingest-secret-test";
Object.assign(process.env, { ZOZ_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "op-ing-")), ZOZ_CONTROL_TOKEN: "tok", ZOZ_OPERATOR_ENABLED: "1",
  META_WHATSAPP_APP_SECRET: "s", META_WHATSAPP_VERIFY_TOKEN: "v", META_WHATSAPP_PHONE_NUMBER_ID: PNID, ZOZ_OPERATOR_OWNER_PHONE: "+" + OWNER,
  ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: "2999-01-01T00:00:00Z", ZOZ_OPERATOR_INGEST_SECRET: ISECRET });
delete process.env.META_WHATSAPP_ACCESS_TOKEN;
const { server } = await import("../src/server.js");
const { resetOperatorForTests } = await import("../src/operator/mount.js");
const hdr = (raw, ts = Date.now(), secret = ISECRET) => ({ "x-zoz-timestamp": String(ts), "x-zoz-signature": "sha256=" + createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex") });
const body = (o) => JSON.stringify({ source: "whatsapp-relay", messageId: "m1", from: OWNER, text: "status", receivedAt: Date.now() - 40, ...o });

test("ingest: signed+timestamped, owner-only, idempotent, safe-only, no approvals, never opens the Meta window; 404 without a secret", async () => {
  resetOperatorForTests();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, bearer = { authorization: "Bearer tok" };
  const post = (raw, h) => fetch(base + "/operator/ingest", { method: "POST", body: raw, headers: h });
  const counts = async () => (await (await fetch(base + "/operator/status", { headers: bearer })).json()).health.counts;
  try {
    const raw = body({});
    assert.equal((await post(raw, {})).status, 401, "no signature");
    assert.equal((await post(raw, hdr(raw, Date.now(), "wrong"))).status, 401, "wrong secret");
    assert.equal((await post(raw, hdr(raw, Date.now() - 10 * 60_000))).status, 401, "stale timestamp (replay window)");
    assert.equal((await post("{", hdr("{"))).status, 400);
    const bad = body({ text: "" }); assert.equal((await post(bad, hdr(bad))).status, 400);
    assert.deepEqual(await counts(), {}, "nothing created by rejected calls");
    assert.equal((await post(raw, hdr(raw))).status, 200);
    assert.equal((await post(raw, hdr(raw))).status, 200);   // replay of same messageId
    assert.deepEqual(await counts(), { succeeded: 1 }, "one job, executed once");
    const stranger = body({ messageId: "m2", from: "15559998888" }); assert.equal((await post(stranger, hdr(stranger))).status, 200);
    assert.deepEqual(await counts(), { succeeded: 1 }, "non-owner relay creates nothing");
    const sens = body({ messageId: "m3", text: "merge PR 5" }); await post(sens, hdr(sens));
    assert.equal((await counts()).awaiting_approval, 1, "sensitive stays gated");
    const code = (await (await fetch(base + "/operator/outbox", { headers: bearer })).json()).outbox.map((o) => /[A-Z0-9]{6,}/.exec(o.text)?.[0]).find(Boolean);
    const appr = body({ messageId: "m4", text: `approve ${code ?? "XXXXXX"}` }); await post(appr, hdr(appr));
    assert.equal((await counts()).awaiting_approval, 1, "approval via ingest is refused; job still waiting");
    const ev = (await (await fetch(base + "/operator/events?limit=500", { headers: bearer })).json()).events;
    assert.ok(ev.some((e) => e.type === "ingest_refused") && ev.some((e) => e.type === "ingest_received" && e.sourceLagMs >= 0));
    const out = (await (await fetch(base + "/operator/outbox", { headers: bearer })).json()).outbox;
    assert.ok(out.every((o) => o.adapter === "MOCK_ADAPTER_NOT_WHATSAPP") && out.every((o) => o.status !== "sent"), "no send: relay does not open the 24h window (status window_closed), mock only");
    // disabled without a secret
    delete process.env.ZOZ_OPERATOR_INGEST_SECRET; resetOperatorForTests();
    assert.equal((await post(raw, hdr(raw))).status, 404);
  } finally { server.close(); process.env.ZOZ_OPERATOR_INGEST_SECRET = ISECRET; resetOperatorForTests(); }
});
