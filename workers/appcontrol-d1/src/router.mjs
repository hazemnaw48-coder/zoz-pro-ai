/**
 * One Worker, two credential planes.
 *
 *   POST /functions/v1/zoz-pro-device-agent   device control plane (x-zoz-device-token)
 *   POST /device/enroll                       notification plane, one-time code -> credential
 *   POST /ingest/appcontrol-notify            notification plane (x-zoz-device-credential)
 *   GET  /health                              liveness for the owner's smoke test
 *   *    /admin/...                           owner surface, not implemented on the Worker (501)
 *
 * The planes share D1 and nothing else: separate tables, separate secrets, separate
 * capabilities. Merging them into one deploy does not merge their authority.
 */
import { createAdapter } from "./adapter.mjs";
import { createNotifPlane } from "./notif.mjs";

export function createWorker(options) {
  const adapter = createAdapter(options);
  const notif = createNotifPlane(options);

  const json = (status, body) => ({ status, body });

  async function fetch(request) {
    const method = String(request.method || "POST").toUpperCase();
    const path = String(request.path || "/").split("?")[0].replace(/\/+$/, "") || "/";
    const headers = Object.fromEntries(
      Object.entries(request.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    const body = typeof request.body === "string" ? safeParse(request.body) : (request.body || {});

    if (method === "GET" && path === "/health") {
      return json(200, { ok: true, plane: "appcontrol", kill_switch: await notif.enabled() });
    }
    if (method === "POST" && path === "/device/enroll") return notif.enroll(body);
    if (method === "POST" && path === "/ingest/appcontrol-notify") return notif.ingest(headers, body);
    if (path.startsWith("/admin")) return json(501, { ok: false, error: "owner_auth_not_implemented" });
    if (method === "POST" && path === "/functions/v1/zoz-pro-device-agent") {
      const action = String(body?.action || "").slice(0, 60);
      return adapter.handle(action, body, headers);
    }
    return json(404, { ok: false, error: "not_found" });
  }

  return { fetch, adapter, notif };
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return {}; }
}
