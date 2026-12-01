// Adapter to ZOZ's EXISTING WhatsApp link: the Supabase Edge Function `zoz-whatsapp-control` (supabase/functions/zoz-whatsapp-control/index.ts).
// That function is ZOZ's Meta webhook, message ledger and inbound-task creator (it writes `zoz_pro_company_tasks` rows with input.source = "whatsapp_inbound").
// Meta allows one webhook URL per app, so the Operator does NOT register a second webhook: it consumes what the existing function already stores,
// hands it to Instinct (notification outbox / carrier), and returns results as owner-approval DRAFTS in `zoz_whatsapp_outbox`.
// Read-only by default. Nothing here talks to Meta or to customers. Credentials come from env names only (ZOZ_LINK_SUPABASE_URL / ZOZ_LINK_SUPABASE_KEY); never logged.
import { killed } from "./kill.js";

export const ZOZ_LINK = Object.freeze({
  functionName: "zoz-whatsapp-control",
  definedAt: "supabase/functions/zoz-whatsapp-control/index.ts (health: line 310, webhook: line 276, inbound task: policy.mjs buildInboundAgentTask)",
  originReferencedAt: "whatsapp-center.html:85-87 (SUPABASE_URL + /functions/v1/zoz-whatsapp-control)",
  tasksTable: "zoz_pro_company_tasks", outboxTable: "zoz_whatsapp_outbox",
});

/** Read-only health probe (unauthenticated GET ?health=1 on the function). Returns booleans only. */
export async function probeHealth({ baseUrl, fetchImpl = fetch, timeoutMs = 10_000 }) {
  const u = `${String(baseUrl).replace(/\/+$/, "")}/functions/v1/${ZOZ_LINK.functionName}?health=1`;
  try {
    const r = await fetchImpl(u, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) return { reachable: r.status > 0, httpStatus: r.status, ok: false };
    return { reachable: true, httpStatus: r.status, ok: j.ok === true, serverReady: j.server_ready === true, ownerAuthReady: j.owner_auth_ready === true, metaWebhookReady: j.meta_webhook_ready === true, metaSendReady: j.meta_send_ready === true, defaultMode: j.default_mode ?? null, emergencyStopDefault: j.emergency_stop_default === true };
  } catch (e) { return { reachable: false, ok: false, error: String(e?.message ?? e).slice(0, 80) }; }
}

/** Thin PostgREST client. Key is read once and only sent as headers. */
export function createPostgrestDb({ baseUrl, key, fetchImpl = fetch }) {
  if (!baseUrl || !key) throw new Error("zoz_link_not_configured");
  const root = `${String(baseUrl).replace(/\/+$/, "")}/rest/v1/`;
  return async (path, init = {}) => {
    const r = await fetchImpl(root + path, { ...init, headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(15_000) });
    const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) throw new Error(`postgrest_${r.status}`);
    return data;
  };
}

const maskPhone = (p) => { const d = String(p ?? "").replace(/\D/g, ""); return d ? `***${d.slice(-4)}` : null; };

/** A stored inbound task row -> a minimal handoff. The customer's text and number are NOT copied into notifications: only ids, class and length. */
export function inboundTaskToHandoff(row) {
  const i = row?.input;
  if (!i || i.source !== "whatsapp_inbound" || !i.source_provider_message_id) return null;
  return { taskId: String(row.id ?? ""), providerMessageId: String(i.source_provider_message_id), sourceMessageId: i.source_message_id ?? null, conversationId: i.conversation_id ?? null, contactId: i.contact_id ?? null, channelId: i.channel_id ?? null,
    classification: String(i.classification ?? "needs_context"), receivedAt: i.received_at ?? null, textLen: String(i.customer_message ?? "").length, sender: maskPhone(i.sender_phone) };
}

/** Result -> owner-approval DRAFT in the existing outbox. Never `queued`/`approved`; ZOZ's own owner action (approve_send) sends it. */
export function buildReplyDraft({ handoff, text, ref }) {
  const body = String(text ?? "").trim();
  if (!handoff?.channelId || !handoff?.conversationId || !handoff?.contactId) throw new Error("handoff_missing_ids");
  if (!body || body.length > 1000) throw new Error("text_1_to_1000_chars");
  return { channel_id: handoff.channelId, conversation_id: handoff.conversationId, contact_id: handoff.contactId, source_message_id: handoff.sourceMessageId, message_kind: "service_text", body,
    status: "draft", created_by: "agent", decision_label: "instinct_result", decision_reason: "Result returned via Operator; owner approval required", requires_owner_approval: true, is_free_window_message: false,
    idempotency_key: `operator:${handoff.providerMessageId}:${String(ref ?? "r1").slice(0, 40)}` };
}

export function createZozLink({ db, operator, notifier = null, allowWrites = false }) {
  const stats = { pumped: 0, duplicates: 0, invalid: 0, drafts: 0, draftsDuplicate: 0, lastError: null };
  /** READ ONLY: fetch queued inbound tasks, record them in the router inbox (customer lane: no job, no reply) and enqueue an Instinct handoff. Deduped by provider message id. */
  async function pumpInbound(now = Date.now(), limit = 20) {
    const rows = await db(`${ZOZ_LINK.tasksTable}?input->>source=eq.whatsapp_inbound&status=eq.queued&select=id,input,created_at&order=created_at.asc&limit=${Math.min(50, Math.max(1, limit))}`);
    const out = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const h = inboundTaskToHandoff(row);
      if (!h) { stats.invalid++; continue; }
      const rec = operator.router.recordIngest("customer", { source: "zoz_whatsapp_control", messageId: h.providerMessageId, text: "x".repeat(h.textLen) }, now);
      if (rec.duplicate) { stats.duplicates++; out.push({ providerMessageId: h.providerMessageId, duplicate: true }); continue; }
      let n = null;
      if (notifier) n = notifier.enqueue("zoz_inbound_handoff", { handoff: h, instruction: "triage_and_return_draft", externalActionsAllowed: false }, `zozin:${h.providerMessageId}`, now);
      stats.pumped++; out.push({ providerMessageId: h.providerMessageId, notificationId: n?.item?.id ?? null });
    }
    return out;
  }
  /** WRITE (disabled by default): store Instinct's result as an owner-approval draft. Idempotent on idempotency_key. */
  async function submitResult({ handoff, text, ref }) {
    if (!allowWrites) return { skipped: "writes_disabled" };
    if (killed.externalComms(operator.store)) return { skipped: "external_comms_killed" };
    const row = buildReplyDraft({ handoff, text, ref });
    const res = await db(`${ZOZ_LINK.outboxTable}?on_conflict=idempotency_key`, { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(row) });
    const created = Array.isArray(res) && res.length > 0;
    created ? stats.drafts++ : stats.draftsDuplicate++;
    operator.store.event("zoz_link_draft", { ref: handoff.providerMessageId, created });
    return { created, duplicate: !created, status: "draft", requiresOwnerApproval: true };
  }
  return { pumpInbound, submitResult, stats };
}
