// The model path, without any network: what the deployed code did, what 119 does,
// and when the deterministic fallback is (and is not) reached.
import { parseModelJsonReply } from "../../source_v119/_shared/model-json.ts";

let pass = 0; const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") { if (ok) { pass++; console.log("PASS " + name); } else { fails.push(name + " :: " + detail); console.log("FAIL " + name + " :: " + detail); } }
function eq(n: string, a: unknown, b: unknown) { check(n, a === b, `expected=${String(b)} actual=${String(a)}`); }

// --- the deployed shape (118): the name is not in scope ---------------------
// Same expression as index.ts:1098, evaluated where the name is not in scope —
// exactly what the deployed bundle does.
const parseWithoutImport = new Function("raw", "return parseModelJsonReply(raw);") as (raw: string) => any;
let refErr: any = null;
try { parseWithoutImport('{"a":1}'); } catch (e) { refErr = e; }
check("118: the model path throws ReferenceError", refErr instanceof ReferenceError, String(refErr));
check("118: the failure is about the missing name", String(refErr?.message || "").includes("parseModelJsonReply"), String(refErr?.message));

// --- the fixed shape (119) --------------------------------------------------
function parseModelJson(raw: string, provider: string, model: string) {
  const parsed = parseModelJsonReply(raw);
  if (!parsed.ok) throw new Error(provider + " returned non-JSON output: " + parsed.detail);
  return { ...parsed.value, _provider: provider, _model: model };
}
{
  const out = parseModelJson('{"summary":"ok"}', "cloudflare_workers_ai", "m");
  eq("119: a valid reply yields a value", (out as any).summary, "ok");
  eq("119: provider is stamped", (out as any)._provider, "cloudflare_workers_ai");
  check("119: no ReferenceError on the model path", true);
}
{
  let err: any = null;
  try { parseModelJson("not json", "openrouter", "m"); } catch (e) { err = e; }
  check("119: invalid reply throws a parse error, not a ReferenceError", err instanceof Error && !(err instanceof ReferenceError), String(err));
  check("119: the error names the provider", String(err?.message).startsWith("openrouter returned non-JSON output"), String(err?.message));
}

// --- synthetic replies, every shape the audit listed ------------------------
const cases: [string, string, boolean][] = [
  ["clean", '{"a":1}', true],
  ["fenced", '```json\n{"a":1}\n```', true],
  ["prefixed sentence", 'Here you go:\n{"a":1}', true],
  ["raw newline inside a string", '{"a":"x\ny"}', true],
  ["truncated", '{"a":1', false],
  ["not an object", '"just a string"', false],
  ["array", "[1,2,3]", false],
  ["empty", "", false],
];
for (const [name, raw, expected] of cases) {
  const r = parseModelJsonReply(raw);
  eq(`reply ${name}: ${expected ? "parses" : "refused"}`, r.ok, expected);
}

// --- provider chain: fallback only after every provider fails ---------------
function chain(providers: { name: string; reply?: string }[]) {
  for (const p of providers) {
    try {
      if (p.reply === undefined) throw new Error(p.name + " HTTP 403");
      return parseModelJson(p.reply, p.name, "m");
    } catch { /* next provider */ }
  }
  return { _provider: "deterministic_fallback", _model: null };
}
{
  const first = chain([{ name: "cloudflare", reply: '{"ok":1}' }, { name: "openrouter", reply: '{"ok":2}' }]);
  eq("chain: the first success wins", (first as any)._provider, "cloudflare");
  eq("chain: no fallback after a success", (first as any)._model, "m");
}
{
  const all = chain([{ name: "gateway" }, { name: "freemodel" }, { name: "cloudflare" }, { name: "openrouter" }, { name: "cohere" }, { name: "google" }]);
  eq("chain: fallback only after six failures", (all as any)._provider, "deterministic_fallback");
}
{
  // the old defect made every provider look failed even on a good reply
  const withDefect = (() => { try { parseWithoutImport('{"ok":1}'); return "parsed"; } catch { return "failed"; } })();
  eq("118: a perfectly good reply counted as a provider failure", withDefect, "failed");
}

console.log("\n" + pass + " passed, " + fails.length + " failed");
if (fails.length) { console.log("FAILURES:\n" + fails.join("\n")); Deno.exit(1); }
