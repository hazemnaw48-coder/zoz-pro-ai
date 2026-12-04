# Autonomy stop coverage matrix (generated from source at this commit)

Guard = owner-set pause row `company_autonomy_controls`; default-deny; unreadable controls fail closed. Evidence = test/zoz-autonomy-stop-coverage.test.mjs unless noted. Local fake-fetch tests only; NOT live-tested.


## zoz-pro-youtube-analytics (55 action names found in source)

| Action | Pause behavior | Evidence |
|---|---|---|
| ai_status | read-only, stays available (by design) | stays-available test |
| analytics | read-only, stays available (by design) | stays-available test |
| automation_history | read-only, stays available (by design) | stays-available test |
| autopilot_handoff | not guarded: disabled in source, does no work | source read |
| autopilot_run | GUARDED (scheduled) | zoz-autonomy-stop-other-functions.test.mjs |
| connect | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| content_calendar | read-only, stays available (by design) | stays-available test |
| generate_content_calendar | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| history | read-only, stays available (by design) | stays-available test |
| intake_archive | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_check_processing | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_create | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_finalize | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_list | read-only, stays available (by design) | stays-available test |
| intake_part_done | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_publish | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_review | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_signed_part | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_source_create | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_source_list | read-only, stays available (by design) | stays-available test |
| intake_source_revoke | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_start_youtube | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_status | read-only, stays available (by design) | stays-available test |
| intake_upload_part | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_vidiq_import | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_youtube_part | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| internal_validate | not guarded: auth check only | source read |
| live_monitor_run | GUARDED (scheduled) | zoz-autonomy-stop-other-functions.test.mjs |
| managed_channel_calendar | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channel_calendar_generate | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channel_connect | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channel_dashboard | read-only, stays available (by design) | stays-available test |
| managed_channel_set_privacy | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channel_snapshots | read-only, stays available (by design) | stays-available test |
| managed_channel_sync | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channel_update_video | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_channels | read-only, stays available (by design) | stays-available test |
| managed_political_news | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| managed_political_news_list | read-only, stays available (by design) | stays-available test |
| managed_political_news_review | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| recommendations | read-only, stays available (by design) | stays-available test |
| review_calendar_item | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| review_recommendation | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| save_snapshot | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| set_thumbnail | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| studio_generate | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| studio_list | read-only, stays available (by design) | stays-available test |
| update_video | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| video_analytics | read-only, stays available (by design) | stays-available test |
| videos | read-only, stays available (by design) | stays-available test |
| vidiq_account_save | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| vidiq_accounts_status | read-only, stays available (by design) | stays-available test |
| vidiq_research | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| vidiq_research_runs | read-only, stays available (by design) | stays-available test |
| vidiq_status | read-only, stays available (by design) | stays-available test |

Guarded here: 32; read-only: 19.

## zoz-tool-gateway (10 action names found in source)

| Action | Pause behavior | Evidence |
|---|---|---|
| channel_sync | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| intake_list | read-only, stays available (by design) | stays-available test |
| production_cycle | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| status | read-only, stays available (by design) | stays-available test |
| tiktok_ads_connect_start | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tiktok_ads_report | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tiktok_ads_save_credentials | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tiktok_ads_status | read-only, stays available (by design) | stays-available test |
| tiktok_ads_sync | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tiktok_sync | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |

Guarded here: 7; read-only: 3.

## zoz-pro-agent-control (6 action names found in source)

| Action | Pause behavior | Evidence |
|---|---|---|
| android_device_status | read-only, stays available (by design) | stays-available test |
| app_factory_overview | read-only, stays available (by design) | stays-available test |
| operator_overview | read-only, stays available (by design) | stays-available test |
| operator_preflight | read-only, stays available (by design) | stays-available test |
| run_safe_cycle | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tool_catalog | read-only, stays available (by design) | stays-available test |

Guarded here: 1; read-only: 5.

## zoz-pro-device-agent (21 action names found in source)

| Action | Pause behavior | Evidence |
|---|---|---|
| complete_job | read-only, stays available (by design) | stays-available test |
| device_health | read-only, stays available (by design) | stays-available test |
| device_intake_token | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| device_list | read-only, stays available (by design) | stays-available test |
| device_revoke | read-only, stays available (by design) | stays-available test |
| enable_flow_automation | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| enable_phone_control | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| heartbeat | read-only, stays available (by design) | stays-available test |
| job_approve | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| job_enqueue | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| job_list | read-only, stays available (by design) | stays-available test |
| pair_code_create | read-only, stays available (by design) | stays-available test |
| pair_exchange | read-only, stays available (by design) | stays-available test |
| poll_jobs | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| production_intake_complete | read-only, stays available (by design) | stays-available test |
| read_screen | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| request_app_control | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| request_flow_control_diagnostic | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| request_studio_read | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| tap | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |
| type_text | GUARDED, 423 + zero work calls; fail closed | paused + unreadable tests |

Guarded here: 12; read-only: 9.

Total newly guarded action names in this PR: 52 (plus the scheduled paths and the ones in the earlier patch).

## Other functions already covered earlier
- zoz-company-agent: all actions except status, autonomy_status, set_autonomy_controls (chain tests).
- zoz-pro-agent: autonomous_run (scheduled) and manual run_management_cycle, create_draft, dispatch_flow_prompt, books_monitor, record_book_snapshot, update_book_record, evaluate_latest_video; analyze actions stay open (zoz-autonomy-stop-other-functions.test.mjs).

## NOT covered, and why (exact list)
| Function | Why it cannot be guarded or tested in a Draft without DB/workflow/credential changes |
|---|---|
| zoz-screen-factory | owner-session only, built on supabase-js clients (`createClient`, esm import). Loading it under node needs a faked supabase-js module; I did not edit it blind. A guard is a few lines after the owner check; needs its own test harness |
| zoz-app-factory-source-write, zoz-app-factory-intake, zoz-app-factory-provision, zoz-factory-build, zoz-provision-private-repo | same: supabase-js clients; owner-session or autopilot-token driven. Not edited, not tested |
| zoz-managed-app-control (10 HTTP actions) | supabase-js client; its command execution is already covered because it runs inside company-agent `run_next`; its own HTTP actions are not |
| zoz-canva-multi-adapter (publish_creative, generate_image consume Canva credits) | no owner id in its request path (account_key based); guard needs an owner lookup design. NOT BUILT |
| zoz-canva-multi-connect, zoz-tiktok-ads (switch on action, OAuth/credential flows) | OAuth connect/callback flows, not autonomous execution; tiktok report/sync not guarded. NOT BUILT |
| zoz-whatsapp-control | has its own emergency_stop / is_enabled; not re-verified |
| Supabase cron jobs and the Cloud Run/Vercel workers | the scheduler cannot be stopped from function code. Owner action in the Supabase dashboard |
| Anything on the phone itself (the Android app) | the app keeps its own local state; a 423 from poll_jobs stops new server jobs, but locally queued behavior is NOT TESTED |

## Factory / provisioning / managed-app-control guards (this branch, test/zoz-autonomy-stop-factory.test.mjs, fake supabase-js, 54 tests)
| Function | While paused (423, zero work) | Stays open |
|---|---|---|
| zoz-screen-factory | enqueue, execute, recover, tick | list |
| zoz-managed-app-control | approve, create_worker_token, enqueue, register_app, run_fieldops_worker, set_autonomy, worker_claim (token read only) | list, list_apps, worker_complete |
| zoz-app-factory-source-write | all | none |
| zoz-app-factory-intake | all | none |
| zoz-app-factory-provision | all | none |
| zoz-factory-build | all | none |
| zoz-provision-private-repo | all (owner session or autopilot token) | none |
Controls unreadable -> 503, zero work. Still unguarded: Canva adapter/connect, TikTok Ads (pending separate approval), WhatsApp control, cron/Workers, Android.
