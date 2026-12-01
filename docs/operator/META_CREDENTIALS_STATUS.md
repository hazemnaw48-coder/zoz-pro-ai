# Meta / WhatsApp credentials — status and the exact owner steps

Checked 2026-12-01 13:34–13:35 EET, read-only. **Names only were read; no value was read, printed, logged or stored.**
Scope: the operator link (`zoz-whatsapp-control`, project `oxyzxbkwhafzaztraowc`). Nothing was created, changed or deployed.

## 1. What the function reads

`supabase/functions/zoz-whatsapp-control/index.ts` reads exactly six Meta variables:

| Name | Used for | Present? |
| --- | --- | --- |
| `META_WHATSAPP_APP_SECRET` | verifies `X-Hub-Signature-256` on every inbound webhook | **absent** |
| `META_WHATSAPP_VERIFY_TOKEN` | answers the `hub.challenge` handshake when the callback URL is saved | **absent** |
| `META_WHATSAPP_ACCESS_TOKEN` | Graph sends, and the token check | **absent** |
| `META_WHATSAPP_PHONE_NUMBER_ID` | which business number sends | **absent** |
| `META_WHATSAPP_WABA_ID` | WhatsApp Business Account binding | **absent** |
| `META_GRAPH_API_VERSION` | Graph version, e.g. `v21.0` | **absent** |

## 2. Where they were looked for

| Store | How it was read | Result |
| --- | --- | --- |
| Supabase project / Edge Function secrets | Management API `GET /v1/projects/oxyzxbkwhafzaztraowc/secrets` | 15 names, **no `META_*`**: CLOUDFLARE_ACCOUNT_ID, GEMINI_API_KEY, GEMINI_API_KEY_ZOZ_HAZEM, GEMINI_API_KEY_ZOZ_MANAGER, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NOTION_API_KEY, SUPABASE_ANON_KEY, SUPABASE_DB_URL, SUPABASE_JWKS, SUPABASE_PUBLISHABLE_KEYS, SUPABASE_SECRET_KEYS, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL, ZOZ_OWNER_EMAIL |
| Supabase Vault (in-database secret store) | `select name from vault.secrets` | 15 names, **no Meta entry**: mehwar_factory_bridge_v1, zoz_autopilot_secret, zoz_canva_oauth_* (3), zoz_external_* (canva, github, notion), zoz_hf_*, zoz_tiktok_* (3), zoz_vidiq_* (3) |
| Instinct vault (logins) | entry list | 10 entries: Gemini, 3 GitHub PATs, Metricool, 2 Supabase access tokens, Supabase owner account, 2 Zernio. **No Meta entry** |

Conclusion: the six Meta values exist nowhere the operator can reach, so `meta_webhook_ready=false` and `meta_send_ready=false` are correct, not a bug.

## 3. The owner steps that issue them

All of these are owner-account actions in Meta's and Supabase's dashboards. None of them spends money. Values go into the Supabase secret form directly; they must never be pasted into a chat message.

1. **Meta app** — https://developers.facebook.com/apps/ → the ZOZ app (type *Business*) → add the **WhatsApp** product if it is not already there.
2. **Number and WABA ids** — app → WhatsApp → **API Setup**: copy *Phone number ID* and *WhatsApp Business Account ID*. If the number is not yet on the app, add it there and complete its verification (Meta reviews the display name).
3. **App secret** — app → App settings → Basic → *App secret* → **Show**. This is `META_WHATSAPP_APP_SECRET`; it is what makes webhook signatures verifiable.
4. **Access token** — for a token that does not expire in 24 hours, use a system user: https://business.facebook.com/settings/system-users → the ZOZ system user → *Generate token* → assign the app and the `whatsapp_business_messaging` + `whatsapp_business_management` permissions. That value is `META_WHATSAPP_ACCESS_TOKEN`.
5. **Verify token** — any random string the owner chooses (it is only a shared handshake value). That is `META_WHATSAPP_VERIFY_TOKEN`.
6. **Graph version** — the version the app is pinned to in the dashboard (currently `v21.0` or later). That is `META_GRAPH_API_VERSION`.
7. **Store them on the function** — https://supabase.com/dashboard/project/oxyzxbkwhafzaztraowc/settings/functions → *Edge Function secrets* → add the six names with their values (the 15 names above live there). Equivalent CLI: `supabase secrets set NAME=value` from a machine that holds the project.
8. **Webhook** — app → WhatsApp → **Configuration** → *Callback URL* `https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-whatsapp-control`, *Verify token* = the same `META_WHATSAPP_VERIFY_TOKEN`, then **Verify and save**, then subscribe the **messages** field. Meta allows one callback URL per app; this is it, and the operator reads the tasks the function stores rather than registering a second one.
9. **A test recipient** — the business number is the owner's own phone, and Meta does not deliver a message from a number to that same number. The live outbound half therefore needs one recipient the app is allowed to message: a second number added as a test recipient in the app, or the app's own test number. Never a customer.

## 4. How to tell it worked, without reading any value

- `GET https://oxyzxbkwhafzaztraowc.supabase.co/functions/v1/zoz-whatsapp-control?health=1` → `meta_webhook_ready` and `meta_send_ready` both `true` (today: both `false`).
- The callback save in step 8 either succeeds or Meta shows the exact error; a bad signature shows up as a rejected POST, not a silent drop.
- `node scripts/operator-live-cycle.mjs` (this repo) runs the whole check list: health flags, a read-only Graph lookup of the number, a signed webhook POST with our own `wamid.LIVETEST.*` id, and — only with `--send-test --to <test number>` — one real outbound with the provider message id printed. It prints no secret and refuses to send to the business number.
- Counters after a real inbound (read-only SQL):
  `select (select count(*) from zoz_whatsapp_webhook_events) ev, (select count(*) from zoz_whatsapp_messages) msg, (select count(*) from zoz_whatsapp_outbox) ob, (select count(*) from zoz_pro_company_tasks where input->>'source'='whatsapp_inbound') inbound;`
  All four are `0` today: no WhatsApp event has ever reached the function.

## 5. What stays untouched until the secrets exist

The live function (version 6, active) is not replaced, the webhook is not pointed anywhere, no cron is enabled and no Worker is modified. The code that consumes the link (`src/operator/zoz-link.js`, `scripts/operator-live-cycle.mjs`) is local until a credential exists.
