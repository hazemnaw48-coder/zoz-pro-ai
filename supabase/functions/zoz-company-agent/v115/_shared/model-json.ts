// @ts-nocheck — reconstructed from the deployed v115 ESZIP bundle (post-build JS). See RECONSTRUCTION.md.
// Model JSON parsing for the factory agent.
//
// Why this exists: on 2026-12-18 a Cloudflare Workers AI model
// (@cf/meta/llama-3.1-8b-instruct-fp8-fast) returned a JSON object whose string values
// contained raw newlines. JSON.parse rejects that ("Bad control character in string
// literal"), so the factory threw "returned non-JSON output" and dropped a document that
// was otherwise correct: 6,715 bytes of Arabic with 24 headings, the customer name, the
// city and the service, and no placeholders.
//
// This module does not guess document structure and never deletes content. It escapes only
// what JSON itself requires to be escaped *inside a string value*: control characters
// (U+0000-U+001F). Every other character, including all Arabic text and punctuation, is
// copied through unchanged. Text outside strings is never touched, so braces, brackets and
// keys keep the meaning the model produced.
/** Escape raw control characters that appear inside JSON string literals. */ export function escapeControlCharsInStrings(raw) {
  let out = "";
  let inString = false;
  let escaped = false;
  let escapesAdded = 0;
  for(let i = 0; i < raw.length; i++){
    const ch = raw[i];
    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += "\\u" + code.toString(16).padStart(4, "0");
      escapesAdded++;
      continue;
    }
    out += ch;
  }
  return {
    text: out,
    escapesAdded
  };
}
/**
 * Parse a model reply that should be one JSON object.
 *
 * Order: exact parse first (nothing rewritten when the model already complied), then the
 * control-character repair above, then one more exact parse. The object is taken from the
 * first "{" to the last "}" so a stray sentence or code fence around it is tolerated, but
 * the slice itself is parsed as produced, never rebuilt.
 */ export function parseModelJsonReply(raw) {
  const text = String(raw ?? "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return {
    ok: false,
    reason: "no_object",
    detail: "no JSON object in the reply"
  };
  const slice = text.slice(start, end + 1);
  try {
    const value = JSON.parse(slice);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {
        ok: false,
        reason: "invalid_json",
        detail: "reply is not a JSON object"
      };
    }
    return {
      ok: true,
      value,
      repaired: false,
      escapesAdded: 0
    };
  } catch (first) {
    const { text: repaired, escapesAdded } = escapeControlCharsInStrings(slice);
    try {
      const value = JSON.parse(repaired);
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return {
          ok: false,
          reason: "invalid_json",
          detail: "reply is not a JSON object"
        };
      }
      return {
        ok: true,
        value,
        repaired: escapesAdded > 0,
        escapesAdded
      };
    } catch (second) {
      return {
        ok: false,
        reason: "invalid_json",
        detail: String(second?.message || first).slice(0, 200)
      };
    }
  }
}
// Appended to the system prompt on the single retry. It names the exact defect observed from
// Workers AI 8B (raw line breaks inside a string value) so the model has something concrete to
// fix, and it repeats the "one object only" rule the schema depends on.
export const STRICT_JSON_INSTRUCTION = "Your previous reply was not valid JSON. Reply again with ONE JSON object and nothing else. " + "Inside every string value, write a line break as the two characters \\n, never as a real line break, " + "and escape every double quote that appears inside a string value as \\\". Keep all of the requested content.";
/**
 * Generate once, and if the reply is not a parseable JSON object, ask exactly one more time with
 * STRICT_JSON_INSTRUCTION. Never more than two generations: a model that fails twice is reported
 * as failed so the caller can fall through to its next provider.
 *
 * The customer content is never altered here. A reply that fails both times is refused, not
 * repaired by guesswork.
 */ export async function requestJsonWithOneRetry(generate) {
  const first = await generate({
    n: 1,
    strict: false
  });
  const parsedFirst = parseModelJsonReply(first);
  if (parsedFirst.ok) return {
    ...parsedFirst,
    attempts: 1
  };
  const second = await generate({
    n: 2,
    strict: true
  });
  const parsedSecond = parseModelJsonReply(second);
  if (parsedSecond.ok) return {
    ...parsedSecond,
    attempts: 2
  };
  return {
    ok: false,
    reason: parsedSecond.reason,
    detail: parsedSecond.detail,
    attempts: 2
  };
}
