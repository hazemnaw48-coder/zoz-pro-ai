// Behavioural check of the Workers AI URL as it exists in source_v115/index.ts.
// The expression is read out of the committed file and evaluated — not retyped.
const here = new URL(".", import.meta.url);
const sourcePath = new URL("../../source_v115/index.ts", here);
const source = await Deno.readTextFile(sourcePath);

function extract(text: string): string {
  const line = text.split("\n").find((l) => l.includes("/ai/run/") && l.includes("fetch("));
  if (!line) throw new Error("the Workers AI fetch line is missing from the source");
  const start = line.indexOf("fetch(") + "fetch(".length;
  const end = line.lastIndexOf(", {");
  return line.slice(start, end);
}

const ACCOUNT = "6e0ed46d7751a50e2ac8cc71e7c708f2";
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
const url = new Function("CF_ACCOUNT_ID", "CF_MODEL", "return " + extract(source))(ACCOUNT, MODEL);

let pass = 0;
const checks: [string, boolean][] = [
  ["model segment is not encoded", !url.includes("%2F") && !url.includes("%40")],
  ["model segment is the exact path", url.endsWith("/ai/run/@cf/meta/llama-3.1-8b-instruct-fp8-fast")],
  ["account segment stays encoded", url.includes("/accounts/" + ACCOUNT + "/ai/run/")],
  ["url equals the measured 200 target", url === "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/ai/run/" + MODEL],
  ["source has no encodeURIComponent(CF_MODEL)", !source.includes("encodeURIComponent(CF_MODEL)")],
];
for (const [name, ok] of checks) { console.log((ok ? "PASS " : "FAIL ") + name); if (ok) pass++; }
console.log("\n" + pass + " passed, " + (checks.length - pass) + " failed");
if (pass !== checks.length) Deno.exit(1);
