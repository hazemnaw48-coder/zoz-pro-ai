import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
function defaultKey(name) {
  try {
    const value = JSON.parse(Deno.env.get(name) || "{}");
    return typeof value?.default === "string" ? value.default : "";
  } catch  {
    return "";
  }
}
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || defaultKey("SUPABASE_SECRET_KEYS") || Deno.env.get("SUPABASE_SECRET_KEY") || "";
const PUBLISHABLE_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || defaultKey("SUPABASE_PUBLISHABLE_KEYS") || Deno.env.get("SUPABASE_ANON_KEY") || "";
const OWNER_EMAIL = (Deno.env.get("ZOZ_OWNER_EMAIL") || "").trim().toLowerCase();
const TARGET_CHANNEL_ID = "UCIael48cvwPG3gKj--c7HKw";
const SELF = SUPABASE_URL + "/functions/v1/zoz-pro-youtube-analytics";
const GEMINI_KEYS = [
  Deno.env.get("GEMINI_API_KEY") || "",
  Deno.env.get("GEMINI_API_KEY_ZOZ_NOW") || "",
  Deno.env.get("GEMINI_API_KEY_ZOZ_MANAGER") || "",
  Deno.env.get("GEMINI_API_KEY_ZOZ_HAZEM") || ""
].filter(Boolean);
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
      "access-control-allow-methods": "GET, POST, OPTIONS"
    }
  });
}
function fail(message, status = 400) {
  return json({
    ok: false,
    error: message
  }, status);
}
function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}
function headers() {
  const value = {
    apikey: SERVICE_KEY,
    "content-type": "application/json"
  };
  if (!SERVICE_KEY.startsWith("sb_secret_")) value.authorization = "Bearer " + SERVICE_KEY;
  return value;
}
async function db(path, init = {}) {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("Supabase server configuration unavailable.");
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      ...headers(),
      ...init.headers || {}
    },
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(()=>null);
  if (!response.ok) throw new Error("Database request failed (" + response.status + ").");
  return data;
}
async function loadAgentMemory(userId) {
  const rows = await db("zoz_pro_agent_memory?owner_id=eq." + encodeURIComponent(userId) + "&memory_key=eq.primary_checkpoint&status=eq.active&select=id,content,updated_at,notion_sync_status&order=updated_at.desc&limit=1");
  return Array.isArray(rows) ? rows[0] || null : null;
}
function notionText(value) {
  const str = clean(value, 12000);
  const chunks = [];
  for(let i = 0; i < str.length; i += 1800)chunks.push(str.slice(i, i + 1800));
  return chunks.slice(0, 100).map((content)=>({
      type: "text",
      text: {
        content
      }
    }));
}
async function notionApi(path, method, token, body) {
  const response = await fetch("https://api.notion.com/v1/" + path.replace(/^\/+/, ""), {
    method,
    headers: {
      authorization: "Bearer " + token,
      "notion-version": "2026-03-11",
      "content-type": "application/json"
    },
    ...body === undefined ? {} : {
      body: JSON.stringify(body)
    },
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) {
    const code = clean(data?.code || "notion_api_error", 80);
    const detail = clean(data?.message || data?.error || "", 220);
    throw new Error("Notion API " + response.status + " (" + code + "): " + (detail || "No API message returned."));
  }
  return data;
}
function notionCheckpointProperties(content) {
  const status = content.last_run_status === "succeeded" ? "Verified" : content.last_run_status === "partial" ? "Partial" : content.last_run_status === "failed" ? "Blocked" : "Planning";
  const finished = new Date(String(content.last_run_finished_at || new Date().toISOString()));
  const day = Number.isFinite(finished.getTime()) ? finished.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  const bm = content.book_monitoring || {};
  const failures = Array.isArray(content.failures) ? content.failures : [];
  const work = [
    "تشغيل الوكيل: " + clean(content.last_run_status, 40),
    "القنوات التي فُحصت: " + Number(content.channels_checked || 0) + "؛ الناجح: " + Number(content.channels_succeeded || 0),
    "إنشاء مسودة: " + (content.content_draft_created ? "نعم، للمراجعة فقط" : "لا"),
    "فحص الكتب: " + Number(bm.books_seen || 0) + " كتاب؛ تقارير محفوظة: " + Number(bm.performance_snapshots || 0) + "؛ تحتاج تقريرًا: " + Number(bm.needs_report_count || 0),
    "الاتصال المباشر بـ KDP: " + clean(bm.direct_kdp_connection || "not_configured", 40),
    "إخفاقات الدورة: " + failures.length,
    "معرّف التشغيل: " + clean(content.last_run_id, 80)
  ].join("\n");
  const blockers = [
    Number(bm.needs_report_count || 0) > 0 ? "هناك كتب تحتاج إلى تقارير مبيعات/عوائد أحدث." : "",
    bm.direct_kdp_connection === "not_configured" ? "اتصال KDP المباشر غير مهيأ؛ لا تُعامل الأرقام كبيانات حية." : "",
    content.notion_sync_status === "failed" ? "تعذر تحديث سجل Notion في آخر تشغيل؛ راجع سجل المزامنة داخل Supabase." : "",
    failures.length ? "راجع تفاصيل الأخطاء في سجل التشغيل داخل Supabase." : ""
  ].filter(Boolean).join("\n") || "لا توجد عوائق مسجلة في هذه الدورة.";
  const instructions = "استرجع نقطة الاستئناف السابقة في بداية كل دورة. حافظ على فصل الإنتاج عن المعاينة. لا تعِد تفويض Google OAuth ولا تُنشئ مشروعًا بديلًا. لا نشر عام، أو تغيير خصوصية، أو حذف، أو إنفاق دون موافقة المالك.";
  const preserve = "Production Supabase: oxyzxbkwhafzaztraowc. Repo: hazemnaw48-coder/zoz-pro-ai. لا تخلط مشروع المعاينة vjnwojrqduoxhetutxrs مع الإنتاج. لا تفترض أن المبيعات أو العوائد صفرًا ما لم يؤكد التقرير ذلك.";
  const next = clean(content.next_resume_hint || "افحص أحدث تشغيل ثم استكمل العوائق المفتوحة.", 1800);
  return {
    "Session": {
      title: [
        {
          type: "text",
          text: {
            content: "ZOZ Pro agent checkpoint — " + day
          }
        }
      ]
    },
    "Topic": {
      rich_text: notionText("نقطة الاستئناف الدائمة ومتابعة الوكيل الخلفي")
    },
    "Outcome Status": {
      select: {
        name: status
      }
    },
    "Systems / Projects": {
      multi_select: [
        {
          name: "ZOZ Pro / Floot"
        },
        {
          name: "YouTube"
        },
        {
          name: "Notion"
        }
      ]
    },
    "Session Date": {
      date: {
        start: day
      }
    },
    "Decisions and Instructions": {
      rich_text: notionText(instructions)
    },
    "Work Completed": {
      rich_text: notionText(work)
    },
    "Evidence and Links": {
      rich_text: notionText("Supabase run: " + clean(content.last_run_id, 80) + "\nCentre: https://hazemnaw48-coder.github.io/zoz-pro-ai/channel-control.html?mode=full")
    },
    "Open Tasks / Blockers": {
      rich_text: notionText(blockers)
    },
    "Next Action": {
      rich_text: notionText(next)
    },
    "Do Not Repeat / Preserve": {
      rich_text: notionText(preserve)
    }
  };
}
async function syncCheckpointToNotion(content, existing) {
  const token = Deno.env.get("NOTION_API_KEY") || "";
  if (!token) return {
    status: "not_configured",
    page_id: existing?.notion_page_id || null,
    error: "NOTION_API_KEY secret is missing from Supabase Edge Function secrets."
  };
  const configuredDataSourceId = clean(Deno.env.get("NOTION_ARCHIVE_DATA_SOURCE_ID") || "93d9d04a-dd49-4fb9-8d84-61324cf4cf24", 80).replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(configuredDataSourceId)) return {
    status: "failed",
    page_id: existing?.notion_page_id || null,
    error: "NOTION_ARCHIVE_DATA_SOURCE_ID is invalid."
  };
  const properties = notionCheckpointProperties(content);
  try {
    let page;
    if (existing?.notion_page_id) {
      page = await notionApi("pages/" + encodeURIComponent(String(existing.notion_page_id)), "PATCH", token, {
        properties
      });
    } else {
      // Retrieve the database container first; the connector collection URI is not the REST database ID.
      const database = await notionApi("databases/c788c7aa-907a-4baa-9b23-6928998fed4d", "GET", token);
      const sources = Array.isArray(database?.data_sources) ? database.data_sources : [];
      const dataSourceId = clean(sources[0]?.id, 80).replace(/-/g, "");
      if (!/^[0-9a-f]{32}$/i.test(dataSourceId)) throw new Error("Notion database was reached but returned no data source ID.");
      await notionApi("data_sources/" + encodeURIComponent(dataSourceId), "GET", token);
      page = await notionApi("pages", "POST", token, {
        parent: {
          type: "data_source_id",
          data_source_id: dataSourceId
        },
        properties
      });
    }
    const pageId = clean(page?.id, 80);
    if (!pageId) throw new Error("Notion response did not return a page id.");
    const verify = await notionApi("pages/" + encodeURIComponent(pageId), "GET", token);
    if (clean(verify?.id, 80) !== pageId || !verify?.properties?.Session) throw new Error("Notion page read-back verification failed.");
    return {
      status: "synced",
      page_id: pageId,
      page_url: clean(verify?.url, 500),
      verified_at: new Date().toISOString()
    };
  } catch (error) {
    return {
      status: "failed",
      page_id: existing?.notion_page_id || null,
      error: clean(error instanceof Error ? error.message : "Notion sync failed.", 250)
    };
  }
}
async function saveAgentMemory(userId, runId, content) {
  const existing = await loadAgentMemory(userId);
  const notion = await syncCheckpointToNotion(content, existing);
  content.notion_sync_status = notion.status;
  content.notion_page_id = notion.page_id || existing?.notion_page_id || null;
  const payload = {
    owner_id: userId,
    memory_key: "primary_checkpoint",
    project: "ZOZ Pro",
    title: "نقطة الاستئناف الرئيسية لوكيل ZOZ Pro",
    content,
    status: "active",
    notion_sync_status: notion.status,
    notion_page_id: notion.page_id || existing?.notion_page_id || null,
    updated_at: new Date().toISOString()
  };
  if (notion.status === "synced") payload.notion_last_synced_at = notion.verified_at;
  if (existing?.id) {
    await db("zoz_pro_agent_memory?id=eq." + encodeURIComponent(String(existing.id)), {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify(payload)
    });
  } else {
    await db("zoz_pro_agent_memory", {
      method: "POST",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify(payload)
    });
  }
  await db("zoz_pro_agent_memory_events", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: userId,
      memory_key: "primary_checkpoint",
      event_type: notion.status === "synced" ? "worker_checkpoint_synced_to_notion" : "worker_checkpoint_saved",
      run_id: runId || null,
      payload: {
        status: content.last_run_status,
        channels_checked: content.channels_checked,
        channels_succeeded: content.channels_succeeded,
        next_resume_hint: content.next_resume_hint,
        notion_sync_status: notion.status,
        notion_page_id: notion.page_id || null,
        notion_error: notion.error || null
      }
    })
  });
  return {
    saved: true,
    notion_sync_status: notion.status,
    notion_page_id: notion.page_id || null,
    notion_page_url: notion.page_url || null,
    notion_error: notion.error || null
  };
}
async function owner(req) {
  const authorization = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(authorization) || !PUBLISHABLE_KEY || !SUPABASE_URL) return null;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: {
        apikey: PUBLISHABLE_KEY,
        authorization
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return null;
    const user = await response.json().catch(()=>null);
    if (clean(user?.email, 254).toLowerCase() !== OWNER_EMAIL || !user?.email_confirmed_at || !/^[0-9a-f-]{36}$/i.test(String(user?.id || ""))) return null;
    return user;
  } catch  {
    return null;
  }
}
function safeUrlId(value) {
  const id = String(value || "");
  return /^UC[A-Za-z0-9_-]{22}$/.test(id) ? id : "";
}
async function getChannel(userId, channelId) {
  if (!safeUrlId(channelId)) throw new Error("معرّف القناة غير صالح.");
  const rows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(channelId) + "&is_active=eq.true&select=channel_id,display_name,channel_title,niche,target_audience,connection_status,last_synced_at&limit=1");
  if (!Array.isArray(rows) || !rows[0]) throw new Error("القناة غير مسجلة أو غير نشطة لحساب المالك.");
  return rows[0];
}
function parseDate(value) {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) ? ms : null;
}
function simplifyVideo(v) {
  return {
    video_id: clean(v?.video_id || v?.id, 40),
    title: clean(v?.title || v?.video_title, 180),
    published_at: clean(v?.published_at, 40),
    privacy_status: clean(v?.privacy_status, 20),
    views: Number(v?.views ?? v?.metrics?.views ?? 0),
    likes: Number(v?.likes ?? v?.metrics?.likes ?? 0),
    comments: Number(v?.comments ?? v?.metrics?.comments ?? 0)
  };
}
async function inspectData(userId, channel) {
  const cid = String(channel.channel_id);
  const [liveRows, snapshots, recommendations, calendar, scripts, assets, automations] = await Promise.all([
    db("zoz_pro_managed_channel_live_status?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=channel_title,channel_statistics,recent_videos,source,captured_at,last_attempt_at,last_error&order=captured_at.desc&limit=1"),
    db("zoz_pro_managed_channel_snapshots?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,start_date,end_date,snapshot_day,created_at,metrics,daily_metrics,traffic_sources_daily,video_count,analytics_video_count,source&order=created_at.desc&limit=2"),
    db("zoz_pro_managed_channel_recommendations?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,title,body,recommendation_type,status,evidence,updated_at&order=updated_at.desc&limit=12"),
    db("zoz_pro_managed_channel_content_calendar?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,planned_date,sequence_no,format,content_pillar,working_title,hook,status,owner_note,updated_at&order=planned_date.asc,sequence_no.asc&limit=30"),
    db("zoz_pro_content_scripts?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,topic,title,status,created_at,generation_method,production_package&order=created_at.desc&limit=12"),
    db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,title,original_filename,status,total_bytes,uploaded_bytes,youtube_video_id,youtube_processing_status,last_error,created_at,updated_at,published_at,archived_at&order=created_at.desc&limit=20"),
    db("zoz_pro_automation_runs?channel_id=eq." + encodeURIComponent(cid) + "&details->>owner_id=eq." + encodeURIComponent(userId) + "&select=workflow,status,started_at,finished_at,details&order=started_at.desc&limit=8")
  ]);
  const live = Array.isArray(liveRows) ? liveRows[0] || null : null;
  const latest = Array.isArray(snapshots) ? snapshots[0] || null : null;
  const previous = Array.isArray(snapshots) ? snapshots[1] || null : null;
  const videos = (Array.isArray(live?.recent_videos) ? live.recent_videos : []).map(simplifyVideo).filter((v)=>v.title || v.video_id);
  const topVideo = videos.slice().sort((a, b)=>b.views - a.views)[0] || null;
  const now = Date.now();
  const captured = parseDate(live?.captured_at);
  const ageMinutes = captured === null ? null : Math.max(0, Math.round((now - captured) / 60000));
  const future = (Array.isArray(calendar) ? calendar : []).filter((x)=>String(x.planned_date || "") >= new Date().toISOString().slice(0, 10) && ![
      "published",
      "cancelled",
      "dismissed"
    ].includes(String(x.status || "").toLowerCase()));
  const activeAssets = (Array.isArray(assets) ? assets : []).filter((a)=>![
      "published",
      "archived",
      "rejected"
    ].includes(String(a.status || "").toLowerCase()));
  const failedAssets = activeAssets.filter((a)=>String(a.status || "").toLowerCase() === "failed");
  const pendingReview = activeAssets.filter((a)=>[
      "ready_for_review",
      "approved",
      "ready_to_publish"
    ].includes(String(a.status || "").toLowerCase()));
  const stats = live?.channel_statistics || {};
  const recentRuns = (Array.isArray(automations) ? automations : []).map((a)=>({
      workflow: clean(a.workflow, 80),
      status: clean(a.status, 40),
      started_at: a.started_at,
      finished_at: a.finished_at,
      summary: clean(a.details?.summary || a.details?.message || "", 220)
    }));
  let linkedTikTok = null;
  try {
    const linkedRows = await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(userId) + "&platform=eq.tiktok&connection_status=eq.connected" + "&metadata->>youtube_channel_id=eq." + encodeURIComponent(cid) + "&select=slot_key,display_name,handle,last_synced_at&limit=1");
    const linked = Array.isArray(linkedRows) ? linkedRows[0] : null;
    if (linked) {
      const tiktokRows = await db("zoz_pro_tiktok_analytics_snapshots?owner_id=eq." + encodeURIComponent(userId) + "&slot_key=eq." + encodeURIComponent(String(linked.slot_key)) + "&select=profile,videos,captured_at,source&order=captured_at.desc&limit=1");
      const latestTikTok = Array.isArray(tiktokRows) ? tiktokRows[0] : null;
      if (latestTikTok) {
        const tv = Array.isArray(latestTikTok.videos) ? latestTikTok.videos : [];
        linkedTikTok = {
          account: clean(linked.display_name, 100),
          handle: clean(linked.handle, 100),
          captured_at: latestTikTok.captured_at,
          source: clean(latestTikTok.source, 60),
          profile: latestTikTok.profile || {},
          video_count_in_snapshot: tv.length,
          top_videos: tv.slice().sort((a, b)=>Number(b.view_count || 0) - Number(a.view_count || 0)).slice(0, 8).map((v)=>({
              title: clean(v.title, 180),
              views: Number(v.view_count || 0),
              likes: Number(v.like_count || 0),
              comments: Number(v.comment_count || 0),
              shares: Number(v.share_count || 0),
              duration: Number(v.duration || 0),
              share_url: clean(v.share_url, 300)
            }))
        };
      }
    }
  } catch (_) {
    linkedTikTok = null;
  }
  return {
    channel: {
      channel_id: cid,
      display_name: clean(channel.display_name || live?.channel_title, 150),
      channel_title: clean(live?.channel_title || channel.channel_title, 150),
      niche: clean(channel.niche, 220),
      connection_status: clean(channel.connection_status, 40),
      last_synced_at: channel.last_synced_at || null
    },
    live_status: {
      source: clean(live?.source, 60),
      captured_at: live?.captured_at || null,
      age_minutes: ageMinutes,
      stale: ageMinutes === null || ageMinutes > 360,
      last_error: clean(live?.last_error, 250) || null,
      channel_statistics: {
        lifetime_views: Number(stats.viewCount || 0),
        total_videos: Number(stats.videoCount || 0),
        subscribers: stats.hiddenSubscriberCount ? null : Number(stats.subscriberCount || 0)
      },
      recent_video_count: videos.length,
      top_recent_video: topVideo,
      recent_videos: videos.slice(0, 10)
    },
    analytics: latest ? {
      snapshot_id: latest.id,
      source: clean(latest.source, 60),
      period: {
        start_date: latest.start_date,
        end_date: latest.end_date
      },
      captured_at: latest.created_at,
      metrics: latest.metrics || {},
      prior_snapshot: previous ? {
        period: {
          start_date: previous.start_date,
          end_date: previous.end_date
        },
        captured_at: previous.created_at,
        metrics: previous.metrics || {}
      } : null
    } : null,
    content: {
      pending_recommendations: (Array.isArray(recommendations) ? recommendations : []).filter((x)=>[
          "draft",
          "pending",
          "needs_review"
        ].includes(String(x.status || "").toLowerCase())).length,
      recommendations: (Array.isArray(recommendations) ? recommendations : []).slice(0, 8).map((x)=>({
          id: x.id,
          title: clean(x.title, 200),
          type: clean(x.recommendation_type, 60),
          status: clean(x.status, 40),
          body: clean(x.body, 360),
          updated_at: x.updated_at
        })),
      upcoming_calendar_count: future.length,
      upcoming_calendar: future.slice(0, 8).map((x)=>({
          id: x.id,
          date: x.planned_date,
          title: clean(x.working_title, 180),
          status: clean(x.status, 40),
          pillar: clean(x.content_pillar, 100)
        })),
      recent_script_count: Array.isArray(scripts) ? scripts.length : 0,
      recent_scripts: (Array.isArray(scripts) ? scripts : []).slice(0, 8).map((x)=>({
          id: x.id,
          topic: clean(x.topic, 180),
          title: clean(x.title, 180),
          status: clean(x.status, 40),
          generation_method: clean(x.generation_method, 50),
          created_at: x.created_at
        }))
    },
    video_intake: {
      active_count: activeAssets.length,
      needs_owner_review: pendingReview.length,
      failed_count: failedAssets.length,
      items: activeAssets.slice(0, 10).map((a)=>({
          id: a.id,
          title: clean(a.title || a.original_filename, 180),
          status: clean(a.status, 40),
          bytes: Number(a.total_bytes || 0),
          uploaded_bytes: Number(a.uploaded_bytes || 0),
          youtube_video_id: clean(a.youtube_video_id, 30) || null,
          youtube_processing_status: clean(a.youtube_processing_status, 60) || null,
          last_error: clean(a.last_error, 180) || null,
          updated_at: a.updated_at
        }))
    },
    recent_automation_runs: recentRuns,
    cross_platform: linkedTikTok ? {
      tiktok: linkedTikTok
    } : null
  };
}
function heuristicAnalysis(state) {
  const actions = [];
  if (!state.live_status || state.live_status.stale) actions.push("حدّث بيانات القناة المباشرة قبل اتخاذ قرار جديد.");
  if (state.live_status?.last_error) actions.push("افحص آخر خطأ في مزامنة القناة قبل الاعتماد على المؤشرات.");
  if (state.video_intake.failed_count > 0) actions.push("راجع ملفات الفيديو الفاشلة وأسبابها قبل رفع ملفات جديدة.");
  if (state.video_intake.needs_owner_review > 0) actions.push("راجع قائمة استقبال الفيديوهات؛ توجد ملفات تنتظر قرار المالك أو النشر.");
  if (state.content.upcoming_calendar_count === 0) actions.push("افتح تقويم القناة وأنشئ خطة أسبوعية جديدة إن كانت الخطة الحالية منتهية.");
  if (state.content.pending_recommendations > 0) actions.push("راجع التوصيات المحفوظة واعتمد ما يناسب استراتيجية القناة.");
  if (state.live_status?.top_recent_video?.title) actions.push("اختبر فكرة تكميلية واحدة مستندة إلى الفيديو الأعلى مشاهدات في القائمة الحديثة، دون إعادة نسخ الفيديو نفسه.");
  if (!actions.length) actions.push("تابع المؤشرات الحديثة، واختر مسودة واحدة فقط للانتقال إلى مراجعة إنتاج الفيديو.");
  return {
    diagnosis: state.live_status?.stale ? "بيانات القناة المباشرة قديمة أو غير متاحة." : "تم تحميل بيانات القناة وأقسام المحتوى والاستقبال.",
    strengths: [
      state.live_status?.recent_video_count ? "توجد بيانات لفيديوهات حديثة يمكن المقارنة بينها." : "بيانات الفيديوهات الحديثة محدودة؛ يلزم تحديث المزامنة.",
      state.content.recent_script_count ? "توجد مسودات محفوظة يمكن استكمالها بدل إنشاء نسخة مكررة." : "يمكن إنشاء أول مسودة من بيانات القناة."
    ],
    risks: [
      ...state.video_intake.failed_count ? [
        "يوجد " + state.video_intake.failed_count + " ملف استقبال بحالة فشل."
      ] : [],
      ...state.video_intake.needs_owner_review ? [
        "يوجد " + state.video_intake.needs_owner_review + " ملف يحتاج قرار المالك."
      ] : [],
      ...state.live_status?.stale ? [
        "قد لا تعكس المؤشرات الحالية آخر حالة للقناة."
      ] : []
    ],
    next_actions: actions.slice(0, 6),
    top_video: state.live_status?.top_recent_video || null,
    model_note: "تم استخدام التحليل القاعدي لأن نموذج الذكاء الاصطناعي غير متاح أو لم يرجع JSON صالحًا."
  };
}
async function modelAnalysis(state, memoryContext = null) {
  const fallback = heuristicAnalysis(state);
  const unique = [
    ...new Set(GEMINI_KEYS)
  ];
  if (!unique.length) return {
    analysis: fallback,
    model: "rule-based-fallback"
  };
  const prompt = [
    "أنت وكيل تشغيل وتحليل لقنوات ZOZ Pro. حلل البيانات الواردة فقط ولا تخترع أرقامًا أو أسبابًا مؤكدة.",
    "أعد JSON صالحًا فقط بالمفاتيح: diagnosis (string), strengths (string array), risks (string array), next_actions (string array), top_video_insight (string), confidence_notes (string array).",
    "اكتب بالعربية. أعط 3 إلى 5 خطوات تشغيلية محددة للأقسام الموجودة في البيانات. فرّق بين المشاهدات الكلية ومشاهدات الفترة. لا تنشر ولا تغير خصوصية أي فيديو. لا تطلب مفاتيح أو كلمات مرور. إذا كانت البيانات ناقصة فقل ذلك.",
    JSON.stringify({
      channel: state.channel,
      live_status: state.live_status,
      analytics: state.analytics,
      content: state.content,
      video_intake: state.video_intake,
      cross_platform: state.cross_platform || null,
      durable_memory_context: memoryContext ? {
        last_run_id: memoryContext.last_run_id,
        last_run_status: memoryContext.last_run_status,
        next_resume_hint: memoryContext.next_resume_hint,
        channels_checked: memoryContext.channels_checked,
        channels_failed: memoryContext.channels_failed,
        failures: Array.isArray(memoryContext.failures) ? memoryContext.failures.slice(0, 8) : []
      } : null
    })
  ].join("\n");
  for (const key of unique){
    try {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(key), {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: prompt
                }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.25,
            maxOutputTokens: 1400
          }
        }),
        signal: AbortSignal.timeout(20000)
      });
      const data = await response.json().catch(()=>({}));
      if (!response.ok) continue;
      const text = String(data?.candidates?.[0]?.content?.parts?.map((p)=>p.text || "").join("\n") || "");
      const start = text.indexOf("{"), end = text.lastIndexOf("}");
      if (start < 0 || end <= start) continue;
      const parsed = JSON.parse(text.slice(start, end + 1));
      const result = {
        diagnosis: clean(parsed.diagnosis, 900) || fallback.diagnosis,
        strengths: (Array.isArray(parsed.strengths) ? parsed.strengths : fallback.strengths).map((x)=>clean(x, 300)).filter(Boolean).slice(0, 6),
        risks: (Array.isArray(parsed.risks) ? parsed.risks : fallback.risks).map((x)=>clean(x, 300)).filter(Boolean).slice(0, 6),
        next_actions: (Array.isArray(parsed.next_actions) ? parsed.next_actions : fallback.next_actions).map((x)=>clean(x, 350)).filter(Boolean).slice(0, 6),
        top_video_insight: clean(parsed.top_video_insight, 500),
        confidence_notes: (Array.isArray(parsed.confidence_notes) ? parsed.confidence_notes : []).map((x)=>clean(x, 250)).filter(Boolean).slice(0, 5),
        model_note: "Gemini returned analysis of the saved production data; no external action was performed."
      };
      return {
        analysis: result,
        model: "gemini-3.5-flash-lite"
      };
    } catch  {
      continue;
    }
  }
  return {
    analysis: fallback,
    model: "rule-based-fallback"
  };
}
async function saveRun(userId, channelId, workflow, startedAt, status, details) {
  try {
    const scrubbed = JSON.parse(JSON.stringify(details || {}));
    await db("zoz_pro_automation_runs", {
      method: "POST",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        workflow,
        channel_id: channelId,
        status,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        details: {
          actor: "owner_ui",
          owner_id: userId,
          ...scrubbed
        }
      })
    });
  } catch  {}
}
/**
 * Refresh actual YouTube channel data through the already-authorized production
 * analytics function before the agent reasons over its stored production state.
 * Uses the owner's existing browser session; it does not re-consent, publish,
 * edit metadata, or change video privacy.
 */ async function syncChannelLive(req, user, channelId) {
  const authorization = req.headers.get("authorization") || "";
  if (!authorization || !PUBLISHABLE_KEY) {
    return {
      ok: false,
      error: "لم تتوفر جلسة المالك لتنفيذ مزامنة مباشرة؛ سيعرض الوكيل آخر بيانات محفوظة مع توضيح ذلك."
    };
  }
  const endDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const startDate = new Date(Date.parse(endDate + "T00:00:00Z") - 27 * 86400000).toISOString().slice(0, 10);
  try {
    const response = await fetch(SELF + "?action=managed_channel_sync", {
      method: "POST",
      headers: {
        apikey: PUBLISHABLE_KEY,
        authorization,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        channel_id: channelId,
        start_date: startDate,
        end_date: endDate
      }),
      signal: AbortSignal.timeout(60000)
    });
    const data = await response.json().catch(()=>({}));
    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        status: response.status,
        error: clean(data?.error || "تعذرت مزامنة بيانات YouTube المباشرة.", 350)
      };
    }
    return {
      ok: true,
      synced_at: data.synced_at || new Date().toISOString(),
      snapshot_id: data.snapshot_id || null,
      period: data.period || {
        start_date: startDate,
        end_date: endDate
      },
      metrics: data.metrics || {},
      video_count: Array.isArray(data.videos) ? data.videos.length : 0,
      message: clean(data.message || "تم تحديث تحليلات القناة من YouTube وحفظها في قاعدة الإنتاج.", 300)
    };
  } catch (error) {
    return {
      ok: false,
      error: clean(error instanceof Error ? error.message : "تعذرت مزامنة YouTube.", 350)
    };
  }
}
async function evaluateLatestVideo(req, user, body) {
  const channelId = safeUrlId(body?.channel_id || TARGET_CHANNEL_ID);
  if (!channelId) return fail("اختر قناة مسجلة في مركز الإنتاج.", 400);
  const channel = await getChannel(user.id, channelId);
  const startedAt = new Date().toISOString();
  try {
    const liveSync = await syncChannelLive(req, user, channelId);
    const state = await inspectData(user.id, channel);
    const allVideos = Array.isArray(state?.live_status?.recent_videos) ? state.live_status.recent_videos : [];
    const publicVideos = allVideos.filter((v)=>String(v?.privacy_status || "").toLowerCase() === "public" && clean(v?.video_id, 40) && parseDate(v?.published_at) !== null).sort((a, b)=>(parseDate(b.published_at) || 0) - (parseDate(a.published_at) || 0));
    const latest = publicVideos[0];
    if (!latest) return fail("لم أجد فيديو عامًا حديثًا يمكن اختباره. حدّث مزامنة القناة أولًا.", 409);
    const observedAt = new Date().toISOString();
    const publishedMs = parseDate(latest.published_at);
    const ageHours = Math.max(0.1, (Date.now() - publishedMs) / 3600000);
    const views = Math.max(0, Number(latest.views) || 0);
    const likes = Math.max(0, Number(latest.likes) || 0);
    const comments = Math.max(0, Number(latest.comments) || 0);
    const likeRate = views > 0 ? likes / views * 100 : null;
    const snapshotRows = await db("zoz_pro_managed_channel_video_snapshots?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&video_id=eq." + encodeURIComponent(String(latest.video_id)) + "&select=metrics,created_at&order=created_at.desc&limit=10");
    const points = (Array.isArray(snapshotRows) ? snapshotRows : []).filter((x)=>x?.metrics && Number.isFinite(Number(x.metrics.views)) && parseDate(x.created_at) !== null).sort((a, b)=>(parseDate(b.created_at) || 0) - (parseDate(a.created_at) || 0));
    const latestPoint = points[0] || null;
    const previousPoint = points.length > 1 ? points[1] : null;
    const intervalHours = latestPoint && previousPoint ? Math.max(0, ((parseDate(latestPoint.created_at) || 0) - (parseDate(previousPoint.created_at) || 0)) / 3600000) : null;
    const viewDelta = latestPoint && previousPoint ? Number(latestPoint.metrics.views || 0) - Number(previousPoint.metrics.views || 0) : null;
    const likeDelta = latestPoint && previousPoint && latestPoint.metrics.likes != null && previousPoint.metrics.likes != null ? Number(latestPoint.metrics.likes || 0) - Number(previousPoint.metrics.likes || 0) : null;
    const related = publicVideos.filter((v)=>{
      if (String(v.video_id) === String(latest.video_id)) return false;
      const p = parseDate(v.published_at);
      return p !== null && p < publishedMs && Date.now() - p <= 45 * 86400000;
    }).slice(0, 5).map((v)=>{
      const p = parseDate(v.published_at);
      const hours = Math.max(1, (Date.now() - p) / 3600000);
      const vViews = Math.max(0, Number(v.views) || 0);
      const vLikes = Math.max(0, Number(v.likes) || 0);
      return {
        video_id: clean(v.video_id, 40),
        title: clean(v.title, 180),
        published_at: v.published_at,
        age_hours: Math.round(hours * 10) / 10,
        views: vViews,
        likes: vLikes,
        views_per_hour_since_publication: Math.round(vViews / hours * 100) / 100,
        like_rate_percent: vViews > 0 ? Math.round(vLikes / vViews * 10000) / 100 : null
      };
    });
    const rates = related.map((v)=>Number(v.views_per_hour_since_publication)).filter((x)=>Number.isFinite(x));
    const averageRate = rates.length ? rates.reduce((a, b)=>a + b, 0) / rates.length : null;
    const currentRate = Math.round(views / ageHours * 100) / 100;
    const rateRatio = averageRate && averageRate > 0 ? currentRate / averageRate : null;
    const analyticsRows = await db("zoz_pro_youtube_video_analytics_snapshots?video_id=eq." + encodeURIComponent(String(latest.video_id)) + "&select=metrics,created_at&order=created_at.desc&limit=1").catch(()=>[]);
    const analyticMetrics = Array.isArray(analyticsRows) && analyticsRows[0]?.metrics && typeof analyticsRows[0].metrics === "object" ? analyticsRows[0].metrics : null;
    const retentionAvailable = Boolean(analyticMetrics && Object.keys(analyticMetrics).some((k)=>/averageViewDuration|averageViewPercentage|estimatedMinutesWatched|impressions|impressionsClickThroughRate|engagedViews|swipe/i.test(k)));
    const earlyPositive = ageHours <= 72 && views >= 500 && (rateRatio === null || rateRatio >= 1.5);
    const verdict = earlyPositive ? "إشارة أولية إيجابية؛ النجاح النهائي لم يُحسم بعد" : "بيانات أولية؛ يلزم انتظار نافذة قياس أطول";
    const nextActions = [
      "لا تغيّر العنوان أو الصورة المصغرة أو خصوصية الفيديو خلال نافذة الاختبار، إلا إذا ظهر خطأ واضح.",
      "أعد القياس عند 48 و72 ساعة ثم بعد 7 أيام، وقارن سرعة المشاهدات ومعدل الإعجاب مع فيديوهات منشورة في أعمار متقاربة.",
      "اختبر حلقة متابعة واحدة بأسلوب السؤال البصري عن الفن المصري القديم، بموضوع جديد غير مكرر في التقويم والمسودات.",
      retentionAvailable ? "أدرج متوسط مدة المشاهدة والاحتفاظ والإكمال في التقييم القادم." : "مقاييس الاحتفاظ والإكمال غير متاحة للفيديو في لقطة YouTube Analytics الحالية؛ لا تستنتج الاحتفاظ من عدد المشاهدات وحده."
    ];
    const ageRounded = Math.round(ageHours * 10) / 10;
    const evidence = {
      test_type: "early_video_performance",
      observed_at: observedAt,
      channel_id: channelId,
      live_sync_ok: liveSync.ok,
      live_sync_error: liveSync.ok ? null : liveSync.error,
      video_id: clean(latest.video_id, 40),
      title: clean(latest.title, 180),
      published_at: latest.published_at,
      age_hours: ageRounded,
      views,
      likes,
      comments,
      like_rate_percent: likeRate === null ? null : Math.round(likeRate * 100) / 100,
      views_per_hour_since_publication: currentRate,
      latest_snapshot: latestPoint ? {
        captured_at: latestPoint.created_at,
        views: Number(latestPoint.metrics.views || 0),
        likes: latestPoint.metrics.likes == null ? null : Number(latestPoint.metrics.likes || 0)
      } : null,
      previous_snapshot: previousPoint ? {
        captured_at: previousPoint.created_at,
        views: Number(previousPoint.metrics.views || 0),
        likes: previousPoint.metrics.likes == null ? null : Number(previousPoint.metrics.likes || 0)
      } : null,
      snapshot_interval_hours: intervalHours === null ? null : Math.round(intervalHours * 100) / 100,
      snapshot_view_delta: viewDelta,
      snapshot_like_delta: likeDelta,
      comparable_public_art_videos: related,
      comparable_average_views_per_hour: averageRate === null ? null : Math.round(averageRate * 100) / 100,
      views_per_hour_ratio_vs_comparables: rateRatio === null ? null : Math.round(rateRatio * 100) / 100,
      retention_metrics_available: retentionAvailable,
      retention_analytics_updated_at: Array.isArray(analyticsRows) && analyticsRows[0] ? analyticsRows[0].created_at : null,
      verdict,
      confidence: ageHours < 48 || !retentionAvailable ? "early_limited_data" : "provisional",
      next_actions: nextActions
    };
    const bodyText = [
      verdict + ".",
      "الفيديو: " + clean(latest.title, 180) + "؛ عمره عند القياس " + ageRounded + " ساعة.",
      "المشاهدات: " + views.toLocaleString("en-US") + "؛ الإعجابات: " + likes.toLocaleString("en-US") + "؛ معدل الإعجاب من المشاهدات: " + (likeRate === null ? "غير متاح" : Math.round(likeRate * 100) / 100 + "%") + ".",
      "سرعة المشاهدات الحسابية منذ النشر: " + currentRate + " مشاهدة/ساعة، وهي إشارة تقريبية وليست توقعًا.",
      viewDelta !== null ? "التغير بين آخر نقطتي رصد: " + viewDelta + " مشاهدة خلال " + Math.round((intervalHours || 0) * 100) / 100 + " ساعة." : "لا توجد نقطتا رصد كافيتان لحساب التغير بين لقطتين.",
      related.length ? "تتضمن الأدلة مقارنة سياقية بفيديوهات عامة سابقة عن الفن المصري؛ أعمار الفيديوهات مختلفة وليست تجربة مضبوطة." : "لا توجد مجموعة مقارنة كافية من الفيديوهات العامة الحديثة.",
      retentionAvailable ? "توجد مقاييس تحليل خاصة بالفيديو." : "مقاييس الاحتفاظ والإكمال غير متاحة في لقطة التحليلات الحالية.",
      "الخطوة التالية: " + nextActions.join(" ")
    ].join("\n");
    const key = "video_test_" + String(latest.video_id).replace(/[^A-Za-z0-9_-]/g, "") + "_" + observedAt.slice(0, 10);
    const payload = {
      owner_id: user.id,
      channel_id: channelId,
      recommendation_key: key,
      recommendation_type: "measurement",
      title: "اختبار أداء الفيديو: " + clean(latest.title, 150),
      body: bodyText,
      evidence,
      updated_at: observedAt
    };
    const old = await db("zoz_pro_managed_channel_recommendations?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&recommendation_key=eq." + encodeURIComponent(key) + "&select=id,status&limit=1");
    let saved = null;
    if (Array.isArray(old) && old[0]?.id) {
      const rows = await db("zoz_pro_managed_channel_recommendations?id=eq." + encodeURIComponent(old[0].id), {
        method: "PATCH",
        headers: {
          prefer: "return=representation"
        },
        body: JSON.stringify(payload)
      });
      saved = Array.isArray(rows) ? rows[0] : null;
    } else {
      const rows = await db("zoz_pro_managed_channel_recommendations", {
        method: "POST",
        headers: {
          prefer: "return=representation"
        },
        body: JSON.stringify({
          ...payload,
          status: "draft"
        })
      });
      saved = Array.isArray(rows) ? rows[0] : null;
    }
    if (!saved?.id) throw new Error("لم تؤكد قاعدة البيانات حفظ تقرير اختبار الفيديو.");
    await saveRun(user.id, channelId, "zoz_pro_agent_video_performance_test", startedAt, "succeeded", {
      summary: verdict,
      recommendation_id: saved.id,
      video_id: latest.video_id,
      views,
      likes,
      age_hours: ageRounded,
      like_rate_percent: evidence.like_rate_percent,
      snapshot_view_delta: viewDelta,
      retention_metrics_available: retentionAvailable
    });
    return json({
      ok: true,
      action: "evaluate_latest_video",
      channel_id: channelId,
      channel_name: clean(channel.display_name, 150),
      test: evidence,
      recommendation_id: saved.id,
      recommendation_status: saved.status || "draft",
      next_actions: nextActions,
      publication_enabled: false
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر اختبار أداء الفيديو.";
    await saveRun(user.id, channelId, "zoz_pro_agent_video_performance_test", startedAt, "failed", {
      error: clean(message, 350)
    });
    return fail(message, 502);
  }
}
async function analyze(req, user, body) {
  const channelId = safeUrlId(body?.channel_id || TARGET_CHANNEL_ID);
  if (!channelId) return fail("اختر قناة مسجلة في مركز الإنتاج.", 400);
  const channel = await getChannel(user.id, channelId);
  const startedAt = new Date().toISOString();
  try {
    // Always try a fresh read from YouTube before the analysis. A failed sync
    // is disclosed and the agent can still analyze the last saved snapshot.
    const liveSync = await syncChannelLive(req, user, channelId);
    const state = await inspectData(user.id, channel);
    const computed = await modelAnalysis(state);
    if (!liveSync.ok) {
      computed.analysis.risks = [
        ...Array.isArray(computed.analysis.risks) ? computed.analysis.risks : [],
        "تعذرت المزامنة المباشرة في هذه الجولة؛ اعتبر الأرقام المعروضة آخر بيانات محفوظة وليست تأكيدًا للحالة اللحظية."
      ].slice(0, 6);
      computed.analysis.next_actions = [
        "تحقق من تفويض YouTube لهذه القناة ورسالة المزامنة، ثم أعد التحليل بعد نجاح الاتصال.",
        ...Array.isArray(computed.analysis.next_actions) ? computed.analysis.next_actions : []
      ].slice(0, 6);
    }
    const result = {
      ok: true,
      action: "analyze",
      channel_id: channelId,
      channel_name: state.channel.display_name,
      run_at: new Date().toISOString(),
      live_sync: liveSync,
      analysis: computed.analysis,
      model: computed.model,
      data: state,
      integrations: {
        production_database: true,
        youtube_live_sync: Boolean(liveSync.ok),
        content_calendar_read: true,
        saved_drafts_read: true,
        video_intake_queue_read: true,
        automation_history_read: true,
        youtube_write_actions_performed: false,
        automatic_publication: false
      },
      publishing_enabled: false,
      video_generation_enabled: false
    };
    await saveRun(user.id, channelId, "zoz_pro_agent_analysis", startedAt, "succeeded", {
      model: computed.model,
      summary: clean(computed.analysis.diagnosis, 500),
      next_actions: computed.analysis.next_actions,
      asset_review_count: state.video_intake.needs_owner_review,
      active_asset_count: state.video_intake.active_count,
      pending_recommendations: state.content.pending_recommendations,
      live_captured_at: state.live_status?.captured_at || null,
      live_sync_ok: liveSync.ok,
      live_sync_error: liveSync.ok ? null : liveSync.error,
      snapshot_id: liveSync.snapshot_id || null
    });
    return json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر تحليل القناة.";
    await saveRun(user.id, channelId, "zoz_pro_agent_analysis", startedAt, "failed", {
      error: clean(message, 350)
    });
    return fail(message, 502);
  }
}
/**
 * One-click, owner-authenticated management cycle for the current channel.
 * Reads live YouTube metrics, checks existing processing uploads, analyzes
 * current production data, and writes a durable owner-review work item.
 * It never publishes, edits privacy/metadata, or uploads a new video.
 */ async function runManagementCycle(req, user, body) {
  const channelId = safeUrlId(body?.channel_id || TARGET_CHANNEL_ID);
  if (!channelId) return fail("اختر قناة مسجلة في مركز الإنتاج.", 400);
  const channel = await getChannel(user.id, channelId);
  if (String(channel.niche || "").includes("وجهة القناة قيد التحقق")) return fail("القناة معلقة حتى تأكيد وجهتها من المالك.", 403);
  const startedAt = new Date().toISOString();
  try {
    const liveSync = await syncChannelLive(req, user, channelId);
    const beforeChecks = await inspectData(user.id, channel);
    const candidates = (Array.isArray(beforeChecks.video_intake?.items) ? beforeChecks.video_intake.items : []).filter((item)=>String(item.status || "").toLowerCase() === "processing" && /^[0-9a-f-]{36}$/i.test(String(item.id || ""))).slice(0, 4);
    const processingChecks = [];
    const authorization = req.headers.get("authorization") || "";
    for (const item of candidates){
      try {
        const response = await fetch(SELF + "?action=intake_check_processing", {
          method: "POST",
          headers: {
            apikey: PUBLISHABLE_KEY,
            authorization,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            asset_id: item.id
          }),
          signal: AbortSignal.timeout(25000)
        });
        const data = await response.json().catch(()=>({}));
        processingChecks.push({
          asset_id: item.id,
          title: clean(item.title, 180),
          ok: response.ok && data?.ok !== false,
          status: clean(data?.status || item.status, 40),
          processing_status: clean(data?.processing_status || item.youtube_processing_status, 60),
          youtube_video_id: clean(data?.youtube_video_id || item.youtube_video_id, 30) || null,
          error: response.ok && data?.ok !== false ? null : clean(data?.error || "HTTP " + response.status, 300)
        });
      } catch (error) {
        processingChecks.push({
          asset_id: item.id,
          title: clean(item.title, 180),
          ok: false,
          status: clean(item.status, 40),
          processing_status: clean(item.youtube_processing_status, 60),
          youtube_video_id: clean(item.youtube_video_id, 30) || null,
          error: clean(error instanceof Error ? error.message : "تعذر فحص معالجة الفيديو.", 300)
        });
      }
    }
    const state = await inspectData(user.id, channel);
    const computed = await modelAnalysis(state);
    const nextActions = [];
    if (!liveSync.ok) {
      nextActions.push("إصلاح أو مراجعة مزامنة YouTube المباشرة: " + clean(liveSync.error, 220) + "؛ لا تعتمد على الأرقام القديمة باعتبارها لحظية.");
    }
    for (const check of processingChecks){
      if (!check.ok) {
        nextActions.push("تعذر تحديث معالجة الفيديو «" + check.title + "»: " + clean(check.error, 180) + "؛ أعد الفحص من بطاقة الفيديو.");
      } else if (check.status === "ready_to_publish") {
        nextActions.push("الفيديو «" + check.title + "» أصبح جاهزًا للمراجعة النهائية؛ راجع المشاهدة والبيانات ثم أكد النشر بنفسك من مركز الرفع.");
      } else if (check.status === "failed") {
        nextActions.push("الفيديو «" + check.title + "» فشل أثناء المعالجة؛ راجع سبب الفشل قبل إعادة رفعه.");
      } else {
        nextActions.push("الفيديو «" + check.title + "» ما زال قيد معالجة YouTube؛ لا تعِد رفعه الآن.");
      }
    }
    for (const action of Array.isArray(computed.analysis?.next_actions) ? computed.analysis.next_actions : []){
      const cleaned = clean(action, 350);
      if (cleaned && !nextActions.includes(cleaned)) nextActions.push(cleaned);
    }
    if (!nextActions.length) nextActions.push("تم تحديث البيانات ومراجعة طابور الفيديوهات؛ تابع الأداء عند توفر نافذة قياس كافية.");
    const limitedActions = nextActions.slice(0, 8);
    const today = new Date().toISOString().slice(0, 10);
    const objective = [
      "دورة إدارة لقناة " + clean(channel.display_name || channel.channel_title, 140) + " بتاريخ " + today + ".",
      "تمت محاولة مزامنة YouTube المباشرة، وفُحصت حالات معالجة الفيديوهات الجارية المتاحة، ثم قرأ الوكيل التقويم والمسودات والتوصيات وطابور استقبال الفيديوهات.",
      "هذا عنصر متابعة تشغيلي؛ لا يتضمن نشرًا عامًا أو تغييرًا لخصوصية أي فيديو."
    ].join(" ");
    const spec = {
      run_at: new Date().toISOString(),
      channel_id: channelId,
      live_sync: {
        ok: liveSync.ok,
        synced_at: liveSync.synced_at || null,
        period: liveSync.period || null,
        metrics: liveSync.metrics || null,
        snapshot_id: liveSync.snapshot_id || null,
        error: liveSync.ok ? null : clean(liveSync.error, 350)
      },
      channel_live_state: state.live_status?.channel_statistics || {},
      analytics: state.analytics ? {
        period: state.analytics.period,
        captured_at: state.analytics.captured_at,
        metrics: state.analytics.metrics
      } : null,
      video_intake: state.video_intake,
      processing_checks: processingChecks,
      analysis_model: computed.model,
      diagnosis: clean(computed.analysis?.diagnosis, 900),
      strengths: Array.isArray(computed.analysis?.strengths) ? computed.analysis.strengths.slice(0, 6) : [],
      risks: Array.isArray(computed.analysis?.risks) ? computed.analysis.risks.slice(0, 6) : []
    };
    const openItems = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(user.id) + "&source_channel_id=eq." + encodeURIComponent(channelId) + "&kind=eq.automation&status=in.(awaiting_owner_approval,approved,in_progress,blocked)" + "&select=id,title,status,created_at&order=created_at.desc&limit=1");
    const existing = Array.isArray(openItems) ? openItems[0] : null;
    const workPayload = {
      owner_id: user.id,
      kind: "automation",
      title: "متابعة إدارة القناة — " + clean(channel.display_name || channel.channel_title, 120) + " — " + today,
      objective: objective.slice(0, 3900),
      priority: liveSync.ok ? 2 : 1,
      agent_decision: liveSync.ok ? "حدّث الوكيل بيانات القناة، وفحص حالات المعالجة الجارية، وحفظ خطة متابعة للمراجعة. لا يوجد نشر أو تعديل عام تلقائي." : "تعذرت المزامنة المباشرة في هذه الجولة؛ سجل الوكيل هذا القيد وأبقى بيانات YouTube دون أي تغيير.",
      expected_outcome: "خطة متابعة قابلة للتنفيذ مع أدلة حديثة، مع بقاء النشر والتغييرات المؤثرة تحت موافقة المالك.",
      spec,
      next_actions: limitedActions,
      approval_required: true,
      source_channel_id: channelId,
      created_by: "zoz-pro-agent",
      updated_at: new Date().toISOString()
    };
    let workItem = null;
    let workItemCreated = false;
    if (existing?.id) {
      const rows = await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(existing.id), {
        method: "PATCH",
        headers: {
          prefer: "return=representation"
        },
        body: JSON.stringify({
          ...workPayload,
          title: existing.title || workPayload.title
        })
      });
      workItem = Array.isArray(rows) ? rows[0] : null;
    } else {
      const rows = await db("zoz_pro_agent_work_items", {
        method: "POST",
        headers: {
          prefer: "return=representation"
        },
        body: JSON.stringify({
          ...workPayload,
          status: "awaiting_owner_approval"
        })
      });
      workItem = Array.isArray(rows) ? rows[0] : null;
      workItemCreated = Boolean(workItem?.id);
    }
    if (!workItem?.id) throw new Error("اكتملت خطوات القراءة، لكن تعذر حفظ مهمة المتابعة في طابور الوكيل.");
    const status = liveSync.ok && processingChecks.every((x)=>x.ok) ? "succeeded" : "partial";
    await saveRun(user.id, channelId, "zoz_pro_agent_management_cycle", startedAt, status, {
      work_item_id: workItem.id,
      work_item_created: workItemCreated,
      live_sync_ok: liveSync.ok,
      live_sync_error: liveSync.ok ? null : clean(liveSync.error, 350),
      processing_checks: processingChecks,
      analysis_model: computed.model,
      next_action_count: limitedActions.length,
      automatic_publication: false
    });
    return json({
      ok: true,
      action: "run_management_cycle",
      channel_id: channelId,
      channel_name: clean(channel.display_name || channel.channel_title, 140),
      completed_at: new Date().toISOString(),
      live_sync: liveSync,
      analysis: computed.analysis,
      analysis_model: computed.model,
      processing_checks: processingChecks,
      system_state: {
        active_video_intake: state.video_intake.active_count,
        items_needing_owner_review: state.video_intake.needs_owner_review,
        failed_video_items: state.video_intake.failed_count,
        pending_content_recommendations: state.content.pending_recommendations,
        upcoming_calendar_items: state.content.upcoming_calendar_count,
        saved_scripts: state.content.recent_script_count
      },
      work_item: {
        id: workItem.id,
        title: workItem.title,
        status: workItem.status,
        created: workItemCreated,
        approval_required: workItem.approval_required,
        next_actions: limitedActions
      },
      controls: {
        publication_performed: false,
        video_metadata_changed: false,
        privacy_changed: false,
        video_upload_performed: false,
        owner_approval_required_for_consequential_actions: true
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر إكمال دورة الإدارة.";
    await saveRun(user.id, channelId, "zoz_pro_agent_management_cycle", startedAt, "failed", {
      error: clean(message, 400)
    });
    return fail(message, 502);
  }
}
async function createDraft(req, user, body) {
  const channelId = safeUrlId(body?.channel_id);
  if (!channelId) return fail("اختر قناة مسجلة في مركز الإنتاج.", 400);
  const channel = await getChannel(user.id, channelId);
  const topic = clean(body?.topic, 240);
  if (topic.length < 8) return fail("اكتب موضوعًا محددًا لا يقل عن 8 أحرف.", 400);
  if (String(channel.niche || "").includes("وجهة القناة قيد التحقق")) {
    return fail("وجهة القناة ما زالت قيد التحقق؛ لم يتم إنشاء محتوى حتى يؤكد المالك تصنيفها.", 409);
  }
  const authorization = req.headers.get("authorization") || "";
  const startedAt = new Date().toISOString();
  try {
    const response = await fetch(SELF + "?action=studio_generate", {
      method: "POST",
      headers: {
        apikey: PUBLISHABLE_KEY,
        authorization,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        channel_id: channelId,
        topic,
        mode: String(body?.mode || "short") === "long" ? "long" : "short",
        duration_seconds: Math.max(20, Math.min(180, Number(body?.duration_seconds) || 45))
      }),
      signal: AbortSignal.timeout(40000)
    });
    const data = await response.json().catch(()=>({}));
    if (!response.ok || data?.ok === false || !data?.script) {
      const message = clean(data?.error || "تعذر حفظ مسودة المحتوى في مركز الإنتاج.", 500);
      await saveRun(user.id, channelId, "zoz_pro_agent_create_draft", startedAt, "failed", {
        topic,
        error: message
      });
      return fail(message, response.status >= 400 && response.status < 600 ? response.status : 502);
    }
    await saveRun(user.id, channelId, "zoz_pro_agent_create_draft", startedAt, "succeeded", {
      topic,
      script_id: data.script.id || null,
      script_title: clean(data.script.title || topic, 180),
      generation_method: clean(data.script.generation_method || data.method || data.script_engine || "unknown", 80),
      note: "Saved as a draft for owner review; no upload or publication."
    });
    return json({
      ok: true,
      action: "create_draft",
      channel_id: channelId,
      channel_name: channel.display_name,
      topic,
      script: data.script,
      method: data.method || data.script_engine || data.script.generation_method || "unknown",
      note: "تم حفظ المسودة في قاعدة الإنتاج للمراجعة. لم يتم إنشاء فيديو أو رفعه أو نشره."
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر إنشاء مسودة المحتوى.";
    await saveRun(user.id, channelId, "zoz_pro_agent_create_draft", startedAt, "failed", {
      topic,
      error: clean(message, 400)
    });
    return fail(message, 502);
  }
}
async function chooseProductionChannel(userId, requestedId, topic) {
  const rows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(userId) + "&is_active=eq.true&select=channel_id,display_name,channel_title,niche,connection_status,last_synced_at&order=last_synced_at.desc.nullslast");
  const channels = (Array.isArray(rows) ? rows : []).filter((x)=>safeUrlId(x.channel_id) && !String(x.niche || "").includes("وجهة القناة قيد التحقق"));
  if (requestedId) {
    const exact = channels.find((x)=>x.channel_id === requestedId);
    if (!exact) throw new Error("القناة المطلوبة غير مسجلة أو قيد التحقق؛ لم يتم تحويل المحتوى إلى قناة أخرى.");
    return exact;
  }
  if (!channels.length) throw new Error("لا توجد قناة موثقة صالحة للإنتاج.");
  const t = topic.toLowerCase();
  if (/مصر القديمة|الفراعنة|الآثار|دير المدينة/.test(t)) {
    const x = channels.find((c)=>/مصر القديمة|آثار/.test(String(c.niche || "") + " " + String(c.display_name || "")));
    if (x) return x;
  }
  const fekra = channels.find((c)=>/فِ?كره|فكره|ذكاء اصطناعي|أفكار/.test(String(c.display_name || "") + " " + String(c.channel_title || "") + " " + String(c.niche || "")));
  return fekra || channels[0];
}
function buildFlowScenes(script, styleInput) {
  const pkg = script?.production_package && typeof script.production_package === "object" ? script.production_package : {};
  const shots = Array.isArray(pkg.shot_plan) ? pkg.shot_plan : Array.isArray(script?.shot_plan) ? script.shot_plan : Array.isArray(script?.scenes) ? script.scenes : [];
  const narr = Array.isArray(pkg.narration) ? pkg.narration : Array.isArray(script?.narration) ? script.narration : [];
  const title = clean(script?.title || pkg.title || script?.topic || "حلقة جديدة", 180);
  const style = clean(styleInput || pkg.visual_style || pkg.visual_identity || script?.visual_style || "هوية بصرية موحدة، إضاءة احترافية، ألوان وتكوين متناسقان بين جميع المقاطع.", 700);
  const count = Math.min(24, Math.max(1, shots.length || narr.length || 6));
  const scenes = [];
  for(let i = 0; i < count; i++){
    const raw = shots[i] ?? "";
    const visual = typeof raw === "string" ? clean(raw, 1200) : clean(raw?.visual || raw?.description || raw?.scene || raw?.action || JSON.stringify(raw), 1200);
    const nr = narr[i] ?? raw?.narration ?? raw?.voiceover ?? "";
    const voice = typeof nr === "string" ? clean(nr, 240) : clean(nr?.text || nr?.narration || "", 240);
    const prompt = [
      "GOOGLE FLOW: Generate exactly ONE separate clip, maximum duration 8 seconds, target 8 seconds. Portrait 9:16. Never generate a longer video or multiple scenes in one clip.",
      "Episode: " + title + ". Scene " + (i + 1) + " of " + count + ".",
      "Consistent visual identity: " + style,
      "Visual action: " + (visual || "Create a clear visual beat supporting the episode topic."),
      voice ? "Exact Egyptian Arabic voiceover for this clip: " + voice : "",
      "Keep the same characters, narrator, palette, lighting and visual continuity across all clips. One continuous shot, professional composition and clean audio.",
      "No unrelated scenes, captions, random text, logos, watermarks or background music. Export this scene as its own clip."
    ].filter(Boolean).join("\n\n");
    scenes.push({
      scene_index: i + 1,
      duration_seconds: 8,
      prompt,
      narration: voice,
      visual
    });
  }
  return {
    title,
    style,
    scenes
  };
}
async function proposeProduction(req, user, body) {
  const topic = clean(body?.topic, 240);
  const channel = await chooseProductionChannel(user.id, clean(body?.channel_id, 80), topic);
  let chosenTopic = topic;
  if (!chosenTopic) {
    const rows = await db("zoz_pro_managed_channel_content_calendar?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channel.channel_id) + "&status=eq.draft&planned_date=gte." + encodeURIComponent(new Date().toISOString().slice(0, 10)) + "&select=working_title&order=planned_date.asc,sequence_no.asc&limit=1");
    chosenTopic = clean(rows?.[0]?.working_title, 240);
  }
  if (!chosenTopic) chosenTopic = /فِ?كره|فكره|ذكاء اصطناعي|أفكار/.test(String(channel.display_name || "") + " " + String(channel.niche || "")) ? "كيف تكتب مطالبة دقيقة للذكاء الاصطناعي لتحصل على فيديو أفضل؟" : "كيف كانت الحياة اليومية للناس العاديين في مصر القديمة؟";
  const auth = req.headers.get("authorization") || "";
  const response = await fetch(SELF + "?action=studio_generate", {
    method: "POST",
    headers: {
      apikey: PUBLISHABLE_KEY,
      authorization: auth,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      channel_id: channel.channel_id,
      topic: chosenTopic,
      mode: "short",
      duration_seconds: 48
    }),
    signal: AbortSignal.timeout(60000)
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok || data?.ok === false || !data?.script) throw new Error(clean(data?.error || "تعذر إعداد السيناريو من مركز الإنتاج.", 500));
  const built = buildFlowScenes(data.script, clean(body?.visual_style, 700));
  const rows = await db("zoz_pro_agent_work_items", {
    method: "POST",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      owner_id: user.id,
      kind: "flow_production_proposal",
      title: "مقترح إنتاج فيديو — " + built.title,
      objective: "مراجعة القناة والسيناريو والهوية البصرية ومطالبات المشاهد. كل مقطع مستقل لا يتجاوز 8 ثوانٍ. لا يبدأ التوليد قبل موافقة المالك.",
      status: "awaiting_owner_approval",
      priority: 1,
      agent_decision: "propose_then_wait_for_owner",
      expected_outcome: "مقاطع منفصلة ثم تجميعها واستقبال MP4 للمراجعة دون نشر تلقائي.",
      spec: {
        operation: "generate_flow_production",
        channel_id: channel.channel_id,
        channel_name: clean(channel.display_name || channel.channel_title, 140),
        script_id: clean(data.script.id, 80),
        topic: chosenTopic,
        title: built.title,
        visual_style: built.style,
        aspect_ratio: "9:16",
        scene_seconds: 8,
        scene_count: built.scenes.length,
        total_duration_seconds: built.scenes.length * 8,
        scenes: built.scenes,
        production_status: "awaiting_owner_approval",
        generation_provider: "Google Flow",
        automatic_publication: false
      },
      next_actions: [
        "راجع السيناريو والهوية البصرية ومطالبات المشاهد.",
        "بعد الموافقة، أرسل المشاهد بالتتابع إلى الهاتف التنفيذي.",
        "استقبل المقاطع واجمعها ثم ارفع الملف إلى استقبال الفيديو للمراجعة."
      ],
      approval_required: true,
      source_channel_id: channel.channel_id,
      created_by: "zoz-pro-agent"
    })
  });
  const proposal = rows?.[0];
  if (!proposal?.id) throw new Error("تعذر حفظ مقترح الإنتاج للموافقة.");
  return json({
    ok: true,
    action: "propose_production",
    proposal: {
      id: proposal.id,
      title: built.title,
      topic: chosenTopic,
      channel_id: channel.channel_id,
      channel_name: clean(channel.display_name || channel.channel_title, 140),
      visual_style: built.style,
      aspect_ratio: "9:16",
      scene_seconds: 8,
      scene_count: built.scenes.length,
      total_duration_seconds: built.scenes.length * 8,
      scenes: built.scenes,
      script: data.script,
      method: data.method || data.script_engine || "unknown"
    },
    requires_owner_approval: true,
    production_started: false,
    publication_performed: false
  });
}
async function approveProductionProposal(user, body) {
  const id = clean(body?.proposal_id, 40);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("معرّف المقترح غير صالح.", 400);
  const rows = await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(id) + "&owner_id=eq." + encodeURIComponent(user.id) + "&kind=eq.flow_production_proposal&status=eq.awaiting_owner_approval&select=id,spec&limit=1");
  const proposal = rows?.[0];
  if (!proposal) return fail("المقترح غير موجود أو تمت معالجته بالفعل.", 409);
  const spec = proposal.spec && typeof proposal.spec === "object" ? proposal.spec : {};
  const scenes = Array.isArray(spec.scenes) ? spec.scenes : [];
  if (!scenes.length || scenes.length > 24 || scenes.some((x)=>Number(x.duration_seconds) !== 8 || clean(x.prompt, 12000).length < 80)) return fail("مخطط المشاهد لا يطابق شرط مقطع مستقل مدته 8 ثوانٍ.", 422);
  const devices = await db("zoz_pro_device_registry?owner_id=eq." + encodeURIComponent(user.id) + "&device_status=eq.active&select=id,device_name,capabilities,last_heartbeat_at&order=last_heartbeat_at.desc.nullslast&limit=10");
  const device = (Array.isArray(devices) ? devices : []).find((x)=>Array.isArray(x.capabilities) && x.capabilities.includes("flow.generate_scene"));
  if (!device) return json({
    ok: false,
    error: "نسخة الهاتف الحالية لا تدعم بعد توليد مشهد Flow تلقائيًا. يلزم تحديث التطبيق وإثبات القدرة قبل بدء التوليد.",
    device_update_required: true,
    proposal_id: id
  }, 409);
  const claimed = await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(id) + "&owner_id=eq." + encodeURIComponent(user.id) + "&status=eq.awaiting_owner_approval", {
    method: "PATCH",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      status: "in_progress",
      updated_at: new Date().toISOString(),
      owner_note: "وافق المالك على هذا المقترح المحدد."
    })
  });
  if (!claimed?.[0]) return fail("المقترح قيد المعالجة؛ لم يتم إنشاء مهام مكررة.", 409);
  const jobs = [];
  for (const scene of scenes){
    const index = Number(scene.scene_index);
    const payload = {
      proposal_id: id,
      campaign_id: id,
      total_scenes: scenes.length,
      script_id: spec.script_id || null,
      channel_id: spec.channel_id,
      title: spec.title,
      scene_index: index,
      scene_count: scenes.length,
      duration_seconds: 8,
      aspect_ratio: "9:16",
      prompt: clean(scene.prompt, 12000),
      narration: clean(scene.narration, 240)
    };
    const created = await db("zoz_pro_device_jobs", {
      method: "POST",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        owner_id: user.id,
        device_id: device.id,
        capability_id: "flow.generate_scene",
        payload,
        status: "queued",
        approval_required: false,
        approval_status: "not_required",
        idempotency_key: "flow-proposal-" + id + "-scene-" + index,
        priority: 2
      })
    });
    const job = created?.[0];
    if (!job) throw new Error("تعذر إنشاء مهمة المشهد " + index + ". راجع الطابور قبل إعادة المحاولة.");
    jobs.push({
      job_id: job.id,
      scene_index: index,
      status: job.status
    });
  }
  await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(id) + "&owner_id=eq." + encodeURIComponent(user.id), {
    method: "PATCH",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      spec: {
        ...spec,
        production_status: "queued",
        approved_at: new Date().toISOString(),
        device_id: device.id,
        device_jobs: jobs
      },
      updated_at: new Date().toISOString()
    })
  });
  return json({
    ok: true,
    proposal_id: id,
    scene_count: jobs.length,
    jobs,
    production_status: "queued",
    owner_approval_recorded: true
  });
}
async function dispatchFlowPrompt(user, body) {
  const deviceId = clean(body?.device_id, 40);
  const prompt = clean(body?.prompt, 12000);
  const channelId = safeUrlId(body?.channel_id || TARGET_CHANNEL_ID);
  if (!channelId) return fail("اختر قناة مسجلة في مركز الإنتاج.", 400);
  let channel;
  try {
    channel = await getChannel(user.id, channelId);
  } catch (e) {
    return fail(clean(e instanceof Error ? e.message : "القناة غير متاحة.", 240), 403);
  }
  if (String(channel.niche || "").includes("وجهة القناة قيد التحقق")) return fail("تم تعليق إرسال مشاهد Flow لهذه القناة حتى يؤكد المالك وجهتها ومحتواها.", 403);
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return fail("اختر هاتفًا مقرونًا صالحًا.", 400);
  if (prompt.length < 8) return fail("مطالبة المشهد قصيرة أو فارغة.", 400);
  const devices = await db("zoz_pro_device_registry?id=eq." + encodeURIComponent(deviceId) + "&owner_id=eq." + encodeURIComponent(user.id) + "&device_status=eq.active&select=id,device_name,capabilities&limit=1");
  const device = devices?.[0];
  if (!device || !(Array.isArray(device.capabilities) && device.capabilities.includes("flow.copy_prompt"))) return fail("الهاتف غير نشط أو لا يملك قدرة تمرير مطالبات Flow.", 403);
  const idempotencyKey = clean(body?.idempotency_key || "agent-flow-" + crypto.randomUUID(), 100);
  const rows = await db("zoz_pro_device_jobs", {
    method: "POST",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      owner_id: user.id,
      device_id: deviceId,
      capability_id: "flow.copy_prompt",
      payload: {
        prompt,
        source: "zoz-pro-agent",
        channel_id: channelId
      },
      status: "queued",
      approval_required: false,
      approval_status: "not_required",
      idempotency_key: idempotencyKey,
      priority: 2
    })
  });
  const job = rows?.[0];
  if (!job) throw new Error("تعذر إنشاء مهمة الهاتف.");
  await db("zoz_pro_device_job_events", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: user.id,
      device_id: deviceId,
      job_id: job.id,
      event_type: "agent_dispatched_flow_prompt",
      details: {
        source: "zoz-pro-agent",
        channel_id: channelId,
        prompt_length: prompt.length
      }
    })
  });
  return json({
    ok: true,
    action: "dispatch_flow_prompt",
    job_id: job.id,
    device_id: deviceId,
    device_name: device.device_name,
    channel_id: channelId,
    channel_name: clean(channel.display_name, 140),
    status: "queued",
    note: "أُرسلت المطالبة إلى طابور الهاتف. ينسخها التطبيق إلى الحافظة ويطلب فتح Flow بلمسة ظاهرة؛ لا يبدأ التوليد تلقائيًا."
  });
}
async function dispatchLatestDraftPrompt(userId, channelId) {
  // Only explicitly unverified channels are held from unattended draft dispatch.
  const verifiedRows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(channelId) + "&select=niche&limit=1");
  const verifiedChannel = Array.isArray(verifiedRows) ? verifiedRows[0] : null;
  if (!verifiedChannel || String(verifiedChannel.niche || "").includes("وجهة القناة قيد التحقق")) return {
    status: "skipped_channel_unverified"
  };
  const recentSince = new Date(Date.now() - 14 * 24 * 3600000).toISOString();
  const scripts = await db("zoz_pro_content_scripts?owner_id=eq." + encodeURIComponent(userId) + "&channel_id=eq." + encodeURIComponent(channelId) + "&created_at=gte." + encodeURIComponent(recentSince) + "&select=id,title,production_package,shot_plan,narration,created_at&order=created_at.desc&limit=1");
  const script = scripts?.[0];
  if (!script) return {
    status: "skipped_no_recent_script"
  };
  const devices = await db("zoz_pro_device_registry?owner_id=eq." + encodeURIComponent(userId) + "&device_status=eq.active&select=id,device_name,app_version,capabilities,last_heartbeat_at&order=last_heartbeat_at.desc.nullslast&limit=10");
  const device = (Array.isArray(devices) ? devices : []).find((x)=>x.app_version === "0.4.3" && Date.parse(String(x.last_heartbeat_at || "")) > Date.now() - 45 * 60 * 1000 && Array.isArray(x.capabilities) && x.capabilities.includes("flow.generate_scene"));
  if (!device) return {
    status: "waiting_for_current_paired_android_device"
  };
  const pkg = script.production_package && typeof script.production_package === "object" ? script.production_package : {};
  const shots = Array.isArray(pkg.shot_plan) ? pkg.shot_plan : Array.isArray(script.shot_plan) ? script.shot_plan : [];
  const narration = Array.isArray(pkg.narration) ? pkg.narration : Array.isArray(script.narration) ? script.narration : [];
  const sceneCount = Math.max(1, Math.min(6, shots.length || narration.length || 1));
  const title = clean(script.title || pkg.title || "موضوع الحلقة", 180);
  const campaignId = "zoz-auto-" + String(script.id);
  const existing = await db("zoz_pro_device_jobs?owner_id=eq." + encodeURIComponent(userId) + "&device_id=eq." + encodeURIComponent(device.id) + "&payload->>script_id=eq." + encodeURIComponent(String(script.id)) + "&select=id,status,payload,result&order=created_at.asc&limit=30");
  const prior = Array.isArray(existing) ? existing : [];
  if (prior.some((x)=>[
      "queued",
      "running"
    ].includes(String(x.status)))) return {
    status: "waiting_for_current_scene",
    script_id: script.id,
    device_id: device.id,
    existing_jobs: prior.filter((x)=>[
        "queued",
        "running"
      ].includes(String(x.status))).map((x)=>({
        id: x.id,
        status: x.status
      }))
  };
  const completed = new Set();
  for (const x of prior){
    const index = Number(x?.payload?.scene_index || 0);
    const result = x?.result && typeof x.result === "object" ? x.result : {};
    const downloaded = result.downloaded === true || Number(result.size_bytes || 0) > 0 || Boolean(result.file_uri || result.download_uri);
    if (x.status === "succeeded" && index > 0 && downloaded) completed.add(index);
    if (x.status === "failed" || x.status === "cancelled") return {
      status: "paused_after_scene_failure",
      script_id: script.id,
      scene_index: index,
      job_id: x.id,
      error: clean(x.error_message || x.error_code || "scene_failed", 180)
    };
  }
  let nextIndex = 1;
  while(completed.has(nextIndex))nextIndex++;
  if (nextIndex > sceneCount) return {
    status: "all_scenes_downloaded",
    script_id: script.id,
    scene_count: sceneCount,
    completed_scenes: [
      ...completed
    ]
  };
  const shotRaw = shots[nextIndex - 1] ?? "المشهد " + nextIndex + " المرتبط بموضوع الحلقة";
  const shot = typeof shotRaw === "string" ? clean(shotRaw, 700) : clean(shotRaw?.visual || shotRaw?.description || shotRaw?.scene || shotRaw?.action || JSON.stringify(shotRaw), 700);
  const narrationRaw = narration[nextIndex - 1];
  const narrationText = typeof narrationRaw === "string" ? clean(narrationRaw, 700) : clean(narrationRaw?.text || narrationRaw?.narration || "", 700);
  const isFekra = channelId === "UC9fr5B0SZZkmVAApfCqEO3w";
  const style = isFekra ? "أسلوب سبورة بيضاء كرتوني ثنائي الأبعاد، مقدم مصري ودود بشعر داكن قصير وقميص تركوازي، يد ترسم بقلم أسود، خلفية بيضاء، ألوان محدودة تركوازية وأزرق فاتح وأصفر ومرجاني وأخضر فاتح، حركة رسم تدريجية متصلة، ثبات تصميم الشخصية." : "إعادة بناء وثائقية سينمائية واقعية ومنضبطة تاريخيًا، ملابس وعمارة وأدوات وبيئة مصرية قديمة موثقة، إضاءة طبيعية وتفاصيل دقيقة، دون عناصر حديثة أو تخمينات أثرية.";
  const prompt = [
    "أنشئ مقطع فيديو واحدًا مستقلًا مدته 8 ثوانٍ بالضبط، عمودي 9:16، لقطة متصلة بلا انتقالات.",
    "عنوان الحلقة: " + title + ". المشهد " + nextIndex + " من " + sceneCount + ".",
    "التوجيه البصري: " + shot + ".",
    "الهوية البصرية الثابتة: " + style,
    narrationText ? "التعليق الصوتي العربي المصري لهذا المشهد، انطقه كما هو دون إضافة: «" + narrationText + "»" : "",
    "حافظ على وضوح الحركة وتناسق الشخصية والمشهد. لا نصوص أو ترجمة أو حروف أو شعارات أو علامات مائية أو موسيقى خلفية. لا تضف معلومات أو تفاصيل غير موجودة في التوجيه."
  ].filter(Boolean).join("\n\n");
  const idem = campaignId + "-" + String(device.id) + "-scene-" + nextIndex;
  const rows = await db("zoz_pro_device_jobs", {
    method: "POST",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      owner_id: userId,
      device_id: device.id,
      capability_id: "flow.generate_scene",
      payload: {
        prompt,
        source: "zoz-pro-agent-autonomous-worker",
        script_id: script.id,
        script_title: title,
        campaign_id: campaignId,
        total_scenes: sceneCount,
        scene_index: nextIndex,
        scene_count: sceneCount,
        duration_seconds: 8,
        aspect_ratio: "9:16",
        language: "ar-EG",
        channel_id: channelId,
        narration: narrationText
      },
      status: "queued",
      approval_required: false,
      approval_status: "not_required",
      idempotency_key: idem,
      priority: 1
    })
  });
  const job = rows?.[0];
  if (!job) {
    const found = await db("zoz_pro_device_jobs?owner_id=eq." + encodeURIComponent(userId) + "&idempotency_key=eq." + encodeURIComponent(idem) + "&select=id,status&limit=1");
    if (found?.[0]) return {
      status: "already_dispatched",
      job_id: found[0].id,
      job_status: found[0].status,
      scene_index: nextIndex
    };
    throw new Error("تعذر إنشاء مهمة توليد المشهد في طابور الهاتف.");
  }
  await db("zoz_pro_device_job_events", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: userId,
      device_id: device.id,
      job_id: job.id,
      event_type: "autonomous_flow_scene_dispatched",
      details: {
        script_id: script.id,
        campaign_id: campaignId,
        channel_id: channelId,
        scene_index: nextIndex,
        scene_count: sceneCount,
        capability_id: "flow.generate_scene"
      }
    })
  });
  return {
    status: "queued_for_real_flow_generation",
    job_id: job.id,
    device_id: device.id,
    device_name: device.device_name,
    app_version: device.app_version,
    script_id: script.id,
    campaign_id: campaignId,
    channel_id: channelId,
    scene_index: nextIndex,
    scene_count: sceneCount,
    capability_id: "flow.generate_scene"
  };
}
async function queuePublicPublishApprovals(userId) {
  const assets = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(userId) + "&status=eq.ready_to_publish&select=id,channel_id,title,target_privacy_status,youtube_video_id&order=updated_at.asc&limit=20");
  const results = [];
  for (const asset of Array.isArray(assets) ? assets : []){
    const existing = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(userId) + "&spec->>asset_id=eq." + encodeURIComponent(String(asset.id)) + "&spec->>operation=eq.publish_public_video&select=id,status&limit=1");
    if (Array.isArray(existing) && existing[0]) {
      results.push({
        asset_id: asset.id,
        status: "approval_task_exists",
        work_item_id: existing[0].id
      });
      continue;
    }
    const rows = await db("zoz_pro_agent_work_items", {
      method: "POST",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        owner_id: userId,
        kind: "youtube_public_publish_approval",
        title: "موافقة المالك على نشر الفيديو — " + clean(asset.title, 140),
        objective: "الفيديو اكتمل رفعه الخاص ومعالجته ومراجعته. يلزم قرار المالك قبل تحويله إلى " + (asset.target_privacy_status === "unlisted" ? "غير مدرج" : "عام") + ".",
        status: "awaiting_owner_approval",
        priority: 1,
        agent_decision: "request_owner_approval",
        expected_outcome: "نشر الفيديو بعد موافقة صريحة محفوظة من المالك فقط.",
        spec: {
          operation: "publish_public_video",
          asset_id: asset.id,
          channel_id: asset.channel_id,
          target_privacy_status: asset.target_privacy_status,
          youtube_video_id: asset.youtube_video_id
        },
        next_actions: [
          "راجع العنوان والصورة والوصف والخصوصية.",
          "اضغط موافقة المالك فقط إذا كنت تريد إتمام النشر."
        ],
        approval_required: true,
        source_channel_id: asset.channel_id,
        created_by: "zoz-pro-agent"
      })
    });
    const task = rows?.[0];
    if (task) results.push({
      asset_id: asset.id,
      status: "awaiting_owner_approval",
      work_item_id: task.id
    });
  }
  return {
    checked: Array.isArray(assets) ? assets.length : 0,
    tasks: results
  };
}
async function scheduledOwner(req) {
  const token = req.headers.get("x-zoz-autopilot-token") || "";
  if (!token) return null;
  try {
    const valid = await db("rpc/zoz_check_autopilot_secret", {
      method: "POST",
      body: JSON.stringify({
        p_token: token
      })
    });
    if (valid !== true) return null;
    const ownerId = await db("rpc/zoz_internal_owner_id");
    if (typeof ownerId !== "string" || !/^[0-9a-f-]{36}$/i.test(ownerId)) return null;
    return {
      id: ownerId,
      email: OWNER_EMAIL,
      email_confirmed_at: "internal-scheduled"
    };
  } catch  {
    return null;
  }
}
async function callAnalyticsTool(token, action, payload = {}) {
  if (!token) throw new Error("الجدولة الداخلية غير مصادق عليها.");
  const response = await fetch(SELF + "?action=" + encodeURIComponent(action), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-zoz-autopilot-token": token
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000)
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok || data?.ok === false) {
    throw new Error(clean(data?.error || action + " HTTP " + response.status, 350));
  }
  return data;
}
function utcDay(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}
async function executeApprovedAgentTasks(user, token) {
  const rows = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(user.id) + "&status=eq.approved&select=id,kind,title,spec,source_channel_id,priority,approval_required&order=priority.asc,created_at.asc&limit=5");
  const results = [];
  for (const item of Array.isArray(rows) ? rows : []){
    const spec = item?.spec && typeof item.spec === "object" ? item.spec : {};
    const operation = clean(spec.operation || spec.tool_action, 80).toLowerCase();
    if (!operation) continue; // keep manually approved but not machine-specified tasks untouched
    // Compare-and-set claim: concurrent background runs cannot execute the same row twice.
    const claimed = await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(item.id) + "&status=eq.approved", {
      method: "PATCH",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        status: "in_progress",
        updated_at: new Date().toISOString(),
        owner_note: null
      })
    });
    if (!Array.isArray(claimed) || !claimed[0]) {
      results.push({
        id: item.id,
        operation,
        status: "skipped",
        reason: "task_already_claimed"
      });
      continue;
    }
    const channelId = safeUrlId(item.source_channel_id || spec.channel_id);
    const assetId = clean(spec.asset_id, 40);
    const topic = clean(spec.topic || spec.working_title, 240);
    try {
      let output;
      if (operation === "books_monitor") {
        output = await monitorBooks(user.id);
        if (!output?.ok) throw new Error(clean(output?.error || "تعذر تحليل الكتب وأمازون.", 300));
      } else if (operation === "vidiq_research") {
        if (!channelId || topic.length < 8) throw new Error("مهمة بحث vidIQ تحتاج قناة مسجلة وموضوعًا صالحًا.");
        output = await callAnalyticsTool(token, "vidiq_research", {
          channel_id: channelId,
          topic,
          mode: spec.mode === "titles" ? "titles" : "keyword"
        });
        if (!output?.ok) throw new Error(clean(output?.error || "تعذر بحث vidIQ.", 300));
      } else if (operation === "sync_channel") {
        if (!channelId) throw new Error("المهمة تحتاج channel_id صالحًا.");
        const endDate = utcDay(-1);
        const startDate = utcDay(-28);
        output = await callAnalyticsTool(token, "managed_channel_sync", {
          channel_id: channelId,
          start_date: startDate,
          end_date: endDate
        });
      } else if (operation === "generate_calendar") {
        if (!channelId) throw new Error("المهمة تحتاج channel_id صالحًا.");
        output = await callAnalyticsTool(token, "managed_channel_calendar_generate", {
          channel_id: channelId
        });
      } else if (operation === "create_draft") {
        if (!channelId || topic.length < 8) throw new Error("المهمة تحتاج قناة مسجلة وموضوعًا لا يقل عن 8 أحرف.");
        output = await callAnalyticsTool(token, "studio_generate", {
          channel_id: channelId,
          topic,
          .../^[0-9a-f-]{36}$/i.test(String(spec.calendar_id || "")) ? {
            calendar_id: String(spec.calendar_id)
          } : {},
          mode: String(spec.mode || "short") === "long" ? "long" : "short",
          duration_seconds: Math.max(20, Math.min(180, Number(spec.duration_seconds) || 45))
        });
      } else if (operation === "check_video_processing") {
        if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw new Error("المهمة تحتاج asset_id صالحًا.");
        output = await callAnalyticsTool(token, "intake_check_processing", {
          asset_id: assetId
        });
      } else if (operation === "inspect_intake") {
        if (!channelId) throw new Error("المهمة تحتاج channel_id صالحًا.");
        output = await callAnalyticsTool(token, "intake_list", {
          channel_id: channelId
        });
      } else if (operation === "approve_video_for_private_upload") {
        if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw new Error("المهمة تحتاج asset_id صالحًا.");
        const before = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(user.id) + "&id=eq." + encodeURIComponent(assetId) + "&select=id,status,title,made_for_kids,contains_synthetic_media&limit=1");
        const target = Array.isArray(before) ? before[0] : null;
        if (!target || target.status !== "ready_for_review") throw new Error("لا يمكن اعتماد الرفع إلا لفيديو في حالة ready_for_review.");
        output = await callAnalyticsTool(token, "intake_review", {
          asset_id: assetId,
          decision: "approve",
          note: "اعتماد صريح عبر مهمة وافق عليها مالك ZOZ Pro؛ الرفع إلى YouTube سيكون خاصًا فقط."
        });
      } else if (operation === "upload_private_video") {
        if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw new Error("المهمة تحتاج asset_id صالحًا.");
        output = await advanceApprovedYouTubeUpload(token, user.id, assetId);
        if (!output?.ok) throw new Error(clean(output?.error || "تعذر تقدم الرفع الخاص.", 300));
      } else if (operation === "publish_public_video") {
        if (item.approval_required !== true) throw new Error("النشر العام يتطلب مهمة محفوظة بموافقة مالك صريحة.");
        if (!/^[0-9a-f-]{36}$/i.test(assetId) || !channelId) throw new Error("المهمة تحتاج asset_id وchannel_id صالحين.");
        const before = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(user.id) + "&id=eq." + encodeURIComponent(assetId) + "&status=eq.ready_to_publish&select=id,channel_id,title,target_privacy_status,youtube_video_id&limit=1");
        const target = Array.isArray(before) ? before[0] : null;
        if (!target || target.channel_id !== channelId || !target.youtube_video_id) throw new Error("الفيديو ليس جاهزًا للنشر أو لا يطابق القناة المعتمدة.");
        const approvedPrivacy = spec.target_privacy_status === "unlisted" ? "unlisted" : "public";
        if (target.target_privacy_status !== approvedPrivacy) throw new Error("تغيرت خصوصية النشر المستهدفة بعد إنشاء مهمة الموافقة؛ أُوقف النشر واطلب موافقة جديدة.");
        output = await callAnalyticsTool(token, "intake_publish", {
          asset_id: assetId,
          publish_confirmed: true
        });
        if (!output?.ok || output.status !== "published") throw new Error(clean(output?.error || "لم يؤكد YouTube اكتمال النشر.", 300));
      } else if (operation === "books_monitor") {
        output = await monitorBooks(user.id);
        if (!output?.ok) throw new Error(clean(output?.error || "تعذر تحليل الكتب وأمازون.", 300));
      } else if (operation === "system_diagnostics") {
        // System-wide, read-only checks across every production subsystem currently backed by tables.
        const ownerFilter = "owner_id=eq." + encodeURIComponent(user.id);
        const [diagChannels, diagAssets, diagScripts, diagTasks, diagRuns, diagResearch, diagTokens, diagEvents, diagState, diagBooks, diagBookSnapshots, diagBookAlerts] = await Promise.all([
          db("zoz_pro_managed_channels?" + ownerFilter + "&is_active=eq.true&select=channel_id,display_name,connection_status"),
          db("zoz_pro_video_intake_assets?" + ownerFilter + "&select=id,status,channel_id&order=updated_at.desc&limit=250"),
          db("zoz_pro_content_scripts?" + ownerFilter + "&select=id,status,channel_id&order=created_at.desc&limit=250"),
          db("zoz_pro_agent_work_items?" + ownerFilter + "&select=id,status,kind,approval_required,updated_at&order=updated_at.desc&limit=250"),
          db("zoz_pro_automation_runs?select=id,workflow,status,started_at,finished_at&order=started_at.desc&limit=50"),
          db("zoz_pro_vidiq_research_runs?" + ownerFilter + "&select=id,status,created_at&order=created_at.desc&limit=50"),
          db("zoz_pro_managed_channel_credentials?" + ownerFilter + "&select=channel_id,status,token_expires_at,updated_at"),
          db("zoz_pro_video_intake_events?" + ownerFilter + "&select=id,event_type,to_status,created_at&order=created_at.desc&limit=100"),
          db("zoz_pro_state?select=version,updated_at&limit=1"),
          db("zoz_pro_books?" + ownerFilter + "&select=id,title,format,kdp_status,price_amount,price_currency,status_source,last_verified_at,next_review_at,updated_at&order=updated_at.desc&limit=200"),
          db("zoz_pro_book_snapshots?" + ownerFilter + "&select=id,book_id,observed_at,period_start,period_end,units_sold,royalties_amount,royalties_currency,pages_read,orders_count,source&order=observed_at.desc&limit=500"),
          db("zoz_pro_book_agent_events?" + ownerFilter + "&status=eq.open&select=id,event_type,severity,title,created_at&order=created_at.desc&limit=100")
        ]);
        const taskRows = Array.isArray(diagTasks) ? diagTasks : [];
        const runRows = Array.isArray(diagRuns) ? diagRuns : [];
        const researchRows = Array.isArray(diagResearch) ? diagResearch : [];
        const nowMs = Date.now();
        output = {
          ok: true,
          diagnostic_scope: "system-wide-read-only",
          active_channels: Array.isArray(diagChannels) ? diagChannels.length : 0,
          channel_connections: Array.isArray(diagChannels) ? diagChannels.map((x)=>({
              channel_id: x.channel_id,
              display_name: clean(x.display_name, 100),
              status: clean(x.connection_status, 40)
            })) : [],
          intake_assets_by_status: (Array.isArray(diagAssets) ? diagAssets : []).reduce((acc, x)=>{
            const k = clean(x.status, 50) || "unknown";
            acc[k] = (acc[k] || 0) + 1;
            return acc;
          }, {}),
          scripts_seen: Array.isArray(diagScripts) ? diagScripts.length : 0,
          task_queue: {
            total_seen: taskRows.length,
            by_status: taskRows.reduce((acc, x)=>{
              const k = clean(x.status, 50) || "unknown";
              acc[k] = (acc[k] || 0) + 1;
              return acc;
            }, {}),
            approval_required_open: taskRows.filter((x)=>x.approval_required === true && [
                "draft",
                "awaiting_owner_approval",
                "approved",
                "in_progress"
              ].includes(String(x.status))).length
          },
          automation: {
            recent_runs_seen: runRows.length,
            latest_runs: runRows.slice(0, 8).map((x)=>({
                workflow: clean(x.workflow, 100),
                status: clean(x.status, 30),
                started_at: x.started_at,
                finished_at: x.finished_at
              })),
            latest_agent_run_at: runRows.find((x)=>String(x.workflow) === "zoz_pro_agent_autonomous_worker")?.started_at || null
          },
          integrations: {
            channel_credentials: (Array.isArray(diagTokens) ? diagTokens : []).map((x)=>({
                channel_id: x.channel_id,
                status: clean(x.status, 30),
                expires_in_minutes: Number.isFinite(Date.parse(String(x.token_expires_at || ""))) ? Math.round((Date.parse(String(x.token_expires_at)) - nowMs) / 60000) : null
              })),
            vidiq_research_runs: researchRows.length,
            latest_vidiq_status: researchRows[0]?.status || null
          },
          digital_product_department: {
            status: "not_connected_in_production_schema",
            reason: "No dedicated KDP or digital-product operations table/connector was found in this production project; no external account actions were attempted."
          },
          media_pipeline: {
            intake_events_seen: Array.isArray(diagEvents) ? diagEvents.length : 0,
            latest_intake_event_at: Array.isArray(diagEvents) && diagEvents[0] ? diagEvents[0].created_at : null
          },
          durable_state: Array.isArray(diagState) && diagState[0] ? {
            version: Number(diagState[0].version),
            updated_at: diagState[0].updated_at
          } : null,
          books_and_amazon: {
            books_seen: Array.isArray(diagBooks) ? diagBooks.length : 0,
            by_status: (Array.isArray(diagBooks) ? diagBooks : []).reduce((acc, x)=>{
              const k = clean(x.kdp_status, 30) || "unknown";
              acc[k] = (acc[k] || 0) + 1;
              return acc;
            }, {}),
            performance_snapshots: Array.isArray(diagBookSnapshots) ? diagBookSnapshots.length : 0,
            latest_report_at: Array.isArray(diagBookSnapshots) && diagBookSnapshots[0] ? diagBookSnapshots[0].observed_at : null,
            open_alerts: Array.isArray(diagBookAlerts) ? diagBookAlerts.length : 0,
            direct_kdp_connection: "not_configured",
            data_note: "Sales and royalty metrics are reported only when imported or entered from a verified KDP report."
          }
        };
      } else {
        await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(item.id), {
          method: "PATCH",
          headers: {
            prefer: "return=minimal"
          },
          body: JSON.stringify({
            status: "blocked",
            owner_note: "الإجراء الآلي غير مدرج في قائمة الأدوات المسموح بها: " + operation,
            updated_at: new Date().toISOString()
          })
        });
        results.push({
          id: item.id,
          operation,
          status: "blocked",
          reason: "unsupported_allowlisted_operation"
        });
        continue;
      }
      const summary = operation === "create_draft" ? "أنشأ الوكيل مسودة محتوى داخل مركز الإنتاج للمراجعة؛ لم ينشرها." : operation === "generate_calendar" ? "حدّث الوكيل تقويم المحتوى؛ لم ينشر محتوى." : operation === "sync_channel" ? "حدّث الوكيل بيانات القناة المحفوظة." : operation === "inspect_intake" ? "قرأ الوكيل قائمة استقبال الفيديوهات دون رفع أو نشر." : operation === "upload_private_video" ? "استكمل الوكيل جزءًا من رفع فيديو معتمد إلى YouTube بوضع خاص؛ لا نشر عام." : operation === "approve_video_for_private_upload" ? "اعتمد الوكيل الفيديو المحدد بعد موافقة المالك على مهمة الاعتماد؛ سيبدأ الرفع بوضع خاص." : operation === "system_diagnostics" ? "نفّذ الوكيل فحصًا تشغيليًا لأقسام النظام وحالاتها." : operation === "books_monitor" ? "راجع الوكيل كتالوج الكتب وتقارير الأداء وسجّل التنبيهات دون افتراض مبيعات." : "فحص الوكيل معالجة الفيديو وحدّث حالة الاستقبال.";
      await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(item.id), {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          status: "completed",
          completed_at: new Date().toISOString(),
          agent_decision: summary,
          owner_note: JSON.stringify(summarizeToolOutput(operation, output)).slice(0, 3500),
          spec: {
            ...spec,
            last_execution: {
              status: "completed",
              operation,
              executed_at: new Date().toISOString(),
              output: summarizeToolOutput(operation, output)
            }
          },
          updated_at: new Date().toISOString()
        })
      });
      results.push({
        id: item.id,
        operation,
        status: "completed",
        summary,
        result_status: clean(output?.status || output?.processing_status || output?.method || "succeeded", 60)
      });
    } catch (error) {
      const message = clean(error instanceof Error ? error.message : "تعذر تنفيذ المهمة.", 350);
      await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(item.id), {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          status: "blocked",
          owner_note: message,
          spec: {
            ...spec,
            last_execution: {
              status: "blocked",
              operation,
              executed_at: new Date().toISOString(),
              error: message
            }
          },
          updated_at: new Date().toISOString()
        })
      }).catch(()=>null);
      results.push({
        id: item.id,
        operation,
        status: "blocked",
        error: message
      });
    }
  }
  return results;
}
function opFromTask(item) {
  const spec = item?.spec && typeof item.spec === "object" ? item.spec : {};
  return clean(spec.operation || spec.tool_action, 80).toLowerCase();
}
function taskFingerprint(operation, channelId, spec) {
  const asset = clean(spec?.asset_id, 40);
  if (asset) return operation + "|" + channelId + "|asset:" + asset;
  if (operation === "create_draft") return operation + "|" + channelId + "|topic:" + clean(spec?.topic || spec?.working_title, 240).toLocaleLowerCase("ar");
  return operation + "|" + channelId;
}
function summarizeToolOutput(operation, output) {
  const summary = {
    ok: output?.ok !== false
  };
  const strings = [
    "status",
    "processing_status",
    "upload_status",
    "privacy_status",
    "method",
    "script_engine",
    "youtube_video_id",
    "url",
    "message"
  ];
  for (const key of strings)if (output?.[key] != null) summary[key] = clean(output[key], key === "url" ? 300 : 160);
  if (output?.script?.id) summary.script_id = clean(output.script.id, 50);
  if (output?.script?.title) summary.script_title = clean(output.script.title, 180);
  if (output?.channel_title) summary.channel_title = clean(output.channel_title, 150);
  if (output?.channel_id) summary.channel_id = clean(output.channel_id, 40);
  if (Array.isArray(output?.calendar)) summary.calendar_items = output.calendar.length;
  if (Array.isArray(output?.assets)) {
    summary.assets_count = output.assets.length;
    summary.assets_by_status = output.assets.reduce((acc, x)=>{
      const key = clean(x?.status, 50) || "unknown";
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
  }
  if (output?.active_channels != null) summary.active_channels = Number(output.active_channels);
  if (output?.scripts_seen != null) summary.scripts_seen = Number(output.scripts_seen);
  if (output?.intake_assets_by_status) summary.intake_assets_by_status = output.intake_assets_by_status;
  if (output?.diagnostic_scope) summary.diagnostic_scope = clean(output.diagnostic_scope, 80);
  for (const key of [
    "books_and_amazon",
    "books_seen",
    "by_status",
    "performance_snapshots",
    "latest_report_at",
    "open_alerts",
    "direct_kdp_connection",
    "data_note",
    "books",
    "alerts",
    "needs_report_count",
    "latest_report",
    "total_units_in_saved_snapshots",
    "total_royalties_in_saved_snapshots",
    "section",
    "checked_at",
    "task_queue",
    "automation",
    "integrations",
    "digital_product_department",
    "media_pipeline",
    "durable_state"
  ]){
    if (output?.[key] != null) summary[key] = output[key];
  }
  if (output?.uploaded_bytes != null) summary.uploaded_bytes = Number(output.uploaded_bytes);
  if (output?.total_bytes != null) summary.total_bytes = Number(output.total_bytes);
  if (output?.chunks_uploaded_this_run != null) summary.chunks_uploaded_this_run = Number(output.chunks_uploaded_this_run);
  if (output?.reason) summary.reason = clean(output.reason, 180);
  if (output?.skipped === true) summary.skipped = true;
  return JSON.parse(JSON.stringify(summary));
}
/**
 * Build a fresh task queue from real production state. The planner may only
 * choose tools from an explicit allow-list; all task arguments are grounded
 * in existing channels, calendars, scripts, and intake rows.
 */ async function planAutonomousTasks(user, memoryContext = null, vidiqCreditsRemaining = 0) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const today = nowIso.slice(0, 10);
  const ownerId = String(user.id);
  const result = {
    ok: true,
    planner_version: "zoz-tool-planner-v2-memory-aware",
    method: "policy_fallback",
    considered: 0,
    queued: [],
    skipped: [],
    memory_context_loaded: Boolean(memoryContext?.last_run_id || memoryContext?.last_run_finished_at)
  };
  try {
    // Recover old claims for inspection. Do not blindly repeat a task whose
    // prior side effect is unknown; mark it blocked for safe, explicit retry.
    const staleCutoff = new Date(now - 45 * 60000).toISOString();
    const staleRows = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(ownerId) + "&status=eq.in_progress&updated_at=lt." + encodeURIComponent(staleCutoff) + "&select=id,title,spec&order=updated_at.asc&limit=10");
    for (const stale of Array.isArray(staleRows) ? staleRows : []){
      const spec = stale?.spec && typeof stale.spec === "object" ? stale.spec : {};
      await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(stale.id) + "&status=eq.in_progress", {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          status: "blocked",
          owner_note: "توقفت المهمة داخل العامل أكثر من 45 دقيقة. لم تُعَد تلقائيًا لأن نتيجة أثرها السابق غير مؤكدة؛ راجع سجل التنفيذ قبل إعادة المحاولة.",
          spec: {
            ...spec,
            last_execution: {
              status: "blocked",
              reason: "stale_worker_claim",
              detected_at: nowIso
            }
          },
          updated_at: nowIso
        })
      }).catch(()=>null);
    }
    const channelsRows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&is_active=eq.true&select=channel_id,display_name,channel_title,niche,connection_status&order=display_name.asc");
    const channels = (Array.isArray(channelsRows) ? channelsRows : []).filter((x)=>safeUrlId(x.channel_id)).sort((a, b)=>Number(String(b.channel_id) === TARGET_CHANNEL_ID) - Number(String(a.channel_id) === TARGET_CHANNEL_ID)).slice(0, 10);
    const taskRows = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(ownerId) + "&select=id,kind,status,source_channel_id,spec,created_at,updated_at,approval_required&order=created_at.desc&limit=250");
    const pastTasks = Array.isArray(taskRows) ? taskRows : [];
    const candidates = [];
    let draftCandidateCount = 0;
    for (const ch of channels){
      const cid = String(ch.channel_id);
      const unverifiedKids = String(ch.niche || "").includes("وجهة القناة قيد التحقق");
      const [liveRows, intakeRows, recentScriptRows] = await Promise.all([
        db("zoz_pro_managed_channel_live_status?owner_id=eq." + encodeURIComponent(ownerId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=captured_at,last_error&limit=1"),
        db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(ownerId) + "&channel_id=eq." + encodeURIComponent(cid) + "&select=id,title,original_filename,status,updated_at&order=updated_at.asc&limit=100"),
        db("zoz_pro_content_scripts?owner_id=eq." + encodeURIComponent(ownerId) + "&channel_id=eq." + encodeURIComponent(cid) + "&created_at=gte." + encodeURIComponent(new Date(now - 20 * 3600000).toISOString()) + "&select=id,title,created_at&order=created_at.desc&limit=1")
      ]);
      const live = Array.isArray(liveRows) ? liveRows[0] : null;
      const capturedAt = Date.parse(String(live?.captured_at || ""));
      const staleMinutes = Number.isFinite(capturedAt) ? Math.max(0, (now - capturedAt) / 60000) : Infinity;
      const addCandidate = (item)=>candidates.push({
          ...item,
          channel_id: cid,
          channel_name: clean(ch.display_name || ch.channel_title || cid, 140),
          id: taskFingerprint(item.operation, cid, item.spec || {})
        });
      if (staleMinutes > 90 && String(ch.connection_status || "") === "connected") {
        addCandidate({
          operation: "sync_channel",
          kind: "automation",
          priority: 1,
          title: "تحديث بيانات القناة تلقائيًا — " + clean(ch.display_name || cid, 120),
          objective: "تحديث بيانات YouTube والتحليلات المحفوظة لأن آخر لقطة أقدم من 90 دقيقة أو غير موجودة.",
          expected_outcome: "بيانات حديثة محفوظة في مساحة القناة الصحيحة.",
          reason: "live_data_stale",
          spec: {
            operation: "sync_channel",
            channel_id: cid
          }
        });
      }
      const assets = Array.isArray(intakeRows) ? intakeRows : [];
      for (const asset of assets.filter((x)=>[
          "processing",
          "ready_to_publish"
        ].includes(String(x.status || "")) && /^[0-9a-f-]{36}$/i.test(String(x.id || "")) && (!Number.isFinite(Date.parse(String(x.updated_at || ""))) || now - Date.parse(String(x.updated_at || "")) > 12 * 60000)).slice(0, 1)){
        addCandidate({
          operation: "check_video_processing",
          kind: "automation",
          priority: 2,
          asset_id: String(asset.id),
          title: "التحقق من معالجة فيديو — " + clean(asset.title || asset.original_filename || asset.id, 120),
          objective: "مطابقة حالة الفيديو الجاري أو الجاهز مع YouTube وتحديث سجل الاستقبال فقط.",
          expected_outcome: "حالة معالجة متطابقة مع YouTube دون نشر أو تغيير خصوصية.",
          reason: "processing_state_needs_reconciliation",
          spec: {
            operation: "check_video_processing",
            channel_id: cid,
            asset_id: String(asset.id)
          }
        });
      }
      const needsReview = assets.some((x)=>[
          "ready_for_review",
          "failed"
        ].includes(String(x.status || "")));
      if (needsReview) {
        addCandidate({
          operation: "inspect_intake",
          kind: "automation",
          priority: 5,
          title: "فحص طابور الفيديوهات — " + clean(ch.display_name || cid, 120),
          objective: "قراءة حالات المراجعة والفشل وتسجيل ملخص تشغيل دون الموافقة أو النشر أو الحذف.",
          expected_outcome: "تقرير محدث عن ملفات الانتظار والفشل.",
          reason: "intake_has_review_or_failure",
          spec: {
            operation: "inspect_intake",
            channel_id: cid
          }
        });
      }
      if (unverifiedKids) {
        result.skipped.push({
          channel_id: cid,
          reason: "channel_niche_unverified; no calendar or content task was generated"
        });
        continue;
      }
      const legacy = cid === TARGET_CHANNEL_ID;
      const calendarPath = legacy ? "zoz_pro_content_calendar" : "zoz_pro_managed_channel_content_calendar";
      const calendars = await db(calendarPath + "?owner_id=eq." + encodeURIComponent(ownerId) + "&channel_id=eq." + encodeURIComponent(cid) + "&status=eq.draft&planned_date=gte." + encodeURIComponent(today) + "&select=id,planned_date,sequence_no,working_title,format&order=planned_date.asc,sequence_no.asc&limit=10");
      const upcoming = (Array.isArray(calendars) ? calendars : []).filter((x)=>clean(x.working_title, 240).length >= 8);
      if (!upcoming.length) {
        addCandidate({
          operation: "generate_calendar",
          kind: "automation",
          priority: 3,
          title: "إكمال تقويم المحتوى — " + clean(ch.display_name || cid, 120),
          objective: "إنشاء خطة أسبوعية داخل تقويم القناة عند عدم وجود عناصر مسودة مستقبلية.",
          expected_outcome: "تقويم عمل محفوظ للقناة دون إنشاء فيديو أو نشره.",
          reason: "no_upcoming_draft_calendar_items",
          spec: {
            operation: "generate_calendar",
            channel_id: cid
          }
        });
        continue;
      }
      const recentScripts = Array.isArray(recentScriptRows) ? recentScriptRows : [];
      if (!recentScripts.length && draftCandidateCount < 1) {
        const candidate = upcoming[0];
        draftCandidateCount++;
        addCandidate({
          operation: "create_draft",
          kind: "content_project",
          priority: 4,
          title: "إنشاء مسودة من التقويم — " + clean(candidate.working_title, 130),
          objective: "إنتاج نص ومسودة metadata من أول موضوع قادم في تقويم القناة وحفظها للمراجعة.",
          expected_outcome: "مسودة مكتملة محفوظة داخل مركز الإنتاج، غير منشورة.",
          reason: "no_recent_script_and_calendar_topic_available",
          spec: {
            operation: "create_draft",
            channel_id: cid,
            topic: clean(candidate.working_title, 240),
            calendar_id: /^[0-9a-f-]{36}$/i.test(String(candidate.id || "")) ? String(candidate.id) : null,
            mode: String(candidate.format || "short") === "long" ? "long" : "short",
            duration_seconds: String(candidate.format || "short") === "long" ? 120 : 45
          }
        });
      }
      if (Number(vidiqCreditsRemaining) >= 5 && upcoming.length) {
        const researchTopic = clean(upcoming[0].working_title, 240);
        if (researchTopic.length >= 8) addCandidate({
          operation: "vidiq_research",
          kind: "research",
          priority: 4,
          title: "بحث vidIQ للموضوع القادم — " + researchTopic.slice(0, 100),
          objective: "استخدام رصيد vidIQ المتاح لتحليل كلمة مفتاحية واحدة من موضوع التقويم، مع حفظ النتيجة في سجل القناة.",
          expected_outcome: "أدلة بحث محفوظة لتحسين اختيار الموضوع؛ لا تعديل أو نشر على YouTube.",
          reason: "vidiq_credits_available_and_topic_in_calendar",
          spec: {
            operation: "vidiq_research",
            channel_id: cid,
            topic: researchTopic,
            mode: "keyword"
          }
        });
      }
    }
    const bookCandidate = {
      operation: "books_monitor",
      kind: "system_improvement",
      priority: 3,
      channel_id: TARGET_CHANNEL_ID,
      channel_name: "الكتب وAmazon KDP",
      title: "متابعة الكتب وأمازون — تقرير الأداء وحالة البيانات",
      objective: "مراجعة كتالوج الكتب وآخر تقارير المبيعات والعوائد، وإنشاء تنبيهات عند غياب البيانات دون اختلاق أرقام.",
      expected_outcome: "تقرير محفوظ في سجل المهمة وتنبيهات للكتب التي تحتاج تحديثًا.",
      reason: "scheduled_book_business_monitoring",
      spec: {
        operation: "books_monitor",
        channel_id: TARGET_CHANNEL_ID
      }
    };
    bookCandidate.id = taskFingerprint(bookCandidate.operation, TARGET_CHANNEL_ID, bookCandidate.spec);
    candidates.push(bookCandidate);
    const diagCandidate = {
      operation: "system_diagnostics",
      kind: "system_improvement",
      priority: 6,
      channel_id: TARGET_CHANNEL_ID,
      channel_name: "ZOZ Pro",
      title: "تشخيص تشغيلي دوري لنظام ZOZ Pro",
      objective: "فحص القنوات وملفات الاستقبال والمسودات وحالة التشغيل في قواعد الإنتاج.",
      expected_outcome: "ملخص تشغيلي قابل للتدقيق محفوظ مع مهمة التشخيص.",
      reason: "scheduled_operational_diagnostics",
      spec: {
        operation: "system_diagnostics",
        channel_id: TARGET_CHANNEL_ID
      }
    };
    diagCandidate.id = taskFingerprint(diagCandidate.operation, TARGET_CHANNEL_ID, diagCandidate.spec);
    candidates.push(diagCandidate);
    // Suppress work that is already active or was completed recently.
    const cooldownMs = {
      sync_channel: 120 * 60000,
      generate_calendar: 24 * 3600000,
      create_draft: 20 * 3600000,
      check_video_processing: 15 * 60000,
      inspect_intake: 30 * 60000,
      system_diagnostics: 6 * 3600000,
      books_monitor: 24 * 3600000,
      upload_private_video: 15 * 60000,
      vidiq_research: 24 * 3600000
    };
    const activeStatuses = new Set([
      "draft",
      "awaiting_owner_approval",
      "approved",
      "in_progress"
    ]);
    const eligible = [];
    for (const candidate of candidates){
      const fp = candidate.id;
      const prior = pastTasks.filter((row)=>{
        const op = opFromTask(row);
        const channel = String(row.source_channel_id || row.spec?.channel_id || "");
        return op === candidate.operation && channel === String(candidate.channel_id || "") && taskFingerprint(op, channel, row.spec || {}) === fp;
      });
      const active = prior.find((row)=>activeStatuses.has(String(row.status || "")));
      if (active) {
        result.skipped.push({
          id: fp,
          reason: "matching_task_already_active",
          task_id: active.id,
          status: active.status
        });
        continue;
      }
      const cooldown = cooldownMs[candidate.operation] || 30 * 60000;
      const recentlyDone = prior.find((row)=>{
        if (![
          "completed",
          "blocked",
          "rejected"
        ].includes(String(row.status || ""))) return false;
        const at = Date.parse(String(row.updated_at || row.created_at || ""));
        return Number.isFinite(at) && now - at < cooldown;
      });
      if (recentlyDone) {
        result.skipped.push({
          id: fp,
          reason: "cooldown",
          task_id: recentlyDone.id,
          status: recentlyDone.status
        });
        continue;
      }
      eligible.push(candidate);
    }
    result.considered = eligible.length;
    if (!eligible.length) {
      result.method = "policy_no_work_due";
      return result;
    }
    eligible.sort((a, b)=>Number(a.priority) - Number(b.priority) || Number(String(b.channel_id) === TARGET_CHANNEL_ID) - Number(String(a.channel_id) === TARGET_CHANNEL_ID));
    let selected = eligible.slice(0, 5);
    let plannerRationale = "تم اختيار المهام وفق أولوية صحة الاتصال ومعالجة الفيديو ثم التقويم والمسودات والتشخيص.";
    let plannerModelUsed = false;
    try {
      const history = await db("zoz_pro_automation_runs?workflow=eq.zoz_pro_agent_autonomous_worker&select=started_at,details&order=started_at.desc&limit=12");
      const modelRecentlyUsed = (Array.isArray(history) ? history : []).some((x)=>x?.details?.tool_planner_model_used === true && Number.isFinite(Date.parse(String(x.started_at || ""))) && Date.now() - Date.parse(String(x.started_at || "")) < 6 * 3600000);
      if (!modelRecentlyUsed && GEMINI_KEYS.length) {
        const allowed = eligible.slice(0, 12).map((x)=>({
            id: x.id,
            operation: x.operation,
            channel_id: x.channel_id,
            channel: x.channel_name,
            title: x.title,
            priority: x.priority,
            reason: x.reason,
            topic: x.spec?.topic || null
          }));
        const prompt = [
          "أنت مخطط أدوات آلي لنظام ZOZ Pro. هذه البيانات مرشحة من قواعد النظام الحقيقية.",
          "اختر حتى 5 مهام مناسبة فقط من القائمة المعطاة. لا تخترع IDs أو عمليات أو معاملات.",
          "رتب حسب ما يساعد استمرار النظام والإنتاج. لا تطلب نشرًا عامًا أو تغيير خصوصية أو تعديل metadata أو حذفًا.",
          "أعد JSON فقط بالشكل: {\"selected_task_ids\":[\"id\"],\"rationale\":\"سبب مختصر بالعربية\"}.",
          JSON.stringify({
            allowed_operations: [
              "sync_channel",
              "check_video_processing",
              "generate_calendar",
              "create_draft",
              "inspect_intake",
              "system_diagnostics",
              "books_monitor",
              "vidiq_research"
            ],
            durable_memory_context: memoryContext ? {
              last_run_id: memoryContext.last_run_id,
              last_run_status: memoryContext.last_run_status,
              next_resume_hint: memoryContext.next_resume_hint,
              channels_checked: memoryContext.channels_checked,
              channels_failed: memoryContext.channels_failed,
              failures: Array.isArray(memoryContext.failures) ? memoryContext.failures.slice(0, 8) : []
            } : null,
            candidates: allowed
          })
        ].join("\n");
        for (const key of [
          ...new Set(GEMINI_KEYS)
        ]){
          try {
            const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(key), {
              method: "POST",
              headers: {
                "content-type": "application/json"
              },
              body: JSON.stringify({
                contents: [
                  {
                    parts: [
                      {
                        text: prompt
                      }
                    ]
                  }
                ],
                generationConfig: {
                  responseMimeType: "application/json",
                  temperature: 0.1,
                  maxOutputTokens: 700
                }
              }),
              signal: AbortSignal.timeout(12000)
            });
            const data = await response.json().catch(()=>({}));
            if (!response.ok) continue;
            const rawText = String(data?.candidates?.[0]?.content?.parts?.map((p)=>p.text || "").join("\n") || "");
            const open = rawText.indexOf("{"), close = rawText.lastIndexOf("}");
            if (open < 0 || close <= open) continue;
            const plan = JSON.parse(rawText.slice(open, close + 1));
            const allowedIds = new Set(allowed.map((x)=>x.id));
            const ids = Array.isArray(plan.selected_task_ids) ? [
              ...new Set(plan.selected_task_ids.filter((x)=>typeof x === "string" && allowedIds.has(x)))
            ] : [];
            if (ids.length) {
              selected = ids.slice(0, 5).map((id)=>eligible.find((x)=>x.id === String(id))).filter(Boolean);
              plannerRationale = clean(plan.rationale, 450) || plannerRationale;
              plannerModelUsed = true;
              result.method = "gemini-3.5-flash-lite+policy-validation";
              break;
            }
          } catch  {}
        }
      }
    } catch  {}
    if (!plannerModelUsed) result.method = "policy_fallback";
    result.rationale = plannerRationale;
    result.model_used = plannerModelUsed;
    for (const candidate of selected){
      try {
        const spec = {
          ...candidate.spec,
          planner_version: "zoz-tool-planner-v1",
          plan_reason: candidate.reason,
          planned_at: nowIso
        };
        const inserted = await db("zoz_pro_agent_work_items", {
          method: "POST",
          headers: {
            prefer: "return=representation"
          },
          body: JSON.stringify({
            owner_id: ownerId,
            kind: candidate.kind,
            title: clean(candidate.title, 180),
            objective: clean(candidate.objective, 4000),
            status: "approved",
            priority: Math.max(1, Math.min(5, Number(candidate.priority) || 3)),
            agent_decision: "اختار الوكيل هذه المهمة من حالة النظام الفعلية وفق سياسة التشغيل الآمن؛ تم اعتماد التنفيذ الآلي للإجراء الداخلي المحدد فقط.",
            expected_outcome: clean(candidate.expected_outcome, 1000),
            spec,
            next_actions: [],
            approval_required: false,
            source_channel_id: safeUrlId(candidate.channel_id) || TARGET_CHANNEL_ID,
            created_by: "zoz-pro-agent"
          })
        });
        if (!Array.isArray(inserted) || !inserted[0]?.id) throw new Error("لم تؤكد قاعدة البيانات حفظ المهمة.");
        result.queued.push({
          id: inserted[0].id,
          operation: candidate.operation,
          channel_id: candidate.channel_id,
          title: candidate.title,
          priority: candidate.priority
        });
      } catch (error) {
        result.skipped.push({
          id: candidate.id,
          reason: clean(error instanceof Error ? error.message : "تعذر حفظ المهمة.", 250)
        });
      }
    }
  } catch (error) {
    result.ok = false;
    result.error = clean(error instanceof Error ? error.message : "تعذر إعداد خطة المهام.", 300);
  }
  return result;
}
async function advanceApprovedYouTubeUpload(token, ownerId, requestedAssetId = "") {
  const base = "zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(ownerId) + "&status=in.(approved,uploading_to_youtube)&select=id,owner_id,channel_id,title,status,chunk_size,chunk_count,total_bytes,uploaded_bytes,youtube_video_id,updated_at";
  const query = requestedAssetId ? base + "&id=eq." + encodeURIComponent(requestedAssetId) + "&limit=1" : base + "&order=updated_at.asc&limit=1";
  const rows = await db(query);
  let asset = Array.isArray(rows) ? rows[0] : null;
  if (!asset) return {
    ok: true,
    skipped: true,
    reason: requestedAssetId ? "asset_not_approved_or_not_uploading" : "no_approved_private_upload"
  };
  const assetId = String(asset.id);
  if (String(asset.status) === "approved") {
    await callAnalyticsTool(token, "intake_start_youtube", {
      asset_id: assetId
    });
    const refreshed = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(ownerId) + "&id=eq." + encodeURIComponent(assetId) + "&select=id,owner_id,channel_id,title,status,chunk_size,chunk_count,total_bytes,uploaded_bytes,youtube_video_id,updated_at&limit=1");
    asset = Array.isArray(refreshed) ? refreshed[0] : null;
    if (!asset || String(asset.status) !== "uploading_to_youtube") throw new Error("تم بدء جلسة YouTube لكن تعذر تأكيد حالة الرفع.");
  }
  const chunks = [];
  const chunkSize = Math.max(1, Number(asset.chunk_size) || 8388608);
  const totalBytes = Math.max(0, Number(asset.total_bytes) || 0);
  for(let n = 0; n < 2; n++){
    if (String(asset.status) !== "uploading_to_youtube" || Number(asset.uploaded_bytes || 0) >= totalBytes) break;
    const partIndex = Math.floor(Number(asset.uploaded_bytes || 0) / chunkSize);
    if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex >= Number(asset.chunk_count || 0)) {
      throw new Error("فهرس جزء الرفع لا يطابق بيانات الملف؛ أوقف الوكيل الرفع لحماية سلامة الملف.");
    }
    const response = await callAnalyticsTool(token, "intake_youtube_part", {
      asset_id: assetId,
      part_index: partIndex
    });
    chunks.push({
      part_index: partIndex,
      uploaded_bytes: Number(response.uploaded_bytes || asset.uploaded_bytes || 0),
      complete: Boolean(response.complete),
      status: clean(response.status || "uploading_to_youtube", 50)
    });
    if (response.complete || response.status === "processing") {
      asset = {
        ...asset,
        status: "processing",
        uploaded_bytes: totalBytes,
        youtube_video_id: response.youtube_video_id || asset.youtube_video_id
      };
      break;
    }
    const fresh = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(ownerId) + "&id=eq." + encodeURIComponent(assetId) + "&select=id,owner_id,channel_id,title,status,chunk_size,chunk_count,total_bytes,uploaded_bytes,youtube_video_id,updated_at&limit=1");
    asset = Array.isArray(fresh) ? fresh[0] : null;
    if (!asset) throw new Error("اختفى سجل الملف أثناء الرفع؛ توقف التنفيذ.");
  }
  return {
    ok: true,
    asset_id: assetId,
    title: clean(asset.title, 180),
    channel_id: asset.channel_id,
    status: clean(asset.status, 50),
    youtube_video_id: clean(asset.youtube_video_id, 20) || null,
    uploaded_bytes: Number(asset.uploaded_bytes || 0),
    total_bytes: totalBytes,
    chunks_uploaded_this_run: chunks.length,
    chunks,
    privacy_policy: "private_until_owner_confirms_publication"
  };
}
/**
 * Scheduled, allow-listed ZOZ Pro operator. It uses current production services
 * as tools, stores an audit record, and never publishes, changes privacy/metadata,
 * deletes temporary files, or performs arbitrary SQL/code supplied by a task.
 */ async function syncTikTokAnalyticsForAgent(ownerId, onlySlot) {
  const rows = await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&connection_status=eq.connected" + (onlySlot ? "&slot_key=eq." + encodeURIComponent(onlySlot) : "") + "&select=slot_key,display_name,handle,platform_user_id,scopes,token_expires_at,metadata,capabilities&order=slot_key.asc");
  const accounts = Array.isArray(rows) ? rows : [];
  const results = [];
  for (const ch of accounts){
    const slot = String(ch.slot_key || "");
    try {
      let creds = await db("rpc/zoz_pro_tiktok_get_credentials", {
        method: "POST",
        body: JSON.stringify({
          p_owner_id: ownerId,
          p_slot_key: slot
        })
      });
      if (!creds?.access_token) throw new Error("رمز TikTok غير متاح لهذا الحساب في Vault.");
      const expiresAt = Date.parse(String(ch.token_expires_at || ""));
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() + 2 * 60 * 60 * 1000 /* refresh 2h ahead: the 15-minute worker would otherwise almost never land inside the old 2-minute window */) {
        creds = await refreshTikTokGrant(ownerId, slot, ch, creds);
      }
      const basicFields = "open_id,display_name,avatar_url";
      const profileResponse = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=" + basicFields, {
        headers: {
          authorization: "Bearer " + creds.access_token
        },
        signal: AbortSignal.timeout(20000)
      });
      const profileData = await profileResponse.json().catch(()=>({}));
      if (!profileResponse.ok || profileData.error?.code !== "ok" || !profileData.data?.user) {
        throw new Error("فشلت قراءة بيانات TikTok الأساسية (HTTP " + profileResponse.status + "، " + clean(profileData.error?.code || "unknown", 80) + ").");
      }
      let profile = {
        ...profileData.data.user
      };
      let profileStatsAvailable = false;
      let profileStatsError = null;
      if (Array.isArray(ch.scopes) && ch.scopes.includes("user.info.stats")) {
        const statsResponse = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=follower_count,following_count,likes_count,video_count", {
          headers: {
            authorization: "Bearer " + creds.access_token
          },
          signal: AbortSignal.timeout(20000)
        });
        const statsData = await statsResponse.json().catch(()=>({}));
        if (statsResponse.ok && statsData.error?.code === "ok" && statsData.data?.user) {
          profile = {
            ...profile,
            ...statsData.data.user
          };
          profileStatsAvailable = true;
        } else {
          profileStatsError = "TikTok لم يمنح هذا التفويض قراءة إحصاءات الحساب (HTTP " + statsResponse.status + "، " + clean(statsData.error?.code || "scope_not_authorized", 80) + ").";
        }
      } else {
        profileStatsError = "صلاحية user.info.stats غير موجودة ضمن الصلاحيات المسجلة لهذا التفويض.";
      }
      let videos = [];
      if (Array.isArray(ch.scopes) && ch.scopes.includes("video.list")) {
        const videoFields = "id,title,video_description,duration,create_time,cover_image_url,share_url,view_count,like_count,comment_count,share_count";
        const videoResponse = await fetch("https://open.tiktokapis.com/v2/video/list/?fields=" + videoFields, {
          method: "POST",
          headers: {
            authorization: "Bearer " + creds.access_token,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            max_count: 20
          }),
          signal: AbortSignal.timeout(30000)
        });
        const videoData = await videoResponse.json().catch(()=>({}));
        if (!videoResponse.ok || videoData.error?.code !== "ok") {
          throw new Error("فشلت قراءة فيديوهات TikTok (HTTP " + videoResponse.status + "، " + clean(videoData.error?.code || "unknown", 80) + ").");
        }
        videos = Array.isArray(videoData.data?.videos) ? videoData.data.videos : [];
      }
      const capturedAt = new Date().toISOString();
      await db("zoz_pro_tiktok_analytics_snapshots", {
        method: "POST",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          owner_id: ownerId,
          slot_key: slot,
          platform_user_id: profile.open_id || ch.platform_user_id,
          profile,
          profile_stats_available: profileStatsAvailable,
          profile_stats_error: profileStatsError,
          videos,
          captured_at: capturedAt,
          source: "tiktok-display-api"
        })
      });
      const metadata = {
        ...ch.metadata || {},
        display_name: profile.display_name || ch.metadata?.display_name || ch.display_name,
        username: profile.username || ch.metadata?.username || null,
        avatar_url: profile.avatar_url || ch.metadata?.avatar_url || null,
        profile,
        last_analytics_sync: capturedAt,
        not_connected_yet: false
      };
      await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slot), {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          last_synced_at: capturedAt,
          metadata,
          updated_at: capturedAt
        })
      });
      results.push({
        ok: true,
        slot_key: slot,
        account: clean(profile.display_name || ch.display_name, 100),
        username: clean(profile.username || ch.handle, 100),
        follower_count: profileStatsAvailable ? Number(profile.follower_count || 0) : null,
        video_count: profileStatsAvailable ? Number(profile.video_count || 0) : null,
        profile_stats_available: profileStatsAvailable,
        profile_stats_error: profileStatsError,
        videos_read: videos.length,
        captured_at: capturedAt
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "فشل مزامنة TikTok.";
      if (/HTTP 401|access_token_invalid|invalid_grant|refresh token/i.test(message)) {
        await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slot), {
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
              last_auth_error: clean(message, 120),
              last_auth_error_at: new Date().toISOString()
            }
          })
        }).catch(()=>{});
      }
      results.push({
        ok: false,
        slot_key: slot,
        account: clean(ch.display_name || slot, 100),
        error: clean(message, 260)
      });
    }
  }
  return {
    ok: results.every((x)=>x.ok),
    checked: accounts.length,
    connected: accounts.length,
    accounts: results,
    reason: accounts.length ? null : "no_connected_tiktok_accounts"
  };
}
async function refreshTikTokGrant(ownerId, slot, ch, creds) {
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
async function analyzeTikTokAccount(ownerId, slotKey) {
  if (![
    "tiktok_1",
    "tiktok_2"
  ].includes(slotKey)) throw new Error("حساب TikTok غير صالح.");
  const sync = await syncTikTokAnalyticsForAgent(ownerId, slotKey);
  const syncedAccount = (Array.isArray(sync.accounts) ? sync.accounts : []).find((x)=>x.slot_key === slotKey);
  if (!syncedAccount?.ok) throw new Error(clean(syncedAccount?.error || "تعذرت مزامنة حساب TikTok.", 300));
  const accountRows = await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&platform=eq.tiktok&slot_key=eq." + encodeURIComponent(slotKey) + "&connection_status=eq.connected&select=slot_key,display_name,handle,platform_user_id,scopes,metadata,last_synced_at&limit=1");
  const account = Array.isArray(accountRows) ? accountRows[0] : null;
  if (!account) throw new Error("الحساب غير متصل أو غير مسجل لحساب المالك.");
  const snapshotRows = await db("zoz_pro_tiktok_analytics_snapshots?owner_id=eq." + encodeURIComponent(ownerId) + "&slot_key=eq." + encodeURIComponent(slotKey) + "&select=id,profile,videos,captured_at,source,profile_stats_available,profile_stats_error&order=captured_at.desc&limit=2");
  const latest = Array.isArray(snapshotRows) ? snapshotRows[0] : null;
  const previous = Array.isArray(snapshotRows) ? snapshotRows[1] : null;
  if (!latest) throw new Error("تمت مزامنة الحساب لكن لم تُحفظ لقطة تحليلات يمكن قراءتها.");
  const profile = latest.profile && typeof latest.profile === "object" ? latest.profile : {};
  const videos = Array.isArray(latest.videos) ? latest.videos : [];
  const profileStatsAvailable = latest.profile_stats_available === true || latest.profile_stats_available == null && Number.isFinite(Number(profile.video_count));
  const profileStatsError = clean(latest.profile_stats_error || "", 260);
  const profileVideoCount = profileStatsAvailable ? Math.max(0, Number(profile.video_count || 0)) : null;
  const noVideoSample = videos.length === 0 && profileStatsAvailable && profileVideoCount === 0;
  const emptyListWithProfileVideos = videos.length === 0 && profileStatsAvailable && Number(profileVideoCount) > 0;
  const emptyListStatsUnknown = videos.length === 0 && !profileStatsAvailable;
  const sum = (key)=>videos.reduce((n, video)=>n + Math.max(0, Number(video?.[key] || 0)), 0);
  const views = sum("view_count");
  const likes = sum("like_count");
  const comments = sum("comment_count");
  const shares = sum("share_count");
  const engagementRate = views > 0 ? Math.round((likes + comments + shares) / views * 10000) / 100 : null;
  const topVideos = videos.slice().sort((a, b)=>Number(b.view_count || 0) - Number(a.view_count || 0)).slice(0, 5).map((v)=>({
      id: clean(v?.id, 80),
      title: clean(v?.title || v?.video_description || "فيديو TikTok", 180),
      create_time: Number(v?.create_time || 0),
      duration: Number(v?.duration || 0),
      views: Number(v?.view_count || 0),
      likes: Number(v?.like_count || 0),
      comments: Number(v?.comment_count || 0),
      shares: Number(v?.share_count || 0),
      share_url: clean(v?.share_url, 500)
    }));
  const linkedYoutubeId = safeUrlId(account.metadata?.youtube_channel_id);
  let channelContext = null;
  if (linkedYoutubeId) {
    const channelRows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(ownerId) + "&channel_id=eq." + encodeURIComponent(linkedYoutubeId) + "&select=channel_id,display_name,channel_title,niche,target_audience,content_tone,content_pillars&limit=1");
    channelContext = Array.isArray(channelRows) ? channelRows[0] || null : null;
  }
  const accountName = clean(profile.display_name || account.display_name || (slotKey === "tiktok_1" ? "Hazem Now" : "Fekra"), 120);
  const username = clean(profile.username || account.handle || "", 100);
  const contextNiche = clean(channelContext?.niche || "", 300);
  const isFekra = slotKey === "tiktok_2" || /fekra|فكره|فِكره/i.test(accountName);
  let fallback;
  if (noVideoSample) {
    fallback = {
      diagnosis: "الحساب متصل ومزامنة TikTok ناجحة، لكن لا توجد فيديوهات منشورة أو متاحة في قائمة الحساب حتى الآن؛ لذلك لا توجد عينة أداء يمكن تقييمها. الأرقام الصفرية هنا تعني غياب المحتوى، لا ضعف أداء الفيديوهات.",
      strengths: [
        "التفويض والقراءة الأساسية للحساب يعملان بنجاح.",
        "صلاحية قراءة قائمة الفيديوهات موجودة؛ يمكن بدء تكوين خط أساس بمجرد نشر أول فيديو."
      ],
      risks: [
        "لا تتوفر عينة فيديوهات لقياس المشاهدات أو التفاعل أو المقارنة بين المنشورات.",
        ...contextNiche ? [] : [
          "هوية المحتوى والجمهور المستهدف لهذا الحساب تحتاج إلى تثبيت قبل اقتراح موضوعات تفصيلية."
        ]
      ],
      next_actions: [
        ...contextNiche ? [
          "إعداد أول ثلاثة فيديوهات قصيرة متسقة مع هوية القناة: " + contextNiche + "."
        ] : [
          "تثبيت مجال الحساب والجمهور المستهدف أولًا حتى لا ننشئ محتوى في اتجاه خاطئ."
        ],
        "تجهيز أول فيديو للمراجعة ثم إرساله إلى صندوق TikTok؛ النشر العام يظل بقرار المالك داخل التطبيق.",
        "إعادة المزامنة بعد أول نشر ثم تسجيل قراءة بعد 24–48 ساعة وقراءة أخرى عند 72 ساعة لبناء خط أساس."
      ],
      suggested_first_video: contextNiche ? isFekra ? "كيف تبني وكيل ذكاء اصطناعي عمليًا من هاتفك وبأدوات مجانية؟" : "أول فيديو تعريفي يشرح فائدة الحساب لجمهوره المستهدف." : "فيديو تعريفي قصير بعد تثبيت مجال الحساب والجمهور.",
      content_pillars: contextNiche ? [
        contextNiche,
        "تجارب تطبيقية قصيرة",
        "حلول وأدوات قابلة للتنفيذ"
      ] : [],
      confidence_notes: [
        "لا توجد فيديوهات في عينة TikTok الحالية؛ لا يمكن حساب متوسط المشاهدات أو معدل التفاعل."
      ]
    };
  } else if (emptyListWithProfileVideos) {
    fallback = {
      diagnosis: "ملف الحساب يعلن وجود " + profileVideoCount + " فيديو، لكن طلب قائمة الفيديوهات لم يُرجع عناصر في هذه القراءة؛ يلزم التحقق من نطاق البيانات أو صلاحية العرض قبل إصدار حكم أداء.",
      strengths: [
        "بيانات الملف الشخصي تصل من TikTok."
      ],
      risks: [
        "قائمة الفيديوهات فارغة رغم أن عداد الملف الشخصي أكبر من صفر؛ لم يتم تجاهل التعارض أو اعتباره ضعف أداء."
      ],
      next_actions: [
        "أعد مزامنة قائمة الفيديوهات وافحص صلاحية video.list ومدى إتاحة المنشورات عبر Display API.",
        "لا تنشئ توصيات أداء أو مقارنة قبل وصول عينة فيديوهات فعلية."
      ],
      suggested_first_video: null,
      content_pillars: contextNiche ? [
        contextNiche
      ] : [],
      confidence_notes: [
        "هناك تعارض بين عداد الفيديوهات في الملف الشخصي وقائمة الفيديوهات التي أعادها API."
      ]
    };
  } else if (emptyListStatsUnknown) {
    fallback = {
      diagnosis: "تمت قراءة بيانات الحساب الأساسية، لكن TikTok رفض صلاحية إحصاءات الملف الشخصي. لم تُرجع قائمة الفيديوهات عناصر في هذه المزامنة، لذلك لا يمكن الجزم بعدد فيديوهات الحساب أو تقييم أدائه.",
      strengths: [
        "اتصال الحساب وقراءة بياناته الأساسية يعملان."
      ],
      risks: [
        "صلاحية user.info.stats لم تُقبل من TikTok لهذا التفويض؛ أرقام المتابعين والإعجابات وعدد الفيديوهات غير متاحة."
      ],
      next_actions: [
        "التحقق من اعتماد user.info.stats في تطبيق TikTok Developer ثم إعادة تفويض الحسابين بهذه الصلاحية.",
        "إعادة مزامنة قائمة الفيديوهات بعد التأكد من video.list؛ لا تُعامل البيانات غير المتاحة كأصفار."
      ],
      suggested_first_video: null,
      content_pillars: contextNiche ? [
        contextNiche
      ] : [],
      confidence_notes: [
        profileStatsError || "بيانات إحصاءات الملف الشخصي غير متاحة في هذه القراءة."
      ]
    };
  } else {
    fallback = {
      diagnosis: "تتوفر عينة من " + videos.length + " فيديو في قائمة TikTok الحالية، ويمكن بدء المقارنة على أساس هذه العينة فقط؛ الأرقام لا تمثل بالضرورة كل تاريخ الحساب.",
      strengths: [
        "توجد منشورات يمكن ترتيبها حسب المشاهدات وقياس تفاعلها."
      ],
      risks: videos.length < 5 ? [
        "العينة صغيرة؛ تجنب تعميم النتائج قبل توفر منشورات أكثر."
      ] : [],
      next_actions: [
        "قارن أداء الفيديوهات المتقاربة في العمر والموضوع بدل مقارنة منشورات بأعمار مختلفة.",
        "استخدم الفيديو الأعلى مشاهدة لاستخراج زاوية متابعة جديدة دون تكرار المحتوى.",
        "استمر في نشر سلسلة متسقة ثم قِس التغير بعد 24–72 ساعة."
      ],
      suggested_first_video: topVideos[0]?.title || null,
      content_pillars: contextNiche ? [
        contextNiche
      ] : [],
      confidence_notes: [
        "التحليل مبني على أحدث قائمة فيديو أعادها TikTok، وعددها " + videos.length + "."
      ]
    };
  }
  const dataForModel = {
    account: {
      slot_key: slotKey,
      display_name: accountName,
      username,
      connection_status: account.connection_status,
      scopes: account.scopes || []
    },
    channel_context: channelContext ? {
      display_name: channelContext.display_name,
      niche: contextNiche,
      target_audience: clean(channelContext.target_audience, 200)
    } : null,
    profile: {
      follower_count: profileStatsAvailable ? Number(profile.follower_count || 0) : null,
      following_count: profileStatsAvailable ? Number(profile.following_count || 0) : null,
      likes_count: profileStatsAvailable ? Number(profile.likes_count || 0) : null,
      video_count: profileStatsAvailable ? profileVideoCount : null,
      stats_available: profileStatsAvailable,
      stats_error: profileStatsError
    },
    sample: {
      videos_returned: videos.length,
      views,
      likes,
      comments,
      shares,
      engagement_rate_percent: engagementRate,
      top_videos: topVideos
    },
    no_video_sample: noVideoSample,
    previous_snapshot_at: previous?.captured_at || null,
    captured_at: latest.captured_at
  };
  let analysis = fallback;
  let model = "tiktok-rule-based";
  const uniqueKeys = [
    ...new Set(GEMINI_KEYS)
  ];
  if (uniqueKeys.length) {
    const prompt = [
      "أنت محلل أداء وتشغيل لقنوات TikTok. حلل JSON فقط، ولا تخترع أي أرقام أو معلومات غير موجودة.",
      "أعد JSON بالمفاتيح diagnosis وstrengths وrisks وnext_actions وsuggested_first_video وcontent_pillars وconfidence_notes.",
      "مهم جدًا: إذا no_video_sample=true فهذه ليست نتيجة أداء ضعيف؛ إنها تعني عدم وجود فيديوهات في عينة الحساب. لا تصف الصفر بأنه فشل أو ضعف أو ركود، ولا تحسب معدل مشاهدة أو تفاعل. وجّه العمل إلى الإطلاق وتثبيت هوية الحساب وبناء أول عينة.",
      "إذا لم يوجد channel_context للحساب، لا تخمّن تخصصه؛ اذكر أن المجال والجمهور يحتاجان إلى تأكيد. لا تنشر ولا ترفع ولا تغيّر الحساب.",
      "اكتب بالعربية بخطوات عملية مختصرة. لا تضع أي أرقام إلا ما ورد في المدخلات.",
      JSON.stringify(dataForModel)
    ].join("\n");
    for (const key of uniqueKeys){
      try {
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=" + encodeURIComponent(key), {
          method: "POST",
          headers: {
            "content-type": "application/json"
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: prompt
                  }
                ]
              }
            ],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
              maxOutputTokens: 1200
            }
          }),
          signal: AbortSignal.timeout(18000)
        });
        const result = await response.json().catch(()=>({}));
        if (!response.ok) continue;
        const generated = String(result?.candidates?.[0]?.content?.parts?.map((p)=>p.text || "").join("\n") || "");
        const start = generated.indexOf("{"), end = generated.lastIndexOf("}");
        if (start < 0 || end <= start) continue;
        const parsed = JSON.parse(generated.slice(start, end + 1));
        const array = (value, backup, max = 5)=>(Array.isArray(value) ? value : backup).map((x)=>clean(x, 320)).filter(Boolean).slice(0, max);
        analysis = {
          diagnosis: clean(parsed.diagnosis, 900) || fallback.diagnosis,
          strengths: array(parsed.strengths, fallback.strengths),
          risks: array(parsed.risks, fallback.risks),
          next_actions: array(parsed.next_actions, fallback.next_actions, 6),
          suggested_first_video: clean(parsed.suggested_first_video, 300) || fallback.suggested_first_video,
          content_pillars: array(parsed.content_pillars, fallback.content_pillars),
          confidence_notes: array(parsed.confidence_notes, fallback.confidence_notes)
        };
        model = "gemini-3.5-flash-lite";
        break;
      } catch (_) {}
    }
  }
  // The no-video interpretation is a hard data rule, not a model preference.
  if (noVideoSample) {
    analysis.diagnosis = "الحساب متصل ومزامنة TikTok ناجحة، لكن لا توجد فيديوهات منشورة أو متاحة في قائمة الحساب حتى الآن؛ لذلك لا توجد عينة أداء يمكن تقييمها. الأرقام الصفرية هنا تعني غياب المحتوى، لا ضعف أداء الفيديوهات.";
    analysis.confidence_notes = [
      "لا توجد فيديوهات في عينة TikTok الحالية؛ لا يمكن حساب متوسط المشاهدات أو معدل التفاعل.",
      ...Array.isArray(analysis.confidence_notes) ? analysis.confidence_notes.slice(0, 3) : []
    ].slice(0, 4);
    analysis.risks = (Array.isArray(analysis.risks) ? analysis.risks : []).filter((x)=>!/ضعف الأداء|أداء ضعيف|ركود|فشل القناة/i.test(x)).slice(0, 5);
  }
  const workTitle = "خطة إطلاق TikTok — " + accountName;
  const objective = noVideoSample ? "بناء أول عينة محتوى لهذا الحساب المتصل؛ الأرقام الصفرية ناتجة عن عدم وجود فيديوهات منشورة وليست حكمًا على الأداء. تُجهز الخطة للمراجعة قبل التنفيذ." : "تحويل قراءة تحليلات TikTok إلى خطة محتوى قصيرة مبنية على عينة الفيديوهات الحالية، مع بقاء الرفع والنشر تحت موافقة المالك.";
  const spec = {
    platform: "tiktok",
    slot_key: slotKey,
    account_name: accountName,
    username,
    youtube_channel_id: linkedYoutubeId || null,
    linked_youtube_channel: channelContext ? {
      display_name: channelContext.display_name,
      niche: contextNiche
    } : null,
    snapshot_id: latest.id,
    captured_at: latest.captured_at,
    profile: dataForModel.profile,
    sample: dataForModel.sample,
    no_video_sample: noVideoSample,
    analysis,
    model,
    publication_policy: "owner_approval_required; upload_to_inbox_only"
  };
  const openRows = await db("zoz_pro_agent_work_items?owner_id=eq." + encodeURIComponent(ownerId) + "&kind=eq.content_project&status=in.(awaiting_owner_approval,approved,in_progress,blocked)" + "&select=id,title,status,spec&order=updated_at.desc&limit=100");
  const openItems = Array.isArray(openRows) ? openRows : [];
  const existing = openItems.find((item)=>item?.spec?.platform === "tiktok" && item?.spec?.slot_key === slotKey);
  const now = new Date().toISOString();
  const workPayload = {
    owner_id: ownerId,
    kind: "content_project",
    title: workTitle,
    objective: objective.slice(0, 3900),
    priority: noVideoSample ? 2 : 3,
    agent_decision: noVideoSample ? "اعتبر الأصفار غيابًا لعينة الفيديو؛ جهز مسار إطلاق ومراجعة، ولا تصدر تقييم أداء." : "حلل عينة الفيديوهات الحالية واقترح خطوات تحسين مبنية على المقاييس المتاحة.",
    expected_outcome: "خطة عمل للحساب ومحتوى أولي قابل للمراجعة، دون نشر عام تلقائي.",
    spec,
    next_actions: analysis.next_actions,
    approval_required: true,
    source_channel_id: linkedYoutubeId || null,
    created_by: "zoz-pro-agent",
    updated_at: now
  };
  let workItem = null;
  if (existing?.id) {
    const updated = await db("zoz_pro_agent_work_items?id=eq." + encodeURIComponent(String(existing.id)) + "&owner_id=eq." + encodeURIComponent(ownerId), {
      method: "PATCH",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        ...workPayload,
        status: existing.status
      })
    });
    workItem = Array.isArray(updated) ? updated[0] : null;
  } else {
    const inserted = await db("zoz_pro_agent_work_items", {
      method: "POST",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        ...workPayload,
        status: "awaiting_owner_approval"
      })
    });
    workItem = Array.isArray(inserted) ? inserted[0] : null;
  }
  if (!workItem?.id) throw new Error("تم التحليل لكن لم تؤكد قاعدة البيانات حفظ خطة العمل.");
  return {
    ok: true,
    slot_key: slotKey,
    account: {
      display_name: accountName,
      username,
      connection_status: account.connection_status
    },
    sync: syncedAccount,
    data: dataForModel,
    no_video_sample: noVideoSample,
    analysis,
    model,
    work_item: {
      id: workItem.id,
      title: workItem.title,
      status: workItem.status
    },
    note: noVideoSample ? "لا توجد فيديوهات للتحليل بعد؛ تم تسجيل خطة إطلاق بدل تقييم أداء غير ممكن." : "تم تحليل أحدث عينة فيديو وحفظ خطة العمل للمراجعة."
  };
}
async function autonomousRun(req, user, body) {
  const token = req.headers.get("x-zoz-autopilot-token") || "";
  if (!token) return fail("الطلب الآلي يحتاج تفويض الجدولة الداخلي.", 401);
  const startedAt = new Date().toISOString();
  let runId = "";
  let loadedMemory = null;
  try {
    loadedMemory = await loadAgentMemory(user.id);
  } catch (_) {
    loadedMemory = null;
  }
  try {
    const runRows = await db("zoz_pro_automation_runs", {
      method: "POST",
      headers: {
        prefer: "return=representation"
      },
      body: JSON.stringify({
        workflow: "zoz_pro_agent_autonomous_worker",
        channel_id: TARGET_CHANNEL_ID,
        status: "running",
        started_at: startedAt,
        details: {
          actor: "zoz-pro-agent",
          execution_mode: body?.scheduled ? "scheduled" : "internal_test",
          owner_id: user.id,
          tool_policy: "allow-listed, no public publishing"
        }
      })
    });
    runId = String(runRows?.[0]?.id || "");
    // Keep a durable resume pointer and monitor the local KDP inventory on every server-side scheduled cycle.
    // This does not connect to Amazon; it inspects records and reports already stored in production.
    let backgroundBooksMonitor = {
      ok: false,
      reason: "not_run"
    };
    let backgroundBooksMonitorError = "";
    let previousCheckpoint = null;
    try {
      const bookState = await monitorBooks(user.id);
      backgroundBooksMonitor = {
        ok: true,
        checked_at: bookState.checked_at,
        books_seen: bookState.books_seen,
        performance_snapshots: bookState.performance_snapshots,
        needs_report_count: bookState.needs_report_count,
        latest_report_at: bookState.latest_report_at,
        direct_kdp_connection: bookState.direct_kdp_connection,
        alert_count: Array.isArray(bookState.alerts) ? bookState.alerts.length : 0,
        data_note: bookState.data_note
      };
    } catch (error) {
      backgroundBooksMonitorError = clean(error instanceof Error ? error.message : "تعذر فحص سجل الكتب.", 250);
      backgroundBooksMonitor = {
        ok: false,
        error: backgroundBooksMonitorError
      };
    }
    try {
      const priorRows = await db("zoz_pro_automation_runs?workflow=eq.zoz_pro_agent_autonomous_worker&id=neq." + encodeURIComponent(runId) + "&details->>owner_id=eq." + encodeURIComponent(user.id) + "&status=in.(succeeded,partial,failed)&select=id,status,started_at,finished_at,details&order=started_at.desc&limit=1");
      const prior = Array.isArray(priorRows) ? priorRows[0] : null;
      if (prior) {
        previousCheckpoint = {
          run_id: prior.id,
          status: prior.status,
          started_at: prior.started_at,
          finished_at: prior.finished_at,
          channels_checked: prior.details?.channels_checked ?? null,
          channels_succeeded: prior.details?.channels_succeeded ?? null,
          content_draft_created: prior.details?.content_draft_created ?? null,
          book_monitoring: prior.details?.book_monitoring ?? null,
          next_resume_hint: "Continue from this persisted run record; inspect failures/blockers before repeating work."
        };
      }
    } catch (_) {
      previousCheckpoint = {
        available: false,
        reason: "previous_run_lookup_failed"
      };
    }
    // Owner cost policy: do not spend vidIQ credits in unattended cycles.
    // Research can be run later only through a separately approved, owner-requested action.
    const backgroundVidiqStatus = {
      ok: true,
      configured: false,
      connected: false,
      credits_remaining: 0,
      reason: "disabled_by_owner_cost_policy"
    };
    const availableVidiqCredits = 0;
    // Create grounded, low-risk tasks from live production state, then execute them using the tool allow-list.
    const toolPlan = await planAutonomousTasks(user, loadedMemory?.content || null, availableVidiqCredits);
    const approvedTasks = await executeApprovedAgentTasks(user, token);
    let privateUploadProgress = {
      ok: true,
      skipped: true,
      reason: "not_attempted"
    };
    try {
      privateUploadProgress = await advanceApprovedYouTubeUpload(token, user.id);
    } catch (error) {
      privateUploadProgress = {
        ok: false,
        error: clean(error instanceof Error ? error.message : "تعذر تقدم الرفع الخاص.", 300)
      };
    }
    const channelRows = await db("zoz_pro_managed_channels?owner_id=eq." + encodeURIComponent(user.id) + "&is_active=eq.true&select=channel_id,display_name,channel_title,niche,connection_status,last_synced_at&order=display_name.asc");
    const channels = (Array.isArray(channelRows) ? channelRows : []).slice().sort((a, b)=>Number(String(b.channel_id) === TARGET_CHANNEL_ID) - Number(String(a.channel_id) === TARGET_CHANNEL_ID));
    const results = [];
    const failures = [];
    let tiktokAnalytics = {
      ok: true,
      checked: 0,
      connected: 0,
      accounts: [],
      reason: "not_run"
    };
    try {
      tiktokAnalytics = await syncTikTokAnalyticsForAgent(user.id);
      if (!tiktokAnalytics.ok) {
        for (const account of (Array.isArray(tiktokAnalytics.accounts) ? tiktokAnalytics.accounts : []).filter((x)=>!x.ok)){
          failures.push({
            tool: "tiktok.analytics_sync",
            slot_key: account.slot_key,
            error: account.error
          });
        }
      }
    } catch (error) {
      tiktokAnalytics = {
        ok: false,
        checked: 0,
        connected: 0,
        accounts: [],
        error: clean(error instanceof Error ? error.message : "تعذر مزامنة TikTok.", 260)
      };
      failures.push({
        tool: "tiktok.analytics_sync",
        error: tiktokAnalytics.error
      });
    }
    if (backgroundBooksMonitorError) failures.push({
      tool: "monitorBooks",
      error: backgroundBooksMonitorError
    });
    if (!toolPlan?.ok) failures.push({
      tool: "planAutonomousTasks",
      error: clean(toolPlan?.error, 300)
    });
    let contentDraftCreated = approvedTasks.some((x)=>x.operation === "create_draft" && x.status === "completed");
    for (const ch of channels.slice(0, 10)){
      const channelId = safeUrlId(ch.channel_id);
      if (!channelId) continue;
      const result = {
        channel_id: channelId,
        channel: clean(ch.display_name || ch.channel_title, 140),
        connection_status: clean(ch.connection_status || "unknown", 40),
        tools: []
      };
      try {
        const liveRows = await db("zoz_pro_managed_channel_live_status?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&select=captured_at,last_attempt_at,last_error&limit=1");
        const live = Array.isArray(liveRows) ? liveRows[0] : null;
        const liveMs = Date.parse(String(live?.captured_at || ""));
        const liveAgeMinutes = Number.isFinite(liveMs) ? Math.max(0, Math.round((Date.now() - liveMs) / 60000)) : null;
        result.live_age_minutes = liveAgeMinutes;
        if (liveAgeMinutes === null || liveAgeMinutes > 90) {
          // Try official OAuth refresh even when cached status says needs_reconnect.
          // The analytics endpoint refreshes valid tokens and persists needs_reconnect when Google rejects them.
          try {
            const endDate = utcDay(-1);
            const startDate = utcDay(-28);
            const synced = await callAnalyticsTool(token, "managed_channel_sync", {
              channel_id: channelId,
              start_date: startDate,
              end_date: endDate
            });
            result.tools.push({
              tool: "managed_channel_sync",
              status: "executed",
              video_count: Number(synced.video_count || 0),
              connection_status: "connected"
            });
          } catch (error) {
            const message = clean(error instanceof Error ? error.message : "تعذرت مزامنة القناة.", 300);
            result.tools.push({
              tool: "managed_channel_sync",
              status: "failed",
              previous_connection_status: clean(ch.connection_status || "unknown", 40),
              error: message
            });
            failures.push({
              channel_id: channelId,
              tool: "managed_channel_sync",
              error: message
            });
          }
        } else {
          result.tools.push({
            tool: "managed_channel_sync",
            status: "skipped_fresh_data",
            live_age_minutes: liveAgeMinutes,
            connection_status: clean(ch.connection_status || "unknown", 40)
          });
        }
        // Reconcile in-progress uploads, but never publish or archive them automatically.
        const processingRows = await db("zoz_pro_video_intake_assets?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&status=in.(processing,ready_to_publish)&select=id,title,original_filename&order=updated_at.asc&limit=2");
        for (const asset of Array.isArray(processingRows) ? processingRows : []){
          try {
            const checked = await callAnalyticsTool(token, "intake_check_processing", {
              asset_id: asset.id
            });
            result.tools.push({
              tool: "intake_check_processing",
              asset_id: asset.id,
              status: "executed",
              resulting_status: clean(checked.status || checked.processing_status || "checked", 50)
            });
          } catch (error) {
            const message = clean(error instanceof Error ? error.message : "تعذر فحص الفيديو.", 300);
            result.tools.push({
              tool: "intake_check_processing",
              asset_id: asset.id,
              status: "failed",
              error: message
            });
            failures.push({
              channel_id: channelId,
              asset_id: asset.id,
              error: message
            });
          }
        }
        const isKidsUnverified = String(ch.niche || "").includes("وجهة القناة قيد التحقق");
        result.content_policy = isKidsUnverified ? "hold_unverified_channel" : "drafts_only";
        if (!isKidsUnverified) {
          const recentSince = new Date(Date.now() - 20 * 3600000).toISOString();
          const recentScripts = await db("zoz_pro_content_scripts?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&created_at=gte." + encodeURIComponent(recentSince) + "&select=id,title,created_at&order=created_at.desc&limit=1");
          const hasRecentScript = Array.isArray(recentScripts) && recentScripts.length > 0;
          result.recent_script_exists = hasRecentScript;
          if (!hasRecentScript && !contentDraftCreated) {
            const today = utcDay();
            const legacyCalendar = channelId === TARGET_CHANNEL_ID;
            let calendarRows = [];
            if (legacyCalendar) {
              const legacyRows = await db("zoz_pro_content_calendar?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&status=eq.draft&planned_date=gte." + encodeURIComponent(today) + "&select=id,planned_date,working_title&order=planned_date.asc,sequence_no.asc&limit=40");
              calendarRows = Array.isArray(legacyRows) ? legacyRows : [];
            }
            if (!calendarRows.length) {
              const managedRows = await db("zoz_pro_managed_channel_content_calendar?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&status=eq.draft&planned_date=gte." + encodeURIComponent(today) + "&select=id,planned_date,working_title&order=planned_date.asc,sequence_no.asc&limit=40");
              calendarRows = Array.isArray(managedRows) ? managedRows : [];
            }
            if (!calendarRows.length) {
              try {
                await callAnalyticsTool(token, "managed_channel_calendar_generate", {
                  channel_id: channelId
                });
                result.tools.push({
                  tool: "managed_channel_calendar_generate",
                  status: "executed"
                });
                const managedRows = await db("zoz_pro_managed_channel_content_calendar?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&status=eq.draft&planned_date=gte." + encodeURIComponent(today) + "&select=id,planned_date,working_title&order=planned_date.asc,sequence_no.asc&limit=40");
                calendarRows = Array.isArray(managedRows) ? managedRows : [];
              } catch (error) {
                const message = clean(error instanceof Error ? error.message : "تعذر إنشاء تقويم محتوى.", 300);
                result.tools.push({
                  tool: "managed_channel_calendar_generate",
                  status: "failed",
                  error: message
                });
                failures.push({
                  channel_id: channelId,
                  tool: "managed_channel_calendar_generate",
                  error: message
                });
              }
            }
            const normalizeCalendarTopic = (value)=>String(value || "").trim().toLocaleLowerCase("ar").replace(/[؟?!.,،؛:]+/g, "").replace(/\s+/g, " ");
            const existingScriptRows = await db("zoz_pro_content_scripts?owner_id=eq." + encodeURIComponent(user.id) + "&channel_id=eq." + encodeURIComponent(channelId) + "&select=id,topic,calendar_id&order=created_at.desc&limit=300");
            const existingScripts = Array.isArray(existingScriptRows) ? existingScriptRows : [];
            const candidate = calendarRows.find((item)=>{
              const titleKey = normalizeCalendarTopic(item?.working_title);
              if (titleKey.length < 8) return false;
              return !existingScripts.some((script)=>item?.id && script?.calendar_id && String(script.calendar_id) === String(item.id) || normalizeCalendarTopic(script?.topic) === titleKey);
            });
            const duplicateCalendarItems = calendarRows.length > 0 && !candidate;
            if (candidate && clean(candidate.working_title, 240).length >= 8 && !contentDraftCreated) {
              try {
                const made = await callAnalyticsTool(token, "studio_generate", {
                  channel_id: channelId,
                  topic: clean(candidate.working_title, 240),
                  ...legacyCalendar && candidate.id ? {
                    calendar_id: candidate.id
                  } : {},
                  mode: "short",
                  duration_seconds: 45
                });
                if (made?.script || made?.ok) {
                  contentDraftCreated = true;
                  result.draft = {
                    status: "created_for_review",
                    title: clean(made.script?.title || candidate.working_title, 180),
                    method: clean(made.script_engine || made.method || made.script?.generation_method || "unknown", 80)
                  };
                  result.tools.push({
                    tool: "studio_generate",
                    status: "executed",
                    output: "draft_saved_not_published"
                  });
                } else {
                  result.draft = {
                    status: "failed",
                    error: "لم يرجع مولّد المحتوى مسودة قابلة للحفظ."
                  };
                }
              } catch (error) {
                const message = clean(error instanceof Error ? error.message : "تعذر إنشاء المسودة.", 300);
                result.draft = {
                  status: "failed",
                  error: message
                };
                failures.push({
                  channel_id: channelId,
                  tool: "studio_generate",
                  error: message
                });
              }
            } else if (!candidate && duplicateCalendarItems) {
              result.draft = {
                status: "skipped_duplicate_calendar_topics",
                existing_script_count: existingScripts.length
              };
              result.tools.push({
                tool: "studio_generate",
                status: "skipped",
                reason: "calendar_topic_already_has_a_saved_script"
              });
            } else if (!candidate) {
              result.draft = {
                status: "skipped_no_calendar_item"
              };
            } else {
              result.draft = {
                status: hasRecentScript ? "skipped_recent_script" : "skipped_draft_limit"
              };
            }
          } else {
            result.draft = {
              status: hasRecentScript ? "skipped_recent_script" : "skipped_draft_limit"
            };
          }
        } else {
          result.draft = {
            status: "held_until_channel_niche_verified"
          };
        }
        result.ok = !result.tools.some((tool)=>tool.status === "failed");
        result.analytics_sync_status = result.tools.find((tool)=>tool.tool === "managed_channel_sync")?.status || "not_attempted";
      } catch (error) {
        const message = clean(error instanceof Error ? error.message : "تعذر تنفيذ دورة أدوات القناة.", 350);
        result.ok = false;
        result.error = message;
        failures.push({
          channel_id: channelId,
          error: message
        });
      }
      results.push(result);
    }
    let publicPublishApprovals = {
      checked: 0,
      tasks: []
    };
    try {
      publicPublishApprovals = await queuePublicPublishApprovals(user.id);
    } catch (publishQueueError) {
      failures.push({
        tool: "youtube.public_publish_approval_queue",
        error: clean(publishQueueError instanceof Error ? publishQueueError.message : "تعذر إنشاء مهام موافقة النشر.", 250)
      });
    }
    // Do not consume external Flow generation quota in unattended runs.
    // Owner-requested scenes are prepared as drafts and wait for an explicit production action.
    let androidDeviceDispatch = {
      status: "paused_for_owner_requested_generation",
      channels: [],
      reason: "owner_cost_policy_no_unattended_flow_generation"
    };
    // Use the language model for strategic analysis at most once every six hours.
    let aiAnalysis = {
      used: false,
      reason: "throttled_or_not_due"
    };
    try {
      const recentWorkerRuns = await db("zoz_pro_automation_runs?workflow=eq.zoz_pro_agent_autonomous_worker&status=eq.succeeded" + "&select=started_at,details&order=started_at.desc&limit=8");
      const recentAiRun = (Array.isArray(recentWorkerRuns) ? recentWorkerRuns : []).find((x)=>x?.details?.ai_analysis_done === true && Date.parse(String(x.started_at || "")) > Date.now() - 6 * 3600000);
      if (!recentAiRun) {
        const analysisTarget = channels.filter((ch)=>!String(ch.niche || "").includes("وجهة القناة قيد التحقق")).slice().sort((a, b)=>Date.parse(String(a.last_synced_at || "")) - Date.parse(String(b.last_synced_at || "")))[0];
        const mainChannel = await getChannel(user.id, safeUrlId(analysisTarget?.channel_id) || TARGET_CHANNEL_ID);
        const state = await inspectData(user.id, mainChannel);
        const computed = await modelAnalysis(state, loadedMemory?.content || null);
        aiAnalysis = {
          used: true,
          model: computed.model,
          diagnosis: clean(computed.analysis?.diagnosis, 800),
          next_actions: (Array.isArray(computed.analysis?.next_actions) ? computed.analysis.next_actions : []).map((x)=>clean(x, 300)).filter(Boolean).slice(0, 6),
          confidence_notes: (Array.isArray(computed.analysis?.confidence_notes) ? computed.analysis.confidence_notes : []).map((x)=>clean(x, 220)).filter(Boolean).slice(0, 4)
        };
      }
    } catch (error) {
      aiAnalysis = {
        used: false,
        error: clean(error instanceof Error ? error.message : "تعذر التحليل الذكي.", 250)
      };
      failures.push({
        tool: "modelAnalysis",
        error: aiAnalysis.error
      });
    }
    const allFailures = [
      ...failures,
      ...privateUploadProgress?.ok === false ? [
        {
          tool: "private_upload_progress",
          error: privateUploadProgress.error
        }
      ] : [],
      ...approvedTasks.filter((x)=>x.status === "blocked").map((x)=>({
          task_id: x.id,
          tool: x.operation,
          error: x.error || x.reason || "task_blocked"
        }))
    ];
    const details = {
      actor: "zoz-pro-agent",
      owner_id: user.id,
      scheduled: Boolean(body?.scheduled),
      channels_checked: results.length,
      channels_succeeded: results.filter((x)=>{
        const sync = (Array.isArray(x.tools) ? x.tools : []).find((tool)=>tool.tool === "managed_channel_sync");
        return sync?.status === "executed" || sync?.status === "skipped_fresh_data" && x.connection_status === "connected";
      }).length,
      channels_failed: results.filter((x)=>(Array.isArray(x.tools) ? x.tools : []).some((tool)=>tool.tool === "managed_channel_sync" && tool.status === "failed")).length,
      channels_operations_succeeded: results.filter((x)=>x.ok).length,
      content_draft_created: contentDraftCreated,
      tool_plan: toolPlan,
      tool_planner_model_used: Boolean(toolPlan?.model_used),
      previous_checkpoint: previousCheckpoint,
      durable_memory_used_for_planning: Boolean(loadedMemory?.content),
      prior_durable_memory: loadedMemory ? {
        updated_at: loadedMemory.updated_at,
        notion_sync_status: loadedMemory.notion_sync_status,
        content: loadedMemory.content
      } : null,
      book_monitoring: backgroundBooksMonitor,
      tiktok_analytics: tiktokAnalytics,
      approved_tasks_seen: approvedTasks.length,
      approved_tasks: approvedTasks,
      private_upload_progress: privateUploadProgress,
      vidiq_status: backgroundVidiqStatus,
      android_device_dispatch: androidDeviceDispatch,
      public_publish_approval_queue: publicPublishApprovals,
      channels: results,
      failures: allFailures,
      ai_analysis_done: Boolean(aiAnalysis.used),
      ai_analysis: aiAnalysis,
      safety: {
        public_publish: false,
        privacy_changes: false,
        metadata_edits: false,
        temporary_file_deletion: false,
        kids_channel_content_generation: false,
        task_execution: "owner-approved and allow-listed operations only"
      }
    };
    const finalStatus = allFailures.length ? results.some((x)=>x.ok) || approvedTasks.some((x)=>x.status === "completed") || privateUploadProgress?.ok ? "partial" : "failed" : "succeeded";
    if (runId) {
      await db("zoz_pro_automation_runs?id=eq." + encodeURIComponent(runId), {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          status: finalStatus,
          finished_at: new Date().toISOString(),
          details
        })
      });
    }
    let durableMemory = {
      saved: false,
      error: "not_attempted"
    };
    try {
      durableMemory = await saveAgentMemory(user.id, runId, {
        last_run_id: runId,
        last_run_status: finalStatus,
        last_run_started_at: startedAt,
        last_run_finished_at: new Date().toISOString(),
        channels_checked: results.length,
        channels_succeeded: results.filter((x)=>x.ok).length,
        channels_failed: results.filter((x)=>!x.ok).length,
        content_draft_created: contentDraftCreated,
        previous_checkpoint: previousCheckpoint,
        book_monitoring: backgroundBooksMonitor,
        tiktok_analytics: tiktokAnalytics,
        failures: allFailures,
        next_resume_hint: "Load this primary_checkpoint and inspect latest automation run before planning new work.",
        notion_sync_status: "not_configured"
      });
    } catch (error) {
      durableMemory = {
        saved: false,
        error: clean(error instanceof Error ? error.message : "memory_save_failed", 240)
      };
    }
    details.durable_memory = durableMemory;
    try {
      if (runId) await db("zoz_pro_automation_runs?id=eq." + encodeURIComponent(runId), {
        method: "PATCH",
        headers: {
          prefer: "return=minimal"
        },
        body: JSON.stringify({
          details
        })
      });
    } catch (_) {}
    return json({
      ok: finalStatus !== "failed",
      action: "autonomous_run",
      workflow: "zoz_pro_agent_autonomous_worker",
      completed_at: new Date().toISOString(),
      status: finalStatus,
      channels_checked: results.length,
      channels_succeeded: results.filter((x)=>{
        const sync = (Array.isArray(x.tools) ? x.tools : []).find((tool)=>tool.tool === "managed_channel_sync");
        return sync?.status === "executed" || sync?.status === "skipped_fresh_data" && x.connection_status === "connected";
      }).length,
      channels_failed: results.filter((x)=>(Array.isArray(x.tools) ? x.tools : []).some((tool)=>tool.tool === "managed_channel_sync" && tool.status === "failed")).length,
      channels_operations_succeeded: results.filter((x)=>x.ok).length,
      tools_executed: results.reduce((n, x)=>n + (Array.isArray(x.tools) ? x.tools.filter((t)=>t.status === "executed").length : 0), 0),
      content_draft_created: contentDraftCreated,
      tool_plan: toolPlan,
      durable_memory_used_for_planning: Boolean(loadedMemory?.content),
      previous_checkpoint: previousCheckpoint,
      book_monitoring: backgroundBooksMonitor,
      tiktok_analytics: tiktokAnalytics,
      durable_memory: durableMemory,
      approved_tasks: approvedTasks,
      private_upload_progress: privateUploadProgress,
      ai_analysis: aiAnalysis,
      channels: results,
      failures: allFailures,
      safety: details.safety
    });
  } catch (error) {
    const message = clean(error instanceof Error ? error.message : "تعذر إكمال التشغيل الذاتي.", 400);
    if (runId) await db("zoz_pro_automation_runs?id=eq." + encodeURIComponent(runId), {
      method: "PATCH",
      headers: {
        prefer: "return=minimal"
      },
      body: JSON.stringify({
        status: "failed",
        finished_at: new Date().toISOString(),
        details: {
          error: message,
          actor: "zoz-pro-agent"
        }
      })
    }).catch(()=>null);
    return fail(message, 502);
  }
}
async function monitorBooks(userId) {
  const f = "owner_id=eq." + encodeURIComponent(userId);
  const [br, sr, er] = await Promise.all([
    db("zoz_pro_books?" + f + "&select=id,title,subtitle,author,format,marketplace,asin,kdp_status,price_amount,price_currency,product_url,status_source,last_verified_at,next_review_at,updated_at,notes&order=updated_at.desc&limit=200"),
    db("zoz_pro_book_snapshots?" + f + "&select=id,book_id,observed_at,period_start,period_end,units_sold,pages_read,orders_count,royalties_amount,royalties_currency,refunds_count,ad_spend_amount,source,notes&order=observed_at.desc&limit=500"),
    db("zoz_pro_book_agent_events?" + f + "&status=eq.open&select=id,book_id,event_type,severity,title,detail,created_at&order=created_at.desc&limit=200")
  ]);
  const books = Array.isArray(br) ? br : [], snaps = Array.isArray(sr) ? sr : [], events = Array.isArray(er) ? er : [];
  const latest = new Map();
  for (const s of snaps){
    const id = String(s.book_id || "");
    if (id && !latest.has(id)) latest.set(id, s);
  }
  const now = Date.now(), alerts = [], resolvedEventIds = new Set();
  for (const b of books){
    const s = latest.get(String(b.id)), age = s && Number.isFinite(Date.parse(String(s.observed_at || ""))) ? Math.floor((now - Date.parse(String(s.observed_at))) / 86400000) : null;
    const oldMissing = events.filter((e)=>String(e.book_id || "") === String(b.id) && e.event_type === "sales_report_missing");
    if (s && age !== null && age < 30) {
      for (const e of oldMissing){
        const changed = await db("zoz_pro_book_agent_events?id=eq." + encodeURIComponent(String(e.id)) + "&owner_id=eq." + encodeURIComponent(userId) + "&status=eq.open", {
          method: "PATCH",
          headers: {
            prefer: "return=representation"
          },
          body: JSON.stringify({
            status: "resolved",
            resolved_at: new Date().toISOString(),
            detail: "تم تسجيل تقرير KDP للفترة " + String(s.period_start || "غير محددة") + " إلى " + String(s.period_end || "غير محددة") + "؛ لا يعود تنبيه غياب التقرير مطلوبًا لهذه اللقطة."
          })
        });
        if (Array.isArray(changed) && changed.length) resolvedEventIds.add(String(e.id));
      }
    } else if (!oldMissing.length) {
      const title = "تقرير مبيعات/عوائد KDP غير مسجل — " + clean(b.title, 120);
      const detail = !s ? "لا توجد لقطة مبيعات أو عوائد محفوظة لهذا الكتاب. أدخل بيانات تقرير KDP موثوق قبل تحليل الأداء." : "آخر لقطة بيانات أقدم من 30 يومًا؛ حدّثها بتقرير KDP جديد.";
      await db("zoz_pro_book_agent_events", {
        method: "POST",
        headers: {
          prefer: "return:minimal"
        },
        body: JSON.stringify({
          owner_id: userId,
          book_id: b.id,
          event_type: "sales_report_missing",
          severity: "warning",
          source: "zoz-pro-agent",
          title,
          detail,
          evidence: {
            last_report_at: s?.observed_at || null,
            age_days: age,
            status_source: b.status_source
          },
          status: "open",
          approval_required: false
        })
      });
      alerts.push({
        book_id: b.id,
        event_type: "sales_report_missing",
        severity: "warning",
        title,
        detail
      });
    }
    const verified = Date.parse(String(b.last_verified_at || ""));
    if (b.status_source === "owner_record" && (!Number.isFinite(verified) || now - verified > 30 * 86400000)) alerts.push({
      book_id: b.id,
      event_type: "status_needs_verification",
      severity: "watch",
      title: "حالة النشر تحتاج تحققًا مباشرًا — " + clean(b.title, 100),
      detail: "الحالة الحالية من سجل سابق وليست قراءة حية من KDP."
    });
  }
  const remainingEvents = events.filter((e)=>!resolvedEventIds.has(String(e.id)));
  const byStatus = books.reduce((a, b)=>{
    const k = clean(b.kdp_status, 30) || "unknown";
    a[k] = (a[k] || 0) + 1;
    return a;
  }, {});
  const latestReport = snaps[0] || null;
  const latestPerBook = books.map((b)=>latest.get(String(b.id))).filter(Boolean);
  const royaltyRows = latestPerBook.filter((s)=>s.royalties_amount !== null && s.royalties_amount !== undefined && Number.isFinite(Number(s.royalties_amount)));
  const latestUnits = latestPerBook.reduce((n, s)=>n + (Number.isFinite(Number(s.units_sold)) ? Number(s.units_sold) : 0), 0);
  const latestRoyalties = royaltyRows.reduce((n, s)=>n + Number(s.royalties_amount), 0);
  const needsReport = books.filter((b)=>{
    const s = latest.get(String(b.id));
    const age = s && Number.isFinite(Date.parse(String(s.observed_at || ""))) ? Math.floor((now - Date.parse(String(s.observed_at))) / 86400000) : null;
    return !s || age === null || age >= 30;
  }).length;
  return {
    ok: true,
    section: "books_and_amazon",
    checked_at: new Date().toISOString(),
    books_seen: books.length,
    by_status: byStatus,
    books: books.map((book)=>({
        ...book,
        latest_report: latest.get(String(book.id)) || null
      })),
    performance_snapshots: snaps.length,
    latest_report: latestReport,
    latest_report_at: latestReport?.observed_at || null,
    total_units_in_saved_snapshots: latestUnits,
    total_royalties_in_saved_snapshots: royaltyRows.length ? Number(latestRoyalties.toFixed(2)) : null,
    royalty_records_with_amount: royaltyRows.length,
    latest_per_book_snapshot_count: latestPerBook.length,
    needs_report_count: needsReport,
    alerts: [
      ...alerts,
      ...remainingEvents
    ].slice(0, 100),
    direct_kdp_connection: "not_configured",
    data_note: "لا توجد قراءة مباشرة من KDP. الأرقام تعكس أحدث لقطة محفوظة لكل كتاب؛ العائدات لا تظهر كصفر إلا إذا سجل التقرير صراحةً صفرًا. استخدم تقرير KDP رسميًا أو إدخال المالك؛ لا تُخمن المبيعات أو العوائد."
  };
}
async function recordBookSnapshot(userId, body) {
  const bookId = clean(body?.book_id, 40);
  if (!/^[0-9a-f-]{36}$/i.test(bookId)) throw new Error("اختر كتابًا صالحًا.");
  const owned = await db("zoz_pro_books?id=eq." + encodeURIComponent(bookId) + "&owner_id=eq." + encodeURIComponent(userId) + "&select=id,title&limit=1");
  if (!Array.isArray(owned) || !owned[0]) throw new Error("الكتاب غير موجود ضمن سجل مالك ZOZ Pro.");
  const num = (v, integer = false)=>{
    if (v === "" || v === null || v === undefined) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || integer && (!Number.isInteger(n) || n < 0)) throw new Error("تحتوي بيانات التقرير على رقم غير صالح.");
    return n;
  };
  const start = body?.period_start ? String(body.period_start).slice(0, 10) : null, end = body?.period_end ? String(body.period_end).slice(0, 10) : null;
  if (start && !/^\\d{4}-\\d{2}-\\d{2}$/.test(start)) throw new Error("تاريخ بداية التقرير غير صالح.");
  if (end && !/^\\d{4}-\\d{2}-\\d{2}$/.test(end)) throw new Error("تاريخ نهاية التقرير غير صالح.");
  const units = num(body?.units_sold, true), royalties = num(body?.royalties_amount), pages = num(body?.pages_read, true);
  if (units === null && royalties === null && pages === null) throw new Error("أدخل المبيعات أو العوائد أو صفحات القراءة من تقرير موثوق.");
  const reportSource = body?.source === "kdp_report_import" ? "kdp_report_import" : "owner_entry";
  const fingerprint = reportSource === "kdp_report_import" ? clean(body?.file_fingerprint, 100) : "";
  if (reportSource === "kdp_report_import" && !fingerprint) throw new Error("بصمة ملف التقرير مطلوبة لمنع الاستيراد المكرر.");
  if (fingerprint) {
    const prior = await db("zoz_pro_book_snapshots?owner_id=eq." + encodeURIComponent(userId) + "&book_id=eq." + encodeURIComponent(bookId) + "&source=eq.kdp_report_import&raw_metrics->>file_fingerprint=eq." + encodeURIComponent(fingerprint) + "&select=id&limit=1");
    if (Array.isArray(prior) && prior[0]) return {
      ok: true,
      duplicate: true,
      book_id: bookId,
      book_title: owned[0].title,
      snapshot_id: prior[0].id,
      source: "kdp_report_import",
      message: "سبق استيراد هذا التقرير لهذا الكتاب؛ لم تتم إضافة صف مكرر."
    };
  }
  const inserted = await db("zoz_pro_book_snapshots", {
    method: "POST",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      owner_id: userId,
      book_id: bookId,
      source: reportSource,
      period_start: start,
      period_end: end,
      units_sold: units,
      royalties_amount: royalties,
      royalties_currency: clean(body?.royalties_currency || "USD", 8).toUpperCase(),
      pages_read: pages,
      orders_count: num(body?.orders_count, true),
      refunds_count: num(body?.refunds_count, true),
      ad_spend_amount: num(body?.ad_spend_amount),
      ad_spend_currency: clean(body?.ad_spend_currency || "USD", 8).toUpperCase(),
      list_price: num(body?.list_price),
      marketplace: clean(body?.marketplace || "Amazon.com", 60),
      notes: clean(body?.notes, 1000),
      raw_metrics: {
        entered_by_owner: reportSource !== "kdp_report_import",
        file_fingerprint: fingerprint || null,
        source_note: reportSource === "kdp_report_import" ? "Imported from a file supplied by owner; authenticity and report scope are not independently verified." : "Entered from owner-provided KDP report; not independently verified."
      }
    })
  });
  await db("zoz_pro_book_agent_events", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: userId,
      book_id: bookId,
      event_type: "report_recorded",
      severity: "info",
      source: "owner",
      title: "تم تسجيل بيانات تقرير — " + clean(owned[0].title, 120),
      detail: body?.source === "kdp_report_import" ? "تم استيراد صف من ملف تقرير قدّمه المالك؛ لم يتم الاتصال المباشر بحساب KDP ولم تُتحقق أصالة الملف تلقائيًا." : "حُفظت البيانات التي أدخلها المالك؛ لم يتم الاتصال المباشر بحساب KDP.",
      evidence: {
        snapshot_id: inserted?.[0]?.id || null,
        period_start: start,
        period_end: end,
        source: reportSource
      },
      status: "resolved",
      approval_required: false,
      resolved_at: new Date().toISOString()
    })
  });
  return {
    ok: true,
    book_id: bookId,
    book_title: owned[0].title,
    snapshot_id: inserted?.[0]?.id || null,
    source: "owner_entry"
  };
}
async function updateBookRecord(userId, body) {
  const bookId = clean(body?.book_id, 40);
  if (!/^[0-9a-f-]{36}$/i.test(bookId)) throw new Error("اختر كتابًا صالحًا.");
  const owned = await db("zoz_pro_books?id=eq." + encodeURIComponent(bookId) + "&owner_id=eq." + encodeURIComponent(userId) + "&select=id,title,author,format,kdp_status,marketplace,asin,price_amount,price_currency,product_url&limit=1");
  if (!Array.isArray(owned) || !owned[0]) throw new Error("الكتاب غير موجود ضمن سجل مالك ZOZ Pro.");
  const current = owned[0];
  const formats = [
    "ebook",
    "paperback",
    "hardcover",
    "journal",
    "other",
    "unknown"
  ];
  const statuses = [
    "draft",
    "in_review",
    "published",
    "blocked",
    "unpublished",
    "unknown"
  ];
  const format = clean(body?.format || current.format, 30).toLowerCase();
  const status = clean(body?.kdp_status || current.kdp_status, 30).toLowerCase();
  if (!formats.includes(format)) throw new Error("صيغة الكتاب غير مسموحة.");
  if (!statuses.includes(status)) throw new Error("حالة الكتاب غير مسموحة.");
  const priceRaw = body?.price_amount;
  let price = current.price_amount === null || current.price_amount === undefined ? null : Number(current.price_amount);
  if (priceRaw !== "" && priceRaw !== null && priceRaw !== undefined) {
    price = Number(priceRaw);
    if (!Number.isFinite(price) || price < 0 || price > 100000) throw new Error("سعر الكتاب غير صالح.");
  }
  const currency = clean(body?.price_currency || current.price_currency || "USD", 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("رمز العملة غير صالح.");
  const asinRaw = clean(body?.asin, 20).toUpperCase();
  const asin = asinRaw || null;
  if (asin && !/^[A-Z0-9]{10}$/.test(asin)) throw new Error("رقم ASIN يجب أن يتكون من 10 أحرف أو أرقام.");
  const productRaw = clean(body?.product_url === undefined ? current.product_url : body?.product_url, 500);
  let productUrl = null;
  if (productRaw) {
    let parsed;
    try {
      parsed = new URL(productRaw);
    } catch  {
      throw new Error("رابط صفحة المنتج غير صالح.");
    }
    if (parsed.protocol !== "https:" || !/^(www\.)?amazon\.(com|co\.uk|ca|de|fr|it|es|co\.jp|in|com\.au|com\.mx|com\.br|nl|se|pl|sg|ae|sa|eg)$/i.test(parsed.hostname)) throw new Error("استخدم رابطًا آمنًا من نطاق أمازون الرسمي.");
    productUrl = parsed.toString();
  }
  const author = clean(body?.author || current.author, 160);
  if (!author) throw new Error("اسم المؤلف مطلوب.");
  const updated = await db("zoz_pro_books?id=eq." + encodeURIComponent(bookId) + "&owner_id=eq." + encodeURIComponent(userId) + "&select=id,title,author,format,marketplace,asin,kdp_status,price_amount,price_currency,product_url,status_source,last_verified_at,updated_at", {
    method: "PATCH",
    headers: {
      prefer: "return=representation"
    },
    body: JSON.stringify({
      author,
      format,
      marketplace: clean(body?.marketplace || current.marketplace || "Amazon.com", 60),
      asin,
      kdp_status: status,
      price_amount: price,
      price_currency: currency,
      product_url: productUrl,
      updated_at: new Date().toISOString()
    })
  });
  if (!Array.isArray(updated) || !updated[0]) throw new Error("لم يؤكدَ النظام حفظ تعديل سجل الكتاب.");
  await db("zoz_pro_book_agent_events", {
    method: "POST",
    headers: {
      prefer: "return=minimal"
    },
    body: JSON.stringify({
      owner_id: userId,
      book_id: bookId,
      event_type: "book_metadata_updated",
      severity: "info",
      source: "owner",
      title: "تم تحديث سجل بيانات — " + clean(updated[0].title, 120),
      detail: "تم تحديث بيانات السجل الداخلي في ZOZ Pro من قبل المالك. لم يتم تغيير أي إعداد داخل حساب KDP نفسه.",
      evidence: {
        fields: [
          "author",
          "format",
          "marketplace",
          "asin",
          "kdp_status",
          "price_amount",
          "price_currency",
          "product_url"
        ],
        source: "owner_control_panel"
      },
      status: "resolved",
      approval_required: false,
      resolved_at: new Date().toISOString()
    })
  });
  return {
    ok: true,
    book: updated[0],
    note: "تم تحديث سجل ZOZ Pro فقط؛ لم يتم تعديل صفحة الكتاب أو سعره داخل Amazon KDP."
  };
}
Deno.serve(async (req)=>{
  if (req.method === "OPTIONS") return json({
    ok: true
  });
  if (!SUPABASE_URL || !SERVICE_KEY) return fail("Supabase server configuration unavailable.", 503);
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.get("health") === "1") {
    return json({
      ok: true,
      service: "zoz-pro-agent",
      environment: "production",
      owner_auth_enabled: Boolean(PUBLISHABLE_KEY && OWNER_EMAIL),
      model_key_count: [
        ...new Set(GEMINI_KEYS)
      ].length,
      actions: [
        "analyze",
        "analyze_tiktok_account",
        "analyze_tiktok_accounts",
        "evaluate_latest_video",
        "create_draft",
        "run_management_cycle",
        "autonomous_run",
        "books_monitor",
        "record_book_snapshot",
        "update_book_record",
        "dispatch_flow_prompt"
      ],
      automatic_worker_enabled: true,
      automatic_worker_schedule: "every 15 minutes via Supabase Cron",
      available_tools: [
        "managed_channel_sync",
        "tiktok.analytics_sync",
        "managed_channel_calendar_generate",
        "studio_generate",
        "intake_check_processing",
        "intake_list",
        "intake_review(only from owner-approved task)",
        "intake_start_youtube",
        "intake_youtube_part",
        "vidiq_status",
        "vidiq_research(quota-gated, 5-credit minimum, 24h cooldown)",
        "system_diagnostics",
        "books_monitor",
        "record_book_snapshot",
        "update_book_record",
        "android.flow_scene_execute",
        "android.device_status"
      ],
      tool_planner_enabled: true,
      automatic_queue_enabled: true,
      automatic_execution: "scheduled, allow-listed tools",
      automatic_publication: false,
      books_and_amazon_monitoring: true,
      tiktok_analytics_sync: true,
      direct_kdp_connection: false,
      durable_memory_enabled: true,
      notion_worker_sync: Boolean(Deno.env.get("NOTION_API_KEY")),
      notion_data_source_id_configured: Boolean(Deno.env.get("NOTION_ARCHIVE_DATA_SOURCE_ID") || "93d9d04a-dd49-4fb9-8d84-61324cf4cf24")
    });
  }
  if (req.method !== "POST") return fail("Method not supported.", 405);
  const body = await req.clone().json().catch(()=>({}));
  const action = clean(body?.action, 50);
  if (action === "autonomous_run") {
    const scheduledUser = await scheduledOwner(req);
    if (!scheduledUser) return fail("الطلب الآلي غير مصادق عليه.", 401);
    return await autonomousRun(req, scheduledUser, body);
  }
  const user = await owner(req);
  if (!user) return fail("يلزم تسجيل الدخول بحساب مالك ZOZ Pro المؤكد في مشروع الإنتاج.", 401);
  try {
    if (action === "analyze") return await analyze(req, user, body);
    if (action === "analyze_tiktok_account") {
      const slot = clean(body?.slot_key, 20);
      return json(await analyzeTikTokAccount(user.id, slot));
    }
    if (action === "analyze_tiktok_accounts") {
      const accountRows = await db("zoz_pro_social_channels?owner_id=eq." + encodeURIComponent(user.id) + "&platform=eq.tiktok&connection_status=eq.connected&select=slot_key&order=slot_key.asc");
      const slots = [
        ...new Set((Array.isArray(accountRows) ? accountRows : []).map((x)=>clean(x?.slot_key, 20)).filter((x)=>[
            "tiktok_1",
            "tiktok_2"
          ].includes(x)))
      ];
      if (!slots.length) return fail("لا توجد حسابات TikTok متصلة بهذا المالك.", 409);
      const results = [];
      for (const slot of slots){
        try {
          results.push(await analyzeTikTokAccount(user.id, slot));
        } catch (error) {
          results.push({
            ok: false,
            slot_key: slot,
            error: clean(error instanceof Error ? error.message : "تعذر تحليل الحساب.", 300)
          });
        }
      }
      return json({
        ok: results.every((x)=>x.ok),
        action: "analyze_tiktok_accounts",
        checked: slots.length,
        succeeded: results.filter((x)=>x.ok).length,
        accounts: results
      });
    }
    if (action === "evaluate_latest_video") return await evaluateLatestVideo(req, user, body);
    if (action === "create_draft") return await createDraft(req, user, body);
    if (action === "propose_production") return await proposeProduction(req, user, body);
    if (action === "approve_production_proposal") return await approveProductionProposal(user, body);
    if (action === "run_management_cycle") return await runManagementCycle(req, user, body);
    if (action === "books_monitor") return json(await monitorBooks(user.id));
    if (action === "record_book_snapshot") return json(await recordBookSnapshot(user.id, body));
    if (action === "update_book_record") return json(await updateBookRecord(user.id, body));
    if (action === "dispatch_flow_prompt") return await dispatchFlowPrompt(user, body);
    return fail("إجراء غير مدعوم. استخدم analyze أو analyze_tiktok_account أو analyze_tiktok_accounts أو evaluate_latest_video أو create_draft أو propose_production أو approve_production_proposal أو run_management_cycle أو books_monitor أو record_book_snapshot أو update_book_record أو dispatch_flow_prompt.", 400);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "تعذر تنفيذ الوكيل.", 502);
  }
});
