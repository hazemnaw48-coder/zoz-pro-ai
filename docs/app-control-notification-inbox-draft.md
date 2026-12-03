# ZOZ App Control — Notification Inbox (Draft)

## Current behavior
- Android NotificationListenerService accepts notifications only from `com.whatsapp` and `com.whatsapp.w4b`.
- Message previews are stored on-device in an AES-GCM encrypted SharedPreferences payload; the AES key is held by Android Keystore.
- Entries are capped at 100 and expire after 24 hours when the inbox is read.
- Obvious OTP, password, CVV, and long card-like number content is replaced with a generic sensitive-content marker.
- The inbox screen is Arabic RTL and exposes Notification Access, an explicit monitoring switch, refresh, and immediate clear.

## Explicit exclusions
- No auto-reply and no background message sending.
- No server upload or cloud relay of notification contents.
- No Accessibility automation changes.
- No Peach/Chrome source allow-list until the actual Android package and notification behavior are verified.

## Known limitations before device validation
- Android may suppress or redact notification previews; this component cannot retrieve chat history.
- Android notification-listener access and app notification permission must be granted by the device owner.
- The service must be validated on the target OEM/device, including app process restrictions and notification grouping.
- The existing installed APK signing certificate has not yet been compared with a candidate build; do not replace the installed app until verified.

## Validation gate
Do not merge or distribute until CI unit tests, lint, and debug APK assembly pass, then perform device-level tests for notification capture, deduplication, dismissal, expiry, clear, and revoked permission. Any release artifact remains a debug build and must not be presented as production-signed.
