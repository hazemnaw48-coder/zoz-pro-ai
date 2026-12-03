import test from "node:test";
import assert from "node:assert/strict";
import {
  META_ENV, missingMetaEnv, signBody, syntheticInbound, verifyChallenge, checkHealth,
  graphNumberCheck, postSignedWebhook, sendTestMessage, maskPhone,
} from "../src/operator/meta-live.js";

const fakeFetch = (handler) => { const calls = []; const f = async (url, init = {}) => { calls.push({ url, init }); const r = handler(url, init); return { status: r.status ?? 200, ok: (r.status ?? 200) < 400, json: async () => r.json ?? {}, text: async () => r.text ?? JSON.stringify(r.json ?? {}) }; }; f.calls = calls; return f; };

test("1. missingMetaEnv reports names only and never a value", () => {
  const env = { META_WHATSAPP_APP_SECRET: "x", META_WHATSAPP_VERIFY_TOKEN: "y" };
  const m = missingMetaEnv(env);
  assert.deepEqual(m, META_ENV.filter((k) => !(k in env)));
  assert.ok(!m.includes("META_WHATSAPP_APP_SECRET"));
  assert.deepEqual(missingMetaEnv({}), META_ENV);
});

test("2. signBody is the sha256 hmac Meta expects, over the exact body", () => {
  const a = signBody('{"a":1}', "secret");
  assert.match(a, /^sha256=[0-9a-f]{64}$/);
  assert.equal(a, signBody('{"a":1}', "secret"));
  assert.notEqual(a, signBody('{"a":2}', "secret"));
});

test("3. syntheticInbound is Meta-shaped, uses our own wamid, digits only", () => {
  const { payload, body, wamid } = syntheticInbound({ from: "+20 122 274 8475", phoneNumberId: "123", wabaId: "999", text: "hi" });
  assert.match(wamid, /^wamid\.LIVETEST\./);
  assert.equal(payload.object, "whatsapp_business_account");
  const v = payload.entry[0].changes[0].value;
  assert.equal(v.metadata.phone_number_id, "123");
  assert.equal(v.messages[0].from, "201222748475");
  assert.equal(v.messages[0].text.body, "hi");
  assert.equal(JSON.parse(body).entry[0].changes[0].value.messages[0].id, wamid);
});

test("4. verifyChallenge: only subscribe + matching token echoes the challenge", () => {
  assert.deepEqual(verifyChallenge({ mode: "subscribe", token: "t", challenge: "42", expectedToken: "t" }), { ok: true, status: 200, body: "42" });
  assert.equal(verifyChallenge({ mode: "subscribe", token: "x", challenge: "42", expectedToken: "t" }).status, 403);
  assert.equal(verifyChallenge({ mode: "subscribe", token: "t", challenge: "42", expectedToken: "" }).status, 403);
  assert.equal(verifyChallenge({ mode: "status", token: "t", challenge: "42", expectedToken: "t" }).status, 400);
});

test("5. checkHealth reads the live flags", async () => {
  const f = fakeFetch(() => ({ json: { server_ready: true, owner_auth_ready: true, meta_webhook_ready: false, meta_send_ready: false, default_mode: "draft_only" } }));
  const h = await checkHealth({ baseUrl: "https://x/functions/v1/zoz-whatsapp-control", fetchImpl: f });
  assert.equal(f.calls[0].url, "https://x/functions/v1/zoz-whatsapp-control?health=1");
  assert.equal(h.serverReady, true); assert.equal(h.metaWebhookReady, false); assert.equal(h.mode, "draft_only");
});

test("6. graphNumberCheck is read-only, masks the number, surfaces the Graph error", async () => {
  const ok = fakeFetch(() => ({ json: { display_phone_number: "+20 122 274 8475", verified_name: "ZOZ", quality_rating: "GREEN" } }));
  const r = await graphNumberCheck({ version: "v21.0", phoneNumberId: "123", accessToken: "tok", fetchImpl: ok });
  assert.equal(ok.calls[0].url, "https://graph.facebook.com/v21.0/123?fields=display_phone_number,verified_name,quality_rating");
  assert.equal(ok.calls[0].init.method, undefined, "GET only");
  assert.equal(r.ok, true); assert.equal(r.numberMasked, "***8475"); assert.ok(!JSON.stringify(r).includes("+20 122 274 8475"), "full number never echoed");
  assert.ok(r.numberMasked.startsWith("***"));
  const bad = fakeFetch(() => ({ status: 401, json: { error: { code: 190, type: "OAuthException", message: "bad token" } } }));
  const rb = await graphNumberCheck({ version: "v21.0", phoneNumberId: "123", accessToken: "tok", fetchImpl: bad });
  assert.equal(rb.ok, false); assert.equal(rb.error.code, 190);
});

test("7. postSignedWebhook sends the HMAC header over the exact body", async () => {
  const f = fakeFetch(() => ({ json: { ok: true } }));
  const body = syntheticInbound({ from: "1", phoneNumberId: "2" }).body;
  const r = await postSignedWebhook({ baseUrl: "https://x", body, appSecret: "s", fetchImpl: f });
  assert.equal(f.calls[0].init.headers["X-Hub-Signature-256"], signBody(body, "s"));
  assert.equal(r.ok, true);
});

test("8. sendTestMessage refuses self-delivery and returns the provider message id when it sends", async () => {
  const f = fakeFetch(() => ({ json: { messages: [{ id: "wamid.OUT.1" }] } }));
  const self = await sendTestMessage({ version: "v21.0", phoneNumberId: "1", accessToken: "t", to: "+201222748475", businessNumber: "201222748475", fetchImpl: f });
  assert.deepEqual(self, { step: "send_test", ok: false, reason: "no_self_delivery" });
  assert.equal(f.calls.length, 0, "no request for a self-send");
  const sent = await sendTestMessage({ version: "v21.0", phoneNumberId: "1", accessToken: "t", to: "+201000000000", businessNumber: "201222748475", fetchImpl: f });
  assert.equal(sent.ok, true); assert.equal(sent.providerMessageId, "wamid.OUT.1");
  assert.equal(sent.toMasked, maskPhone("201000000000"));
  assert.ok(!JSON.stringify(sent).includes("201000000000"));
});
