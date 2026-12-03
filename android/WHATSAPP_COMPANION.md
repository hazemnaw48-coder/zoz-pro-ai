# ZOZ WhatsApp Companion (Phase 1: suggestion only)

Lives inside the existing Flow Bridge module (`com.zozpro.flowbridge.companion`). No new project, library, subscription or paid service. No Peach, no Meta Cloud API.

## What it does
- Reads notifications of **WhatsApp** (`com.whatsapp`) and **WhatsApp Business** (`com.whatsapp.w4b`) through `NotificationListenerService`, only after the user turns on "Notification access" in Android settings (the app shows the reason first, then opens that system screen).
- Uses only what the notification shows: sender/conversation name and message text. Everything else is ignored.
- Merges consecutive messages of one conversation (8 s quiet window, 12 per batch), drops repeats (WhatsApp re-posts the same text on every update).
- Builds a short summary and a suggested reply **on the device** (rules and templates, Arabic or English). Shows them as a private local notification and in the Companion screen.
- Opened from the main screen: button "ZOZ WhatsApp Companion".

## What it never does
- Never sends, replies, taps or types anything. No `RemoteInput` in Phase 1.
- Never uses Accessibility for WhatsApp, never reads WhatsApp files or databases, never bypasses system protection.
- Never changes WhatsApp settings or privacy.
- Never writes message text to logs or analytics. There is no analytics in this code path.
- Makes no network call. Nothing is sent to the ZOZ engine in Phase 1.

## Settings (all local)
- Instant capture switch (default **off**).
- WhatsApp and Business / WhatsApp only / Business only.
- Exclude conversations or senders by name (their history is removed too).
- Delete local history (removes the history file). Revoking Notification access in system settings stops everything.

## Local data
`zoz_companion_history.json` in app-private storage (`allowBackup=false`): sender, summary, suggested reply, time. At most 100 items and 7 days. Dedup and batching state is in memory only.

## Engine and model provider
- The ZOZ engine path (device-agent with the Keystore device token) exists, but it has no action for message suggestions, and the production project has no working non-Gemini model provider (secrets: Gemini keys and a Cloudflare account id only, no Cloudflare API token, no OpenRouter, no Cohere). Gemini is not a default.
- Because of that, Phase 1 does not call the engine. `SuggestionEngine` is the extension point: a later engine-backed implementation needs (1) a new device-agent action (needs a separate deploy approval), (2) a free provider chosen by the owner, (3) an explicit opt-in switch. Only the minimum text would be sent.

## Phase 2 (not built)
Native reply from the notification (`RemoteInput`) with per-message user approval, only if WhatsApp exposes the action on that device.

## Real limits
- Silent or muted chats may not post a notification, so they are not seen.
- If notification content is hidden (lock screen settings, WhatsApp "show content" off), only a counter such as "3 new messages" arrives. It is ignored.
- Messages that arrive while the chat is open on screen usually produce no notification.
- Photos, voice notes, stickers, documents and locations appear only as a generic label. Their content is not read.
- Group messages arrive with the group name and, when Android provides it, the person's name.
- Vendor battery optimisation, Doze and background limits can stop or delay the listener. The user may need to exempt the app.
- Android may drop or collapse notifications. There is no guarantee that every message is captured.
- Notification access is a broad Android permission: while it is on, Android lets the app see all notifications. The code filters to the two WhatsApp packages and discards everything else immediately.
