// ZOZ operator pump — HTTP surface, runtime-agnostic so the same handler runs under Deno.serve and in Node tests.
// Auth: Bearer OPERATOR_PUMP_SECRET (constant-time compare). No secret is echoed back.
// Execution limits: max items per run, runtime ceiling, and a hard rule that this function has no outbound path.
import { runPump, LIMITS, PUMP_VERSION, clampLimit } from "./pump-core.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

export function constantTimeEqual(a, b) {
  const x = String(a ?? ""), y = String(b ?? "");
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const bearer = (req) => {
  const h = req.headers.get("authorization") ?? "";
  return /^Bearer\s+\S+$/i.test(h) ? h.slice(7).trim() : "";
};

/** Health never reveals a secret and never touches the database. */
export function health(env) {
  return {
    ok: true, service: "zoz-operator-pump", version: PUMP_VERSION,
    server_ready: Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
    auth_ready: Boolean(env.OPERATOR_PUMP_SECRET),
    outbound: "disabled",
    emergency_stop_default: true,
    limits: { maxItems: LIMITS.maxItems, maxItemsCap: LIMITS.maxItemsCap, maxRuntimeMs: LIMITS.maxRuntimeMs, leaseSeconds: LIMITS.leaseSeconds, maxAttempts: LIMITS.maxAttempts, maxAgeSeconds: LIMITS.maxAgeSeconds, staleAfterSeconds: LIMITS.staleAfterSeconds },
  };
}

export async function handle(request, env, deps = {}) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return json({ ok: true });
  if (request.method === "GET") {
    if (url.searchParams.get("health") === "1") return json(health(env));
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!env.OPERATOR_PUMP_SECRET) return json({ ok: false, error: "pump_secret_not_configured" }, 503);
  if (!constantTimeEqual(bearer(request), env.OPERATOR_PUMP_SECRET)) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ ok: false, error: "supabase_not_configured" }, 503);

  let body = {};
  try { body = JSON.parse((await request.text()) || "{}"); } catch { return json({ ok: false, error: "invalid_json" }, 400); }

  const limits = {
    ...LIMITS,
    maxItems: clampLimit(body?.limit, LIMITS.maxItems),
    maxRuntimeMs: Math.min(20000, Math.max(1000, Number(body?.max_runtime_ms) || LIMITS.maxRuntimeMs)),
  };
  try {
    const summary = await runPump({
      supabaseUrl: env.SUPABASE_URL,
      serviceKey: env.SUPABASE_SERVICE_ROLE_KEY,
      leaseOwner: String(env.OPERATOR_PUMP_LEASE_OWNER ?? "edge-cron").slice(0, 60),
      limits,
      items: body?.limit,
      fetchImpl: deps.fetchImpl ?? fetch,
      clock: deps.clock,
    });
    return json({ ok: true, ...summary });
  } catch (e) {
    return json({ ok: false, error: String(e?.message ?? e).slice(0, 160) }, 500);
  }
}
