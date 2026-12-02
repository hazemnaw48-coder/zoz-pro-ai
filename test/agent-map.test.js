import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const doc = fs.readFileSync(path.join(root, "docs/AGENT_MAP.md"), "utf8");
const FIELDS = ["Task", "Engine", "Tools", "Inputs/Outputs", "Permissions", "Cost limits", "Health/Heartbeat", "Retries", "Fallback", "Trace", "Kill"];

test("every operator module is covered by the map", () => {
  const files = fs.readdirSync(path.join(root, "src/operator")).filter((f) => f.endsWith(".js"));
  const missing = files.filter((f) => !doc.includes(f.replace(/\.js$/, "")));
  assert.deepEqual(missing, []);
});
test("every supabase function is covered by the map", () => {
  const dirs = fs.readdirSync(path.join(root, "supabase/functions"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual(dirs.filter((d) => !doc.includes(d)), []);
});
test("main engine files are covered", () => {
  for (const f of ["gemini-agent", "cloud-worker", "cloud-run-worker", "orchestrator", "cloud-queue", "heartbeat"]) assert.ok(doc.includes(f), f);
});
test("every required field appears and the core sections carry all of them", () => {
  for (const f of FIELDS) assert.ok(doc.includes(`${f}:`), f);
  for (const h of ["### 1.1", "### 1.3", "### 1.4", "### 1.5", "### 2.1"]) {
    const body = doc.split(h)[1].split(/\n#{2,3} /)[0];
    for (const f of FIELDS) assert.ok(body.includes(f), `${h} lacks ${f}`);
  }
});
test("unverified items are labelled and no secret-shaped values exist", () => {
  assert.match(doc, /UNVERIFIED/);
  assert.doesNotMatch(doc, /AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}/);
});
