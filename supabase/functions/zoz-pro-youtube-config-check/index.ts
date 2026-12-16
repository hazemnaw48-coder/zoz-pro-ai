import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const OWNER_EMAIL = (Deno.env.get("ZOZ_OWNER_EMAIL") || "hazemnaw48@gmail.com").trim().toLowerCase();
function envKey(name: string): string {
  const direct = Deno.env.get(name) || "";
  if (direct) return direct;
  try { const parsed = JSON.parse(Deno.env.get(name === "SUPABASE_SECRET_KEY" ? "SUPABASE_SECRET_KEYS" : "SUPABASE_PUBLISHABLE_KEYS") || "{}"); return typeof parsed?.default === "string" ? parsed.default : ""; } catch { return ""; }
}
const PUBLISHABLE_KEY = envKey("SUPABASE_PUBLISHABLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";
const clientId = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const serviceKey = envKey("SUPABASE_SERVICE_ROLE_KEY") || envKey("SUPABASE_SECRET_KEY");
function headers() { const h: Record<string,string> = { apikey: serviceKey, "content-type":"application/json" }; if (!serviceKey.startsWith("sb_secret_")) h.authorization = "Bearer " + serviceKey; return h; }
function json(x: unknown, status = 200) { return new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } }); }
// Owner session only. Runs before either table probe: no select happens until the caller is the confirmed owner.
async function ownerSession(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token || !SUPABASE_URL || !PUBLISHABLE_KEY) return null;
  try {
    const r = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: PUBLISHABLE_KEY, authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const u = await r.json().catch(() => null);
    if (!u?.id || String(u.email || "").trim().toLowerCase() !== OWNER_EMAIL || !u.email_confirmed_at) return null;
    return u;
  } catch { return null; }
}
async function tableReachable(table: string) {
  if (!SUPABASE_URL || !serviceKey) return false;
  try { const r = await fetch(SUPABASE_URL + "/rest/v1/" + table + "?select=*&limit=1", {headers:headers()}); return r.ok; } catch { return false; }
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (req.method !== "GET") return json({ok:false,error:"GET only"}, 405);
  const owner = await ownerSession(req);
  if (!owner) return json({ok:false,error:"Owner session required."}, 401);
  const [oauthStateTable, oauthTokenTable] = await Promise.all([tableReachable("zoz_pro_youtube_oauth_states"),tableReachable("zoz_pro_youtube_analytics_tokens")]);
  const report = {
    ok: true,
    project: "zoz-pro-production-state",
    google_client_id_present: Boolean(clientId),
    google_client_id_matches_expected_client: clientId === "69362799416-gnai3psveiucvgd8iic2sg8ja7vee997.apps.googleusercontent.com",
    google_client_secret_present: Boolean(clientSecret),
    google_client_secret_differs_from_client_id: Boolean(clientSecret) && clientSecret !== clientId,
    supabase_server_key_present: Boolean(serviceKey),
    oauth_state_table_reachable: oauthStateTable,
    oauth_token_table_reachable: oauthTokenTable,
    next_step: "If the client ID match and both table checks are true, sign in to the ZOZ Pro owner UI and complete Google consent. No credentials are returned by this diagnostic."
  };
  return new Response(JSON.stringify(report,null,2),{headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
});
