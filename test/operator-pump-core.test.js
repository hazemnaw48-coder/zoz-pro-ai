import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  PUMP_VERSION, LIMITS, BACKOFF_SECONDS, backoffSeconds, clampLimit, killFrom, decideRun, draftBodyFor,
} from "../supabase/functions/zoz-operator-pump/pump-core.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, "..", "supabase", "functions", "zoz-operator-pump", ...p), "utf8");

test("1. backoff ladder is 30s, 2m, 10m, 30m and never runs past its end", () => {
  assert.deepEqual([...BACKOFF_SECONDS], [30, 120, 600, 1800]);
  assert.equal(backoffSeconds(1), 30);
  assert.equal(backoffSeconds(2), 120);
  assert.equal(backoffSeconds(3), 600);
  assert.equal(backoffSeconds(4), 1800);
  assert.equal(backoffSeconds(9), 1800, "clamped at the last rung");
  assert.equal(backoffSeconds(0), 30);
});

test("2. limits: 20 per run, hard cap 50", () => {
  assert.equal(LIMITS.maxItems, 20);
  assert.equal(clampLimit(5), 5);
  assert.equal(clampLimit(500), LIMITS.maxItemsCap, "a caller cannot ask for more than the cap");
  assert.equal(clampLimit(0), LIMITS.maxItems);
  assert.equal(clampLimit("abc"), LIMITS.maxItems);
  assert.equal(clampLimit(2.7), 2);
});

test("3. kill state fails closed: a missing row means engaged", () => {
  assert.deepEqual(killFrom([]), { all: true, externalComms: true, spend: true });
  const opened = killFrom([{ scope: "all", engaged: false }, { scope: "external_comms", engaged: true }]);
  assert.equal(opened.all, false);
  assert.equal(opened.externalComms, true);
  assert.equal(opened.spend, true, "a scope with no row stays engaged");
  const junk = killFrom([{ scope: "nope", engaged: false }, null, "x"]);
  assert.equal(junk.all, true);
});

test("4. decideRun: emergency stop wins, then the runtime ceiling", () => {
  assert.deepEqual(decideRun({ kill: { all: true }, nowMs: 0, startedMs: 0 }), { run: false, reason: "emergency_stop_all" });
  assert.equal(decideRun({ kill: { all: false }, nowMs: 0, startedMs: 0 }).run, true);
  const late = decideRun({ kill: { all: false }, nowMs: 9000, startedMs: 0 });
  assert.equal(late.run, false);
  assert.equal(late.reason, "runtime_limit");
});

test("5. the owner draft masks the sender, names the classification, and stays short", () => {
  const body = draftBodyFor({ payload: { sender_phone: "+201222748475", customer_message: "  where   is my order  ", classification: "needs_context" } });
  assert.ok(body.includes("***8475"));
  assert.ok(!body.includes("201222748475"), "no full number in the draft");
  assert.ok(body.includes("where is my order"));
  assert.ok(body.includes("[needs_context]"));
  const long = draftBodyFor({ payload: { customer_message: "x".repeat(900) } });
  assert.ok(long.length <= 300, `draft stays short, got ${long.length}`);
  assert.ok(draftBodyFor({}).includes("(no text)"));
});

test("6. there is no outbound path in the pump: no Graph host, no send endpoint", () => {
  for (const f of ["pump-core.mjs", "pump-http.mjs", "index.ts"]) {
    const s = src(f);
    assert.ok(!s.includes("graph.facebook.com"), `${f} must not reference the Graph host`);
    assert.ok(!/\/messages["'`]/.test(s), `${f} must not build a send path`);
  }
  assert.equal(PUMP_VERSION, "zoz-operator-pump/1");
});
