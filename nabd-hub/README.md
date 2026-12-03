# نبض - مدير الإشعارات (nabd-hub), v0.1.0-hub

Separate from `android-notification-agent/` (kept untouched). applicationId `com.zozpro.nabdhub`.

What it does: reads notifications of apps the user selects, after the user grants Notification access in Android settings.
Everything is off by default: capture, per-app consent, forwarding, content forwarding. The dashboard hides content by default.
What it does not do: reply, send, post, cancel notifications, accessibility, SMS, hiding its identity, bypassing Play Protect or WhatsApp.
Forwarding: only apps with forwarding on, HTTPS only, to the signed path `/functions/v1/mehwar-nabd-ingest`, per
`docs/NABD_INGEST_DESIGN.reference.md`. That endpoint does NOT exist yet. The client is unconnected and is tested against the
published test vector only. Content is empty unless "forward content" is on for that app.
Peach: official API/webhooks only, not implemented here. ChatGPT: no app connection is claimed; official API only, not implemented, no key or cost.
Local log and audit are plain text in app-private storage (not encrypted). The device secret is sealed with an Android Keystore key.

Status labels: unit tests, lint and a debug build ran locally (see PR). Not installed on a device. Play Protect result: unknown.
Distribution warning: a sideloaded app with NOTIFICATION_LISTENER is hard-blocked by Play Protect on the owner's vivo (see his screenshot of 13:30).

Build: `gradle testDebugUnitTest lintDebug assembleDebug` (Gradle 8.9, JDK 17, Android SDK 35).
Manifest gate: `python3 ci/check_manifest.py <(aapt dump xmltree app-debug.apk AndroidManifest.xml)`.
