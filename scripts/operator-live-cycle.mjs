// Live Meta/WhatsApp verification cycle for the ZOZ operator link.
// Reads credentials from the environment only; prints no secret. A real outbound message is sent only with --send-test.
// Usage:
//   node scripts/operator-live-cycle.mjs [--base-url URL] [--send-test] [--to <digits>]
//   META_TEST_RECIPIENT may supply --to. --to must not be the business number.
import {
  META_ENV, missingMetaEnv, syntheticInbound, verifyChallenge, checkHealth, graphNumberCheck,
  postSignedWebhook, sendTestMessage, maskPhone,
} from "../src/operator/meta-live.js";

const DEFAULT_BASE = "https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-whatsapp-control";
const arg = (name, dflt = null) => { const i = process.argv.indexOf(name); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt; };
const flag = (name) => process.argv.includes(name);

const baseUrl = arg("--base-url", DEFAULT_BASE);
const env = process.env;
const out = { at: new Date().toISOString(), baseUrl, steps: [], missing: missingMetaEnv(env), notes: [] };

const health = await checkHealth({ baseUrl });
out.steps.push(health);

if (out.missing.length) {
  out.notes.push(`blocked: missing env ${out.missing.join(", ")} — set them on the function before a live run`);
  out.ok = false;
  console.log(JSON.stringify(out, null, 2));
  process.exit(3);
}

const version = env.META_GRAPH_API_VERSION, phoneNumberId = env.META_WHATSAPP_PHONE_NUMBER_ID;
const accessToken = env.META_WHATSAPP_ACCESS_TOKEN, appSecret = env.META_WHATSAPP_APP_SECRET;

const challenge = String(Math.floor(Math.random() * 1e9));
const handshake = verifyChallenge({ mode: "subscribe", token: env.META_WHATSAPP_VERIFY_TOKEN, challenge, expectedToken: env.META_WHATSAPP_VERIFY_TOKEN });
out.steps.push({ step: "verify_handshake_local", ok: handshake.ok, status: handshake.status });

const graph = await graphNumberCheck({ version, phoneNumberId, accessToken });
out.steps.push(graph);

const inbound = syntheticInbound({ from: env.META_TEST_RECIPIENT || "0", phoneNumberId, wabaId: env.META_WHATSAPP_WABA_ID, text: "operator live cycle inbound" });
const post = await postSignedWebhook({ baseUrl, body: inbound.body, appSecret });
out.steps.push({ ...post, wamid: inbound.wamid, origin: "LIVE_WEBHOOK_PATH_SYNTHETIC_ORIGIN" });

if (flag("--send-test")) {
  const to = arg("--to", env.META_TEST_RECIPIENT || "");
  out.steps.push(await sendTestMessage({ version, phoneNumberId, accessToken, to, businessNumber: env.META_BUSINESS_NUMBER || "", text: "operator live cycle outbound" }));
  out.notes.push("send_test used a real Meta send to the given test recipient; it is not a customer number");
} else {
  out.notes.push("outbound NOT SENT: pass --send-test with a Meta-allowed test recipient");
}

out.countersSql = "select (select count(*) from zoz_whatsapp_webhook_events) ev, (select count(*) from zoz_whatsapp_messages) msg, (select count(*) from zoz_whatsapp_outbox) ob, (select count(*) from zoz_pro_company_tasks where input->>'source'='whatsapp_inbound') inbound;";
out.recipientMasked = env.META_TEST_RECIPIENT ? maskPhone(env.META_TEST_RECIPIENT) : null;
out.envNames = META_ENV;
out.ok = health.ok && graph.ok && post.ok && (!flag("--send-test") || out.steps.at(-1).ok === true);
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
