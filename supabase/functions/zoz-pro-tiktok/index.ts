import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY") || "";
const OWNER_EMAIL = (Deno.env.get("ZOZ_OWNER_EMAIL") || "hazemnaw48@gmail.com").toLowerCase();
// Internal (scheduled worker) callers are not accepted: every action requires an owner session.
// The list stays empty on purpose, so any request that carries a valid internal secret is refused.
const INTERNAL_ALLOWED_ACTIONS = [];
const TIKTOK_CLIENT_KEY = Deno.env.get("TIKTOK_CLIENT_KEY") || "";
const TIKTOK_CLIENT_SECRET = Deno.env.get("TIKTOK_CLIENT_SECRET") || "";
const BASE = SUPABASE_URL + "/functions/v1/zoz-pro-tiktok";
const CALLBACK = BASE + "/callback";
function out(x, s = 200, html = false) {
  return new Response(html ? String(x) : JSON.stringify(x), {
    status: s,
    headers: {
      "content-type": html ? "text/html; charset=utf-8" : "application/json",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,apikey,content-type",
      "access-control-allow-methods": "GET,POST,OPTIONS"
    }
  });
}
function dbh() {
  return {
    apikey: SERVICE_KEY,
    authorization: "Bearer " + SERVICE_KEY,
    "content-type": "application/json"
  };
}
async function db(path, init = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      ...dbh(),
      ...init.headers || {}
    }
  });
  const t = await r.text();
  if (!r.ok) {
    let detail = "";
    try {
      const e = JSON.parse(t);
      detail = String(e.message || e.details || e.hint || e.code || "");
    } catch  {}
    throw new Error("Database request failed " + r.status + (detail ? ": " + detail : ""));
  }
  try {
    return JSON.parse(t);
  } catch  {
    return t;
  }
}
async function owner(req) {
  const internalToken = req.headers.get("x-zoz-autopilot-token") || "";
  if (internalToken) {
    try {
      const valid = await db("rpc/zoz_check_autopilot_secret", {
        method: "POST",
        body: JSON.stringify({
          p_token: internalToken
        })
      });
      if (valid !== true) return null;
      const ownerId = await db("rpc/zoz_internal_owner_id");
      if (typeof ownerId !== "string" || !ownerId) return null;
      return {
        id: ownerId,
        email: OWNER_EMAIL,
        email_confirmed_at: "internal-scheduled",
        _internal: true
      };
    } catch  {
      return null;
    }
  }
  const a = req.headers.get("authorization") || "";
  if (!a.startsWith("Bearer ")) return null;
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: {
      apikey: req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "",
      authorization: a
    }
  });
  if (!r.ok) return null;
  const u = await r.json();
  return String(u.email || "").toLowerCase() === OWNER_EMAIL && u.email_confirmed_at ? u : null;
}
async function isInternalCaller(req) {
  const t = req.headers.get("x-zoz-autopilot-token") || "";
  if (!t) return false;
  try {
    return await db("rpc/zoz_check_autopilot_secret", {
      method: "POST",
      body: JSON.stringify({
        p_token: t
      })
    }) === true;
  } catch  {
    return false;
  }
}
async function sha(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [
    ...new Uint8Array(b)
  ].map((x)=>x.toString(16).padStart(2, "0")).join("");
}
async function app(ownerId) {
  let x = null;
  try {
    x = await db("rpc/zoz_pro_tiktok_get_app_credentials", {
      method: "POST",
      body: JSON.stringify({
        p_owner_id: ownerId
      })
    });
  } catch  {}
  if (x?.client_key && x?.client_secret) return x;
  if (TIKTOK_CLIENT_KEY && TIKTOK_CLIENT_SECRET) return {
    client_key: TIKTOK_CLIENT_KEY,
    client_secret: TIKTOK_CLIENT_SECRET
  };
  throw new Error("TikTok app credentials are missing from production Vault and Edge Function Secrets. Existing app credentials were not found in this production project.");
}
async function start(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const b = await req.json().catch(()=>({}));
  const slot = String(b.slot_key || "");
  if (![
    "tiktok_1",
    "tiktok_2"
  ].includes(slot)) return out({
    ok: false,
    error: "Invalid account slot."
  }, 400);
  const c = await app(u.id);
  const state = crypto.randomUUID() + "-" + crypto.randomUUID();
  const scopes = [
    "user.info.basic",
    "user.info.stats",
    "video.list",
    "video.upload"
  ];
  await db("zoz_pro_tiktok_oauth_states", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      state_hash: await sha(state),
      owner_id: u.id,
      slot_key: slot,
      scopes,
      expires_at: new Date(Date.now() + 3600000).toISOString()
    })
  });
  const p = new URLSearchParams({
    client_key: c.client_key,
    scope: scopes.join(","),
    response_type: "code",
    redirect_uri: CALLBACK,
    state,
    disable_auto_auth: "1"
  });
  return out({
    ok: true,
    authorization_url: "https://www.tiktok.com/v2/auth/authorize/?" + p.toString(),
    redirect_uri: CALLBACK,
    scopes,
    account: slot === "tiktok_1" ? "Hazem Now" : "Fekra"
  });
}
const CENTER_PAGE = "https://hazemnaw48-coder.github.io/zoz-pro-ai/channel-control.html";
// Supabase rewrites text/html from functions on the shared domain to text/plain
// (custom domains only), so this callback cannot render a page here. It answers with
// a 302 to the center page and carries the outcome in the query string instead.
function back(result, reason = "", detail = "") {
  const u = new URL(CENTER_PAGE);
  u.searchParams.set("page", "tiktok");
  u.searchParams.set("mode", "full");
  u.searchParams.set("tiktok", result);
  if (reason) u.searchParams.set("reason", reason);
  if (detail) u.searchParams.set("detail", String(detail).replace(/\s+/g, " ").trim().slice(0, 160));
  return new Response(null, {
    status: 302,
    headers: {
      location: u.toString(),
      "cache-control": "no-store"
    }
  });
}
async function callback(req) {
  const url = new URL(req.url);
  const providerError = String(url.searchParams.get("error") || "").trim();
  const providerDetail = String(url.searchParams.get("error_description") || "").trim();
  const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
  if (providerError) return back("error", "denied", providerDetail || providerError);
  if (!state || !code) return back("error", "missing_code");
  try {
    const hash = await sha(state);
    const rows = await db("zoz_pro_tiktok_oauth_states?state_hash=eq." + hash + "&consumed_at=is.null&expires_at=gt." + encodeURIComponent(new Date().toISOString()) + "&select=*&limit=1");
    const st = rows?.[0];
    if (!st) return back("error", "state_expired");
    const used = await db("zoz_pro_tiktok_oauth_states?state_hash=eq." + hash + "&consumed_at=is.null", {
      method: "PATCH",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        consumed_at: new Date().toISOString()
      })
    });
    if (!used?.length) return back("error", "state_used");
    const c = await app(st.owner_id);
    const tr = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        client_key: c.client_key,
        client_secret: c.client_secret,
        code,
        grant_type: "authorization_code",
        redirect_uri: CALLBACK
      })
    });
    const tok = await tr.json();
    if (!tr.ok || tok.error || !tok.access_token) return back("error", "exchange_failed", "HTTP " + tr.status + " " + String(tok?.error || "") + " " + String(tok?.error_description || ""));
    const prof = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,follower_count,following_count,likes_count,video_count", {
      headers: {
        authorization: "Bearer " + tok.access_token
      }
    });
    const pd = await prof.json();
    if (!prof.ok || pd.error?.code !== "ok" || !pd.data?.user) return back("error", "profile_failed", "HTTP " + prof.status + " " + String(pd.error?.code || "no_user_data"));
    const existing = await db("zoz_pro_social_channels?owner_id=eq." + st.owner_id + "&platform=eq.tiktok&platform_user_id=eq." + encodeURIComponent(String(pd.data.user.open_id || "")) + "&select=slot_key,display_name&limit=1");
    const linked = existing?.[0];
    if (linked && linked.slot_key !== st.slot_key) return back("error", "account_mismatch", String(linked.slot_key || ""));
    const scopes = String(tok.scope || st.scopes.join(",")).split(/[ ,]+/).filter(Boolean);
    await db("rpc/zoz_pro_tiktok_store_credentials", {
      method: "POST",
      body: JSON.stringify({
        p_owner_id: st.owner_id,
        p_slot_key: st.slot_key,
        p_payload: {
          access_token: tok.access_token,
          refresh_token: tok.refresh_token,
          open_id: pd.data.user.open_id,
          token_type: tok.token_type
        },
        p_profile: pd.data.user,
        p_scopes: scopes,
        p_token_expires_at: new Date(Date.now() + Number(tok.expires_in || 86400) * 1000).toISOString(),
        p_refresh_expires_at: new Date(Date.now() + Number(tok.refresh_expires_in || 31536000) * 1000).toISOString()
      })
    });
    return back("connected", "", st.slot_key);
  } catch (e) {
    const message = e instanceof Error ? e.message : "OAuth callback failed.";
    const conflict = message.includes("zoz_pro_social_channels_owner_id_platform_platform_user_id_key") || message.includes("duplicate key");
    return back("error", conflict ? "account_mismatch" : "callback_failed", message);
  }
}
async function freshTikTokCredentials(ownerId, slot, ch) {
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
        ...(ch.metadata || {}),
        authorization_invalid: true,
        last_auth_error: String(message).slice(0, 120),
        last_auth_error_at: new Date().toISOString()
      }
    })
  }).catch(()=>{});
  let creds = await readCreds();
  const exp = ch.token_expires_at ? Date.parse(ch.token_expires_at) : 0;
  if (!exp || exp > Date.now() + 120000) return creds;
  if (!creds.refresh_token) {
    await markRevoked("no_refresh_token");
    throw new Error("TikTok access token expired and no refresh token is available. Reconnect this account.");
  }
  const appCreds = await app(ownerId);
  const meta = ch.metadata || {};
  const refreshExp = meta.refresh_expires_at ? Date.parse(meta.refresh_expires_at) : 0;
  if (refreshExp && refreshExp < Date.now()) {
    await markRevoked("refresh_token_expired");
    throw new Error("TikTok refresh token expired. Reconnect this account.");
  }
  // Single-flight guard: the 15-minute cron path refreshes the same grant, and TikTok
  // invalidates the previous refresh token on every rotation. Never rotate one that
  // another path just replaced, and never mark a healthy account revoked because of a race.
  const concurrent = await readCreds().catch(()=>null);
  if (concurrent?.access_token && concurrent.access_token !== creds.access_token) return concurrent;
  const rr = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_key: appCreds.client_key,
      client_secret: appCreds.client_secret,
      grant_type: "refresh_token",
      refresh_token: creds.refresh_token
    })
  });
  const rd = await rr.json().catch(()=>({}));
  const tokenData = rd.data || rd;
  if (!rr.ok || rd.error || !tokenData.access_token) {
    const after = await readCreds().catch(()=>null);
    if (after?.access_token && after.access_token !== creds.access_token) return after;
    if (rr.status === 400 || rr.status === 401 || rr.status === 403) await markRevoked(rd.error_description || rd.error || "HTTP " + rr.status);
    throw new Error("TikTok token refresh failed (" + rr.status + "). Reconnect this account if the refresh token was revoked.");
  }
  const nextRefresh = tokenData.refresh_token || creds.refresh_token;
  const scopes = String(tokenData.scope || (ch.scopes || []).join(",")).split(/[ ,]+/).filter(Boolean);
  const profile = Object.assign({}, meta.profile || {}, {
    open_id: ch.platform_user_id || creds.open_id || meta.profile?.open_id || "",
    username: meta.username || meta.profile?.username || "",
    display_name: meta.display_name || meta.profile?.display_name || "",
    avatar_url: meta.avatar_url || meta.profile?.avatar_url || ""
  });
  const payload = {
    ...creds,
    access_token: tokenData.access_token,
    refresh_token: nextRefresh,
    open_id: profile.open_id,
    token_type: tokenData.token_type || creds.token_type
  };
  await db("rpc/zoz_pro_tiktok_store_credentials", {
    method: "POST",
    body: JSON.stringify({
      p_owner_id: ownerId,
      p_slot_key: slot,
      p_payload: payload,
      p_profile: profile,
      p_scopes: scopes,
      p_token_expires_at: new Date(Date.now() + Number(tokenData.expires_in || 86400) * 1000).toISOString(),
      p_refresh_expires_at: new Date(Date.now() + Number(tokenData.refresh_expires_in || 31536000) * 1000).toISOString()
    })
  });
  if (meta.authorization_invalid === true) await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slot), {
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
  return payload;
}
async function accountRows(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const rows = await db("zoz_pro_social_channels?owner_id=eq." + u.id + "&platform=eq.tiktok&select=slot_key,display_name,handle,platform_user_id,connection_status,scopes,token_expires_at,capabilities,metadata,last_synced_at&order=slot_key");
  let appReady = false;
  try {
    const x = await app(u.id);
    appReady = Boolean(x?.client_key && x?.client_secret);
  } catch  {}
  return out({
    ok: true,
    app_credentials_ready: appReady,
    accounts: rows || []
  });
}
async function listInboxAssets(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const rows = await db("zoz_pro_video_intake_assets?owner_id=eq." + u.id + "&select=id,original_filename,content_type,total_bytes,chunk_size,chunk_count,status,title,description,storage_prefix,uploaded_bytes,uploaded_at,channel_id&order=created_at.desc&limit=30");
  return out({
    ok: true,
    assets: (rows || []).map((x)=>({
        ...x,
        available_for_tiktok: Boolean(x.storage_prefix && x.chunk_count > 0 && Number(x.total_bytes) > 0 && Number(x.total_bytes) <= 52428800)
      }))
  });
}
async function uploadInbox(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const b = await req.json().catch(()=>({}));
  const slot = String(b.slot_key || "");
  const assetId = String(b.intake_asset_id || "");
  if (![
    "tiktok_1",
    "tiktok_2"
  ].includes(slot) || !/^[0-9a-f-]{36}$/i.test(assetId)) return out({
    ok: false,
    error: "Choose a valid TikTok account and source video."
  }, 400);
  const rows = await db("zoz_pro_social_channels?owner_id=eq." + u.id + "&platform=eq.tiktok&slot_key=eq." + slot + "&connection_status=eq.connected&select=platform_user_id,scopes,token_vault_secret_id,token_expires_at,metadata,capabilities&limit=1");
  const ch = rows?.[0];
  if (!ch) return out({
    ok: false,
    error: "The selected TikTok account is not connected."
  }, 409);
  const scopes = Array.isArray(ch.scopes) ? ch.scopes : [];
  if (!scopes.includes("video.upload")) return out({
    ok: false,
    error: "This account has no video.upload permission. Re-authorize after TikTok grants the Upload to TikTok scope."
  }, 403);
  const assets = await db("zoz_pro_video_intake_assets?id=eq." + assetId + "&owner_id=eq." + u.id + "&select=id,original_filename,content_type,total_bytes,chunk_count,status,storage_prefix,uploaded_bytes,title,description&limit=1");
  const asset = assets?.[0];
  if (!asset) return out({
    ok: false,
    error: "Source video was not found in the owner's intake records."
  }, 404);
  const total = Number(asset.total_bytes || 0), prefix = String(asset.storage_prefix || "").replace(/^\/+|\/+$/g, ""), count = Number(asset.chunk_count || 0);
  if (!prefix || !count) return out({
    ok: false,
    error: "This video record has no retained source file in private Storage. Select a video whose received file is still stored in ZOZ Pro."
  }, 409);
  if (total < 1000 || total > 52428800) return out({
    ok: false,
    error: "The stored video must be between 1 KB and 50 MB for the current intake pipeline."
  }, 413);
  if (asset.uploaded_bytes != null && Number(asset.uploaded_bytes) !== total) return out({
    ok: false,
    error: "The intake file is incomplete; uploaded bytes do not match the expected size."
  }, 409);
  const dup = await db("zoz_pro_tiktok_uploads?owner_id=eq." + u.id + "&slot_key=eq." + slot + "&intake_asset_id=eq." + assetId + "&status=in.(sending_to_inbox,processing_upload,sent_to_inbox)&select=id,status&limit=1");
  if (dup?.length) return out({
    ok: false,
    error: "This source video was already sent or is still processing for this TikTok account. Do not resend it."
  }, 409);
  const creds = await freshTikTokCredentials(u.id, slot, ch);
  const uploadRows = await db("zoz_pro_tiktok_uploads", {
    method: "POST",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      owner_id: u.id,
      slot_key: slot,
      intake_asset_id: assetId,
      original_filename: asset.original_filename || "ZOZ-Pro-video.mp4",
      total_bytes: total,
      status: "sending_to_inbox"
    })
  });
  const uploadId = uploadRows?.[0]?.id;
  if (!uploadId) return out({
    ok: false,
    error: "Could not create the upload record."
  }, 500);
  try {
    const parts = [];
    let sum = 0;
    for(let i = 0; i < count; i++){
      const partName = "part-" + String(i).padStart(5, "0") + ".bin";
      const path = prefix + "/" + partName;
      const fr = await fetch(SUPABASE_URL + "/storage/v1/object/zoz-pro-intake/" + path.split("/").map(encodeURIComponent).join("/"), {
        headers: dbh()
      });
      if (!fr.ok) throw new Error("A stored video chunk could not be read (part " + i + ", HTTP " + fr.status + ").");
      const bytes = new Uint8Array(await fr.arrayBuffer());
      parts.push(bytes);
      sum += bytes.length;
      if (sum > total) throw new Error("Stored video chunks exceed the expected file size.");
    }
    if (sum !== total) throw new Error("Stored video is incomplete: expected " + total + " bytes, found " + sum + ".");
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts){
      bytes.set(part, offset);
      offset += part.length;
    }
    await db("zoz_pro_tiktok_uploads?id=eq." + uploadId, {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        status: "processing_upload"
      })
    });
    const init = await fetch("https://open.tiktokapis.com/v2/post/publish/inbox/video/init/", {
      method: "POST",
      headers: {
        authorization: "Bearer " + creds.access_token,
        "content-type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify({
        source_info: {
          source: "FILE_UPLOAD",
          video_size: total,
          chunk_size: total,
          total_chunk_count: 1
        }
      })
    });
    const initData = await init.json().catch(()=>({}));
    if (!init.ok || initData.error?.code !== "ok" || !initData.data?.upload_url || !initData.data?.publish_id) throw new Error("TikTok inbox initialization failed: " + String(initData.error?.code || init.status) + " — " + String(initData.error?.message || "Upload permission or app review may be incomplete."));
    const put = await fetch(initData.data.upload_url, {
      method: "PUT",
      headers: {
        "content-type": "video/mp4",
        "content-length": String(total),
        "content-range": "bytes 0-" + (total - 1) + "/" + total
      },
      body: bytes
    });
    if (!put.ok && put.status !== 206 && put.status !== 201) throw new Error("TikTok file transfer failed (HTTP " + put.status + ").");
    await db("zoz_pro_tiktok_uploads?id=eq." + uploadId, {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        status: "sent_to_inbox",
        tiktok_publish_id: String(initData.data.publish_id),
        tiktok_status: "SEND_TO_USER_INBOX",
        error_message: null,
        updated_at: new Date().toISOString()
      })
    });
    return out({
      ok: true,
      upload_id: uploadId,
      slot_key: slot,
      intake_asset_id: assetId,
      tiktok_publish_id: String(initData.data.publish_id),
      status: "sent_to_inbox",
      message: "تم إرسال الفيديو إلى صندوق وارد TikTok. افتح إشعار TikTok لمراجعته وإكمال النشر يدويًا؛ لم يحدث نشر عام."
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "TikTok inbox upload failed.";
    await db("zoz_pro_tiktok_uploads?id=eq." + uploadId, {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        status: "failed",
        error_message: message,
        updated_at: new Date().toISOString()
      })
    }).catch(()=>null);
    return out({
      ok: false,
      upload_id: uploadId,
      error: message
    }, 502);
  }
}
async function analytics(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const b = await req.json().catch(()=>({}));
  const slot = String(b.slot_key || "");
  if (![
    "tiktok_1",
    "tiktok_2"
  ].includes(slot)) return out({
    ok: false,
    error: "Invalid account slot."
  }, 400);
  const rows = await db("zoz_pro_social_channels?owner_id=eq." + u.id + "&platform=eq.tiktok&slot_key=eq." + slot + "&connection_status=eq.connected&select=platform_user_id,scopes,token_vault_secret_id,token_expires_at,metadata&limit=1");
  const ch = rows?.[0];
  if (!ch) return out({
    ok: false,
    error: "This TikTok account is not authorized yet."
  }, 409);
  const creds = await freshTikTokCredentials(u.id, slot, ch);
  const fields = "open_id,display_name,profile_deep_link,avatar_url";
  const pr = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=" + fields, {
    headers: {
      authorization: "Bearer " + creds.access_token
    }
  });
  const pd = await pr.json().catch(()=>({}));
  if (!pr.ok || pd.error?.code !== "ok" || !pd.data?.user) return out({
    ok: false,
    error: "TikTok basic profile read failed: " + (pd.error?.code || pr.status)
  }, 502);
  let profile = {
    ...pd.data.user
  };
  let profileStatsAvailable = false;
  let profileStatsError = null;
  if ((ch.scopes || []).includes("user.info.stats")) {
    const sr = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=follower_count,following_count,likes_count,video_count", {
      headers: {
        authorization: "Bearer " + creds.access_token
      }
    });
    const sd = await sr.json().catch(()=>({}));
    if (sr.ok && sd.error?.code === "ok" && sd.data?.user) {
      profile = {
        ...profile,
        ...sd.data.user
      };
      profileStatsAvailable = true;
    } else profileStatsError = "user.info.stats غير مقبولة من TikTok لهذا التفويض (" + (sd.error?.code || sr.status) + ").";
  } else profileStatsError = "صلاحية user.info.stats غير مسجلة لهذا التفويض.";
  let videos = [];
  const videoSync = {
    attempted: false,
    ok: false,
    http_status: null,
    error_code: null,
    error_message: null,
    video_count: 0,
    has_more: false
  };
  if ((ch.scopes || []).includes("video.list")) {
    videoSync.attempted = true;
    const vf = "id,title,video_description,duration,create_time,cover_image_url,share_url,view_count,like_count,comment_count,share_count";
    try {
      const vr = await fetch("https://open.tiktokapis.com/v2/video/list/?fields=" + vf, {
        method: "POST",
        headers: {
          authorization: "Bearer " + creds.access_token,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          max_count: 20
        })
      });
      videoSync.http_status = vr.status;
      const vd = await vr.json().catch(()=>({}));
      videoSync.ok = Boolean(vr.ok && vd.error?.code === "ok");
      videoSync.error_code = vd.error?.code || (!vr.ok ? "http_" + vr.status : null);
      videoSync.error_message = String(vd.error?.message || (!vr.ok ? "TikTok returned HTTP " + vr.status : ""));
      if (videoSync.ok) {
        videos = Array.isArray(vd.data?.videos) ? vd.data.videos : [];
        videoSync.has_more = Boolean(vd.data?.has_more);
      }
    } catch (e) {
      videoSync.error_code = "request_failed";
      videoSync.error_message = e instanceof Error ? e.message : "Video list request failed.";
    }
  } else {
    videoSync.error_code = "scope_missing";
    videoSync.error_message = "The video.list permission is not present on this account.";
  }
  videoSync.video_count = videos.length;
  await db("zoz_pro_tiktok_analytics_snapshots", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: u.id,
      slot_key: slot,
      platform_user_id: profile.open_id,
      profile,
      profile_stats_available: profileStatsAvailable,
      profile_stats_error: profileStatsError,
      videos
    })
  });
  await db("zoz_pro_social_channels?owner_id=eq." + u.id + "&platform=eq.tiktok&slot_key=eq." + slot, {
    method: "PATCH",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      last_synced_at: new Date().toISOString(),
      metadata: {
        ...ch.metadata || {},
        profile,
        profile_stats_available: profileStatsAvailable,
        profile_stats_error: profileStatsError,
        last_analytics_sync: new Date().toISOString()
      }
    })
  });
  return out({
    ok: true,
    account: slot === "tiktok_1" ? "Hazem Now" : "Fekra",
    profile,
    profile_stats_available: profileStatsAvailable,
    profile_stats_error: profileStatsError,
    videos,
    video_sync: videoSync,
    captured_at: new Date().toISOString()
  });
}
async function checkUploadStatus(req) {
  const u = await owner(req);
  if (!u) return out({
    ok: false,
    error: "Owner authentication required."
  }, 401);
  const b = await req.json().catch(()=>({}));
  const uploadId = String(b.upload_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return out({
    ok: false,
    error: "Choose a valid existing upload record."
  }, 400);
  const uploads = await db("zoz_pro_tiktok_uploads?id=eq." + uploadId + "&owner_id=eq." + u.id + "&select=id,slot_key,intake_asset_id,status,tiktok_publish_id,tiktok_status&limit=1");
  const rec = uploads?.[0];
  if (!rec) return out({
    ok: false,
    error: "The upload record was not found for this owner."
  }, 404);
  if (!rec.tiktok_publish_id) return out({
    ok: false,
    error: "No TikTok publish_id is stored for this upload."
  }, 409);
  const channels = await db("zoz_pro_social_channels?owner_id=eq." + u.id + "&platform=eq.tiktok&slot_key=eq." + rec.slot_key + "&connection_status=eq.connected&select=platform_user_id,scopes,token_vault_secret_id,token_expires_at,metadata&limit=1");
  const ch = channels?.[0];
  if (!ch) return out({
    ok: false,
    error: "The target TikTok account is no longer connected."
  }, 409);
  if (!(Array.isArray(ch.scopes) ? ch.scopes : []).includes("video.upload")) return out({
    ok: false,
    error: "The target TikTok account no longer has video.upload permission."
  }, 403);
  const creds = await freshTikTokCredentials(u.id, rec.slot_key, ch);
  const response = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
    method: "POST",
    headers: {
      authorization: "Bearer " + creds.access_token,
      "content-type": "application/json; charset=UTF-8"
    },
    body: JSON.stringify({
      publish_id: rec.tiktok_publish_id
    })
  });
  const result = await response.json().catch(()=>({}));
  if (!response.ok || result.error?.code !== "ok") {
    return out({
      ok: false,
      upload_id: uploadId,
      http_status: response.status,
      error_code: result.error?.code || "http_" + response.status,
      error_message: result.error?.message || "TikTok status lookup failed.",
      log_id: result.error?.log_id || null
    }, 502);
  }
  const status = String(result.data?.status || "UNKNOWN");
  const patch = {
    tiktok_status: status,
    updated_at: new Date().toISOString()
  };
  if (status === "FAILED") {
    patch.status = "failed";
    patch.error_message = String(result.data?.fail_reason || "TikTok reported upload failure.");
  } else if (status === "SEND_TO_USER_INBOX") {
    patch.status = "sent_to_inbox";
    patch.error_message = null;
  }
  await db("zoz_pro_tiktok_uploads?id=eq." + uploadId, {
    method: "PATCH",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify(patch)
  });
  return out({
    ok: true,
    upload_id: uploadId,
    slot_key: rec.slot_key,
    intake_asset_id: rec.intake_asset_id,
    tiktok_publish_id: rec.tiktok_publish_id,
    tiktok_status: status,
    fail_reason: result.data?.fail_reason || null,
    uploaded_bytes: result.data?.uploaded_bytes ?? null,
    publicaly_available_post_id: result.data?.publicaly_available_post_id || [],
    checked_at: new Date().toISOString()
  });
}
Deno.serve(async (req)=>{
  if (req.method === "OPTIONS") return out({
    ok: true
  });
  const url = new URL(req.url);
  try {
    if (req.method === "GET" && (url.pathname.endsWith("/callback") || url.searchParams.has("code") && url.searchParams.has("state"))) return await callback(req);
    if (req.method === "POST") {
      const b = await req.clone().json().catch(()=>({}));
      const action = String(b.action || "");
      if (!INTERNAL_ALLOWED_ACTIONS.includes(action) && await isInternalCaller(req)) return out({
        ok: false,
        error: "Internal worker credentials are not accepted by this function."
      }, 403);
      if (b.action === "start") return await start(req);
      if (b.action === "upload_status") return await checkUploadStatus(req);
      if (b.action === "analytics") return await analytics(req);
      if (b.action === "accounts") return await accountRows(req);
      if (b.action === "assets") return await listInboxAssets(req);
      if (b.action === "upload_inbox") return await uploadInbox(req);
    }
    return out({
      ok: false,
      error: "Use POST action=start or action=analytics; the OAuth callback is GET /callback?code=&state=."
    }, 404);
  } catch (e) {
    return out({
      ok: false,
      error: e instanceof Error ? e.message : "TikTok integration error."
    }, 500);
  }
});
