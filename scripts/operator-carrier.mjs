// Instinct carrier: the real Instinct link is the owner's existing WhatsApp line with Instinct; Instinct cannot POST to a remote host.
// So an Instinct agent carries one owner-relayed command into the operator running HERE (the Instinct sandbox), then returns the result.
// Usage: echo '{"relayId":"<wamid of the owner message>","text":"status"}' | node scripts/operator-carrier.mjs
// Output (stdout, one JSON line): contract zoz-carrier/1. The caller (Instinct main) sends `replyText` back to the owner on the same line.
// LABEL: CARRIER_LOCAL_SANDBOX. Not the ZOZ host, not Meta, not a WhatsApp Cloud API send. Safe kinds only; sensitive/unknown are refused, never queued.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes, createHmac } from "node:crypto";
import { buildOperatorFromEnv } from "../src/operator/mount.js";
import { classifyCommand, SAFE_KINDS } from "../src/operator/policy.js";

const OWNER = process.env.CARRIER_OWNER_PHONE || "+201222748475";
const STATE = process.env.CARRIER_STATE_DIR || path.join(os.tmpdir(), "zoz-carrier");
const out = (o) => { process.stdout.write(JSON.stringify({ contract: "zoz-carrier/1", label: "CARRIER_LOCAL_SANDBOX_NOT_ZOZ_HOST_NOT_META", ...o }) + "\n"); };

const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const relayId = String(input.relayId ?? "").slice(0, 100), text = String(input.text ?? "").trim().slice(0, 1000);
if (!relayId || !text) { out({ ok: false, error: "relayId_and_text_required" }); process.exit(2); }
const t0 = Date.now();
const c = classifyCommand(text);
if (c.klass !== "safe" || !SAFE_KINDS.includes(c.kind)) {
  out({ ok: true, relayId, state: "refused_not_safe", classification: c.klass, kind: c.kind ?? null, replyText: "لم يُنفَّذ: هذا الأمر ليس ضمن الأوامر الآمنة للناقل (قراءة/حالة/اختبارات فقط). أي إجراء حساس يحتاج موافقة منفصلة منك على مضيف ZOZ الفعلي." });
  process.exit(0);
}
fs.mkdirSync(STATE, { recursive: true });
const secrets = { app: randomBytes(16).toString("hex"), ingest: randomBytes(16).toString("hex") };   // per-process, never stored or printed
const op = buildOperatorFromEnv({ ZOZ_OPERATOR_ENABLED: "1", ZOZ_DATA_DIR: STATE, META_WHATSAPP_APP_SECRET: secrets.app, META_WHATSAPP_VERIFY_TOKEN: "carrier", META_WHATSAPP_PHONE_NUMBER_ID: "CARRIER", ZOZ_OPERATOR_OWNER_PHONE: OWNER,
  ZOZ_OPERATOR_OWNER_SESSION_EXPIRES: new Date(Date.now() + 3600_000).toISOString(), ZOZ_OPERATOR_INGEST_SECRET: secrets.ingest }, { repoRoot: process.cwd() });
const raw = JSON.stringify({ source: "instinct_carrier", messageId: relayId, from: OWNER.replace(/\D/g, ""), text, receivedAt: Date.now() });
const ts = Date.now();
const r = await op.handleIngest({ rawBody: raw, headers: { "x-zoz-timestamp": String(ts), "x-zoz-signature": "sha256=" + createHmac("sha256", secrets.ingest).update(`${ts}.${raw}`).digest("hex") }, now: ts });
const res = r.body?.results?.[0] ?? {};
if (res.duplicate) {   // same relayId already carried: return the earlier result, never run twice
  const j = op.store.findByIdempotency(`${op.store.meta.tenantId ?? "zoz-owner"}:ingest:instinct_carrier:${relayId}`) ?? op.store.list().find((x) => x.idempotencyKey?.endsWith(`:ingest:instinct_carrier:${relayId}`));
  const last = j && [...op.store.outbox].reverse().find((o) => o.jobId === j.id);
  out({ ok: true, relayId, duplicate: true, jobId: j?.id ?? null, state: j?.state ?? null, replyText: last?.text ?? null });
  process.exit(0);
}
await op.drain(() => Date.now());
await new Promise((rs) => setTimeout(rs, 0));
const job = res.jobId ? op.store.get(res.jobId) : null;
const entries = op.store.outbox.filter((o) => o.jobId === job?.id);
await op.store.flush?.(); op.store.close?.();
out({ ok: Boolean(job), relayId, correlationId: job?.idempotencyKey ?? null, jobId: job?.id ?? null, kind: job?.kind ?? null, state: job?.state ?? null, evidence: job?.result?.evidence ?? [], error: job?.error ?? null,
  replyText: entries.at(-1)?.text ?? null, outboundMockAdapter: entries.at(-1)?.adapter ?? null, durationMs: Date.now() - t0 });
process.exit(0);
