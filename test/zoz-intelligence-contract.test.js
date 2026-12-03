import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Static contract checks for the ZOZ Intelligence browser pages.
 *
 * The intelligence engine itself is a Supabase Edge Function written in Deno and
 * cannot be executed by this repository's Node test runner. These checks pin the
 * parts of the contract that live in the repository: which project and function
 * the pages call, that only publishable client keys are shipped, and that the
 * owner gate exists before any workspace is revealed.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pages = ["intelligence.html", "channel-control.html"];
const INTELLIGENCE_PROJECT = "https://vjnwojrqduoxhetutxrs.supabase.co";

async function readPage(name) {
  return fs.readFile(path.join(repoRoot, name), "utf8");
}

test("intelligence pages call the same engine and company-agent functions", async () => {
  for (const name of pages) {
    const html = await readPage(name);
    assert.ok(html.includes("/functions/v1/zoz-intelligence-engine"), name + " must call zoz-intelligence-engine");
    assert.ok(html.includes("/functions/v1/zoz-company-agent"), name + " must call zoz-company-agent");
  }
});

test("the standalone intelligence page targets the intelligence project only", async () => {
  const html = await readPage("intelligence.html");
  const hosts = [...new Set(html.match(/https:\/\/[a-z0-9]{20}\.supabase\.co/g) ?? [])];
  assert.deepEqual(hosts, [INTELLIGENCE_PROJECT]);
});

test("no service-role credential or private key is shipped to the browser", async () => {
  for (const name of pages) {
    const html = await readPage(name);
    assert.equal(/service_role|SERVICE_ROLE_KEY|SUPABASE_SERVICE_ROLE/i.test(html), false, name + " must not carry a service-role key");
    assert.equal(html.includes("BEGIN PRIVATE KEY"), false, name + " must not carry a private key");
  }
});

test("both pages gate the workspace on the confirmed owner account", async () => {
  for (const name of pages) {
    const html = await readPage(name);
    assert.ok(html.includes("hazemnaw48@gmail.com"), name + " must identify the owner account");
    assert.ok(html.includes("email_confirmed_at"), name + " must require a confirmed owner email");
  }
});
