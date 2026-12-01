import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("panel app never persists the owner control token in the browser", () => {
  const app = read("public/app.js").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(/localStorage/.test(app), false, "app.js must not use localStorage");
  assert.equal(/sessionStorage/.test(app), false, "app.js must not use sessionStorage");
  assert.equal(app.includes("zoz_control_token"), false, "legacy token key must be gone");
  assert.match(app, /let CONTROL_TOKEN = ""/, "token must live in a page-scoped variable");
});

test("token input never asks the browser to remember it", () => {
  const html = read("public/index.html");
  assert.match(html, /id="control-token"[^>]*type="password"[^>]*autocomplete="off"/);
  assert.equal(/localStorage/i.test(html), false, "index.html must not describe browser storage");
});

test("channel control page is deployable and carries no secrets", () => {
  const p = "public/channel-control.html";
  assert.equal(existsSync(new URL(`../${p}`, import.meta.url)), true, "channel-control.html must ship in public/");
  const page = read(p);
  for (const pattern of [/eyJhbGciOi/, /service_role/i, /SUPABASE_SERVICE_ROLE/, /sk-[A-Za-z0-9]{20,}/]) {
    assert.equal(pattern.test(page), false, `channel page must not contain ${pattern}`);
  }
});
