// Workers AI JSON path: one request shape, one validator, one bounded retry.
//
// Why this module exists (measured, 2026-12-19):
//   The v119 engine sent Workers AI a plain chat request with no `response_format`.
//   The configured model `@cf/meta/llama-3.1-8b-instruct-fp8-fast` is not in
//   Cloudflare's JSON-mode list, and the reply came back as prose or as a broken
//   object: production recorded `no JSON object in the reply` and
//   `Expected ',' or '}' after property value in JSON at position 231`.
//
// What changes here:
//   1. the request asks for JSON explicitly with `response_format`,
//   2. the model is one Cloudflare documents as JSON-mode capable,
//   3. a truncated reply is detected and retried once with more room,
//   4. the parsed value is validated before anyone treats it as a result.
//
// Nothing in this module repairs a bad object into a "good" one. A reply that fails
// validation is returned as a failure so the caller can fall through to the next
// provider. A fallback is never counted as success.

// Cloudflare documents these as JSON-mode capable (developers.cloudflare.com/
// workers-ai/features/json-mode). The `-fp8-fast` variant used in production is not
// on that list, which is why the model is chosen from here instead of trusted.
export const JSON_MODE_MODELS = Object.freeze([
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3-8b-instruct",
  "@cf/meta/llama-3.1-8b-instruct",
  "@hf/nousresearch/hermes-2-pro-mistral-7b",
  "@hf/thebloke/deepseek-coder-6.7b-instruct-awq",
  "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
]);

// The default when the configured model cannot do JSON mode. The 70B model is the
// strongest one on the list and still runs on the free Workers AI allocation.
export const DEFAULT_JSON_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export const BASE_SYSTEM_PROMPT =
  "Return one valid JSON object only. Follow the requested schema exactly. " +
  "Do not wrap the object in a code fence, do not add a sentence before or after it, " +
  "and escape every double quote and line break that appears inside a string value.";

export function supportsJsonMode(model) {
  return JSON_MODE_MODELS.includes(String(model || "").trim());
}

/**
 * Pick the model to call. A model that cannot do JSON mode is replaced, and the
 * replacement is reported so the run log shows what actually answered.
 */
export function resolveJsonModel(configured) {
  const wanted = String(configured || "").trim();
  if (wanted && supportsJsonMode(wanted)) {
    return { model: wanted, overridden: false, configured: wanted };
  }
  return { model: DEFAULT_JSON_MODEL, overridden: Boolean(wanted), configured: wanted || null };
}

/** The request body sent to Workers AI. `response_format` is only sent when it is supported. */
export function buildWorkersAiBody({ prompt, model, strictInstruction = "", strict = false, maxTokens = 4096, jsonMode = true }) {
  const system = strict && strictInstruction ? BASE_SYSTEM_PROMPT + " " + strictInstruction : BASE_SYSTEM_PROMPT;
  const body = {
    messages: [
      { role: "system", content: system },
      { role: "user", content: String(prompt ?? "") },
    ],
    max_tokens: maxTokens,
    temperature: 0.2,
  };
  if (jsonMode) body.response_format = { type: "json_object" };
  return body;
}

/** The text Workers AI puts the answer in, across its response shapes. */
export function extractWorkersAiText(data) {
  const result = data && typeof data === "object" ? data.result : null;
  if (!result || typeof result !== "object") return "";
  if (typeof result.response === "string") return result.response;
  if (typeof result.output_text === "string") return result.output_text;
  const choice = Array.isArray(result.choices) ? result.choices[0] : null;
  if (choice && typeof choice.message?.content === "string") return choice.message.content;
  return "";
}

/**
 * What Workers AI actually returned.
 *
 * Measured 2026-12-19: with `response_format: {type:"json_object"}` the 70B model
 * answers with `result.response` already parsed into an object, not a string. v119
 * did `String(data.result.response)`, which turns that object into "[object Object]"
 * and fails the parse — so an object reply must be recognised here, not stringified.
 */
export function extractWorkersAiPayload(data) {
  const result = data && typeof data === "object" ? data.result : null;
  if (!result || typeof result !== "object") return { object: null, text: "" };
  if (result.response && typeof result.response === "object" && !Array.isArray(result.response)) {
    return { object: result.response, text: "" };
  }
  return { object: null, text: extractWorkersAiText(data) };
}

/**
 * True when the reply stops before the object closes. Braces inside strings are
 * ignored, so Arabic text and punctuation never look like structure.
 */
export function looksTruncated(raw) {
  const text = String(raw ?? "");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
  }
  if (inString) return true;
  return depth > 0;
}

/**
 * A valid result is a non-empty plain object. Arrays, strings and `{}` are refused.
 * `requiredKeys` names the fields the caller's own prompt promised; a reply that omits
 * one is refused rather than handed on as a result with a hole in it.
 */
/** Fields the contract gives a minimum length for, measured after trimming. */
export function validateLengths(value, minLengths = {}) {
  const short = [];
  for (const [key, min] of Object.entries(minLengths || {})) {
    const length = typeof value?.[key] === "string" ? value[key].trim().length : 0;
    if (length < Number(min)) short.push(key + ":" + length + "/" + min);
  }
  if (short.length) return { ok: false, reason: "short_value:" + short.join(",") };
  return { ok: true };
}

export function validateObject(value, requiredKeys = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "not_an_object" };
  }
  if (Object.keys(value).length === 0) return { ok: false, reason: "empty_object" };
  const missing = requiredKeys.filter((key) => !(key in value));
  if (missing.length) return { ok: false, reason: "missing_key:" + missing.join(",") };
  return { ok: true };
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  return undefined;
}

/**
 * Call Workers AI and return a validated object, or a failure.
 *
 * Attempt 1: JSON mode, base system prompt.
 * Attempt 2 (only after a bad or truncated reply): JSON mode, strict instruction,
 *            50% more room. A model that fails twice is reported as failed.
 *
 * `parse` is the caller's parser (the engine passes parseModelJsonReply), so the
 * control-character repair the engine already ships is reused instead of duplicated.
 */
export async function runWorkersAiJson({
  fetchImpl,
  url,
  token,
  prompt,
  configuredModel,
  strictInstruction = "",
  timeoutMs = 45000,
  maxTokens = 4096,
  requiredKeys = [],
  minLengths = {},
  parse,
  now = () => Date.now(),
  iso = () => new Date().toISOString(),
}) {
  const chosen = resolveJsonModel(configuredModel);
  const jsonMode = supportsJsonMode(chosen.model);
  const attempts = [];
  let lastReason = "cloudflare_workers_ai: no attempt was made";

  // Third pass: only after a length failure, and only once. It restates the length
  // rule with the field that actually came back short, because a model that wrote a
  // 90-character answer twice will not fix it from the same instruction again.
  let expandHint = "";
  for (let pass = 0; pass < 3; pass++) {
    const strict = pass > 0;
    if (pass === 2 && !expandHint) break;
    const startedMs = now();
    const startedAt = iso();
    const lengthNote = Object.entries(minLengths || {}).length
      ? " " + Object.entries(minLengths).map(([key, min]) => key + " must be at least " + min + " characters of real content, not a placeholder; write it as a complete paragraph of several full sentences and count its characters before you answer.").join(" ")
      : "";
    const body = buildWorkersAiBody({
      prompt,
      model: chosen.model,
      strictInstruction: String(strictInstruction || "") + lengthNote + expandHint,
      strict,
      maxTokens: strict ? Math.min(8192, Math.round(maxTokens * 1.5)) : maxTokens,
      jsonMode,
    });
    let raw = "";
    let direct = null;
    let status = 0;
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: timeoutSignal(timeoutMs),
      });
      status = response.status;
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.success === false) {
        const message = String(data?.errors?.[0]?.message || data?.error || "request failed").slice(0, 260);
        lastReason = "Cloudflare Workers AI HTTP " + status + ": " + message;
        attempts.push({
          n: attempts.length + 1, status, ok: false, error_code: "HTTP_" + status,
          reason: lastReason, latency_ms: now() - startedMs, started_at: startedAt,
          completed_at: iso(), model: chosen.model, json_mode: jsonMode, strict,
        });
        // A transport or auth failure is not fixed by a second generation.
        return { ok: false, reason: lastReason, attempts, model: chosen.model, model_overridden: chosen.overridden, configured_model: chosen.configured };
      }
      const payload = extractWorkersAiPayload(data);
      raw = payload.text;
      direct = payload.object;
    } catch (error) {
      lastReason = "Cloudflare Workers AI: " + String(error instanceof Error ? error.message : error).slice(0, 320);
      attempts.push({
        n: attempts.length + 1, status, ok: false,
        error_code: error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK",
        reason: lastReason, latency_ms: now() - startedMs, started_at: startedAt,
        completed_at: iso(), model: chosen.model, json_mode: jsonMode, strict,
      });
      return { ok: false, reason: lastReason, attempts, model: chosen.model, model_overridden: chosen.overridden, configured_model: chosen.configured };
    }

    const truncated = direct ? false : looksTruncated(raw);
    const parsed = direct
      ? { ok: true, value: direct }
      : typeof parse === "function" ? parse(raw) : { ok: false, reason: "no_parser" };
    const shape = parsed.ok ? validateObject(parsed.value, requiredKeys) : { ok: false, reason: parsed.reason || "invalid_json" };
    const lengths = parsed.ok && shape.ok ? validateLengths(parsed.value, minLengths) : { ok: false };
    if (parsed.ok && shape.ok && lengths.ok) {
      attempts.push({
        n: attempts.length + 1, status, ok: true, error_code: null, reason: "ok",
        latency_ms: now() - startedMs, started_at: startedAt, completed_at: iso(),
        model: chosen.model, json_mode: jsonMode, strict, bytes: raw.length,
        shape: direct ? "object" : "text",
      });
      return {
        ok: true, value: parsed.value, raw, attempts,
        model: chosen.model, model_overridden: chosen.overridden, configured_model: chosen.configured,
      };
    }

    const short = !truncated && parsed.ok && shape.ok && !lengths.ok;
    lastReason = truncated
      ? "cloudflare_workers_ai returned a truncated JSON reply (" + raw.length + " bytes)"
      : short
        ? "cloudflare_workers_ai returned valid JSON that misses the content contract: " + String(lengths.reason)
        : "cloudflare_workers_ai returned non-JSON output: " + String(shape.reason || parsed.reason || "invalid").slice(0, 200);
    attempts.push({
      n: attempts.length + 1, status, ok: false, error_code: truncated ? "TRUNCATED_JSON" : short ? "SHORT_VALUE" : "BAD_JSON",
      reason: lastReason, latency_ms: now() - startedMs, started_at: startedAt,
      completed_at: iso(), model: chosen.model, json_mode: jsonMode, strict, bytes: raw.length,
      shape: direct ? "object" : "text",
    });
    if (short) {
      const need = Object.entries(minLengths || {}).map(([key, min]) => key + " at least " + min + " characters").join(" and ");
      expandHint = " Your previous JSON was rejected for length: " + String(lengths.reason || "") + ". Rewrite the whole object and make " + need + "; write that field as a complete paragraph of several full sentences and count its characters before answering. Keep every other field.";
    }
  }

  return { ok: false, reason: lastReason, attempts, model: chosen.model, model_overridden: chosen.overridden, configured_model: chosen.configured };
}
