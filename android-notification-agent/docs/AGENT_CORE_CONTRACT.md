# Agent Core / ZOZ Intelligence local contract (design, mock only in V1)

Status: **design + mock**. V1 has no INTERNET permission, so no real adapter can run. Nothing here is deployed.

## Principles
1. Raw message text never leaves the phone in V1. The request carries derived fields only (`AgentCoreRequest` in `core/AgentCoreContract.kt`).
2. Upload of any derived data is per-conversation opt-in by the owner (`ownerApprovedUpload`), default false.
3. Every response has `requiresOwnerApproval = true`. The app never executes an external action without an approved draft (`ApprovalGate`), and in V1 even approved drafts are blocked from leaving the app (`ActionResult.BlockedInV1`).
4. Sending stays in the official WhatsApp app, by the owner's hand.

## Request / response (schema v0)
Request: `deviceId, entryId, app, isGroup, category, priority, lang, messageCount, hasMedia, ownerApprovedUpload`.
Response: `entryId, suggestedCategory, suggestedPriority, requiresOwnerApproval, networkUsed`.

## Device authentication (design for a later version)
- Enrollment: the owner starts it in the app; the app creates a device key pair in Android Keystore. The public key is registered in ZOZ Control Center only after the owner approves in the owner session.
- Each request is signed by the device key with a timestamp and nonce. The server rejects stale or reused nonces and unknown or revoked devices.
- Revocation: the owner revokes the device in ZOZ Control Center. A local "Stop" also disables capture and any upload.
- Scopes: `classify.derived` only. A scope for raw text would need a separate owner decision.

## Owner approval flow
Draft created locally -> owner reviews on device -> Approve/Reject (local) -> (future) approved drafts may be queued to the engine, which still needs its own approval before any external effect.

## What is required before a real adapter exists
- A new owner-approved version with a new, reviewed permission set (INTERNET would be added only then).
- A device-agent action for message classification and a working free model provider (today only Gemini is configured, and the owner banned it by default).
- Encryption of local storage, implemented and tested.
