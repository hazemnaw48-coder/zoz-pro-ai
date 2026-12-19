// Behavioural tests for the module the deployed build was missing.
// Everything here runs the real functions from source_v119.
import { parseModelJsonReply, STRICT_JSON_INSTRUCTION } from "../../source_v119/_shared/model-json.ts";

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log("PASS " + name); } else { fails.push(name + (detail ? " :: " + detail : "")); console.log("FAIL " + name + " :: " + detail); }
}
function eq(name: string, actual: unknown, expected: unknown) { check(name, actual === expected, `expected=${String(expected)} actual=${String(actual)}`); }

// 1. a clean reply parses exactly as written
{
  const r = parseModelJsonReply('{"summary":"ok","n":2}');
  eq("clean reply: ok", r.ok, true);
  eq("clean reply: not repaired", r.repaired, false);
  eq("clean reply: value", (r.value as any).summary, "ok");
}
// 2. the defect this module exists for: raw newlines inside a string value
{
  const raw = '{"body":"سطر أول\nسطر ثانٍ","x":1}';
  const r = parseModelJsonReply(raw);
  eq("raw newline: ok", r.ok, true);
  eq("raw newline: repaired", r.repaired, true);
  check("raw newline: escapes added", (r.escapesAdded || 0) > 0, String(r.escapesAdded));
  eq("raw newline: content preserved", (r.value as any).body, "سطر أول\nسطر ثانٍ");
}
// 3. a stray sentence or code fence around the object is tolerated
{
  const r = parseModelJsonReply('Here is the result:\n```json\n{"a":1}\n```\ndone');
  eq("fenced reply: ok", r.ok, true);
  eq("fenced reply: value", (r.value as any).a, 1);
}
// 4. no object at all
eq("no object: refused", parseModelJsonReply("nothing here").reason, "no_object");
eq("empty: refused", parseModelJsonReply("").reason, "no_object");
// 5. an array is not an object
eq("array: refused", parseModelJsonReply("[1,2,3]").reason, "no_object");
// 6. broken JSON is reported, not guessed
check("broken json: refused", parseModelJsonReply('{"a": }').ok === false);
// 7. the strict instruction exists and names the real defect
check("strict instruction: is a string", typeof STRICT_JSON_INSTRUCTION === "string" && STRICT_JSON_INSTRUCTION.length > 50);
check("strict instruction: mentions the line-break rule", STRICT_JSON_INSTRUCTION.includes("line break"));
check("strict instruction: demands one object", STRICT_JSON_INSTRUCTION.includes("ONE JSON object"));
// 8. the deployed source actually imports what it uses
{
  const src = await Deno.readTextFile(new URL("../../source_v119/index.ts", import.meta.url));
  check("index imports parseModelJsonReply", src.includes("parseModelJsonReply") && src.includes('from "../_shared/model-json.ts"'));
  check("index imports STRICT_JSON_INSTRUCTION", src.includes("STRICT_JSON_INSTRUCTION"));
  eq("index has exactly one import of the shared module", (src.match(/_shared\/model-json\.ts/g) || []).length, 1);
  eq("cloudflare model segment stays unencoded", src.includes('"/ai/run/" + CF_MODEL'), true);
  eq("no encodeURIComponent(CF_MODEL) left", src.includes("encodeURIComponent(CF_MODEL)"), false);
}
console.log("\n" + pass + " passed, " + fails.length + " failed");
if (fails.length) { console.log("FAILURES:\n" + fails.join("\n")); Deno.exit(1); }
