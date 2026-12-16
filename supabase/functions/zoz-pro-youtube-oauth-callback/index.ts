import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
function defaultKey(envName) {
  try {
    const parsed = JSON.parse(Deno.env.get(envName) || "{}");
    return typeof parsed?.default === "string" ? parsed.default : "";
  } catch  {
    return "";
  }
}
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || defaultKey("SUPABASE_SECRET_KEYS") || Deno.env.get("SUPABASE_SECRET_KEY") || "";
const GOOGLE_CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const GOOGLE_CLIENT_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const CALLBACK_URL = SUPABASE_URL + "/functions/v1/zoz-pro-youtube-oauth-callback";
const CHANNEL_ID = "UCIael48cvwPG3gKj--c7HKw";
const REQUIRED_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl"
];
function page(title, message, status = 200, returnToCenter = false) {
  const centerUrl = "https://hazemnaw48-coder.github.io/zoz-pro-ai/channel-control.html?mode=full&oauth=success";
  const redirect = returnToCenter ? "<meta http-equiv='refresh' content='2;url=" + centerUrl + "'>" : "";
  const link = returnToCenter ? "<p><a href='" + centerUrl + "'>العودة إلى مركز الإنتاج الآن</a></p>" : "<p>You may close this page and return to ZOZ Pro.</p>";
  return new Response("<!doctype html><html lang='ar'><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>" + redirect + "<title>ZOZ Pro</title></head><body><main style='font:18px system-ui;max-width:640px;margin:8vh auto;padding:24px'><h2>" + title + "</h2><p>" + message + "</p>" + link + "</main></body></html>", {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer"
    }
  });
}
function fail(m, s = 400) {
  return page("Authorization not completed", m, s);
}
function dbHeaders() {
  const h = {
    apikey: SERVICE_KEY,
    "content-type": "application/json"
  };
  if (!SERVICE_KEY.startsWith("sb_secret_")) h.authorization = "Bearer " + SERVICE_KEY;
  return h;
}
async function db(path, init = {}) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("Server database configuration is incomplete.");
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      ...dbHeaders(),
      ...init.headers || {}
    }
  });
  const d = await r.json().catch(()=>null);
  if (!r.ok) throw new Error("Private database request failed (HTTP " + r.status + ").");
  return d;
}
async function sha(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [
    ...new Uint8Array(b)
  ].map((x)=>x.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async (req)=>{
  if (req.method !== "GET") return fail("Google OAuth callback accepts GET requests only.", 405);
  const url = new URL(req.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const oauthError = url.searchParams.get("error") || "";
  if (!state) return fail("OAuth state is missing.");
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return fail("ZOZ Pro Google OAuth server configuration is incomplete.", 503);
  try {
    const stateHash = await sha(state);
    const stateRows = await db("zoz_pro_youtube_oauth_states?state_hash=eq." + stateHash + "&consumed_at=is.null&expires_at=gt." + encodeURIComponent(new Date().toISOString()) + "&select=state_hash,owner_id,channel_id&limit=1");
    const stateRow = stateRows?.[0];
    if (!stateRow) return fail("OAuth state expired, was already used, or is invalid. Restart connection from ZOZ Pro.");
    const consumed = await db("zoz_pro_youtube_oauth_states?state_hash=eq." + stateHash + "&consumed_at=is.null&expires_at=gt." + encodeURIComponent(new Date().toISOString()), {
      method: "PATCH",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        consumed_at: new Date().toISOString()
      })
    });
    if (!Array.isArray(consumed) || consumed.length !== 1) return fail("OAuth state was already consumed or expired. Restart connection from ZOZ Pro.");
    if (oauthError || !code) return fail("Google authorization was cancelled or denied.");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: CALLBACK_URL,
        grant_type: "authorization_code"
      })
    });
    const token = await tokenResponse.json().catch(()=>({}));
    if (!tokenResponse.ok || !token.access_token) return fail("Google token exchange failed (HTTP " + tokenResponse.status + "). Check the authorized redirect URI.", 502);
    let pageToken = "";
    let managed = false;
    for(let p = 0; p < 20; p++){
      const params = new URLSearchParams({
        part: "id",
        mine: "true",
        maxResults: "50"
      });
      if (pageToken) params.set("pageToken", pageToken);
      const cr = await fetch("https://www.googleapis.com/youtube/v3/channels?" + params.toString(), {
        headers: {
          authorization: "Bearer " + token.access_token
        }
      });
      const channels = await cr.json().catch(()=>({}));
      if (!cr.ok) return fail("Could not verify the managed channel (YouTube Data API HTTP " + cr.status + "). No token was saved.", 403);
      managed = (channels.items || []).some((item)=>item.id === (stateRow.channel_id || CHANNEL_ID));
      if (managed || !channels.nextPageToken) break;
      pageToken = String(channels.nextPageToken);
    }
    if (!managed) return fail("The Google account that approved access does not manage the selected channel. No token was saved.", 403);
    const scopes = String(token.scope || "").split(" ").filter(Boolean);
    // Extra scopes the account already granted earlier (e.g. youtube.upload added by
    // include_granted_scopes=true) must not fail the connect. Only the required set is checked.
    if (!REQUIRED_SCOPES.every((s)=>scopes.includes(s))) return fail("Google did not grant the required analytics and video-editing scopes. No token was saved.", 403);
    const selectedChannel = String(stateRow.channel_id || CHANNEL_ID);
    const existing = await db("zoz_pro_managed_channel_credentials?channel_id=eq." + encodeURIComponent(selectedChannel) + "&owner_id=eq." + encodeURIComponent(stateRow.owner_id) + "&select=refresh_token&limit=1");
    const legacy = selectedChannel === CHANNEL_ID ? await db("zoz_pro_youtube_analytics_tokens?channel_id=eq." + encodeURIComponent(selectedChannel) + "&owner_id=eq." + encodeURIComponent(stateRow.owner_id) + "&select=refresh_token&limit=1") : [];
    const refresh = token.refresh_token || existing?.[0]?.refresh_token || legacy?.[0]?.refresh_token || null;
    const credential = {
      channel_id: selectedChannel,
      owner_id: stateRow.owner_id,
      access_token: token.access_token,
      refresh_token: refresh,
      token_expires_at: new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString(),
      scopes,
      status: "active",
      updated_at: new Date().toISOString()
    };
    await db("zoz_pro_managed_channel_credentials?on_conflict=owner_id,channel_id", {
      method: "POST",
      headers: {
        prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify(credential)
    });
    if (selectedChannel === CHANNEL_ID) await db("zoz_pro_youtube_analytics_tokens?on_conflict=channel_id", {
      method: "POST",
      headers: {
        prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify(credential)
    });
    await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(stateRow.owner_id) + "&channel_id=eq." + encodeURIComponent(selectedChannel), {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        connection_status: "connected",
        updated_at: new Date().toISOString()
      })
    });
    return page("تم ربط قناة YouTube بنجاح", "تم حفظ صلاحيات القناة في ZOZ Pro. ستعود الآن إلى مركز الإنتاج لمتابعة الفيديو. لم يتم نشر أي فيديو تلقائيًا.", 200, true);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "OAuth callback failed safely.", 500);
  }
});
