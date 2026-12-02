import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("intelligence page has no hardcoded task id or run-existing-task button", () => {
  const html = readFileSync(new URL("../intelligence.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  assert.doesNotMatch(html, /run-existing-task|runExistingTask/);
});

test("intelligence copy names the real search provider, not Google Search", () => {
  for (const f of ["../intelligence.html", "../channel-control.html"]) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /Google Search/);
  }
});
