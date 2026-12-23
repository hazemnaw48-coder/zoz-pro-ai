// Builds DEPLOY_MANIFEST.json: every file of the candidate v120 payload with its exact
// destination path, byte size and sha256. The deploy plan uses this list; the layout test
// proves the entrypoint resolves inside it.
//
// Run from the function directory: node tests/build_deploy_manifest.mjs
import { readFileSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..");
const fn = "zoz-company-agent";

const local = [
  "index.ts", "model_json_guard.mjs", "content_quality.mjs",
  "delivery_gate.ts", "delivery_evidence.ts", "deliverable_text.ts",
  "review_score.ts", "runtime_label.ts", "workers_ai.ts", "task_close.ts",
  "department_executions.ts", "peach-adapter.mjs", "peach-enforcement.mjs",
];
for (const s of readdirSync(join(dir, "skills"))) local.push("skills/" + s);

const files = local.map((name) => {
  const path = join(dir, name);
  const bytes = readFileSync(path);
  return {
    source: name,
    destination: `supabase/functions/${fn}/${name}`,
    bytes: statSync(path).size,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
});

const shared = join(dir, "_shared", "model-json.ts");
const sharedBytes = readFileSync(shared);
files.push({
  source: "_shared/model-json.ts",
  destination: "supabase/functions/_shared/model-json.ts",
  bytes: statSync(shared).size,
  sha256: createHash("sha256").update(sharedBytes).digest("hex"),
});

// The function's own deno.json lives beside the source tree in the repository.
const denoPath = join(dir, "..", "deno.json");
let deno = null;
try {
  const bytes = readFileSync(denoPath);
  deno = { source: "../deno.json", destination: `supabase/functions/${fn}/deno.json`, bytes: statSync(denoPath).size, sha256: createHash("sha256").update(bytes).digest("hex") };
  files.push(deno);
} catch { /* recorded as absent below */ }

const manifest = {
  function: fn,
  project: "oxyzxbkwhafzaztraowc",
  base_version: 119,
  candidate_version: 120,
  entrypoint: `supabase/functions/${fn}/index.ts`,
  file_count: files.length,
  deno_json_included: Boolean(deno),
  files,
};
writeFileSync(join(dir, "DEPLOY_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`manifest written: ${files.length} files`);
for (const f of files) console.log(`  ${f.destination}  ${f.bytes}  ${f.sha256.slice(0, 16)}…`);
