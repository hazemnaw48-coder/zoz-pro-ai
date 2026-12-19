// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// Department execution adapters + dispatcher helpers for zoz-company-agent.
//
// Purpose (owner order 2026-12-03, updated 13:18 EET): give every registered
// department agent one safe, internal, verifiable SPECIALTY operation that uses
// only the tools already granted to that agent in zoz_pro_agent_tool_access and
// the executor context loadDepartmentToolContext already built from those
// grants. Each operation computes a department-specific deliverable (not a
// generic digest) from the audited adapter reads, produces a real artifact (a
// zoz_pro_agent_memory row with read-back verification and SHA-256), records
// zoz_pro_tool_gateway_audit rows, and is idempotent per company task. No new
// tables, no migrations, no external side effects, no grant widening.
//
// The dispatcher helpers (lease, heartbeat, backoff, dead-letter thresholds,
// not-before queue filter) are pure functions so they can be unit-tested
// outside the edge runtime with synthetic data.
export const SPECIALTY_AUDIT_CAPABILITY_PREFIX = "department.specialty.execute";
export const SPECIALTY_MEMORY_KEY_PREFIX = "dept_specialty_";
// Queue/dispatcher constants (task-level, stored inside the existing jsonb
// input._dispatch field; no schema change).
export const DISPATCH_MAX_ATTEMPTS = 3;
export const STALE_RECOVERY_MAX = 2;
export const LEASE_TTL_MS = 15 * 60 * 1000;
export const BACKOFF_BASE_MS = 60 * 1000;
export const BACKOFF_MAX_MS = 15 * 60 * 1000;
export const DEAD_LETTER_PREFIX = "dead_letter:";
// ---------------------------------------------------------------------------
// Small deterministic helpers shared by the specialty builders.
// ---------------------------------------------------------------------------
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k)=>JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}
async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b)=>b.toString(16).padStart(2, "0")).join("");
}
function countRecords(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    if (typeof value.total_seen === "number") return value.total_seen;
    if (value.read_error) return -1;
    return 1;
  }
  return 0;
}
const num = (v)=>{
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n)=>Math.round(n * 100) / 100;
function countBy(rows, key) {
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []){
    const k = key(row) || "unknown";
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}
function daysOld(iso, nowIsoValue) {
  const t = Date.parse(String(iso || ""));
  const now = Date.parse(nowIsoValue);
  if (!Number.isFinite(t) || !Number.isFinite(now)) return null;
  return Math.floor((now - t) / 86400000);
}
function kdpTotals(snapshots) {
  let units = 0, orders = 0, pages = 0, royalties = 0;
  const currencies = new Set();
  for (const row of Array.isArray(snapshots) ? snapshots : []){
    units += num(row?.units_sold);
    orders += num(row?.orders);
    pages += num(row?.pages_read);
    royalties += num(row?.royalties);
    if (row?.currency) currencies.add(String(row.currency));
  }
  return {
    snapshots: (Array.isArray(snapshots) ? snapshots : []).length,
    units_sold: units,
    orders,
    pages_read: pages,
    royalties: round2(royalties),
    currencies: [
      ...currencies
    ].sort()
  };
}
function tiktokTopVideos(accounts, limit = 5) {
  const videos = [];
  for (const account of Array.isArray(accounts) ? accounts : []){
    for (const v of Array.isArray(account?.videos) ? account.videos : []){
      const views = num(v?.view_count);
      const engagement = num(v?.like_count) + num(v?.comment_count) + num(v?.share_count);
      videos.push({
        slot_key: account?.slot_key || null,
        id: v?.id || null,
        title: v?.title || "",
        views,
        engagement,
        engagement_rate: views > 0 ? round2(engagement / views * 100) / 100 : null
      });
    }
  }
  return videos.sort((a, b)=>b.views - a.views).slice(0, limit);
}
function runFailures(runs) {
  const rows = Array.isArray(runs) ? runs : [];
  const failed = rows.filter((x)=>String(x?.status || "") === "failed");
  const errors = [];
  for (const row of failed){
    const msg = String(row?.error || "").trim();
    if (msg && !errors.includes(msg)) errors.push(msg);
    if (errors.length >= 3) break;
  }
  return {
    runs_seen: rows.length,
    failures: failed.length,
    failure_rate: rows.length ? round2(failed.length / rows.length * 100) / 100 : null,
    top_errors: errors
  };
}
function auditFailures(audit) {
  const rows = Array.isArray(audit) ? audit : [];
  const failed = rows.filter((x)=>String(x?.status || "") === "failed");
  const tools = [
    ...new Set(failed.map((x)=>String(x?.tool_key || "unknown")))
  ].sort();
  return {
    audit_seen: rows.length,
    failures: failed.length,
    failing_tools: tools
  };
}
function githubSummary(repo) {
  if (!repo || typeof repo !== "object" || repo.read_error) return {
    available: false
  };
  const commits = Array.isArray(repo.recent_commits) ? repo.recent_commits : [];
  return {
    available: true,
    login: repo.login || null,
    repository: repo.repository || null,
    recent_commits: commits.length,
    latest_commit_sha: commits.length ? String(commits[0]?.sha || "").slice(0, 12) : null,
    verified_at: repo.verified_at || null
  };
}
// ---------------------------------------------------------------------------
// Per-department specialty definitions. Every build() computes a real,
// department-specific deliverable strictly from ctx.data (the audited reads of
// the agent's own granted tools). Builders must tolerate missing datasets.
// ---------------------------------------------------------------------------
export const DEPARTMENT_SPECIALTIES = {
  ceo: {
    operation: "produce_executive_brief",
    outputType: "executive_brief",
    titleAr: "موجز تنفيذي",
    datasets: [
      "company_queue",
      "agent_runs",
      "gateway_audit",
      "youtube_channels",
      "tiktok_accounts",
      "amazon_kdp_report_store",
      "amazon_kdp_sales_snapshots",
      "content_scripts"
    ],
    build: (data)=>{
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const runs = runFailures(data.agent_runs);
      const audit = auditFailures(data.gateway_audit);
      const kdp = kdpTotals(data.amazon_kdp_sales_snapshots);
      const channels = Array.isArray(data.youtube_channels) ? data.youtube_channels : [];
      const tiktok = Array.isArray(data.tiktok_accounts) ? data.tiktok_accounts : [];
      const scriptsByStatus = countBy(data.content_scripts, (x)=>String(x?.status || "unknown"));
      const risks = [];
      if (runs.failures > 0) risks.push(runs.failures + " failed agent run(s) in the recent window");
      if (audit.failures > 0) risks.push(audit.failures + " failed tool-gateway call(s): " + audit.failing_tools.join(", "));
      const queued = num(queue?.by_status?.queued);
      if (queued > 0) risks.push(queued + " task(s) still queued");
      const focus = [];
      if (audit.failing_tools.length) focus.push("Restore failing integrations: " + audit.failing_tools.join(", "));
      if (queued > 0) focus.push("Drain the queued company tasks");
      if (!kdp.snapshots) focus.push("Import a fresh KDP sales snapshot");
      if (!focus.length) focus.push("Keep the current operating cadence");
      return {
        summary: "موجز تنفيذي: " + num(queue.total_seen) + " مهمة، " + runs.runs_seen + " تشغيل (" + runs.failures + " فاشل)، " + audit.failures + " أخطاء بوابة، إتاوات KDP " + kdp.royalties + " " + (kdp.currencies[0] || ""),
        output: {
          kpis: {
            tasks_seen: num(queue.total_seen),
            tasks_by_status: queue.by_status || {},
            agent_runs: runs,
            gateway_audit: audit,
            youtube_channels_active: channels.length,
            youtube_channels_connected: channels.filter((x)=>x?.status === "connected").length,
            tiktok_slots_seen: tiktok.length,
            kdp_period_totals: kdp,
            content_scripts_by_status: scriptsByStatus
          },
          risks,
          recommended_focus: focus
        }
      };
    }
  },
  research_lead: {
    operation: "produce_research_brief",
    outputType: "research_brief",
    titleAr: "موجز بحثي",
    datasets: [
      "youtube_channels",
      "youtube_snapshots",
      "tiktok_accounts"
    ],
    build: (data)=>{
      const channels = Array.isArray(data.youtube_channels) ? data.youtube_channels : [];
      const snapshots = Array.isArray(data.youtube_snapshots) ? data.youtube_snapshots : [];
      const metricKeys = [
        ...new Set(snapshots.flatMap((x)=>Object.keys(x?.metrics && typeof x.metrics === "object" ? x.metrics : {})))
      ].sort();
      const perChannel = {};
      for (const snap of snapshots){
        const id = String(snap?.channel_id || "unknown");
        if (!perChannel[id]) perChannel[id] = {
          channel_id: id,
          snapshots: 0,
          latest_video_count: null,
          latest_metrics: {}
        };
        perChannel[id].snapshots += 1;
        if (perChannel[id].latest_video_count === null) {
          perChannel[id].latest_video_count = snap?.video_count ?? null;
          perChannel[id].latest_metrics = snap?.metrics || {};
        }
      }
      const topVideos = tiktokTopVideos(data.tiktok_accounts, 5);
      return {
        summary: "موجز بحثي: " + channels.length + " قناة، " + snapshots.length + " لقطة تحليلات، " + topVideos.length + " فيديوهات رائدة على تيك توك",
        output: {
          youtube_coverage: {
            channels: channels.length,
            snapshots: snapshots.length,
            metric_keys: metricKeys,
            per_channel: Object.values(perChannel)
          },
          tiktok_top_videos: topVideos,
          recommended_topics: topVideos.slice(0, 3).map((v)=>({
              source_video: v.title,
              views: v.views,
              reason: "أعلى مشاهدات في النافذة الأخيرة"
            }))
        }
      };
    }
  },
  digital_product_manager: {
    operation: "analyze_kdp_catalog",
    outputType: "kdp_catalog_analysis",
    titleAr: "تحليل كتالوج KDP",
    datasets: [
      "amazon_kdp_report_store",
      "amazon_kdp_sales_snapshots"
    ],
    build: (data)=>{
      const books = Array.isArray(data.amazon_kdp_report_store) ? data.amazon_kdp_report_store : [];
      const snapshots = Array.isArray(data.amazon_kdp_sales_snapshots) ? data.amazon_kdp_sales_snapshots : [];
      const perBook = {};
      for (const snap of snapshots){
        const id = String(snap?.book_id || "unknown");
        if (!perBook[id]) perBook[id] = {
          book_id: id,
          snapshots: 0,
          units_sold: 0,
          orders: 0,
          pages_read: 0,
          royalties: 0,
          currency: snap?.currency || null
        };
        perBook[id].snapshots += 1;
        perBook[id].units_sold += num(snap?.units_sold);
        perBook[id].orders += num(snap?.orders);
        perBook[id].pages_read += num(snap?.pages_read);
        perBook[id].royalties = round2(perBook[id].royalties + num(snap?.royalties));
      }
      const withTitles = Object.values(perBook).map((row)=>({
          ...row,
          title: books.find((b)=>String(b?.id) === row.book_id)?.title || null
        })).sort((a, b)=>b.royalties - a.royalties);
      const covered = new Set(Object.keys(perBook));
      const noSalesData = books.filter((b)=>!covered.has(String(b?.id))).map((b)=>({
          id: b.id,
          title: b.title,
          status: b.status
        }));
      return {
        summary: "تحليل الكتالوج: " + books.length + " كتابًا، " + snapshots.length + " لقطة مبيعات، أعلى دخل: " + (withTitles[0]?.title || "—"),
        output: {
          catalog_size: books.length,
          books_by_status: countBy(books, (x)=>String(x?.status || "unknown")),
          per_book_performance: withTitles,
          top_earner: withTitles[0] || null,
          books_without_sales_data: noSalesData,
          recommendations: [
            ...noSalesData.length ? [
              "استيراد لقطات مبيعات لـ" + noSalesData.length + " كتابًا بلا بيانات"
            ] : [],
            ...withTitles.length && num(withTitles[0]?.royalties) > 0 ? [
              "تركيز الترويج على الأعلى دخلًا: " + (withTitles[0].title || withTitles[0].book_id)
            ] : [
              "الكتالوج بلا مبيعات موثقة في النافذة؛ مراجعة التسعير والوصف"
            ]
          ]
        }
      };
    }
  },
  publishing_manager: {
    operation: "assess_publishing_pipeline",
    outputType: "publishing_pipeline_assessment",
    titleAr: "تقييم خط النشر",
    datasets: [
      "production_intake",
      "amazon_kdp_report_store"
    ],
    build: (data, helpers)=>{
      const now = helpers.nowIso();
      const intake = Array.isArray(data.production_intake) ? data.production_intake : [];
      const books = Array.isArray(data.amazon_kdp_report_store) ? data.amazon_kdp_report_store : [];
      const stuck = intake.filter((x)=>{
        const age = daysOld(x?.updated_at, now);
        return age !== null && age >= 14 && ![
          "live",
          "published",
          "completed"
        ].includes(String(x?.status || ""));
      }).map((x)=>({
          id: x.id,
          title: x.title,
          status: x.status,
          age_days: daysOld(x?.updated_at, now)
        }));
      const notLive = books.filter((b)=>![
          "live",
          "published"
        ].includes(String(b?.status || "")));
      return {
        summary: "خط النشر: " + intake.length + " أصل إنتاج (" + stuck.length + " متعثر)، " + books.length + " كتاب (" + notLive.length + " غير منشور)",
        output: {
          intake_by_status: countBy(intake, (x)=>String(x?.status || "unknown")),
          intake_by_processing: countBy(intake, (x)=>String(x?.youtube_processing_status || "unknown")),
          stuck_assets: stuck,
          books_by_kdp_status: countBy(books, (x)=>String(x?.status || "unknown")),
          books_not_live: notLive.map((b)=>({
              id: b.id,
              title: b.title,
              status: b.status
            })),
          blockers: [
            ...stuck.length ? [
              stuck.length + " أصول إنتاج متعثرة أكثر من 14 يومًا"
            ] : [],
            ...notLive.length ? [
              notLive.length + " كتب بعيدة عن حالة live"
            ] : []
          ]
        }
      };
    }
  },
  services_manager: {
    operation: "assess_services_demand",
    outputType: "services_demand_assessment",
    titleAr: "تقييم طلب الخدمات",
    datasets: [
      "product_leads",
      "fieldops_companies",
      "content_calendar"
    ],
    build: (data)=>{
      const leads = data.product_leads && typeof data.product_leads === "object" ? data.product_leads : {};
      const companies = Array.isArray(data.fieldops_companies) ? data.fieldops_companies : [];
      const calendar = Array.isArray(data.content_calendar) ? data.content_calendar : [];
      const total = num(leads.total_seen);
      const consented = num(leads.consented);
      return {
        summary: "طلب الخدمات: " + total + " عميل محتمل (" + consented + " بموافقة تواصل)، " + companies.length + " شركة خدمات، " + calendar.length + " عنصر محتوى مجدول",
        output: {
          lead_funnel: {
            total_seen: total,
            by_status: leads.by_status || {},
            consented,
            consent_rate: total ? round2(consented / total * 100) / 100 : null
          },
          lead_segments: {
            by_source: countBy(leads.recent, (x)=>String(x?.source || "unknown")),
            by_experience: countBy(leads.recent, (x)=>String(x?.experience_level || "unknown"))
          },
          service_companies: companies.map((c)=>({
              id: c.id,
              name: c.name,
              currency: c.currency
            })),
          upcoming_content: calendar.filter((x)=>![
              "published",
              "done",
              "completed"
            ].includes(String(x?.status || ""))).length
        }
      };
    }
  },
  software_engineer: {
    operation: "produce_engineering_status",
    outputType: "engineering_status_report",
    titleAr: "تقرير الحالة الهندسية",
    datasets: [
      "github_repository",
      "notion_workspace",
      "agent_runs",
      "gateway_audit",
      "company_queue"
    ],
    build: (data)=>{
      const repo = githubSummary(data.github_repository);
      const notion = data.notion_workspace && typeof data.notion_workspace === "object" && !data.notion_workspace.read_error ? {
        available: true,
        workspace_user: data.notion_workspace.workspace_user || null,
        accessible_pages: num(data.notion_workspace.accessible_pages)
      } : {
        available: false
      };
      const runs = runFailures(data.agent_runs);
      const audit = auditFailures(data.gateway_audit);
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const actions = [];
      if (audit.failing_tools.length) actions.push("إصلاح تكاملات البوابة الفاشلة: " + audit.failing_tools.join(", "));
      if (runs.failures > 0) actions.push("معالجة " + runs.failures + " تشغيل وكيل فاشل");
      if (!repo.available) actions.push("استعادة محوّل GitHub (بيانات المستودع غير متاحة)");
      if (!actions.length) actions.push("لا إجراءات عاجلة؛ الحالة الهندسية سليمة");
      return {
        summary: "الحالة الهندسية: المستودع " + (repo.available ? "متاح (" + repo.recent_commits + " commits حديثة)" : "غير متاح") + "، " + runs.failures + " تشغيل فاشل، " + audit.failures + " أخطاء بوابة",
        output: {
          repository: repo,
          notion,
          runtime: runs,
          gateway: audit,
          queue_by_status: queue.by_status || {},
          suggested_actions: actions
        }
      };
    }
  },
  app_factory_engineer: {
    operation: "assess_app_factory_pipeline",
    outputType: "app_factory_pipeline_status",
    titleAr: "حالة خط مصنع التطبيقات",
    datasets: [
      "github_repository",
      "company_queue",
      "agent_runs"
    ],
    build: (data)=>{
      const repo = githubSummary(data.github_repository);
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const runs = runFailures(data.agent_runs);
      const appTasks = (Array.isArray(queue.recent) ? queue.recent : []).filter((t)=>/app|تطبيق|مصنع|factory/i.test(String(t?.title || "")));
      return {
        summary: "خط المصنع: المستودع " + (repo.available ? "متاح" : "غير متاح") + "، " + appTasks.length + " مهام مصنع في النافذة، " + runs.failures + " تشغيل فاشل",
        output: {
          repository: repo,
          pipeline_tasks: {
            by_status: queue.by_status || {},
            app_related_recent: appTasks.map((t)=>({
                id: t.id,
                title: t.title,
                status: t.status
              }))
          },
          runtime: runs,
          next_actions: [
            ...repo.available ? [] : [
              "استعادة محوّل GitHub أولًا"
            ],
            ...runs.failures ? [
              "تصفير التشغيلات الفاشلة قبل بناء جديد"
            ] : [
              "الخط جاهز لاستقبال مواصفة منتج"
            ]
          ]
        }
      };
    }
  },
  app_factory_product_designer: {
    operation: "draft_product_spec_outline",
    outputType: "product_spec_outline",
    titleAr: "مسودة مواصفة منتج",
    datasets: [
      "github_repository",
      "company_queue"
    ],
    build: (data, helpers)=>{
      const repo = githubSummary(data.github_repository);
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const sourceTasks = (Array.isArray(queue.recent) ? queue.recent : []).slice(0, 6).map((t)=>({
          id: t.id,
          title: helpers.clean(t?.title, 120),
          status: t.status
        }));
      const features = sourceTasks.filter((t)=>t.title).map((t, i)=>({
          feature_no: i + 1,
          name: t.title,
          source_task_id: t.id,
          priority: t.status === "queued" ? "next" : "later"
        }));
      return {
        summary: "مسودة مواصفة: " + features.length + " ميزات مرشحة مستمدة من مهام الشركة الحالية",
        output: {
          product: repo.repository || "zoz-app",
          candidate_features: features,
          design_goals: [
            "وضوح الإجراء الرئيسي في كل شاشة",
            "دعم العربية أولًا",
            "حالات فارغة وخطأ مصرّحة"
          ],
          open_questions: [
            "من هو المستخدم الأساسي؟",
            "ما مقياس نجاح الإصدار الأول؟",
            "هل توجد قيود دفع أو نشر عام؟"
          ]
        }
      };
    }
  },
  app_factory_ui_engineer: {
    operation: "draft_ui_implementation_plan",
    outputType: "ui_implementation_plan",
    titleAr: "خطة تنفيذ الواجهات",
    datasets: [
      "github_repository",
      "company_queue"
    ],
    build: (data, helpers)=>{
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const sourceTasks = (Array.isArray(queue.recent) ? queue.recent : []).slice(0, 5).map((t)=>({
          id: t.id,
          title: helpers.clean(t?.title, 120)
        }));
      const screens = sourceTasks.filter((t)=>t.title).map((t, i)=>({
          screen_no: i + 1,
          name: t.title,
          source_task_id: t.id,
          components: [
            "AppBar",
            "ContentList",
            "EmptyState",
            "ErrorState",
            "PrimaryAction"
          ],
          states: [
            "loading",
            "empty",
            "error",
            "ready"
          ]
        }));
      return {
        summary: "خطة واجهات: " + screens.length + " شاشات مخططة مع مكونات وحالات قياسية",
        output: {
          screens,
          design_tokens_needed: [
            "colors",
            "typography",
            "spacing",
            "radii"
          ],
          conventions: [
            "RTL-first",
            "Arabic strings externalized",
            "accessibility labels"
          ]
        }
      };
    }
  },
  app_factory_backend_engineer: {
    operation: "draft_backend_implementation_plan",
    outputType: "backend_implementation_plan",
    titleAr: "خطة تنفيذ الخلفية",
    datasets: [
      "github_repository",
      "company_queue"
    ],
    build: (data, helpers)=>{
      const repo = githubSummary(data.github_repository);
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const sourceTasks = (Array.isArray(queue.recent) ? queue.recent : []).slice(0, 5).map((t)=>({
          id: t.id,
          title: helpers.clean(t?.title, 120)
        }));
      const endpoints = sourceTasks.filter((t)=>t.title).map((t, i)=>({
          endpoint_no: i + 1,
          purpose: t.title,
          source_task_id: t.id,
          routes: [
            "GET /v1/resource-" + (i + 1),
            "POST /v1/resource-" + (i + 1)
          ],
          auth: "owner-scoped bearer"
        }));
      return {
        summary: "خطة خلفية: " + endpoints.length + " مجموعات endpoints و" + (repo.available ? "مستودع متاح" : "مستودع غير متاح"),
        output: {
          repository: repo,
          endpoints,
          data_entities: sourceTasks.filter((t)=>t.title).map((t, i)=>({
              entity_no: i + 1,
              name: t.title,
              source_task_id: t.id
            })),
          integration_notes: [
            "كل الكتابات عبر PostgREST بمفاتيح الخدمة داخل Edge Functions",
            "لا أسرار في العميل",
            "Idempotency-key على عمليات الإنشاء"
          ]
        }
      };
    }
  },
  app_factory_build_engineer: {
    operation: "assess_build_readiness",
    outputType: "build_readiness_checklist",
    titleAr: "قائمة جاهزية البناء",
    datasets: [
      "github_repository",
      "agent_runs",
      "company_queue"
    ],
    build: (data)=>{
      const repo = githubSummary(data.github_repository);
      const runs = runFailures(data.agent_runs);
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const checks = [
        {
          check: "repository_reachable",
          status: repo.available ? "pass" : "fail",
          detail: repo.available ? repo.repository + " متاح" : "بيانات المستودع غير متاحة"
        },
        {
          check: "recent_commits_present",
          status: num(repo.recent_commits) > 0 ? "pass" : "warn",
          detail: repo.recent_commits + " commits حديثة"
        },
        {
          check: "no_failing_runs",
          status: runs.failures === 0 ? "pass" : "fail",
          detail: runs.failures + " تشغيل فاشل في النافذة"
        },
        {
          check: "queue_not_clogged",
          status: num(queue?.by_status?.queued) <= 5 ? "pass" : "warn",
          detail: num(queue?.by_status?.queued) + " مهام منتظرة"
        }
      ];
      const pass = checks.filter((c)=>c.status === "pass").length;
      const fail = checks.filter((c)=>c.status === "fail").length;
      return {
        summary: "جاهزية البناء: " + pass + "/" + checks.length + " فحوص ناجحة" + (fail ? " مع " + fail + " مانع" : ""),
        output: {
          checks,
          pass_count: pass,
          warn_count: checks.filter((c)=>c.status === "warn").length,
          fail_count: fail,
          overall: fail ? "not_ready" : "ready"
        }
      };
    }
  },
  sales_agent: {
    operation: "produce_sales_brief",
    outputType: "sales_brief",
    titleAr: "موجز المبيعات",
    datasets: [
      "youtube_channels",
      "youtube_snapshots",
      "tiktok_accounts",
      "content_scripts"
    ],
    build: (data)=>{
      const channels = Array.isArray(data.youtube_channels) ? data.youtube_channels : [];
      const tiktok = Array.isArray(data.tiktok_accounts) ? data.tiktok_accounts : [];
      const followers = tiktok.reduce((acc, x)=>acc + num(x?.profile?.follower_count), 0);
      const topVideos = tiktokTopVideos(tiktok, 5);
      const scripts = Array.isArray(data.content_scripts) ? data.content_scripts : [];
      const readyScripts = scripts.filter((x)=>[
          "ready",
          "approved",
          "final"
        ].includes(String(x?.status || "")));
      return {
        summary: "موجز المبيعات: جمهور تيك توك " + followers + " متابع، " + channels.length + " قناة يوتيوب، " + readyScripts.length + " سكربت جاهز",
        output: {
          audience: {
            tiktok_followers_total: followers,
            tiktok_slots: tiktok.length,
            youtube_channels: channels.map((c)=>({
                channel_id: c.channel_id,
                name: c.name,
                status: c.status
              }))
          },
          top_content: topVideos,
          assets: {
            scripts_seen: scripts.length,
            scripts_ready: readyScripts.length,
            scripts_by_status: countBy(scripts, (x)=>String(x?.status || "unknown"))
          },
          talking_points: topVideos.slice(0, 3).map((v)=>"محتوى \"" + v.title + "\" حقق " + v.views + " مشاهدة")
        }
      };
    }
  },
  paid_media_director: {
    operation: "review_paid_media_portfolio",
    outputType: "paid_media_portfolio_review",
    titleAr: "مراجعة محفظة الإعلانات المدفوعة",
    datasets: [
      "paid_media_accounts",
      "paid_media_campaign_drafts",
      "company_queue",
      "agent_runs"
    ],
    build: (data)=>{
      const accounts = Array.isArray(data.paid_media_accounts) ? data.paid_media_accounts : [];
      const drafts = Array.isArray(data.paid_media_campaign_drafts) ? data.paid_media_campaign_drafts : [];
      const budget = round2(drafts.reduce((acc, x)=>acc + num(x?.daily_budget_egp), 0));
      const issues = accounts.filter((a)=>a?.last_error || ![
          "active",
          "connected"
        ].includes(String(a?.account_status || ""))).map((a)=>({
          advertiser: a.advertiser_name,
          status: a.account_status,
          last_error: a.last_error || null
        }));
      return {
        summary: "محفظة الإعلانات: " + accounts.length + " حساب (" + issues.length + " بمشاكل)، " + drafts.length + " مسودات حملات بميزانية يومية مخططة " + budget + " EGP",
        output: {
          accounts: accounts.map((a)=>({
              advertiser: a.advertiser_name,
              status: a.account_status,
              currency: a.currency,
              last_verified_at: a.last_verified_at
            })),
          account_issues: issues,
          drafts_by_status: countBy(drafts, (x)=>String(x?.status || "unknown")),
          planned_daily_budget_egp: budget,
          recommendations: [
            ...issues.length ? [
              "معالجة مشاكل الحسابات قبل إطلاق أي حملة"
            ] : [],
            ...drafts.length ? [
              drafts.length + " مسودات بانتظار مراجعة المالك قبل أي إنفاق"
            ] : [
              "لا مسودات حملات حالية"
            ]
          ]
        }
      };
    }
  },
  tiktok_ads_operator: {
    operation: "audit_ads_operations",
    outputType: "ads_operations_audit",
    titleAr: "تدقيق عمليات الإعلانات",
    datasets: [
      "paid_media_accounts",
      "paid_media_campaign_drafts",
      "gateway_audit"
    ],
    build: (data, helpers)=>{
      const now = helpers.nowIso();
      const accounts = Array.isArray(data.paid_media_accounts) ? data.paid_media_accounts : [];
      const drafts = Array.isArray(data.paid_media_campaign_drafts) ? data.paid_media_campaign_drafts : [];
      const checks = accounts.map((a)=>{
        const age = daysOld(a?.last_verified_at, now);
        return {
          check: "account_verification_freshness",
          subject: a.advertiser_name || "unknown",
          status: a?.last_error ? "fail" : age !== null && age > 7 ? "warn" : "pass",
          detail: a?.last_error ? String(a.last_error) : "آخر تحقق قبل " + (age === null ? "؟" : age + " يوم")
        };
      });
      checks.push(...drafts.filter((d)=>!num(d?.daily_budget_egp)).map((d)=>({
          check: "draft_has_budget",
          subject: d.campaign_name || "draft",
          status: "warn",
          detail: "مسودة بلا ميزانية يومية"
        })));
      return {
        summary: "تدقيق العمليات: " + accounts.length + " حساب و" + drafts.length + " مسودة، " + checks.filter((c)=>c.status !== "pass").length + " ملاحظات تشغيلية",
        output: {
          checks,
          drafts: drafts.map((d)=>({
              name: d.campaign_name,
              status: d.status,
              daily_budget_egp: num(d.daily_budget_egp)
            })),
          action_items: checks.filter((c)=>c.status !== "pass").map((c)=>c.check + " — " + c.subject)
        }
      };
    }
  },
  ads_performance_analyst: {
    operation: "analyze_ads_performance",
    outputType: "ads_performance_analysis",
    titleAr: "تحليل أداء الإعلانات",
    datasets: [
      "paid_media_campaign_drafts",
      "paid_media_accounts",
      "gateway_audit"
    ],
    build: (data)=>{
      const drafts = Array.isArray(data.paid_media_campaign_drafts) ? data.paid_media_campaign_drafts : [];
      const accounts = Array.isArray(data.paid_media_accounts) ? data.paid_media_accounts : [];
      const audit = auditFailures(data.gateway_audit);
      return {
        summary: "تحليل الأداء: " + drafts.length + " مسودة حملة؛ مقاييس الأداء المدفوعة الفعلية غير متاحة بعد عبر محوّل خادم",
        output: {
          budget_landscape: {
            drafts: drafts.map((d)=>({
                name: d.campaign_name,
                status: d.status,
                daily_budget_egp: num(d.daily_budget_egp),
                offer: d.promoted_offer
              })),
            total_planned_daily_budget_egp: round2(drafts.reduce((acc, x)=>acc + num(x?.daily_budget_egp), 0))
          },
          accounts_health: accounts.map((a)=>({
              advertiser: a.advertiser_name,
              status: a.account_status
            })),
          integration_health: audit,
          data_gaps: [
            "لا يوجد محوّل خادم لقراءة مقاييس الحملات المدفوعة (impressions/spend/CTR)؛ التحليل يقتصر على المسودات وصحة الحساب"
          ],
          methodology_notes: "عند توفر محوّل مقاييس يُضاف spend/roas لكل حملة هنا دون تغيير العقد"
        }
      };
    }
  },
  ads_compliance_reviewer: {
    operation: "review_ads_compliance",
    outputType: "ads_compliance_review",
    titleAr: "مراجعة امتثال الإعلانات",
    datasets: [
      "paid_media_campaign_drafts",
      "paid_media_accounts"
    ],
    build: (data)=>{
      const drafts = Array.isArray(data.paid_media_campaign_drafts) ? data.paid_media_campaign_drafts : [];
      const accounts = Array.isArray(data.paid_media_accounts) ? data.paid_media_accounts : [];
      const BUDGET_CAP_EGP = 500;
      const checks = [];
      for (const d of drafts){
        const subject = d?.campaign_name || "draft";
        checks.push({
          check: "has_campaign_name",
          subject,
          status: d?.campaign_name ? "pass" : "fail",
          detail: d?.campaign_name || "اسم مفقود"
        });
        checks.push({
          check: "has_promoted_offer",
          subject,
          status: d?.promoted_offer ? "pass" : "fail",
          detail: d?.promoted_offer ? "عرض مصرّح" : "لا يوجد عرض مروَّج موثق"
        });
        checks.push({
          check: "budget_within_cap",
          subject,
          status: num(d?.daily_budget_egp) > 0 && num(d?.daily_budget_egp) <= BUDGET_CAP_EGP ? "pass" : "warn",
          detail: num(d?.daily_budget_egp) + " EGP/يوم (السقف " + BUDGET_CAP_EGP + ")"
        });
      }
      for (const a of accounts){
        checks.push({
          check: "account_status_healthy",
          subject: a?.advertiser_name || "account",
          status: a?.last_error ? "fail" : "pass",
          detail: a?.last_error ? String(a.last_error) : "لا أخطاء مسجلة"
        });
      }
      return {
        summary: "مراجعة الامتثال: " + checks.length + " فحصًا، " + checks.filter((c)=>c.status === "fail").length + " مخالفات، " + checks.filter((c)=>c.status === "warn").length + " تحذيرات",
        output: {
          checks,
          violations: checks.filter((c)=>c.status === "fail"),
          warnings: checks.filter((c)=>c.status === "warn"),
          reviewed_drafts: drafts.length,
          policy_notes: [
            "أي إطلاق فعلي يتطلب اعتماد المالك الصريح",
            "لا ادعاءات ربح مضمون في أي نص إعلاني"
          ]
        }
      };
    }
  },
  finance_controller: {
    operation: "produce_finance_summary",
    outputType: "finance_summary",
    titleAr: "ملخص مالي",
    datasets: [
      "amazon_kdp_report_store",
      "amazon_kdp_sales_snapshots",
      "fieldops_payments",
      "fieldops_expenses",
      "fieldops_subscription_payments"
    ],
    build: (data)=>{
      const kdp = kdpTotals(data.amazon_kdp_sales_snapshots);
      const receipts = Array.isArray(data.fieldops_payments) ? data.fieldops_payments : [];
      const expenses = Array.isArray(data.fieldops_expenses) ? data.fieldops_expenses : [];
      const subs = Array.isArray(data.fieldops_subscription_payments) ? data.fieldops_subscription_payments : [];
      const receiptsByCurrency = {};
      for (const r of receipts)receiptsByCurrency[String(r?.currency || "EGP")] = round2((receiptsByCurrency[String(r?.currency || "EGP")] || 0) + num(r?.amount));
      const expensesByCurrency = {};
      for (const e of expenses)expensesByCurrency[String(e?.currency || "EGP")] = round2((expensesByCurrency[String(e?.currency || "EGP")] || 0) + num(e?.amount));
      const subsEgp = round2(subs.reduce((acc, x)=>acc + num(x?.amount_egp), 0));
      const receiptsEgp = round2(receipts.filter((r)=>String(r?.currency || "EGP") === "EGP").reduce((acc, x)=>acc + num(x?.amount), 0)) + subsEgp;
      const expensesEgp = round2(expenses.filter((e)=>String(e?.currency || "EGP") === "EGP").reduce((acc, x)=>acc + num(x?.amount), 0));
      return {
        summary: "الملخص المالي: إتاوات KDP " + kdp.royalties + " " + (kdp.currencies[0] || "") + "، مقبوضات خدمات " + receiptsEgp + " EGP، مصروفات " + expensesEgp + " EGP",
        output: {
          kdp: {
            ...kdp,
            books_in_catalog: Array.isArray(data.amazon_kdp_report_store) ? data.amazon_kdp_report_store.length : 0
          },
          fieldops: {
            posted_receipts_by_currency: receiptsByCurrency,
            approved_expenses_by_currency: expensesByCurrency,
            verified_subscription_revenue_egp: subsEgp,
            net_services_egp: round2(receiptsEgp - expensesEgp)
          },
          notes: [
            "كل الأرقام من سجلات داخلية مستوردة؛ لا يوجد وصول مباشر لأي حساب بنكي",
            "النافذة تعتمد على آخر اللقطات المستوردة"
          ]
        }
      };
    }
  },
  operations_qa: {
    operation: "run_ops_qa_sweep",
    outputType: "ops_qa_report",
    titleAr: "تقرير مسح الجودة التشغيلية",
    datasets: [
      "company_queue",
      "agent_runs",
      "gateway_audit",
      "github_repository",
      "notion_workspace"
    ],
    build: (data, helpers)=>{
      const now = helpers.nowIso();
      const queue = data.company_queue && typeof data.company_queue === "object" ? data.company_queue : {};
      const runs = runFailures(data.agent_runs);
      const audit = auditFailures(data.gateway_audit);
      const repo = githubSummary(data.github_repository);
      const ancientQueued = (Array.isArray(queue.recent) ? queue.recent : []).filter((t)=>{
        const age = daysOld(t?.created_at, now);
        return String(t?.status || "") === "queued" && age !== null && age > 7;
      });
      const checks = [
        {
          check: "no_ancient_queued_tasks",
          status: ancientQueued.length ? "fail" : "pass",
          detail: ancientQueued.length + " مهام منتظرة أقدم من 7 أيام"
        },
        {
          check: "run_failure_rate_below_25pct",
          status: runs.failure_rate === null || num(runs.failure_rate) < 0.25 ? "pass" : "fail",
          detail: "نسبة الفشل " + (runs.failure_rate === null ? "غير متاحة" : num(runs.failure_rate) * 100 + "%")
        },
        {
          check: "gateway_has_no_failures",
          status: audit.failures === 0 ? "pass" : "fail",
          detail: audit.failures + " فشل بوابة (" + audit.failing_tools.join(", ") + ")"
        },
        {
          check: "github_adapter_healthy",
          status: repo.available ? "pass" : "warn",
          detail: repo.available ? "محوّل GitHub يعمل" : "بيانات GitHub غير متاحة"
        },
        {
          check: "notion_adapter_healthy",
          status: data.notion_workspace && !data.notion_workspace.read_error ? "pass" : "warn",
          detail: data.notion_workspace && !data.notion_workspace.read_error ? "محوّل Notion يعمل" : "بيانات Notion غير متاحة"
        }
      ];
      const findings = checks.filter((c)=>c.status !== "pass").map((c)=>c.check + ": " + c.detail);
      return {
        summary: "مسح الجودة: " + checks.filter((c)=>c.status === "pass").length + "/" + checks.length + " ناجح" + (findings.length ? " — " + findings.length + " نتائج" : ""),
        output: {
          checks,
          pass_count: checks.filter((c)=>c.status === "pass").length,
          fail_count: checks.filter((c)=>c.status === "fail").length,
          findings
        }
      };
    }
  }
};
// The operation a department accepts in task.input.execution.operation when a
// handoff targets it. content_producer keeps its existing create_content_script
// adapter (in index.ts); every other registered department runs its specialty.
export function operationForAgentKey(agentKey) {
  if (agentKey === "content_producer") return "create_content_script";
  return DEPARTMENT_SPECIALTIES[agentKey]?.operation || "";
}
export function specialtyForAgentKey(agentKey) {
  return DEPARTMENT_SPECIALTIES[agentKey] || null;
}
// Executes the allow-listed internal department specialty operation. Returns
// the same envelope as the create_content_script adapter in index.ts so the QA
// and task-completion logic treats every department uniformly.
const ARTIFACT_HISTORY_ENABLED = Deno.env.get("ZOZ_ARTIFACT_HISTORY") === "1";
// An append-only audit must never block the deliverable, but a silent failure makes a missing row
// indistinguishable from "nothing was produced". Record the failure as an append-only event, so a
// later write of the task result cannot overwrite the evidence.
async function recordArtifactHistoryFailure(rest, clean, owner, memoryKey, taskId, message) {
  try {
    await rest("zoz_pro_agent_memory_events", {
      method: "POST",
      headers: {
        Prefer: "return=minimal"
      },
      body: JSON.stringify({
        owner_id: owner,
        memory_key: memoryKey,
        event_type: "artifact_history_write_failed",
        payload: {
          task_id: taskId,
          error: clean(message || "artifact_history_insert_failed", 300),
          at: new Date().toISOString()
        }
      })
    });
  } catch (_e) {}
}
export async function executeDepartmentSpecialty(deps, params) {
  const { rest, clean } = deps;
  const nowIso = deps.nowIso || (()=>new Date().toISOString());
  const randomId = deps.randomId || (()=>crypto.randomUUID());
  const { owner, agent, task, ctx } = params;
  const agentKey = clean(agent?.agent_key, 60);
  const input = task?.input && typeof task.input === "object" ? task.input : {};
  const requested = clean(input.execution?.operation, 80);
  const def = DEPARTMENT_SPECIALTIES[agentKey];
  if (!def) {
    return {
      requested: true,
      status: "blocked",
      error: "specialty_not_registered_for_agent"
    };
  }
  if (requested !== def.operation) {
    return {
      requested: true,
      status: "blocked",
      error: "operation_not_allowlisted"
    };
  }
  if (task?.approval_required !== false || input.external_actions_authorized === true) {
    return {
      requested: true,
      status: "blocked",
      error: "internal_draft_requires_non_external_task"
    };
  }
  const availableTools = Array.isArray(ctx?.available_tools) ? ctx.available_tools : [];
  if (!availableTools.length) {
    return {
      requested: true,
      status: "blocked",
      error: "no_available_department_tools"
    };
  }
  const taskId = clean(task?.id, 40);
  const data = ctx?.data && typeof ctx.data === "object" ? ctx.data : {};
  const evidenceRows = Array.isArray(ctx?.evidence) ? ctx.evidence : [];
  const datasets = [];
  for (const dataset of def.datasets){
    const value = data[dataset];
    const evidence = evidenceRows.find((x)=>clean(x?.dataset, 80) === dataset && x?.verified_at);
    if (value === undefined || value === null) {
      datasets.push({
        dataset,
        status: "not_collected",
        records_read: 0
      });
      continue;
    }
    if (value && typeof value === "object" && value.read_error) {
      datasets.push({
        dataset,
        status: "read_error",
        error: clean(value.read_error, 180),
        records_read: -1
      });
      continue;
    }
    datasets.push({
      dataset,
      status: "read",
      records_read: countRecords(value),
      tool_key: clean(evidence?.tool_key, 60) || null,
      adapter: clean(evidence?.adapter, 80) || null,
      verified_at: evidence?.verified_at || null
    });
  }
  const readDatasets = datasets.filter((x)=>x.status === "read");
  if (!readDatasets.length) {
    return {
      requested: true,
      status: "blocked",
      error: "no_verified_department_data",
      detail: "None of the department's granted tools returned verifiable data for this run.",
      datasets
    };
  }
  const startedAt = nowIso();
  let built;
  try {
    built = def.build(data, {
      clean,
      nowIso
    });
  } catch (error) {
    return {
      requested: true,
      status: "failed",
      error: "specialty_build_failed",
      detail: clean(error instanceof Error ? error.message : "Specialty builder failed.", 220),
      datasets
    };
  }
  if (!built || typeof built !== "object" || !built.output || typeof built.output !== "object") {
    return {
      requested: true,
      status: "failed",
      error: "specialty_build_returned_no_output",
      datasets
    };
  }
  const specialtyCore = {
    task_id: taskId,
    agent_key: agentKey,
    operation: def.operation,
    output_type: def.outputType,
    generated_at: startedAt,
    summary: clean(built.summary, 600),
    output: built.output,
    datasets
  };
  const outputSha256 = await sha256Hex(stableStringify(specialtyCore));
  const specialty = {
    ...specialtyCore,
    sha256: outputSha256
  };
  const memoryKey = SPECIALTY_MEMORY_KEY_PREFIX + agentKey;
  const anchorTool = availableTools.find((x)=>x.tool_key === "zoz_company_runtime") || availableTools[0];
  // Idempotency: a prior artifact for this exact task is reused, never duplicated.
  const priorRows = await rest("zoz_pro_agent_memory?owner_id=eq." + encodeURIComponent(owner) + "&memory_key=eq." + encodeURIComponent(memoryKey) + "&select=id,memory_key,content,updated_at&limit=1");
  const prior = Array.isArray(priorRows) ? priorRows[0] : null;
  if (prior?.id && clean(prior?.content?.specialty?.task_id, 40) === taskId) {
    return {
      requested: true,
      status: "succeeded",
      reused: true,
      operation: def.operation,
      output_type: def.outputType,
      tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: clean(prior?.content?.specialty?.request_id, 80) || "recovered",
      artifact: {
        type: "zoz_pro_agent_memory",
        id: prior.id,
        memory_key: memoryKey,
        sha256: clean(prior?.content?.specialty?.sha256, 80) || outputSha256,
        records: readDatasets.reduce((acc, x)=>acc + x.records_read, 0),
        verified_at: prior.updated_at || startedAt
      }
    };
  }
  const requestId = randomId();
  let auditId = "";
  try {
    const auditRows = await rest("zoz_pro_tool_gateway_audit", {
      method: "POST",
      headers: {
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        owner_id: owner,
        agent_id: agent?.id || null,
        tool_id: anchorTool?.tool_id || null,
        tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
        capability: SPECIALTY_AUDIT_CAPABILITY_PREFIX + "." + def.operation,
        status: "running",
        request_id: requestId,
        details: {
          company_task_id: taskId,
          agent_key: agentKey,
          operation: def.operation,
          output_type: def.outputType,
          datasets: datasets.map((x)=>({
              dataset: x.dataset,
              status: x.status,
              records_read: x.records_read
            })),
          started_at: startedAt
        }
      })
    });
    auditId = clean(Array.isArray(auditRows) ? auditRows[0]?.id : "", 40);
    if (!auditId) throw new Error("execution_audit_start_record_missing");
    const content = {
      memory_type: "department_specialty_output",
      version: 1,
      specialty: {
        ...specialty,
        request_id: requestId
      },
      last_task: {
        task_id: taskId,
        agent_key: agentKey,
        at: startedAt
      },
      updated_at: startedAt
    };
    const title = "ZOZ Pro — " + def.titleAr + ": " + agentKey;
    if (prior?.id) {
      await rest("zoz_pro_agent_memory?id=eq." + encodeURIComponent(String(prior.id)) + "&owner_id=eq." + encodeURIComponent(owner), {
        method: "PATCH",
        body: JSON.stringify({
          title,
          content,
          status: "active",
          updated_at: startedAt
        })
      });
    } else {
      await rest("zoz_pro_agent_memory", {
        method: "POST",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          owner_id: owner,
          memory_key: memoryKey,
          project: "ZOZ Pro",
          title,
          content,
          status: "active",
          updated_at: startedAt
        })
      });
    }
    // Read-back verification: the artifact only counts when the stored row
    // carries this task's specialty marker and hash.
    const verifyRows = await rest("zoz_pro_agent_memory?owner_id=eq." + encodeURIComponent(owner) + "&memory_key=eq." + encodeURIComponent(memoryKey) + "&select=id,memory_key,content,updated_at&limit=1");
    const verified = Array.isArray(verifyRows) ? verifyRows[0] : null;
    if (!verified?.id || clean(verified?.content?.specialty?.task_id, 40) !== taskId || clean(verified?.content?.specialty?.sha256, 80) !== outputSha256) {
      throw new Error("department_specialty_readback_verification_failed");
    }
    if (ARTIFACT_HISTORY_ENABLED) {
      try {
        const historyRunRows = await rest("zoz_pro_agent_runs?task_id=eq." + encodeURIComponent(taskId) + "&owner_id=eq." + encodeURIComponent(owner) + "&select=id&order=started_at.desc&limit=1");
        const historyRunId = Array.isArray(historyRunRows) && historyRunRows[0]?.id ? historyRunRows[0].id : null;
        const historyRecords = readDatasets.reduce((acc, x)=>acc + (Number(x?.records_read) || 0), 0);
        const historyResult = await rest("zoz_pro_artifact_history", {
          method: "POST",
          headers: {
            Prefer: "return=minimal"
          },
          body: JSON.stringify({
            owner_id: owner,
            task_id: taskId,
            run_id: historyRunId,
            memory_id: verified.id,
            memory_key: memoryKey,
            agent_key: agentKey,
            operation: def.operation,
            output_type: def.outputType,
            artifact_sha256: outputSha256,
            artifact_bytes: new TextEncoder().encode(stableStringify(specialtyCore)).length,
            records: historyRecords,
            content: specialty,
            generated_at: startedAt,
            verified_at: verified.updated_at || null
          })
        }).catch((e)=>({
            error: {
              message: e instanceof Error ? e.message : String(e)
            }
          }));
        const historyError = historyResult?.error ? clean(historyResult.error.message || "artifact_history_insert_failed", 300) : null;
        if (historyError) await recordArtifactHistoryFailure(rest, clean, owner, memoryKey, taskId, historyError);
      } catch (_historyError) {
        await recordArtifactHistoryFailure(rest, clean, owner, memoryKey, taskId, clean(_historyError instanceof Error ? _historyError.message : _historyError, 300));
      }
    }
    await rest("zoz_pro_agent_memory_events", {
      method: "POST",
      headers: {
        Prefer: "return=minimal"
      },
      body: JSON.stringify({
        owner_id: owner,
        memory_key: memoryKey,
        event_type: "department_specialty_recorded",
        payload: {
          task_id: taskId,
          agent_key: agentKey,
          operation: def.operation,
          output_type: def.outputType,
          request_id: requestId,
          sha256: outputSha256,
          verified_at: verified.updated_at
        }
      })
    }).catch(()=>null);
    const finishedAt = nowIso();
    await rest("zoz_pro_tool_gateway_audit?id=eq." + encodeURIComponent(auditId) + "&owner_id=eq." + encodeURIComponent(owner), {
      method: "PATCH",
      body: JSON.stringify({
        status: "succeeded",
        details: {
          company_task_id: taskId,
          agent_key: agentKey,
          operation: def.operation,
          output_type: def.outputType,
          artifact_memory_id: verified.id,
          memory_key: memoryKey,
          sha256: outputSha256,
          verified_readback: true,
          summary: clean(built.summary, 600),
          started_at: startedAt,
          finished_at: finishedAt
        }
      })
    });
    return {
      requested: true,
      status: "succeeded",
      operation: def.operation,
      output_type: def.outputType,
      tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: requestId,
      artifact: {
        type: "zoz_pro_agent_memory",
        id: verified.id,
        memory_key: memoryKey,
        sha256: outputSha256,
        records: readDatasets.reduce((acc, x)=>acc + x.records_read, 0),
        // Explicit boolean, not a truthy value: the completion gate requires === true.
        verified_readback: true,
        verified_at: verified.updated_at || finishedAt
      }
    };
  } catch (error) {
    const message = clean(error instanceof Error ? error.message : "department_specialty_execution_failed", 260);
    if (auditId) {
      await rest("zoz_pro_tool_gateway_audit?id=eq." + encodeURIComponent(auditId) + "&owner_id=eq." + encodeURIComponent(owner), {
        method: "PATCH",
        body: JSON.stringify({
          status: "failed",
          details: {
            company_task_id: taskId,
            agent_key: agentKey,
            operation: def.operation,
            output_type: def.outputType,
            request_id: requestId,
            error: message,
            started_at: startedAt,
            finished_at: nowIso()
          }
        })
      }).catch(()=>null);
    }
    return {
      requested: true,
      status: "failed",
      operation: def.operation,
      output_type: def.outputType,
      tool_key: clean(anchorTool?.tool_key, 60) || "zoz_company_runtime",
      request_id: requestId,
      error: message
    };
  }
}
export function readDispatch(input) {
  const raw = input && typeof input === "object" && input._dispatch && typeof input._dispatch === "object" ? input._dispatch : {};
  return {
    lease_token: typeof raw.lease_token === "string" ? raw.lease_token : null,
    lease_expires_at: typeof raw.lease_expires_at === "string" ? raw.lease_expires_at : null,
    heartbeat_at: typeof raw.heartbeat_at === "string" ? raw.heartbeat_at : null,
    attempts: Math.max(0, Number(raw.attempts) || 0),
    not_before: typeof raw.not_before === "string" ? raw.not_before : null,
    last_error: typeof raw.last_error === "string" ? raw.last_error : null
  };
}
export function buildDispatchLease(input, nowMs, randomId) {
  const prior = readDispatch(input);
  const id = randomId || (()=>crypto.randomUUID());
  return {
    lease_token: id(),
    lease_expires_at: new Date(nowMs + LEASE_TTL_MS).toISOString(),
    heartbeat_at: new Date(nowMs).toISOString(),
    attempts: prior.attempts + 1,
    not_before: null,
    last_error: prior.last_error
  };
}
export function mergeDispatch(input, dispatch) {
  const base = input && typeof input === "object" ? input : {};
  return {
    ...base,
    _dispatch: dispatch
  };
}
export function heartbeatPatch(input, dispatch, nowIsoValue) {
  const next = {
    ...dispatch,
    heartbeat_at: nowIsoValue
  };
  return {
    input: mergeDispatch(input, next),
    updated_at: nowIsoValue
  };
}
export function computeBackoffMs(failures) {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, n - 1));
}
export function attemptsExhausted(attempts) {
  return attempts >= DISPATCH_MAX_ATTEMPTS;
}
export function staleRecoveryExhausted(recoveries) {
  return recoveries >= STALE_RECOVERY_MAX;
}
// PostgREST filter fragment that hides tasks whose dispatch backoff is still in
// the future. Tasks without a _dispatch marker stay eligible.
export function notBeforeQueueFilter(nowIsoValue) {
  return "&or=(input->_dispatch->>not_before.is.null,input->_dispatch->>not_before.lte." + encodeURIComponent(nowIsoValue) + ")";
}
// Lease guard appended to completion writes so a worker whose lease was
// recovered by the stale-task sweeper cannot clobber the new owner's work.
export function leaseGuardFilter(dispatch) {
  return "&input->_dispatch->>lease_token=eq." + encodeURIComponent(dispatch.lease_token || "");
}
