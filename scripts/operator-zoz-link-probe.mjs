// Read-only probe of ZOZ's existing WhatsApp link (GET ?health=1 on the Edge Function). Sends no secrets, writes nothing.
// Usage: node scripts/operator-zoz-link-probe.mjs <supabase-origin>   (origin is public; it is referenced in whatsapp-center.html:85)
import { probeHealth, ZOZ_LINK } from "../src/operator/zoz-link.js";
const baseUrl = process.argv[2]; if (!baseUrl) { console.error("usage: operator-zoz-link-probe.mjs <origin>"); process.exit(2); }
const t0 = Date.now(); const h = await probeHealth({ baseUrl });
console.log(JSON.stringify({ at: new Date().toISOString(), link: ZOZ_LINK.functionName, definedAt: ZOZ_LINK.definedAt, origin: baseUrl, ms: Date.now() - t0, ...h }, null, 2));
