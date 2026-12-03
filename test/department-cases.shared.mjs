// Shared synthetic department fixtures (non-production). Imported by the
// execution test suite and by the evidence generator so both exercise exactly
// the same data shapes loadDepartmentToolContext produces.

import assert from "node:assert/strict";

export const TEST_BINDINGS = {
  ceo: ["zoz_company_runtime", "supabase", "zoz_tool_gateway", "youtube_data_api", "tiktok_display_api", "zoz_production_center", "zoz_content_studio", "amazon_kdp", "github", "notion"],
  research_lead: ["gemini", "youtube_data_api", "tiktok_display_api", "supabase"],
  content_producer: ["gemini", "youtube_data_api", "tiktok_display_api", "zoz_content_studio", "zoz_production_center"],
  digital_product_manager: ["gemini", "amazon_kdp", "supabase"],
  publishing_manager: ["gemini", "amazon_kdp", "zoz_production_center"],
  services_manager: ["gemini", "supabase", "zoz_content_studio"],
  software_engineer: ["gemini", "supabase", "zoz_company_runtime", "github", "notion"],
  app_factory_engineer: ["gemini", "supabase", "zoz_company_runtime", "github", "notion"],
  app_factory_product_designer: ["gemini", "supabase", "github"],
  app_factory_ui_engineer: ["gemini", "supabase", "github"],
  app_factory_backend_engineer: ["gemini", "supabase", "github"],
  app_factory_build_engineer: ["gemini", "supabase", "github"],
  sales_agent: ["gemini", "youtube_data_api", "tiktok_display_api", "zoz_content_studio"],
  paid_media_director: ["gemini", "supabase", "zoz_company_runtime", "zoz_tool_gateway", "tiktok_marketing_api"],
  tiktok_ads_operator: ["gemini", "supabase", "zoz_tool_gateway", "tiktok_marketing_api"],
  ads_performance_analyst: ["gemini", "supabase", "tiktok_marketing_api"],
  ads_compliance_reviewer: ["gemini", "supabase", "tiktok_marketing_api"],
  finance_controller: ["gemini", "amazon_kdp", "supabase"],
  operations_qa: ["gemini", "supabase", "zoz_tool_gateway", "zoz_company_runtime", "youtube_data_api", "tiktok_display_api", "zoz_production_center", "github", "notion"]
};
export const DATASET_TOOL = {
  youtube_channels: "youtube_data_api", youtube_snapshots: "youtube_data_api",
  tiktok_accounts: "tiktok_display_api",
  content_calendar: "zoz_content_studio", content_scripts: "zoz_content_studio",
  production_intake: "zoz_production_center",
  amazon_kdp_report_store: "amazon_kdp", amazon_kdp_sales_snapshots: "amazon_kdp",
  company_queue: "supabase", product_leads: "supabase",
  fieldops_companies: "supabase", fieldops_payments: "supabase",
  fieldops_expenses: "supabase", fieldops_subscription_payments: "supabase",
  paid_media_accounts: "supabase", paid_media_campaign_drafts: "supabase",
  agent_runs: "zoz_company_runtime", gateway_audit: "zoz_tool_gateway",
  github_repository: "github", notion_workspace: "notion"
};
export const DEPARTMENT_CASES = {
  ceo: {
    data: {
      company_queue: { total_seen: 3, by_status: { queued: 1, completed: 2 }, recent: [{ id: "t1", title: "مهمة", status: "queued", created_at: "2026-12-02T00:00:00.000Z" }] },
      agent_runs: [{ id: "r1", status: "succeeded" }, { id: "r2", status: "failed", error: "boom" }],
      gateway_audit: [{ tool_key: "github", status: "failed", created_at: "2026-12-02T00:00:00.000Z" }],
      youtube_channels: [{ channel_id: "c1", status: "connected" }],
      tiktok_accounts: [{ slot_key: "s1" }],
      amazon_kdp_report_store: [{ id: "b1" }],
      amazon_kdp_sales_snapshots: [{ book_id: "b1", units_sold: 2, orders: 2, pages_read: 10, royalties: 5, currency: "USD" }],
      content_scripts: [{ status: "ready" }]
    },
    assert(output) {
      assert.equal(output.kpis.agent_runs.failures, 1);
      assert.equal(output.kpis.gateway_audit.failures, 1);
      assert.equal(output.kpis.kdp_period_totals.royalties, 5);
      assert.ok(output.risks.length >= 2);
      assert.ok(output.recommended_focus.length >= 1);
    }
  },
  research_lead: {
    data: {
      youtube_channels: [{ channel_id: "c1", name: "قناة" }],
      youtube_snapshots: [{ channel_id: "c1", metrics: { views: 100 }, video_count: 5 }],
      tiktok_accounts: [{ slot_key: "s1", videos: [{ id: "v1", title: "فيديو رائد", view_count: 1000, like_count: 50, comment_count: 5, share_count: 5 }] }]
    },
    assert(output) {
      assert.equal(output.youtube_coverage.snapshots, 1);
      assert.deepEqual(output.youtube_coverage.metric_keys, ["views"]);
      assert.equal(output.tiktok_top_videos[0].views, 1000);
      assert.equal(output.tiktok_top_videos[0].engagement_rate, 0.06);
      assert.equal(output.recommended_topics[0].source_video, "فيديو رائد");
    }
  },
  digital_product_manager: {
    data: {
      amazon_kdp_report_store: [{ id: "b1", title: "كتاب أول", status: "live" }, { id: "b2", title: "كتاب ثانٍ", status: "draft" }],
      amazon_kdp_sales_snapshots: [{ book_id: "b1", units_sold: 3, orders: 2, pages_read: 50, royalties: 7.5, currency: "USD" }]
    },
    assert(output) {
      assert.equal(output.catalog_size, 2);
      assert.equal(output.per_book_performance[0].royalties, 7.5);
      assert.equal(output.top_earner.title, "كتاب أول");
      assert.equal(output.books_without_sales_data.length, 1);
      assert.equal(output.books_without_sales_data[0].title, "كتاب ثانٍ");
    }
  },
  publishing_manager: {
    data: {
      production_intake: [{ id: "a1", title: "فيديو", status: "processing", youtube_processing_status: "pending", updated_at: "2026-11-01T00:00:00.000Z" }],
      amazon_kdp_report_store: [{ id: "b1", title: "كتاب", status: "draft" }]
    },
    assert(output) {
      assert.equal(output.intake_by_status.processing, 1);
      assert.equal(output.stuck_assets.length, 1);
      assert.equal(output.stuck_assets[0].age_days, 32);
      assert.equal(output.books_not_live.length, 1);
      assert.ok(output.blockers.length >= 2);
    }
  },
  services_manager: {
    data: {
      product_leads: { total_seen: 10, by_status: { new: 6, contacted: 4 }, consented: 4, recent: [{ status: "new", source: "web", experience_level: "beginner", consent: true, created_at: "2026-12-01T00:00:00.000Z" }] },
      fieldops_companies: [{ id: "f1", name: "شركة خدمات", currency: "EGP" }],
      content_calendar: [{ status: "planned" }, { status: "published" }]
    },
    assert(output) {
      assert.equal(output.lead_funnel.consent_rate, 0.4);
      assert.equal(output.lead_segments.by_source.web, 1);
      assert.equal(output.service_companies.length, 1);
      assert.equal(output.upcoming_content, 1);
    }
  },
  software_engineer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [{ sha: "abcdef123456" }], verified_at: "2026-12-03T09:00:00.000Z" },
      notion_workspace: { workspace_user: "zoz", accessible_pages: 2 },
      agent_runs: [{ id: "r1", status: "failed", error: "timeout" }],
      gateway_audit: [{ tool_key: "github", status: "failed" }],
      company_queue: { total_seen: 1, by_status: { queued: 1 }, recent: [] }
    },
    assert(output) {
      assert.equal(output.repository.available, true);
      assert.equal(output.repository.latest_commit_sha, "abcdef123456".slice(0, 12));
      assert.equal(output.runtime.failures, 1);
      assert.equal(output.gateway.failing_tools[0], "github");
      assert.ok(output.suggested_actions.length >= 2);
    }
  },
  app_factory_engineer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [{ sha: "abc" }] },
      company_queue: { total_seen: 1, by_status: { queued: 1 }, recent: [{ id: "t1", title: "بناء تطبيق جديد", status: "queued" }] },
      agent_runs: [{ id: "r1", status: "succeeded" }]
    },
    assert(output) {
      assert.equal(output.pipeline_tasks.app_related_recent.length, 1);
      assert.deepEqual(output.next_actions, ["الخط جاهز لاستقبال مواصفة منتج"]);
    }
  },
  app_factory_product_designer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [] },
      company_queue: { total_seen: 2, by_status: { queued: 2 }, recent: [{ id: "t1", title: "ميزة تسجيل الدخول", status: "queued" }, { id: "t2", title: "ميزة الملف الشخصي", status: "queued" }] }
    },
    assert(output) {
      assert.equal(output.candidate_features.length, 2);
      assert.equal(output.candidate_features[0].name, "ميزة تسجيل الدخول");
      assert.equal(output.open_questions.length, 3);
    }
  },
  app_factory_ui_engineer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [] },
      company_queue: { total_seen: 2, by_status: { queued: 2 }, recent: [{ id: "t1", title: "شاشة الرئيسية" }, { id: "t2", title: "شاشة الإعدادات" }] }
    },
    assert(output) {
      assert.equal(output.screens.length, 2);
      assert.deepEqual(output.screens[0].states, ["loading", "empty", "error", "ready"]);
      assert.ok(output.screens[0].components.includes("EmptyState"));
    }
  },
  app_factory_backend_engineer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [{ sha: "abc" }] },
      company_queue: { total_seen: 1, by_status: { queued: 1 }, recent: [{ id: "t1", title: "مزامنة الحسابات" }] }
    },
    assert(output) {
      assert.equal(output.endpoints.length, 1);
      assert.deepEqual(output.endpoints[0].routes, ["GET /v1/resource-1", "POST /v1/resource-1"]);
      assert.equal(output.data_entities.length, 1);
      assert.ok(output.integration_notes.length >= 2);
    }
  },
  app_factory_build_engineer: {
    data: {
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [{ sha: "abc" }] },
      agent_runs: [{ id: "r1", status: "succeeded" }],
      company_queue: { total_seen: 1, by_status: { queued: 1 }, recent: [] }
    },
    assert(output) {
      assert.equal(output.overall, "ready");
      assert.equal(output.pass_count, 4);
      assert.equal(output.fail_count, 0);
    }
  },
  sales_agent: {
    data: {
      youtube_channels: [{ channel_id: "c1", name: "قناة", status: "connected" }],
      youtube_snapshots: [{ channel_id: "c1", metrics: {}, video_count: 3 }],
      tiktok_accounts: [{ slot_key: "s1", profile: { follower_count: 500 }, videos: [{ id: "v1", title: "فيديو", view_count: 200, like_count: 10, comment_count: 2, share_count: 1 }] }],
      content_scripts: [{ status: "ready" }, { status: "draft" }]
    },
    assert(output) {
      assert.equal(output.audience.tiktok_followers_total, 500);
      assert.equal(output.assets.scripts_ready, 1);
      assert.equal(output.top_content[0].views, 200);
      assert.equal(output.talking_points.length, 1);
    }
  },
  paid_media_director: {
    data: {
      paid_media_accounts: [{ advertiser_name: "حساب رئيسي", account_status: "active", currency: "EGP", last_verified_at: "2026-12-02T00:00:00.000Z" }],
      paid_media_campaign_drafts: [{ campaign_name: "حملة 1", status: "draft", daily_budget_egp: 100 }, { campaign_name: "حملة 2", status: "draft", daily_budget_egp: 150 }],
      company_queue: { total_seen: 0, by_status: {}, recent: [] },
      agent_runs: [{ id: "r1", status: "succeeded" }]
    },
    assert(output) {
      assert.equal(output.planned_daily_budget_egp, 250);
      assert.equal(output.account_issues.length, 0);
      assert.equal(output.drafts_by_status.draft, 2);
    }
  },
  tiktok_ads_operator: {
    data: {
      paid_media_accounts: [{ advertiser_name: "حساب رئيسي", account_status: "active", last_verified_at: "2026-12-01T00:00:00.000Z" }],
      paid_media_campaign_drafts: [{ campaign_name: "حملة بلا ميزانية", status: "draft", daily_budget_egp: 0 }],
      gateway_audit: [{ tool_key: "tiktok_marketing_api", status: "succeeded" }]
    },
    assert(output) {
      const budget = output.checks.find((c) => c.check === "draft_has_budget");
      assert.equal(budget.status, "warn");
      const freshness = output.checks.find((c) => c.check === "account_verification_freshness");
      assert.equal(freshness.status, "pass");
      assert.equal(output.action_items.length, 1);
    }
  },
  ads_performance_analyst: {
    data: {
      paid_media_campaign_drafts: [{ campaign_name: "حملة", status: "draft", daily_budget_egp: 100 }],
      paid_media_accounts: [{ advertiser_name: "حساب", account_status: "active" }],
      gateway_audit: [{ tool_key: "tiktok_marketing_api", status: "succeeded" }]
    },
    assert(output) {
      assert.equal(output.budget_landscape.total_planned_daily_budget_egp, 100);
      assert.equal(output.data_gaps.length, 1);
      assert.equal(output.integration_health.failures, 0);
    }
  },
  ads_compliance_reviewer: {
    data: {
      paid_media_campaign_drafts: [
        { campaign_name: "حملة سليمة", promoted_offer: "عرض", daily_budget_egp: 100 },
        { campaign_name: "", promoted_offer: "", daily_budget_egp: 900 }
      ],
      paid_media_accounts: [{ advertiser_name: "حساب", account_status: "active", last_error: "token expired" }]
    },
    assert(output) {
      assert.equal(output.reviewed_drafts, 2);
      assert.equal(output.violations.length, 3);
      assert.equal(output.warnings.length, 1);
      assert.ok(output.policy_notes.length >= 2);
    }
  },
  finance_controller: {
    data: {
      amazon_kdp_report_store: [{ id: "b1", title: "كتاب" }],
      amazon_kdp_sales_snapshots: [{ book_id: "b1", units_sold: 1, orders: 1, pages_read: 20, royalties: 10, currency: "USD" }],
      fieldops_payments: [{ company_id: "f1", amount: 1000, currency: "EGP", status: "posted" }],
      fieldops_expenses: [{ company_id: "f1", amount: 300, currency: "EGP", status: "approved" }],
      fieldops_subscription_payments: [{ company_id: "f1", amount_egp: 200, status: "paid" }]
    },
    assert(output) {
      assert.equal(output.kdp.royalties, 10);
      assert.equal(output.fieldops.verified_subscription_revenue_egp, 200);
      assert.equal(output.fieldops.net_services_egp, 900);
    }
  },
  operations_qa: {
    data: {
      company_queue: { total_seen: 1, by_status: { queued: 1 }, recent: [{ id: "t1", title: "مهمة قديمة", status: "queued", created_at: "2026-11-01T00:00:00.000Z" }] },
      agent_runs: [{ id: "r1", status: "succeeded" }],
      gateway_audit: [{ tool_key: "github", status: "succeeded" }],
      github_repository: { login: "octo", repository: "zoz-pro-ai", recent_commits: [{ sha: "abc" }] },
      notion_workspace: { workspace_user: "zoz", accessible_pages: 1 }
    },
    assert(output) {
      assert.equal(output.fail_count, 1);
      assert.equal(output.pass_count, 4);
      assert.equal(output.findings.length, 1);
      assert.match(output.findings[0], /no_ancient_queued_tasks/);
    }
  }
};
