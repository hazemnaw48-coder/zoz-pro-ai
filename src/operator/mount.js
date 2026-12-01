// Server entry for the operator. DISABLED unless ZOZ_OPERATOR_ENABLED=1 (every route answers 404).
// Routes: GET/POST /operator/whatsapp (Meta signature auth), GET /operator/status and POST /operator/tick (owner bearer token).
import path from "node:path";
import { createOperator } from "./operator.js";
import { openFileJobStore } from "./store-file.js";
import { createSafeExecutors, UNAVAILABLE } from "./executors.js";
import { createMockSender, createMetaSender } from "./senders.js";
import { isAuthorized, sendUnauthorized } from "../auth.js";

export function buildOperatorFromEnv(env = process.env, { repoRoot = process.cwd(), fetchImpl } = {}) {
  if (env.ZOZ_OPERATOR_ENABLED !== "1") return null;
  const need = ["META_WHATSAPP_APP_SECRET", "META_WHATSAPP_VERIFY_TOKEN", "META_WHATSAPP_PHONE_NUMBER_ID", "ZOZ_OPERATOR_OWNER_PHONE", "ZOZ_OPERATOR_OWNER_SESSION_EXPIRES"];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) throw new Error(`operator_misconfigured: missing ${missing.join(", ")}`);
  const expiresAt = Date.parse(env.ZOZ_OPERATOR_OWNER_SESSION_EXPIRES);
  if (!Number.isFinite(expiresAt)) throw new Error("operator_misconfigured: bad session expiry");
  const store = openFileJobStore(env.ZOZ_OPERATOR_STORE_PATH || path.join(env.ZOZ_DATA_DIR || ".data", "operator-state.json"));
  const sender = env.META_WHATSAPP_ACCESS_TOKEN && env.META_GRAPH_API_VERSION
    ? createMetaSender({ accessToken: env.META_WHATSAPP_ACCESS_TOKEN, phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID, graphVersion: env.META_GRAPH_API_VERSION, fetchImpl })
    : createMockSender();
  const tenant = {
    tenantId: env.ZOZ_OPERATOR_TENANT_ID || "zoz-owner",
    phoneNumberId: env.META_WHATSAPP_PHONE_NUMBER_ID, appSecret: env.META_WHATSAPP_APP_SECRET, verifyToken: env.META_WHATSAPP_VERIFY_TOKEN,
    getOwnerSession: () => ({ phone: env.ZOZ_OPERATOR_OWNER_PHONE, active: true, expiresAt }),
  };
  const executors = createSafeExecutors({ repoRoot, store });
  return createOperator({ tenant, executors, sender, store });
}

let cached;
const getOperator = () => (cached === undefined ? (cached = buildOperatorFromEnv(process.env)) : cached);
export function resetOperatorForTests() { cached = undefined; }

const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };

export async function handleOperatorRequest(req, res, url) {
  let op;
  try { op = getOperator(); } catch (e) { return json(res, 503, { error: "operator_misconfigured" }); }
  if (!op) return json(res, 404, { error: "not found" });
  if (url.pathname === "/operator/whatsapp") {
    if (req.method === "GET") { const r = op.verifyChallenge(Object.fromEntries(url.searchParams)); res.writeHead(r.status, { "content-type": "text/plain" }); return res.end(r.body); }
    if (req.method === "POST") {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 256_000) return json(res, 413, { error: "too_large" }); chunks.push(c); }
      const r = await op.handleWebhook({ rawBody: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      if (r.status === 200) await op.drain(() => Date.now());
      return json(res, r.status, r.status === 200 ? { ok: true } : r.body);
    }
  }
  if (url.pathname === "/operator/status" && req.method === "GET") {
    if (!isAuthorized(req)) return sendUnauthorized(res);
    return json(res, 200, { health: op.store.health(Date.now()), unavailableExecutors: UNAVAILABLE, outboundAdapter: op.outbox.at(-1)?.adapter ?? null });
  }
  if (url.pathname === "/operator/tick" && req.method === "POST") {
    if (!isAuthorized(req)) return sendUnauthorized(res);
    await op.drain(() => Date.now());
    return json(res, 200, { ok: true, health: op.store.health(Date.now()) });
  }
  return json(res, 404, { error: "not found" });
}
