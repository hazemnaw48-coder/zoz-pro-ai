async function refreshTikTokGrant(ownerId, slot, ch, creds, db, fetch) {
  const readCreds = ()=>db("rpc/zoz_pro_tiktok_get_credentials", {
    method: "POST",
    body: JSON.stringify({
      p_owner_id: ownerId,
      p_slot_key: slot
    })
  });
  const markRevoked = (message)=>db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slot), {
    method: "PATCH",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      connection_status: "needs_reconnect",
      updated_at: new Date().toISOString(),
      metadata: {
        ...ch.metadata || {},
        authorization_invalid: true,
        last_auth_error: clean(String(message), 120),
        last_auth_error_at: new Date().toISOString()
      }
    })
  }).catch(()=>{});
  const app = await db("rpc/zoz_pro_tiktok_get_app_credentials", {
    method: "POST",
    body: JSON.stringify({
      p_owner_id: ownerId
    })
  });
  if (!app?.client_key || !app?.client_secret) throw new Error("بيانات تطبيق TikTok غير متاحة لتجديد الرمز.");
  if (!creds.refresh_token) {
    await markRevoked("no_refresh_token");
    throw new Error("انتهت صلاحية TikTok ولا يوجد refresh token؛ أعد التفويض.");
  }
  // TikTok invalidates the previous refresh token on every rotation, and the panel path
  // (zoz-pro-tiktok) refreshes the same grant. Never rotate a token another path just
  // replaced, and never mark a healthy account revoked because of that race.
  const concurrent = await readCreds().catch(()=>null);
  if (concurrent?.access_token && concurrent.access_token !== creds.access_token) return concurrent;
  const refreshResponse = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_key: app.client_key,
      client_secret: app.client_secret,
      grant_type: "refresh_token",
      refresh_token: creds.refresh_token
    }),
    signal: AbortSignal.timeout(20000)
  });
  const refreshData = await refreshResponse.json().catch(()=>({}));
  const tokenData = refreshData.data || refreshData;
  if (!refreshResponse.ok || refreshData.error || !tokenData.access_token) {
    const after = await readCreds().catch(()=>null);
    if (after?.access_token && after.access_token !== creds.access_token) return after;
    if (refreshResponse.status === 400 || refreshResponse.status === 401 || refreshResponse.status === 403) {
      await markRevoked(refreshData.error_description || refreshData.error || "HTTP " + refreshResponse.status);
    }
    throw new Error("تعذر تجديد تفويض TikTok (HTTP " + refreshResponse.status + ").");
  }
  const nextRefresh = tokenData.refresh_token || creds.refresh_token;
  const scopes = String(tokenData.scope || (Array.isArray(ch.scopes) ? ch.scopes.join(",") : "")).split(/[ ,]+/).filter(Boolean);
  const meta = ch.metadata || {};
  const storedProfile = {
    ...meta.profile && typeof meta.profile === "object" ? meta.profile : {},
    open_id: ch.platform_user_id || creds.open_id || "",
    display_name: meta.display_name || "",
    username: meta.username || "",
    avatar_url: meta.avatar_url || ""
  };
  const payload = {
    ...creds,
    access_token: tokenData.access_token,
    refresh_token: nextRefresh,
    open_id: storedProfile.open_id,
    token_type: tokenData.token_type || creds.token_type
  };
  const refreshExpiresAt = tokenData.refresh_expires_in ? new Date(Date.now() + Number(tokenData.refresh_expires_in) * 1000).toISOString() : meta.refresh_expires_at || null;
  await db("rpc/zoz_pro_tiktok_store_credentials", {
    method: "POST",
    body: JSON.stringify({
      p_owner_id: ownerId,
      p_slot_key: slot,
      p_payload: payload,
      p_profile: storedProfile,
      p_scopes: scopes,
      p_token_expires_at: new Date(Date.now() + Number(tokenData.expires_in || 86400) * 1000).toISOString(),
      p_refresh_expires_at: refreshExpiresAt
    })
  });
  if (meta.authorization_invalid === true) {
    await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slot), {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        connection_status: "connected",
        updated_at: new Date().toISOString(),
        metadata: {
          ...meta,
          authorization_invalid: false,
          last_auth_error: null
        }
      })
    }).catch(()=>{});
  }
  return payload;
}

function clean(v, n = 1000) { return String(v ?? "").slice(0, n); }

function makeEnv(mode) {
  let credReads = 0, tokenCalls = 0, storeCalls = 0;
  const patches = [];
  const A = { access_token: "A", refresh_token: "RA", open_id: "oid", token_type: "Bearer" };
  const B = { access_token: "B", refresh_token: "RB", open_id: "oid", token_type: "Bearer" };
  const db = async (path, init = {}) => {
    if (path.startsWith("rpc/zoz_pro_tiktok_get_credentials")) { credReads++; return mode === "concurrent" ? B : A; }
    if (path.startsWith("rpc/zoz_pro_tiktok_get_app_credentials")) return { client_key: "ck", client_secret: "cs" };
    if (path.startsWith("rpc/zoz_pro_tiktok_store_credentials")) { storeCalls++; return { ok: true }; }
    if (path.startsWith("zoz_pro_social_channels")) { patches.push(JSON.parse(init.body)); return [{}]; }
    return [{}];
  };
  const fetchStub = async () => {
    tokenCalls++;
    if (mode === "revoked") return new Response(JSON.stringify({ error: "invalid_grant", error_description: "revoked" }), { status: 400 });
    return new Response(JSON.stringify({ access_token: "new", refresh_token: "newR", scope: "user.info.basic", expires_in: 86400, refresh_expires_in: 15552000 }), { status: 200 });
  };
  return { run: (ch, c) => refreshTikTokGrant("o", "tiktok_1", ch, c, db, fetchStub), stats: () => ({ credReads, tokenCalls, storeCalls, patches }) };
}

const ch = { platform_user_id: "oid", scopes: ["user.info.basic"], metadata: {} };
const creds = { access_token: "A", refresh_token: "RA", open_id: "oid" };
let ok = true;
const check = (n, c, d) => { if (!c) ok = false; console.log((c ? "PASS" : "FAIL") + " | " + n.padEnd(46) + " | " + d); };

{
  const env = makeEnv("concurrent");
  const out = await env.run(ch, creds);
  const st = env.stats();
  check("another path already rotated -> reuse it", out.access_token === "B" && st.tokenCalls === 0, "token:" + out.access_token + " tokenCalls:" + st.tokenCalls);
}
{
  const env = makeEnv("rotate");
  const out = await env.run(ch, creds);
  const st = env.stats();
  check("expired -> one rotation + one store", out.access_token === "new" && st.tokenCalls === 1 && st.storeCalls === 1 && st.patches.length === 0, "tokenCalls:" + st.tokenCalls + " store:" + st.storeCalls + " patches:" + st.patches.length);
}
{
  const env = makeEnv("revoked");
  let err = "";
  try { await env.run(ch, creds); } catch (e) { err = e.message; }
  const st = env.stats();
  check("revoked -> needs_reconnect + throw", /HTTP 400/.test(err) && st.patches.length === 1 && st.patches[0].connection_status === "needs_reconnect" && st.patches[0].metadata.authorization_invalid === true, "err:" + err + " patches:" + st.patches.length);
}
console.log(ok ? "AGENT DEPLOYED-PATCH CHECKS PASS" : "AGENT DEPLOYED-PATCH CHECKS FAILED");
