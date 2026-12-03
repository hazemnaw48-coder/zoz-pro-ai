import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// End-to-end proof of the owner session flow against the real HTTP handler:
// token in once -> HttpOnly cookie -> authorized reads -> sign out.
test("owner session cookie replaces the browser-stored token end to end", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zoz-pro-session-"));
  process.env.ZOZ_DATA_DIR = dir;
  process.env.ZOZ_CONTROL_TOKEN = "e2e-owner-token";
  delete process.env.ZOZ_PRO_SESSION_SECRET;

  const { server } = await import("../src/server.js");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/state`)).status, 401, "no cookie, no session");

    const wrong = await fetch(`${base}/api/session`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "wrong" }),
    });
    assert.equal(wrong.status, 401, "a wrong token cannot mint a session");

    const signIn = await fetch(`${base}/api/session`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "e2e-owner-token" }),
    });
    assert.equal(signIn.status, 200);
    const setCookie = signIn.headers.getSetCookie()[0];
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);
    assert.equal(/e2e-owner-token/.test(setCookie), false, "the control token itself must never appear in the cookie");
    const cookie = setCookie.split(";")[0];

    const state = await fetch(`${base}/api/state`, { headers: { cookie } });
    assert.equal(state.status, 200, "session cookie authorizes reads");

    const who = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
    assert.equal(who.authenticated, true);

    const out = await fetch(`${base}/api/session`, { method: "DELETE", headers: { cookie } });
    assert.equal(out.status, 200);
    const cleared = out.headers.getSetCookie()[0].split(";")[0];
    assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: cleared } })).status, 401, "sign-out invalidates the session");

    const legacy = await fetch(`${base}/api/state`, { headers: { authorization: "Bearer e2e-owner-token" } });
    assert.equal(legacy.status, 200, "machine callers keep the bearer path");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
