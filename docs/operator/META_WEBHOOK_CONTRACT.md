# Meta WhatsApp webhook contract and event router (LOCAL-PROVEN with signed synthetic payloads; NOT live)

Nothing here is connected to a real WhatsApp Business number. No Meta app, webhook subscription or credential exists in this repo. The tests sign synthetic payloads with a test secret.

## Endpoint
`/operator/whatsapp` (only when `ZOZ_OPERATOR_ENABLED=1`; otherwise 404)
- `GET` verification: `hub.mode=subscribe`, `hub.verify_token` equal to `META_WHATSAPP_VERIFY_TOKEN`, returns `hub.challenge` as text/plain. Otherwise 403.
- `POST` events: header `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the RAW body, key = META_WHATSAPP_APP_SECRET>`, constant-time compare. Missing/invalid => 401, nothing parsed. Body limit 256 KB (413). Invalid JSON => 400. Valid => 200 (Meta retries non-2xx).
- Payload shape handled: `object = whatsapp_business_account`; `entry[].changes[]` with `field = messages`; `value.metadata.phone_number_id` must equal `META_WHATSAPP_PHONE_NUMBER_ID` (else ignored); `value.messages[]` (id, from, type, timestamp, text.body) and `value.statuses[]` (id, status, recipient_id). Other fields are ignored and counted.

## Routes (src/operator/router.js). One route per event, fixed permissions
| route | source | create jobs | approve | reply | notes |
|---|---|---|---|---|---|
| owner_command | message from the verified owner phone with an active session | yes | yes (separate message bound to job and code) | yes | the only route into the job queue |
| customer | message from any other number | no | no | no | recorded as metadata (masked number, length, digest), never answered |
| support | message from a number in `ZOZ_OPERATOR_SUPPORT_PHONES` | no | no | no | same powers as customer, separate counters |
| delivery_status | `statuses[]` | no | no | no | audit only |
| system_alert | ingest `source=system_alert` | no | no | no | owner-visible record, command-looking text is not executed |
| instinct_notice | ingest `source=instinct_notice` | no | no | no | same |
| unknown | unsupported field | no | no | no | counted |
Ingest (`/operator/ingest`, timestamped HMAC, separate secret) with any other `source` keeps the owner-relay behaviour: owner only, safe commands only, approvals refused.

## Dedupe and audit
- Dedupe key `tenant:route:<route>:<message id | status id:status>`, persisted with the store (survives restart on file/Postgres store). Owner messages are deduped inside the job queue by message id.
- Every decision writes a `route_event` to the event feed; the route inbox keeps the last 200 entries with masked sender, text length and a 12-hex digest. Message bodies from non-owner routes are never stored.
- `GET /operator/routes` (bearer): permission table, per-route counters (received, duplicate, other_number...), recent entries.

## Not covered / still blocked
- A customer or support reply path does not exist on purpose. Adding one needs an owner decision, approved templates and a real number.
- No live webhook: needs a WhatsApp Business API number, a Meta app with this URL subscribed and the app secret set on the host. Instinct's own WhatsApp line cannot deliver events to ZOZ.
- Media, interactive and template-status payloads are only classified as non-text; no business handling.
