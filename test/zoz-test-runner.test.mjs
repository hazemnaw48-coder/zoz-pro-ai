// Guards the npm test entrypoint: it must exist, and when it is a Node 22-capable run, agent suites must not be skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("npm test goes through the Node 22 runner", () => {
  assert.equal(pkg.scripts.test, "node scripts/run-tests.mjs");
});
test("agent suites are loadable (Node >= 22.18) when run by the runner", { skip: process.env.ZOZ_TEST_RUNNER ? false : "run via npm test" }, () => {
  const [maj, min] = process.versions.node.split(".").map(Number);
  assert.ok(maj > 22 || (maj === 22 && min >= 18), `agent suites would skip on Node ${process.versions.node}`);
});
