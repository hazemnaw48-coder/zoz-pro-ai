// General WhatsApp event router. Every inbound item (Meta webhook message, Meta status, relayed ingest notice) is classified into ONE route.
// Each route has a fixed permission set; code paths check `can(route, action)` so a customer/support/system event can never create a job,
// approve anything, or trigger an outbound reply. Dedupe is per route+event id; every decision is written to the audit feed.
// Local logic only: nothing here is connected to a live WhatsApp number.
import { createHash } from "node:crypto";
import { normalizePhone } from "./policy.js";

export const ROUTES = {
  owner_command:   { createJobs: true,  approve: true,  reply: true,  ownerVisible: true,  storeBody: false },
  customer:        { createJobs: false, approve: false, reply: false, ownerVisible: true,  storeBody: false },
  support:         { createJobs: false, approve: false, reply: false, ownerVisible: true,  storeBody: false },
  delivery_status: { createJobs: false, approve: false, reply: false, ownerVisible: false, storeBody: false },
  system_alert:    { createJobs: false, approve: false, reply: false, ownerVisible: true,  storeBody: false },
  instinct_notice: { createJobs: false, approve: false, reply: false, ownerVisible: true,  storeBody: false },
  unknown:         { createJobs: false, approve: false, reply: false, ownerVisible: false, storeBody: false },
};
export const can = (route, action) => ROUTES[route]?.[action] === true;

const mask = (p) => { const d = normalizePhone(p) ?? String(p ?? "").replace(/\D/g, ""); return d ? `***${d.slice(-4)}` : "***"; };
const digest = (t) => createHash("sha256").update(String(t ?? "")).digest("hex").slice(0, 12);
const INBOX_MAX = 200;

/** Flatten a Meta webhook payload into route items (messages + statuses). Pure. */
export function extractEvents(payload) {
  const out = [];
  if (payload?.object !== "whatsapp_business_account") return out;
  for (const entry of payload.entry ?? []) for (const ch of entry.changes ?? []) {
    const v = ch.value ?? {}, phoneNumberId = String(v.metadata?.phone_number_id ?? "");
    if (ch.field !== "messages") { out.push({ kind: "other", field: String(ch.field ?? ""), phoneNumberId }); continue; }
    for (const m of v.messages ?? []) out.push({ kind: "message", id: String(m.id ?? ""), from: String(m.from ?? ""), type: String(m.type ?? ""), text: m.type === "text" ? String(m.text?.body ?? "") : "", timestampMs: Number(m.timestamp) > 0 ? Number(m.timestamp) * 1000 : null, phoneNumberId });
    for (const s of v.statuses ?? []) out.push({ kind: "status", id: String(s.id ?? ""), status: String(s.status ?? ""), recipient: String(s.recipient_id ?? ""), phoneNumberId });
  }
  return out;
}

/**
 * cfg: { tenantId, phoneNumberId, isOwner(from, now) -> bool, supportPhones: string[] (normalized) }
 * owner: handleMessage(m, now) for the owner_command route only.
 */
export function createRouter({ store, cfg, handleOwnerMessage }) {
  const state = () => (store.meta.router ??= { counts: {}, inbox: [] });
  const bump = (route, k) => { const c = (state().counts[route] ??= {}); c[k] = (c[k] ?? 0) + 1; };
  const supportSet = new Set((cfg.supportPhones ?? []).map((p) => normalizePhone(p)).filter(Boolean));

  function classify(ev, now) {
    if (ev.kind === "status") return "delivery_status";
    if (ev.kind !== "message") return "unknown";
    if (cfg.isOwner(ev.from, now)) return "owner_command";
    return supportSet.has(normalizePhone(ev.from)) ? "support" : "customer";
  }

  function record(route, ev, now, extra = {}) {   // metadata only: masked sender, length, digest. Body is never stored.
    const e = { at: now, route, ref: ev.id ?? null, from: ev.from ? mask(ev.from) : undefined, type: ev.type, textLen: ev.text?.length, digest: ev.text ? digest(ev.text) : undefined, ...extra };
    const s = state(); s.inbox.push(e); if (s.inbox.length > INBOX_MAX) s.inbox.shift(); store.touch();
    store.event("route_event", { route, ref: e.ref, ntype: ev.type ?? ev.kind, ...extra });
    return e;
  }

  async function routeEvent(ev, now) {
    if (ev.phoneNumberId !== cfg.phoneNumberId) { bump("unknown", "other_number"); store.log?.({ at: now, ev: "ignored_other_number" }); return { ignored: "other_number" }; }
    const route = classify(ev, now);
    if (route === "unknown") { bump(route, "ignored"); store.event("route_event", { route, ntype: ev.kind, field: ev.field }); return { route, ignored: "unsupported_field" }; }
    const key = `${cfg.tenantId}:route:${route}:${ev.kind === "status" ? `${ev.id}:${ev.status}` : ev.id}`;
    if (!ev.id) { bump(route, "no_id"); return { route, ignored: "no_id" }; }
    if (route !== "owner_command") {
      if (store.isProcessed(key)) { bump(route, "duplicate"); return { route, duplicate: true }; }
      store.markProcessed(key);
    }
    if (route === "owner_command") { bump(route, "received"); return { route, ...(await handleOwnerMessage(ev, now)) }; }
    bump(route, "received");
    const rcpt = route === "delivery_status" ? cfg.onStatus?.(ev.id, ev.status, now) : null;   // correlate to our own outbox entry
    record(route, ev, now, route === "delivery_status" ? { status: ev.status, matched: Boolean(rcpt?.matched) } : { disposition: "owner_review_needed" });
    if (route === "customer" || route === "support") { store.log?.({ at: now, ev: "rejected_sender", key, route }); return { route, recorded: true, rejected: "unverified_sender" }; }
    return { route, recorded: true };   // by construction: no job, no approval, no reply for these routes
  }

  async function routePayload(payload, now) {
    const events = extractEvents(payload); const results = [];
    for (const ev of events) results.push(await routeEvent(ev, now));
    return results;
  }

  // Relayed notices (ingest). source -> route. Unknown sources keep the existing owner-relay behaviour (handled by the caller).
  function ingestRouteFor(source) { return source === "system_alert" ? "system_alert" : source === "instinct_notice" ? "instinct_notice" : "owner_command"; }
  function recordIngest(route, b, now) {
    const key = `${cfg.tenantId}:route:${route}:ingest:${b.source}:${b.messageId}`;
    if (store.isProcessed(key)) { bump(route, "duplicate"); return { route, duplicate: true }; }
    store.markProcessed(key); bump(route, "received");
    record(route, { id: b.messageId, type: "ingest", text: b.text }, now, { source: String(b.source).slice(0, 40), disposition: "owner_review_needed" });
    return { route, recorded: true };
  }

  const summary = () => ({ routes: ROUTES, counts: state().counts, recent: state().inbox.slice(-50).reverse() });
  return { classify, routeEvent, routePayload, ingestRouteFor, recordIngest, summary };
}
