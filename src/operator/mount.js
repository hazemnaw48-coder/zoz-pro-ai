// Server entry for the operator. DISABLED unless ZOZ_OPERATOR_ENABLED=1 (every route answers 404).
// Routes: GET/POST /operator/whatsapp (Meta signature auth), GET /operator/status and POST /operator/tick (owner bearer token).
import path from "node:path";
import { createOperator } from "./operator.js";
import { openFileJobStore } from "./store-file.js";
import { openPgJobStore } from "./store-pg.js";
import { createSafeExecutors, describeUnavailable, LIMITS } from "./executors.js";
import { createMockSender, createMetaSender } from "./senders.js";
import { createBudget } from "./budget.js";
import { createProviderRegistry, createLocalEngineProvider } from "./providers.js";
import { createScheduler } from "./scheduler.js";
import { defineAgent, assignJob, listAgents } from "./agents.js";
import { createNotifier } from "./notify.js";
import { setKill, getKill } from "./kill.js";
import { createZozLink, createPostgrestDb, probeHealth } from "./zoz-link.js";
import { exportBundle, toNdjson } from "./export.js";
import { isAuthorized, sendUnauthorized } from "../auth.js";

// Postgres client from env: needs the `pg` package, which is deliberately NOT a dependency of this repo. Missing => explicit error.
async function pgClientFromEnv(env) {
  if (!env.ZOZ_OPERATOR_DATABASE_URL) throw new Error("operator_misconfigured: ZOZ_OPERATOR_DATABASE_URL missing");
  let pg; try { pg = await import("pg"); } catch { throw new Error("operator_misconfigured: pg_driver_not_installed"); }
  const Pool = pg.Pool ?? pg.default?.Pool; const pool = new Pool({ connectionString: env.ZOZ_OPERATOR_DATABASE_URL, max: 2 });
  return { query: (sql, params) => pool.query(sql, params), end: () => pool.end() };
}
export async function buildOperatorFromEnvAsync(env = process.env, opts = {}) {
  if (env.ZOZ_OPERATOR_ENABLED !== "1") return null;
  if (env.ZOZ_OPERATOR_STORE !== "postgres") return buildOperatorFromEnv(env, opts);
  const client = opts.pgClient ?? await pgClientFromEnv(env);
  const store = await openPgJobStore(client, { id: env.ZOZ_OPERATOR_TENANT_ID || "zoz-owner" });
  return buildOperatorFromEnv(env, { ...opts, store, onClose: () => client.end?.() });
}
export function buildOperatorFromEnv(env = process.env, { repoRoot = process.cwd(), fetchImpl, store: injected = null, onClose = null } = {}) {
  if (env.ZOZ_OPERATOR_ENABLED !== "1") return null;
  const need = ["META_WHATSAPP_APP_SECRET", "META_WHATSAPP_VERIFY_TOKEN", "META_WHATSAPP_PHONE_NUMBER_ID", "ZOZ_OPERATOR_OWNER_PHONE", "ZOZ_OPERATOR_OWNER_SESSION_EXPIRES"];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) throw new Error(`operator_misconfigured: missing ${missing.join(", ")}`);
  const expiresAt = Date.parse(env.ZOZ_OPERATOR_OWNER_SESSION_EXPIRES);
  if (!Number.isFinite(expiresAt)) throw new Error("operator_misconfigured: bad session expiry");
  const store = injected ?? openFileJobStore(env.ZOZ_OPERATOR_STORE_PATH || path.join(env.ZOZ_DATA_DIR || ".data", "operator-state.json"), { lock: true });
  const sender = env.META_WHATSAPP_ACCESS_TOKEN && env.META_GRAPH_API_VERSION
    ? createMetaSender({ accessToken: env.META_WHATSAPP_ACCESS_TOKEN, phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID, graphVersion: env.META_GRAPH_API_VERSION, fetchImpl })
    : createMockSender();
  const tenant = {
    tenantId: env.ZOZ_OPERATOR_TENANT_ID || "zoz-owner",
    phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID, appSecret: env.META_WHATSAPP_APP_SECRET, verifyToken: env.META_WHATSAPP_VERIFY_TOKEN,
    getOwnerSession: () => ({ phone: env.ZOZ_OPERATOR_OWNER_PHONE, active: true, expiresAt }),
    supportPhones: String(env.ZOZ_OPERATOR_SUPPORT_PHONES || "").split(",").map((x) => x.trim()).filter(Boolean),   // optional allow-list for the support route
    ingestSecret: env.ZOZ_OPERATOR_INGEST_SECRET || null,   // optional; ingest is 404 without it
  };
  const executors = createSafeExecutors({ repoRoot, store, env, fetchImpl });
  // ZOZ-owned engine: providers are swappable adapters. Only the local executors are registered here; Instinct is NOT registered
  // (no live bridge exists in this repo). Register more with op.providers.register(...).
  const budget = createBudget(store);
  const providers = createProviderRegistry({ store, budget });
  providers.register(createLocalEngineProvider(executors));
  const op = createOperator({ tenant, executors, engine: providers, sender, store });
  if (env.ZOZ_OPERATOR_NOTIFY_SECRET) {   // optional: ZOZ -> consumer notification outbox (pull). Endpoints are 404 without it.
    const n = (k, d) => Number(env[k]) > 0 ? Number(env[k]) : d;
    op.notifier = createNotifier(store, { secret: env.ZOZ_OPERATOR_NOTIFY_SECRET, maxAttempts: n("ZOZ_OPERATOR_NOTIFY_MAX_ATTEMPTS", 5), ackTimeoutMs: n("ZOZ_OPERATOR_NOTIFY_ACK_TIMEOUT_MS", 30_000) });
  }
  op.providers = providers; op.budget = budget; op.scheduler = createScheduler(store, { tenantId: tenant.tenantId });
  maybeStartWorker(op, env);
  op.executorKinds = Object.keys(executors); op.storeKind = injected ? "postgres" : "file"; op.onClose = onClose;
  op.unavailable = describeUnavailable(env);
  return op;
}

let cached;
let building;
const getOperator = async () => { if (cached !== undefined) return cached; building ??= buildOperatorFromEnvAsync(process.env).then((o) => (cached = o), (e) => { building = undefined; throw e; }); return building; };
export function setOperatorForTests(op) { cached = op; building = undefined; }
export function resetOperatorForTests() { building = undefined; cached?.onClose?.(); if (cached?.workerTimer) clearInterval(cached.workerTimer); cached?.store?.close?.(); workerLoopOn = false; cached = undefined; }

let workerLoopOn = false;
// Optional always-on loop for hosts that stay up. LOCAL/Preview only here; nothing starts it unless the env is set.
function maybeStartWorker(op, env) {
  const ms = Number(env.ZOZ_OPERATOR_WORKER_INTERVAL_MS);
  if (!ms || ms < 50 || workerLoopOn) return;
  workerLoopOn = true;
  const t = setInterval(() => { op.scheduler.tick(Date.now()); op.drain(() => Date.now()).catch(() => {}); }, ms); t.unref();
  op.workerTimer = t;
}
export function stopWorkerForTests() { workerLoopOn = false; }
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };

function zozLinkOf(op, env = process.env) {   // ZOZ's existing WhatsApp link; only when its env names are set. Read-only unless ZOZ_LINK_ALLOW_DRAFTS=1.
  if (!env.ZOZ_LINK_SUPABASE_URL || !env.ZOZ_LINK_SUPABASE_KEY) return null;
  return (op.zozLink ??= createZozLink({ db: createPostgrestDb({ baseUrl: env.ZOZ_LINK_SUPABASE_URL, key: env.ZOZ_LINK_SUPABASE_KEY }), operator: op, notifier: op.notifier ?? null, allowWrites: env.ZOZ_LINK_ALLOW_DRAFTS === "1" }));
}
export async function handleOperatorRequest(req, res, url) {
  let op;
  try { op = await getOperator(); } catch (e) { return json(res, 503, { error: "operator_misconfigured" }); }
  if (!op) return json(res, 404, { error: "not found" });
  if (url.pathname === "/operator/whatsapp") {
    if (req.method === "GET") { const r = op.verifyChallenge(Object.fromEntries(url.searchParams)); res.writeHead(r.status, { "content-type": "text/plain" }); return res.end(r.body); }
    if (req.method === "POST") {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 256_000) return json(res, 413, { error: "too_large" }); chunks.push(c); }
      const r = await op.handleWebhook({ rawBody: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      if (r.status === 200 && !workerLoopOn) await op.drain(() => Date.now());   // in-band when no worker loop
      return json(res, r.status, r.status === 200 ? { ok: true } : r.body);
    }
  }
  if (url.pathname === "/operator/ingest" && req.method === "POST") {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 16_000) return json(res, 413, { error: "too_large" }); chunks.push(c); }
    const r = await op.handleIngest({ rawBody: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
    if (r.status === 200 && !workerLoopOn) await op.drain(() => Date.now());
    return json(res, r.status, r.body);
  }
  const view = (j) => ({ id: j.id, correlationId: j.idempotencyKey ?? null, assignee: j.assignee ?? null, kind: j.kind, klass: j.klass, state: j.state, text: j.text, attempts: j.attempts, maxAttempts: j.maxAttempts,
    error: j.error, evidence: j.result?.evidence ?? [], createdAt: j.createdAt, updatedAt: j.updatedAt, nextRunAt: j.nextRunAt, leaseExpiresAt: j.leaseExpiresAt,
    approval: j.approval ? { status: j.approval.status, expiresAt: j.approval.expiresAt } : null }); // approval CODE is never exposed here
  if (url.pathname.startsWith("/operator/") && req.method === "GET") {
    if (!isAuthorized(req)) return sendUnauthorized(res);
    const now = Date.now();
    if (url.pathname === "/operator/status") return json(res, 200, { health: op.store.health(now), storeFatal: op.store.fatal ?? null, unavailableExecutors: op.unavailable, limits: LIMITS, outboundAdapter: op.outbox.at(-1)?.adapter ?? null });
    if (url.pathname === "/operator/jobs") {
      const state = url.searchParams.get("state"); const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
      return json(res, 200, { jobs: op.store.list((j) => !state || j.state === state).slice(-limit).reverse().map(view) });
    }
    const one = /^\/operator\/jobs\/(J-\d{4})$/.exec(url.pathname);
    if (one) { const j = op.store.get(one[1]); return j ? json(res, 200, { job: view(j), history: j.history }) : json(res, 404, { error: "not found" }); }
    if (url.pathname === "/operator/queue") {
      const due = op.store.list((j) => (j.state === "queued" || j.state === "retry_wait") && j.nextRunAt <= now);
      return json(res, 200, { counts: op.store.health(now).counts, due: due.length, oldestDueAgeMs: due.length ? now - Math.min(...due.map((j) => j.nextRunAt)) : 0,
        running: op.store.list((j) => j.state === "running").map(view), deadLetter: op.store.list((j) => j.state === "dead_letter").map(view) });
    }
    if (url.pathname === "/operator/agents") {
      const h = op.store.health(now);
      return json(res, 200, { executors: op.executorKinds.map((k) => ({ kind: k, available: !op.unavailable[k], reason: op.unavailable[k] ?? null, limit: LIMITS[k] ?? null })),
        named: listAgents(op.store), workers: op.store.workerList(now), heartbeat: { alive: h.workerAlive, lastAt: h.lastHeartbeatAt } });
    }
    if (url.pathname === "/operator/approvals") {
      return json(res, 200, { pending: op.store.list((j) => j.state === "awaiting_approval").map(view),
        recent: op.store.list((j) => j.approval && j.approval.status !== "pending").slice(-20).map(view) });
    }
    if (url.pathname === "/operator/events") {
      const after = Number(url.searchParams.get("after")) || 0, limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      return json(res, 200, { events: op.store.events.filter((e) => e.seq > after).slice(0, limit), lastSeq: op.store.eventSeq });
    }
    if (url.pathname === "/operator/notifications" && op.notifier) return json(res, 200, { notifications: op.notifier.list(url.searchParams.get("state")) });
    if (url.pathname === "/operator/notifications/health" && op.notifier) return json(res, 200, { health: op.notifier.health(now), note: "Pull transport: latency is the consumer's poll interval. Not an instant push." });
    if (url.pathname === "/operator/zoz-link/health") {
      if (!process.env.ZOZ_LINK_SUPABASE_URL) return json(res, 404, { error: "zoz_link_not_configured" });
      return json(res, 200, { link: "zoz-whatsapp-control", ...(await probeHealth({ baseUrl: process.env.ZOZ_LINK_SUPABASE_URL })), stats: zozLinkOf(op)?.stats ?? null });
    }
    if (url.pathname === "/operator/routes") return json(res, 200, op.router.summary());
    if (url.pathname === "/operator/readiness") {   // booleans only, never values
      const has = (k) => Boolean(process.env[k]);
      return json(res, 200, { closedByDefault: true, enabled: true, store: { kind: op.storeKind, fatal: op.store.fatal ?? null },
        workerLoop: has("ZOZ_OPERATOR_WORKER_INTERVAL_MS") ? "configured" : "off (webhook drains in-band)", outboundAdapter: has("META_WHATSAPP_ACCESS_TOKEN") && has("META_GRAPH_API_VERSION") ? "meta (untested live)" : "MOCK_ADAPTER_NOT_WHATSAPP",
        ingest: has("ZOZ_OPERATOR_INGEST_SECRET") ? "enabled" : "off", notifications: op.notifier ? "enabled" : "off", zozLink: process.env.ZOZ_LINK_SUPABASE_URL && process.env.ZOZ_LINK_SUPABASE_KEY ? (process.env.ZOZ_LINK_ALLOW_DRAFTS === "1" ? "configured (read + owner-approval drafts)" : "configured (read-only)") : "not configured", kill: getKill(op.store),
        blockers: [!has("ZOZ_OPERATOR_WORKER_INTERVAL_MS") && "no always-on worker loop configured", op.storeKind === "file" && "file store needs a persistent disk and a single instance", !(has("META_WHATSAPP_ACCESS_TOKEN") && has("META_GRAPH_API_VERSION")) && "no real WhatsApp sender configured"].filter(Boolean) });
    }
    if (url.pathname === "/operator/kill") return json(res, 200, { kill: getKill(op.store) });
    if (url.pathname === "/operator/providers") return json(res, 200, { providers: op.providers.status(), budget: op.budget.snapshot(), note: "Local ledger only: it does not prevent external charges." });
    if (url.pathname === "/operator/export") {   // read-only, works under any kill state
      const b = exportBundle(op.store, { now });
      const t = url.searchParams.get("table");
      if (t && url.searchParams.get("format") === "ndjson") { if (!b.tables[t] || !Array.isArray(b.tables[t])) return json(res, 400, { error: "unknown_table" }); res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" }); return res.end(toNdjson(b, t)); }
      return json(res, 200, b);
    }
    if (url.pathname === "/operator/outbox") return json(res, 200, { outbox: op.store.outbox.slice(-50).reverse().map((o) => ({ at: o.at, jobId: o.jobId, correlationId: o.correlationId ?? null, attempts: o.attempts ?? 0, nextAttemptAt: o.nextAttemptAt ?? null, deliveryStatus: o.deliveryStatus ?? null, status: o.status, adapter: o.adapter, error: o.error, text: o.text })) });
  }
  if (req.method === "POST" && (url.pathname === "/operator/events/ack" || url.pathname === "/operator/followup" || url.pathname === "/operator/kill" || url.pathname.startsWith("/operator/notifications/") || url.pathname === "/operator/zoz-link/pump" || url.pathname === "/operator/assign" || url.pathname === "/operator/agents")) {
    if (!isAuthorized(req)) return sendUnauthorized(res);
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 8_000) return json(res, 413, { error: "too_large" }); chunks.push(c); }
    let b; try { b = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return json(res, 400, { error: "invalid_json" }); }
    if (url.pathname === "/operator/zoz-link/pump") {
      const link = zozLinkOf(op); if (!link) return json(res, 404, { error: "zoz_link_not_configured" });
      try { return json(res, 200, { results: await link.pumpInbound(Date.now(), Number(b.limit) || 20), stats: link.stats }); } catch (e) { return json(res, 502, { error: String(e?.message ?? e).slice(0, 80) }); }
    }
    if (url.pathname.startsWith("/operator/notifications/")) {
      if (!op.notifier) return json(res, 404, { error: "not found" });
      const act = url.pathname.split("/").pop(); const nf = op.notifier;
      if (act === "pull") { nf.heartbeat(String(b.consumer ?? "consumer")); return json(res, 200, { items: nf.lease(Date.now(), Math.min(50, Math.max(1, Number(b.limit) || 20))) }); }
      if (act === "ack") { const r = nf.ack(String(b.id ?? ""), { result: b.result, consumer: b.consumer }); return json(res, r.ok ? 200 : 422, r); }
      if (act === "replay") { const r = nf.replay(String(b.id ?? "")); return json(res, r.ok ? 200 : 422, r); }
      if (act === "heartbeat") { nf.heartbeat(String(b.consumer ?? "consumer")); return json(res, 200, { ok: true }); }
      return json(res, 404, { error: "not found" });
    }
    if (url.pathname === "/operator/assign") { const r = assignJob(op.store, String(b.jobId ?? ""), String(b.agent ?? "")); return json(res, r.ok ? 200 : 422, r); }
    if (url.pathname === "/operator/agents") { try { return json(res, 200, { agent: defineAgent(op.store, b) }); } catch (e) { return json(res, 400, { error: String(e.message) }); } }
    if (url.pathname === "/operator/kill") {
      try { return json(res, 200, { kill: setKill(op.store, { scope: b.scope, target: b.target, on: b.on !== false }) }); } catch (e) { return json(res, 400, { error: String(e.message) }); }
    }
    if (url.pathname === "/operator/events/ack") {
      const upTo = Number(b.upTo);
      if (!Number.isInteger(upTo) || upTo < 1 || upTo > op.store.eventSeq) return json(res, 400, { error: "invalid_upTo" });
      const e = op.store.event("events_read", { upTo, reader: String(b.reader ?? "reader").slice(0, 40) });
      return json(res, 200, { ok: true, seq: e.seq, ts: e.ts });
    }
    const r = await op.followup(String(b.jobId ?? ""), b.text);
    return json(res, r.ok ? 200 : 422, r);
  }
  if (url.pathname === "/operator/tick" && req.method === "POST") {
    if (!isAuthorized(req)) return sendUnauthorized(res);
    await op.drain(() => Date.now());
    return json(res, 200, { ok: true, health: op.store.health(Date.now()) });
  }
  return json(res, 404, { error: "not found" });
}
