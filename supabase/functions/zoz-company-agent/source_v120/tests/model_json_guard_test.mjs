// Tests for the Workers AI JSON path. No network: fetch is a local fake.
// Run: node --test tests/model_json_guard_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkersAiBody, extractWorkersAiText, looksTruncated, resolveJsonModel,
  runWorkersAiJson, supportsJsonMode, validateObject, DEFAULT_JSON_MODEL,
} from "../model_json_guard.mjs";

const URL_OK = "https://api.cloudflare.com/client/v4/accounts/acct/ai/run/model";
const parse = (raw) => {
  try { return { ok: true, value: JSON.parse(raw) }; }
  catch (error) { return { ok: false, reason: String(error.message) }; }
};

function fakeFetch(responses) {
  const seen = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, body });
    const next = responses[Math.min(seen.length - 1, responses.length - 1)];
    if (next instanceof Error) throw next;
    return { status: next.status ?? 200, ok: (next.status ?? 200) < 400, json: async () => next.json };
  };
  fn.seen = seen;
  return fn;
}

test("production model is not JSON-mode capable, so it is replaced", () => {
  const chosen = resolveJsonModel("@cf/meta/llama-3.1-8b-instruct-fp8-fast");
  assert.equal(chosen.overridden, true);
  assert.equal(chosen.model, DEFAULT_JSON_MODEL);
  assert.equal(supportsJsonMode("@cf/meta/llama-3.3-70b-instruct-fp8-fast"), true);
  const kept = resolveJsonModel("@cf/meta/llama-3.1-8b-instruct");
  assert.equal(kept.overridden, false);
});

test("the request asks for JSON and never omits response_format on a capable model", () => {
  const body = buildWorkersAiBody({ prompt: "x", model: DEFAULT_JSON_MODEL, jsonMode: true });
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.equal(body.messages[0].role, "system");
  assert.match(body.messages[0].content, /valid JSON object only/);
});

test("a fenced reply is parsed and accepted", async () => {
  const fetchImpl = fakeFetch([{ json: { result: { response: "```json\n{\"a\":1}\n```" } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse: (raw) => parse(raw.replace(/```json|```/g, "").trim()) });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value, { a: 1 });
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0].json_mode, true);
});

test("prose with no object fails, retries once, and is never accepted", async () => {
  const fetchImpl = fakeFetch([{ json: { result: { response: "Sure! Here is the plan you asked for." } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.equal(out.attempts.length, 2);
  assert.equal(out.attempts[0].error_code, "BAD_JSON");
  assert.equal(out.attempts[1].strict, true);
  assert.match(out.reason, /non-JSON output/);
});

test("a truncated object is named as truncated and retried with more room", async () => {
  const fetchImpl = fakeFetch([{ json: { result: { response: "{\"summary\":\"ok\",\"next_steps\":[\"a\",\"b\"" } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.equal(out.attempts[0].error_code, "TRUNCATED_JSON");
  assert.equal(fetchImpl.seen[1].body.max_tokens, 6144);
});

test("an unescaped quote inside a value is refused, not repaired", async () => {
  const raw = "{\"summary\":\"he said \"ok\" and left\"}";
  const fetchImpl = fakeFetch([{ json: { result: { response: raw } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.equal(out.attempts.length, 2);
});

test("an array or an empty object is not a result", async () => {
  assert.equal(validateObject([1, 2]).ok, false);
  assert.equal(validateObject({}).ok, false);
  assert.equal(validateObject({ a: 1 }).ok, true);
  const fetchImpl = fakeFetch([{ json: { result: { response: "{}" } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.match(out.reason, /empty_object|invalid/);
});

test("an HTTP error is reported once and not retried", async () => {
  const fetchImpl = fakeFetch([{ status: 400, json: { success: false, errors: [{ message: "No route for that URI" }] } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0].error_code, "HTTP_400");
  assert.match(out.reason, /No route/);
});

test("a network failure is reported as such", async () => {
  const fetchImpl = fakeFetch([new Error("connection reset")]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, false);
  assert.equal(out.attempts[0].error_code, "NETWORK");
});

test("extractWorkersAiText reads the documented shapes", () => {
  assert.equal(extractWorkersAiText({ result: { response: "a" } }), "a");
  assert.equal(extractWorkersAiText({ result: { output_text: "b" } }), "b");
  assert.equal(extractWorkersAiText({ result: { choices: [{ message: { content: "c" } }] } }), "c");
  assert.equal(extractWorkersAiText({}), "");
});

test("looksTruncated ignores braces inside strings", () => {
  assert.equal(looksTruncated("{\"text\":\"a } b\"}"), false);
  assert.equal(looksTruncated("{\"text\":\"a"), true);
  assert.equal(looksTruncated("{\"a\":{\"b\":1}"), true);
});

test("an object reply is accepted as-is, never stringified to [object Object]", async () => {
  const fetchImpl = fakeFetch([{ json: { success: true, result: { response: { summary: "ok", next_steps: ["a"] } } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value, { summary: "ok", next_steps: ["a"] });
  assert.equal(out.attempts[0].shape, "object");
  assert.equal(out.raw, "");
});

test("a reply that omits a promised key is refused", async () => {
  const fetchImpl = fakeFetch([{ json: { success: true, result: { response: { next_steps: ["a"] } } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse, requiredKeys: ["summary"] });
  assert.equal(out.ok, false);
  assert.match(out.reason, /missing_key:summary/);
  assert.equal(out.attempts.length, 2);
});

test("valid JSON with a too-short customer_result is refused, not passed", async () => {
  const short = { summary: "ok", customer_result: "تم." };
  const long = { summary: "ok", customer_result: "ن".repeat(260) };
  const fetchImpl = fakeFetch([
    { json: { success: true, result: { response: short } } },
    { json: { success: true, result: { response: long } } },
  ]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse, minLengths: { customer_result: 250 } });
  assert.equal(out.attempts[0].error_code, "SHORT_VALUE");
  assert.match(out.attempts[0].reason, /customer_result:3\/250/);
  assert.equal(out.ok, true, "the retry may still satisfy the contract");
  assert.equal(fetchImpl.seen[1].body.messages[0].content.includes("at least 250 characters"), true, "the retry names the rule");
});

test("a reply that stays short after the retry fails, and the third pass names the short field", async () => {
  const fetchImpl = fakeFetch([{ json: { success: true, result: { response: { summary: "ok", customer_result: "قصير" } } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse, minLengths: { customer_result: 250 } });
  assert.equal(out.ok, false);
  // A length failure earns one extra pass that restates the rule with the field that came back short.
  assert.equal(out.attempts.length, 3);
  assert.equal(out.attempts[1].error_code, "SHORT_VALUE");
  assert.equal(out.attempts[2].error_code, "SHORT_VALUE");
  assert.match(fetchImpl.seen[2].body.messages[0].content, /rejected for length: short_value:customer_result/);
  assert.match(fetchImpl.seen[2].body.messages[0].content, /at least 250 characters/);
});

test("a missing key does not earn the extra length pass", async () => {
  const fetchImpl = fakeFetch([{ json: { success: true, result: { response: { next_steps: ["a"] } } } }]);
  const out = await runWorkersAiJson({ fetchImpl, url: URL_OK, token: "t", prompt: "p", configuredModel: DEFAULT_JSON_MODEL, parse, requiredKeys: ["summary"] });
  assert.equal(out.ok, false);
  assert.equal(out.attempts.length, 2);
});
