import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_COOKIE, issueSession, verifySession, readCookie, hasValidSession,
  sessionCookie, clearedSessionCookie, sessionsEnabled, tokenMatches,
} from "../src/session.js";
import { isAuthorized } from "../src/auth.js";

const withEnv = (env, fn) => {
  const saved = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

const SECRET = "x".repeat(40);
const TOKEN = "owner-token-for-tests";

test("sessions stay disabled without a server secret or control token", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: undefined, ZOZ_PRO_CONTROL_TOKEN: undefined, ZOZ_CONTROL_TOKEN: undefined }, () => {
    assert.equal(sessionsEnabled(), false);
    assert.equal(issueSession(), null);
    assert.equal(verifySession("anything.at-all"), false);
  });
});

test("a signed session verifies and round-trips through the cookie header", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: SECRET }, () => {
    const token = issueSession();
    assert.ok(token && token.includes("."));
    assert.equal(verifySession(token), true);
    const req = { headers: { cookie: `other=1; ${SESSION_COOKIE}=${token}` } };
    assert.equal(readCookie(req), token);
    assert.equal(hasValidSession(req), true);
    assert.equal(isAuthorized(req), true);
  });
});

test("a tampered payload or signature is rejected", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: SECRET }, () => {
    const token = issueSession();
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ exp: Date.now() + 60_000, jti: "forged" })).toString("base64url");
    assert.equal(verifySession(`${forged}.${signature}`), false, "re-signed payload must not pass");
    assert.equal(verifySession(`${payload}.${signature.slice(0, -2)}xx`), false, "edited signature must not pass");
    assert.equal(verifySession(payload), false, "unsigned payload must not pass");
  });
});

test("an expired session is rejected", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: SECRET, ZOZ_PRO_SESSION_TTL_MS: undefined }, () => {
    const issuedAt = Date.now();
    const token = issueSession(issuedAt);
    assert.equal(verifySession(token, issuedAt + 1000), true, "sanity: valid right after issue");
    assert.equal(verifySession(token, issuedAt + 1000 * 60 * 60 * 9), false, "rejected after the TTL");
  });
});

test("sessions work from the control token alone, with no extra env var", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: undefined, ZOZ_PRO_CONTROL_TOKEN: TOKEN }, () => {
    assert.equal(sessionsEnabled(), true);
    assert.equal(verifySession(issueSession()), true);
  });
});

test("a session signed with another secret is rejected", () => {
  const token = withEnv({ ZOZ_PRO_SESSION_SECRET: SECRET }, () => issueSession());
  withEnv({ ZOZ_PRO_SESSION_SECRET: "y".repeat(40) }, () => {
    assert.equal(verifySession(token), false);
  });
});

test("cookie flags: HttpOnly, Secure, SameSite=Strict, and a clearing cookie", () => {
  withEnv({ ZOZ_PRO_SESSION_SECRET: SECRET }, () => {
    const cookie = sessionCookie("abc.def");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.match(clearedSessionCookie(), /Max-Age=0/);
  });
});

test("the legacy bearer token still works for machine callers", () => {
  withEnv({ ZOZ_PRO_CONTROL_TOKEN: TOKEN, ZOZ_PRO_SESSION_SECRET: SECRET }, () => {
    assert.equal(isAuthorized({ headers: { authorization: `Bearer ${TOKEN}` } }), true);
    assert.equal(isAuthorized({ headers: { authorization: "Bearer wrong" } }), false);
    assert.equal(isAuthorized({ headers: {} }), false);
    assert.equal(tokenMatches(TOKEN, TOKEN), true);
    assert.equal(tokenMatches("nope", TOKEN), false);
  });
});
