import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const code = (p) => read(p).replace(/^\s*\/\/.*$/gm, "");

test("panel app never stores the owner token in the browser", () => {
  const app = code("public/app.js");
  assert.equal(/localStorage/.test(app), false, "app.js must not use localStorage");
  assert.equal(/sessionStorage/.test(app), false, "app.js must not use sessionStorage");
  assert.equal(app.includes("zoz_control_token"), false, "legacy token key must be gone");
  assert.equal(/document\.cookie/.test(app), false, "app.js must not write cookies itself");
});

test("panel authenticates through the server session endpoint only", () => {
  const app = read("public/app.js");
  assert.match(app, /fetch\("\/api\/session"/, "sign-in must POST to /api/session");
  assert.equal(/headers\.set\("Authorization"/.test(app), false, "app.js must not attach the owner token itself");
  assert.match(app, /credentials: "same-origin"/, "requests must rely on the HttpOnly session cookie");
});

test("token input never asks the browser to remember it", () => {
  const html = read("public/index.html");
  assert.match(html, /id="control-token"[^>]*type="password"[^>]*autocomplete="off"/);
  assert.equal(/localStorage/i.test(html), false, "index.html must not describe browser storage");
});
