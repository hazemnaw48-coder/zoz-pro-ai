/**
 * ZOZ App Control — notification plane (event-driven ingest).
 *
 * One event per notification the phone posts, sent immediately by the app over HTTPS.
 * The payload is metadata only, and this module enforces that twice: the field allowlist
 * rejects any unknown key, and any content-bearing key (`text`, `from`, `title`, ...) is
 * refused with `content_field_rejected` even if a future client tries to send it.
 *
 * Fields accepted, and why each one carries no content:
 *   v         schema version, a constant
 *   event     "posted" only
 *   package   the app id, allowlisted to WhatsApp Business
 *   postedAt  the notification timestamp from the OS
 *   key       first 32 hex chars of SHA-256(package|notification id|postTime)
 * No sender, no number, no text, no preview, no attachment, no chat id.
 *
 * Auth is a separate credential plane: `x-zoz-device-credential` against
 * zoz_pro_notif_devices. A device token from the control plane does not open this door,
 * and this credential does not open any device action.
 */

export const NOTIF_PACKAGES = new Set(["com.whatsapp.w4b"]);
export const NOTIF_EVENTS = new Set(["posted"]);
const ALLOWED_FIELDS = new Set(["v", "event", "package", "postedAt", "key"]);
export const CONTENT_FIELDS = [
  "text", "body", "title", "from", "sender", "content", "message", "preview",
  "attachments", "media", "url", "phone", "number", "chat", "jid", "contact",
];
const KILL_SWITCH_KEY = "notif_ingest_enabled";

export function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createNotifPlane({ db, now = () => new Date().toISOString(), uuid = () => crypto.randomUUID(), mint = newToken }) {
  const first = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()) ?? null;
  const run = async (sql, ...args) => Number((await db.prepare(sql).bind(...args).run())?.meta?.changes ?? 0);

  const ok = (body) => ({ status: 200, body: { ok: true, ...body } });
  const fail = (error, status = 400) => ({ status, body: { ok: false, error } });

  async function enabled() {
    const row = await first("SELECT value FROM zoz_pro_engine_settings WHERE key = ? LIMIT 1", KILL_SWITCH_KEY);
    return row?.value === "1";
  }

  async function deviceFromCredential(headers) {
    const credential = clean(headers["x-zoz-device-credential"] || "", 200);
    if (credential.length < 16 || credential.length > 128) return null;
    const row = await first(
      "SELECT id, device_id FROM zoz_pro_notif_devices WHERE credential_hash = ? AND revoked_at IS NULL LIMIT 1",
      await sha256Hex(credential),
    );
    return row ?? null;
  }

  /** POST /device/enroll { code, device_id } -> { ok, credential } */
  async function enroll(body = {}) {
    const code = clean(body.code, 40).toUpperCase();
    const deviceId = clean(body.device_id, 64);
    if (!/^[A-Z0-9]{6,32}$/.test(code)) return fail("bad_code", 400);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return fail("bad_device_id", 400);
    const t = now();
    const challenge = await first(
      "SELECT id FROM zoz_pro_notif_enroll_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ? LIMIT 1",
      await sha256Hex(code), t,
    );
    if (!challenge) return fail("code_expired_or_used", 401);
    const consumed = await run(
      "UPDATE zoz_pro_notif_enroll_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
      t, challenge.id, t,
    );
    if (consumed !== 1) return fail("code_already_used", 409);

    const credential = mint();
    const credentialHash = await sha256Hex(credential);
    const existing = await first("SELECT id FROM zoz_pro_notif_devices WHERE device_id = ? LIMIT 1", deviceId);
    if (existing) {
      await run(
        "UPDATE zoz_pro_notif_devices SET credential_hash = ?, revoked_at = NULL, last_seen_at = ? WHERE id = ?",
        credentialHash, t, existing.id,
      );
    } else {
      await run(
        "INSERT INTO zoz_pro_notif_devices (id, device_id, credential_hash, created_at) VALUES (?,?,?,?)",
        uuid(), deviceId, credentialHash, t,
      );
    }
    return ok({ credential, device_id: deviceId, enrolled_at: t });
  }

  /** POST /ingest/appcontrol-notify, header x-zoz-device-credential */
  async function ingest(headers, body = {}) {
    const device = await deviceFromCredential(headers);
    if (!device) return fail("device_not_paired_or_revoked", 401);
    if (!(await enabled())) return fail("kill_switch", 503);

    const keys = Object.keys(body || {});
    if (keys.some((k) => CONTENT_FIELDS.includes(k))) return fail("content_field_rejected", 400);
    const unknown = keys.filter((k) => !ALLOWED_FIELDS.has(k));
    if (unknown.length) return fail("unknown_field:" + unknown[0].slice(0, 24), 400);

    const event = clean(body.event, 20);
    if (!NOTIF_EVENTS.has(event)) return fail("event_not_allowed", 400);
    const pkg = clean(body.package, 120);
    if (!NOTIF_PACKAGES.has(pkg)) return fail("package_not_allowed", 403);
    const key = clean(body.key, 40).toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(key)) return fail("bad_key", 400);
    const postedAt = clean(body.postedAt, 40);
    const posted = Date.parse(postedAt);
    if (!Number.isFinite(posted)) return fail("bad_posted_at", 400);
    const t = now();
    if (Math.abs(Date.parse(t) - posted) > 7 * 24 * 3600 * 1000) return fail("posted_at_out_of_range", 400);
    const version = Number(body.v);
    if (version !== 1) return fail("bad_version", 400);

    const changes = await run(
      "INSERT OR IGNORE INTO zoz_pro_notif_events (id, device_id, key, event, package, posted_at, received_at) VALUES (?,?,?,?,?,?,?)",
      uuid(), device.device_id, key, event, pkg, new Date(posted).toISOString(), t,
    );
    await run("UPDATE zoz_pro_notif_devices SET last_seen_at = ? WHERE id = ?", t, device.id);
    if (changes === 0) return ok({ duplicate: true, received_at: t });
    const stored = await first(
      "SELECT id FROM zoz_pro_notif_events WHERE device_id = ? AND key = ? LIMIT 1",
      device.device_id, key,
    );
    return ok({ duplicate: false, event_id: stored?.id ?? null, received_at: t });
  }

  return { enroll, ingest, enabled, deviceFromCredential };
}
