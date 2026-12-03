# ZOZ Notification Agent (standalone Android app, V1 local)

Independent app. Not Flow Bridge (`com.zozpro.flowbridge.*`), not Companion PR #105 (kept untouched as reference), not the Meta Cloud API channel, not Peach.

- applicationId `com.zozpro.notifagent`, Kotlin + Compose, minSdk 26 (Android 8+), targetSdk 35.
- Reads WhatsApp (`com.whatsapp`) and WhatsApp Business (`com.whatsapp.w4b`) notifications **after the user grants Notification access** in Android settings.
- Local only: aggregation, de-duplication, rule-based classification (AR/EN), summary, reply suggestion, task draft, log screen, settings, instant stop, chat exclusions, history wipe, retention.
- **No** INTERNET, Accessibility, MANAGE_EXTERNAL_STORAGE or any other `uses-permission`. CI fails the build if one appears (aapt2 + merged manifest gate).
- **Ordinary WhatsApp: owner-tapped sending only.** The owner approves a draft in the app and taps the approval button; the reply then goes through the notification's native reply action (RemoteInput) held in memory. The general auto-send was permanently removed (owner directive 2026-12-03 03:18).
- **WhatsApp Business only: scoped auto reply (directive 03:51).** OFF by default, its own allowlist, hard-coded to `com.whatsapp.w4b` in code, with the safety policy and rate limits (5 min per chat, 6/hour, 20/day). No other channel is affected; there is no general sending.
- Agent Core / ZOZ Intelligence: documented local contract plus a mock adapter only (`docs/AGENT_CORE_CONTRACT.md`). No network, no real messages passed.
- Storage: plain text lines in the app's private directory. **Not encrypted.** No encryption is claimed.

## Layout
- `app/src/main/java/com/zozpro/notifagent/core/` pure Kotlin (Model, Parser, Classifier, Drafts, Engine, Store, Approval, AgentCoreContract)
- `.../WhatsAppNotificationListener.kt` the only Android intake point; `Runtime.kt` private stores; `ui/MainActivity.kt` Compose UI
- `app/src/test/.../AcceptanceTest.kt` synthetic acceptance tests
- CI: `.github/workflows/zoz-notification-agent-android.yml`

## Known limits (V1)
- Classification is keyword rules, labelled "initial". No model.
- WhatsApp may hide text on the lock screen or when the owner turns off notification previews; those notifications are skipped and nothing is stored.
- Reply approval is a local flag plus the owner-tapped button; there is no automatic send path.
- Not yet run on a real phone. Emulator results are reported separately in the PR.
