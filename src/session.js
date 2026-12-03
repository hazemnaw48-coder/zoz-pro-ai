import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Owner sessions: the owner control token is exchanged once for a short-lived,
// signed, HttpOnly cookie. The token itself is never sent back to the browser
// and never written to localStorage, sessionStorage, the URL or Git.
export const SESSION_COOKIE = "zoz_owner_session";
export const SESSION_TTL_MS = Math.max(60_000, Number(process.env.ZOZ_PRO_SESSION_TTL_MS || 8 * 60 * 60 * 1000));

function controlToken() {
  return process.env.ZOZ_PRO_CONTROL_TOKEN || process.env.ZOZ_CONTROL_TOKEN || "";
}

function sessionSecret() {
  const explicit = process.env.ZOZ_PRO_SESSION_SECRET || "";
  if (explicit.length >= 32) return explicit;
  // Fallback: derive the signing key from the existing server-only control token,
  // so enabling owner sessions needs no new environment variable, and rotating the
  // token invalidates every outstanding session.
  const token = controlToken();
  if (!token) return "";
  return createHmac("sha256", token).update("zoz-owner-session-v1").digest("hex");
}

export function sessionsEnabled() {
  return sessionSecret().length >= 32;
}

function sign(payload) {
  return createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function issueSession(now = Date.now()) {
  if (!sessionsEnabled()) return null;
  const payload = Buffer.from(JSON.stringify({ exp: now + SESSION_TTL_MS, jti: randomBytes(16).toString("hex") })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifySession(value, now = Date.now()) {
  if (!sessionsEnabled() || typeof value !== "string" || !value.includes(".")) return false;
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return false;
  if (!safeEqual(signature, sign(payload))) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number.isFinite(parsed.exp) && parsed.exp > now;
  } catch {
    return false;
  }
}

export function tokenMatches(presented, expected) {
  if (typeof presented !== "string" || typeof expected !== "string" || !presented || !expected) return false;
  return safeEqual(presented, expected);
}

export function readCookie(req, name = SESSION_COOKIE) {
  const header = req?.headers?.cookie;
  if (typeof header !== "string" || !header) return "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

export function hasValidSession(req, now = Date.now()) {
  return verifySession(readCookie(req), now);
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
