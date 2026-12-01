// Live verification steps for the Meta/WhatsApp side of the ZOZ operator link.
// Every step is explicit: nothing here sends a WhatsApp message unless the caller asks for it with a test recipient,
// and no secret is ever returned, logged or included in a result object.
import { createHmac, randomUUID } from "node:crypto";

export const META_ENV = [
  "META_WHATSAPP_APP_SECRET",
  "META_WHATSAPP_VERIFY_TOKEN",
  "META_WHATSAPP_ACCESS_TOKEN",
  "META_WHATSAPP_PHONE_NUMBER_ID",
  "META_WHATSAPP_WABA_ID",
  "META_GRAPH_API_VERSION",
];

/** Names only. Never returns values. */
export function missingMetaEnv(env = process.env) {
  return META_ENV.filter((k) => !String(env?.[k] ?? "").trim());
}

export const digits = (v) => String(v ?? "").replace(/\D/g, "");
export const maskPhone = (v) => { const d = digits(v); return d ? `***${d.slice(-4)}` : "***"; };

/** Meta signs the raw request body: X-Hub-Signature-256: sha256=<hmac of the exact bytes>. */
export function signBody(rawBody, appSecret) {
  return "sha256=" + createHmac("sha256", String(appSecret ?? "")).update(String(rawBody ?? ""), "utf8").digest("hex");
}

/** A Meta-shaped inbound text message. The id is ours, so a live run can be told apart from a real customer message. */
export function syntheticInbound({ from, phoneNumberId, wabaId, text, wamid } = {}) {
  const id = wamid || `wamid.LIVETEST.${randomUUID()}`;
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      id: String(wabaId ?? "0"),
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "", phone_number_id: String(phoneNumberId ?? "") },
          contacts: [{ profile: { name: "Operator live test" }, wa_id: digits(from) }],
          messages: [{
            from: digits(from),
            id,
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: "text",
            text: { body: String(text ?? "operator live test") },
          }],
        },
      }],
    }],
  };
  return { wamid: id, payload, body: JSON.stringify(payload) };
}

/** GET handshake the Meta app performs when the callback URL is saved. */
export function verifyChallenge({ mode, token, challenge, expectedToken }) {
  if (String(mode) !== "subscribe") return { ok: false, reason: "not_subscribe", status: 400, body: "bad mode" };
  if (!expectedToken) return { ok: false, reason: "no_verify_token_configured", status: 403, body: "forbidden" };
  if (String(token) !== String(expectedToken)) return { ok: false, reason: "token_mismatch", status: 403, body: "forbidden" };
  return { ok: true, status: 200, body: String(challenge ?? "") };
}

export async function checkHealth({ baseUrl, fetchImpl = fetch } = {}) {
  const t0 = Date.now();
  const r = await fetchImpl(`${String(baseUrl).replace(/\/$/, "")}?health=1`, { method: "GET" });
  const j = await r.json().catch(() => ({}));
  return {
    step: "health", at: new Date().toISOString(), ms: Date.now() - t0, httpStatus: r.status,
    serverReady: j.server_ready === true,
    ownerAuthReady: j.owner_auth_ready === true,
    metaWebhookReady: j.meta_webhook_ready === true,
    metaSendReady: j.meta_send_ready === true,
    mode: j.default_mode ?? null,
  };
}

/** Read-only Graph check: proves the access token works for this number without sending anything. */
export async function graphNumberCheck({ version, phoneNumberId, accessToken, fetchImpl = fetch } = {}) {
  const url = `https://graph.facebook.com/${version}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`;
  const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const j = await r.json().catch(() => ({}));
  const err = j?.error ? { code: j.error.code ?? null, type: j.error.type ?? null, message: String(j.error.message ?? "").slice(0, 200) } : null;
  return {
    step: "graph_number", httpStatus: r.status, ok: r.ok && !err,
    numberMasked: j.display_phone_number ? maskPhone(j.display_phone_number) : null,
    verifiedName: j.verified_name ?? null, qualityRating: j.quality_rating ?? null, error: err,
  };
}

export async function postSignedWebhook({ baseUrl, body, appSecret, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(String(baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": signBody(body, appSecret) },
    body,
  });
  const text = await r.text().catch(() => "");
  return { step: "webhook_signed_post", httpStatus: r.status, ok: r.ok, bodySnippet: text.slice(0, 200) };
}

/** A real send. Refuses when the recipient is the business number itself (Meta does not deliver a number to itself). */
export async function sendTestMessage({ version, phoneNumberId, accessToken, to, text, businessNumber, fetchImpl = fetch } = {}) {
  if (!digits(to)) return { step: "send_test", ok: false, reason: "no_recipient" };
  if (businessNumber && digits(to) === digits(businessNumber)) return { step: "send_test", ok: false, reason: "no_self_delivery" };
  const r = await fetchImpl(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: digits(to), type: "text", text: { body: String(text ?? "operator live test") } }),
  });
  const j = await r.json().catch(() => ({}));
  return {
    step: "send_test", httpStatus: r.status, ok: r.ok && Boolean(j?.messages?.[0]?.id),
    providerMessageId: j?.messages?.[0]?.id ?? null, toMasked: maskPhone(to),
    error: j?.error ? { code: j.error.code ?? null, message: String(j.error.message ?? "").slice(0, 200) } : null,
  };
}
