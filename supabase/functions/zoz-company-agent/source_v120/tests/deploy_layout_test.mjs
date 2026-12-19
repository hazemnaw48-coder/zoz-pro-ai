// Proves the candidate v120 payload can actually boot, before anyone deploys it.
//
// The deploy that broke the import in v119 was a path problem, not a logic problem, so the
// path is tested here: the manifest's destinations are laid out in a temp tree exactly as
// Supabase would receive them, every hash is re-checked, and every relative import in the
// entrypoint must resolve inside that tree.
//
// Run: node tests/deploy_layout_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..");
const manifest = JSON.parse(readFileSync(join(dir, "DEPLOY_MANIFEST.json"), "utf8"));
const ROOT = "/tmp/v120-payload";

function buildPayload() {
  rmSync(ROOT, { recursive: true, force: true });
  for (const file of manifest.files) {
    const target = join(ROOT, file.destination);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(dir, file.source)));
  }
}

test("every file lands at its manifest destination with the recorded hash", () => {
  buildPayload();
  for (const file of manifest.files) {
    const target = join(ROOT, file.destination);
    assert.equal(existsSync(target), true, "missing " + file.destination);
    const sha = createHash("sha256").update(readFileSync(target)).digest("hex");
    assert.equal(sha, file.sha256, "hash drift for " + file.destination);
  }
});

test("model-json.ts sits in supabase/functions/_shared/, not inside the function", () => {
  buildPayload();
  assert.equal(existsSync(join(ROOT, "supabase/functions/_shared/model-json.ts")), true);
  assert.equal(existsSync(join(ROOT, "supabase/functions/zoz-company-agent/_shared/model-json.ts")), false);
  const row = manifest.files.find((f) => f.source === "_shared/model-json.ts");
  assert.equal(row.destination, "supabase/functions/_shared/model-json.ts");
});

test("every relative import in the entrypoint resolves inside the payload", () => {
  buildPayload();
  const entry = join(ROOT, manifest.entrypoint);
  const source = readFileSync(entry, "utf8");
  const specs = [...source.matchAll(/from\s+"([^"]+)"|import\s+"([^"]+)"/g)]
    .map((m) => m[1] || m[2])
    .filter((spec) => spec.startsWith("."));
  assert.ok(specs.length >= 8, "expected the engine's module imports, found " + specs.length);
  for (const spec of new Set(specs)) {
    const target = resolve(dirname(entry), spec);
    assert.equal(existsSync(target), true, "unresolved import: " + spec + " -> " + target);
  }
  assert.ok(specs.includes("../_shared/model-json.ts"), "the shared module import is still ../_shared/model-json.ts");
});

test("the manifest covers every module the entrypoint imports", () => {
  const entry = readFileSync(join(dir, "index.ts"), "utf8");
  const specs = [...entry.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]).filter((s) => s.startsWith("."));
  const destinations = new Set(manifest.files.map((f) => f.destination));
  for (const spec of new Set(specs)) {
    const normalised = resolve("/supabase/functions/zoz-company-agent", spec).replace(/^\//, "");
    assert.equal(destinations.has(normalised), true, "import not in the manifest: " + spec);
  }
});
