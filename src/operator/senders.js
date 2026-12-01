// Outbound status adapters. They are different things and are labelled so reports never confuse them.
// MOCK: records messages in memory, never touches WhatsApp.
export function createMockSender() {
  const sent = [];
  const fn = async (m) => { sent.push(m); return { ok: true, providerMessageId: `MOCK-${sent.length}` }; };
  fn.label = "MOCK_ADAPTER_NOT_WHATSAPP";
  fn.sent = sent;
  return fn;
}
// REAL: Meta WhatsApp Cloud API text send. Built from the shape already used in zoz-whatsapp-control.
// NOT TESTED against Meta. Only constructed when the owner configures credentials; never by default.
export function createMetaSender({ accessToken, phoneNumberId, graphVersion, fetchImpl = fetch }) {
  if (!accessToken || !phoneNumberId || !/^v\d+\.\d+$/.test(graphVersion ?? "")) throw new Error("meta_sender_not_configured");
  const fn = async ({ to, text }) => {
    const r = await fetchImpl(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: String(to).replace(/[^\d]/g, ""), type: "text", text: { preview_url: false, body: String(text).slice(0, 3000) } }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await r.json().catch(() => ({}));
    const id = data?.messages?.[0]?.id;
    return r.ok && id ? { ok: true, providerMessageId: String(id) } : { ok: false, error: `meta_send_http_${r.status}` };
  };
  fn.label = "META_CLOUD_API";
  return fn;
}
