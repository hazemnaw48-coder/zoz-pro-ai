#!/usr/bin/env node
// screen-factory-fixture-run.mjs — non-production fixture runner for owner order 2/5
// (zoz-screen-factory -> zoz-app-factory-source-write -> native-product-factory wiring).
//
// Executes the SAME state machine as the draft zoz-screen-factory v6 actions
// (execute/tick/recover with lease, heartbeat, retry, idempotency) against an isolated
// fixture: a synthetic factory project + synthetic screens + a dedicated fixture branch
// products/mehwar-fixture-<stamp> in the private source repository, building through the
// real native-product-factory.yml workflow. It never touches the 11 registered MEHWAR
// screens or the products/mehwar branch, deploys nothing, and merges nothing.
//
// Required env:
//   SUPABASE_MGMT_TOKEN  Management API token for the ZOZ control-plane project (fixture rows only)
//   GITHUB_TOKEN         fine-grained PAT scoped to the private source repo (Contents+Actions RW)
//   GEMINI_API_KEY       free-tier Gemini key used by the current writer adapter's codegen
// Optional env:
//   PROJECT_REF (default oxyzxbkwhafzaztraowc), SOURCE_REPO (default hazemnaw48-coder/zoz-content-production-studio-source)
// Usage:
//   node screen-factory-fixture-run.mjs --screens 1 [--stamp abc123] [--evidence /tmp/evidence.json]
//   node screen-factory-fixture-run.mjs --screens 3 --stamp abc123   # group run on the same fixture

const OWNER = "3361f235-cf85-4678-b7ab-87068f06c207";
const PROJECT_REF = process.env.PROJECT_REF || "oxyzxbkwhafzaztraowc";
const SOURCE_REPO = process.env.SOURCE_REPO || "hazemnaw48-coder/zoz-content-production-studio-source";
const WORKFLOW = "native-product-factory.yml"; // dispatch API takes the file name or numeric id, not the repo path
const LEASE_MS = 10 * 60 * 1000;
const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = 5 * 60 * 1000;

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : dflt; };
const SCREEN_COUNT = Number(opt("screens", "1"));
const EVIDENCE_PATH = opt("evidence", "/tmp/screen-factory-fixture-evidence.json");
const STAMP = opt("stamp", Date.now().toString(36));

const MGMT = process.env.SUPABASE_MGMT_TOKEN || "";
const GH = process.env.GITHUB_TOKEN || "";
const GEMINI = process.env.GEMINI_API_KEY || "";
if (!MGMT || !GH || !GEMINI) { console.error("SUPABASE_MGMT_TOKEN, GITHUB_TOKEN and GEMINI_API_KEY are required"); process.exit(2); }

const FIXTURE_KEY = ("mehwar-fixture-" + STAMP).slice(0, 44);
const FIXTURE_BRANCH = "products/" + FIXTURE_KEY;
const FIXTURE_FOLDER = "products/" + FIXTURE_KEY;

const evidence = { fixture_key: FIXTURE_KEY, branch: FIXTURE_BRANCH, started_at: new Date().toISOString(), steps: [], jobs: [] };
const note = (step, data) => { evidence.steps.push({ step, at: new Date().toISOString(), ...data }); console.log("[" + step + "]", JSON.stringify(data)); };

// ---------- control-plane DB via Management API (fixture rows only) ----------
async function db(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
    method: "POST", headers: { Authorization: "Bearer " + MGMT, "Content-Type": "application/json" },
    body: JSON.stringify({ query })
  });
  const t = await r.text();
  if (!r.ok) throw new Error("db_" + r.status + "_" + t.slice(0, 300));
  try { return JSON.parse(t); } catch { return t; }
}
const esc = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const j = (v) => esc(JSON.stringify(v)) + "::jsonb";

// ---------- GitHub ----------
async function gh(path, method = "GET", body) {
  const r = await fetch("https://api.github.com" + path, {
    method,
    headers: { Authorization: "Bearer " + GH, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json", "User-Agent": "ZOZ-Screen-Factory-Fixture" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const t = await r.text(); let d = {}; try { d = t ? JSON.parse(t) : {}; } catch {}
  if (!r.ok) throw new Error("github_" + r.status + "_" + String(d.message || "").slice(0, 180));
  return d;
}

// ---------- fixture scaffold (provision-template compatible + a real smoke test) ----------
function scaffoldFiles() {
  return {
    "product.json": JSON.stringify({
      product_key: FIXTURE_KEY, display_name: "MEHWAR screen-factory fixture (synthetic, non-production)",
      workspace_path: FIXTURE_FOLDER, repository: SOURCE_REPO, branch: FIXTURE_BRANCH,
      platform: "android_web", package_name: "com.zoz.fixture" + STAMP.replace(/[^a-z0-9]/g, ""), version: "0.0.0-fixture",
      created_by: "screen-factory fixture run (owner order 2/5)", source_status: "fixture",
      production_ready: false, fixture: true
    }, null, 2) + "\n",
    "package.json": JSON.stringify({
      name: FIXTURE_KEY, version: "0.0.0-fixture", private: true, type: "module",
      scripts: { dev: "vite --host 0.0.0.0", build: "tsc --noEmit && vite build", lint: "tsc --noEmit", preview: "vite preview --host 0.0.0.0", "test:smoke": "node scripts/smoke.mjs" },
      dependencies: { "@capacitor/android": "^8.0.0", "@capacitor/core": "^8.0.0", react: "^19.2.0", "react-dom": "^19.2.0" },
      devDependencies: { "@capacitor/cli": "^8.0.0", "@types/react": "^19.2.0", "@types/react-dom": "^19.2.0", "@vitejs/plugin-react": "^5.2.0", typescript: "~5.9.3", vite: "^7.2.2" }
    }, null, 2) + "\n",
    "index.html": `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>fixture</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`,
    "vite.config.ts": `import { defineConfig } from "vite"; import react from "@vitejs/plugin-react"; export default defineConfig({plugins:[react()],base:"./"});\n`,
    "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", useDefineForClassFields: true, lib: ["ES2022", "DOM", "DOM.Iterable"], module: "ESNext", skipLibCheck: true, moduleResolution: "Bundler", allowImportingTsExtensions: true, resolveJsonModule: true, isolatedModules: true, noEmit: true, jsx: "react-jsx", strict: true }, include: ["src"] }, null, 2) + "\n",
    "capacitor.config.ts": `import type { CapacitorConfig } from "@capacitor/cli"; const config: CapacitorConfig = { appId: "com.zoz.fixture${STAMP.replace(/[^a-z0-9]/g, "")}", appName: "fixture-${STAMP}", webDir: "dist" }; export default config;\n`,
    "src/main.tsx": `import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App"; import "./style.css"; createRoot(document.getElementById("root")!).render(<React.StrictMode><App/></React.StrictMode>);\n`,
    "src/App.tsx": `export default function App(){return <main><h1>fixture scaffold</h1><p>awaiting screen-factory source write</p></main>}\n`,
    "src/style.css": `:root{font-family:system-ui,sans-serif}body{margin:0;padding:24px}\n`,
    "scripts/smoke.mjs": `import { readFileSync, existsSync, readdirSync } from "node:fs";
const dist = new URL("../dist/", import.meta.url).pathname;
if (!existsSync(dist + "index.html")) { console.error("smoke: dist/index.html missing"); process.exit(1); }
const html = readFileSync(dist + "index.html", "utf8");
if (!html.includes("root")) { console.error("smoke: root mount missing"); process.exit(1); }
const assets = existsSync(dist + "assets") ? readdirSync(dist + "assets") : [];
const bundle = assets.filter(f => f.endsWith(".js")).map(f => readFileSync(dist + "assets/" + f, "utf8")).join("\\n");
if (bundle.length < 1000) { console.error("smoke: bundle suspiciously small"); process.exit(1); }
const marker = process.env.SMOKE_MARKER || "";
if (marker && !bundle.includes(marker)) { console.error("smoke: screen marker missing from bundle:", marker); process.exit(1); }
console.log("smoke: PASS", JSON.stringify({ html: html.length, assets: assets.length, marker: marker || null }));
`
  };
}

// ---------- writer step: mirror of zoz-app-factory-source-write v5 screen mode ----------
async function generateScreenSource(project, screen) {
  const prompt = [
    "You are the code implementation agent in the ZOZ private application factory. Produce complete working React 19 + TypeScript UI source for this product, not a splash screen.",
    "Implement requirements and workflows with functional local state, create/edit/delete/search/filter/navigation where appropriate, mobile-first Arabic RTL design, accessible labels and responsive layout. Use no new dependencies, no external CDN, no secrets, no eval, no dangerouslySetInnerHTML.",
    "The backend credentials and schema are not supplied. Do not pretend data is server-persisted or real customer operations; show a clear development/local-data indicator and document exact backend/RLS integrations still needed. No fake API or hard-coded claims of production.",
    "Return strict JSON only with exactly two files: {\"files\":[{\"path\":\"src/App.tsx\",\"content\":\"...\"},{\"path\":\"src/style.css\",\"content\":\"...\"}]}. No markdown. Each file <=25000 chars.",
    "Name: " + project.display_name, "Platform: android_web", "Problem: " + project.purpose,
    "This request implements ONE registered factory screen inside the product. Keep the rest of the product coherent around it.",
    "Screen key: " + screen.screen_key,
    "Screen title: " + screen.title_ar,
    "Screen specification: " + JSON.stringify(screen.specification || {}),
    "Screen acceptance criteria: " + JSON.stringify(screen.acceptance_criteria || {}),
    "The literal Arabic title of this screen MUST appear in the rendered UI (the smoke test greps the bundle for it).",
    "src/App.tsx MUST end with a default export of the root component (export default function App or export default App); the scaffold main.tsx does import App from './App'."
  ].join("\n\n");
  let r = null, lastModelError = "model_unavailable";
  for (const model of ["gemini-3.8-flash", "gemini-3.5-flash-lite"]) { // same list as the deployed writer adapter
    r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(GEMINI), {
    method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 8192, temperature: 0.2 } })
    });
    if (r.ok) break;
    lastModelError = "model_http_" + r.status + "_" + model;
  }
  if (!r || !r.ok) throw new Error(lastModelError);
  const d = await r.json().catch(() => ({}));
  const raw = String(d?.candidates?.[0]?.content?.parts?.map(x => x.text || "").join("\n") || "");
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("invalid_model_json");
  const parsed = JSON.parse(raw.slice(a, b + 1));
  const files = [];
  for (const x of Array.isArray(parsed.files) ? parsed.files : []) {
    if (["src/App.tsx", "src/style.css"].includes(String(x.path)) && String(x.content || "").trim() && String(x.content).length <= 25000) files.push({ path: x.path, content: String(x.content) });
  }
  if (files.length !== 2) throw new Error("required_source_files_missing");
  const app = files.find(f => f.path === "src/App.tsx");
  if (!/export\s+default/.test(app.content)) throw new Error("codegen_contract_violation: App.tsx has no default export (pre-commit validation)");
  return { files, model: "gemini-3.8-flash-or-fallback" };
}

async function commitFiles(message, files) {
  const ref = await gh("/repos/" + SOURCE_REPO + "/git/ref/heads/" + encodeURIComponent(FIXTURE_BRANCH));
  const baseSha = String(ref.object?.sha || "");
  if (!baseSha) throw new Error("branch_head_unavailable");
  const baseCommit = await gh("/repos/" + SOURCE_REPO + "/git/commits/" + baseSha);
  const entries = [];
  for (const f of files) {
    const blob = await gh("/repos/" + SOURCE_REPO + "/git/blobs", "POST", { content: f.content, encoding: "utf-8" });
    entries.push({ path: FIXTURE_FOLDER + "/" + f.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const tree = await gh("/repos/" + SOURCE_REPO + "/git/trees", "POST", { base_tree: baseCommit.tree.sha, tree: entries });
  const commit = await gh("/repos/" + SOURCE_REPO + "/git/commits", "POST", { message, tree: tree.sha, parents: [baseSha] });
  await gh("/repos/" + SOURCE_REPO + "/git/refs/heads/" + encodeURIComponent(FIXTURE_BRANCH), "PATCH", { sha: commit.sha, force: false });
  return commit.sha;
}

async function dispatchBuild() {
  await gh("/repos/" + SOURCE_REPO + "/actions/workflows/" + WORKFLOW + "/dispatches", "POST",
    { ref: FIXTURE_BRANCH, inputs: { product_path: FIXTURE_FOLDER, product_key: FIXTURE_KEY, platform: "android_web" } });
  return "accepted";
}

// ---------- job state machine (mirror of draft v6 execute/tick/recover) ----------
async function jobGet(id) { const rows = await db(`SELECT * FROM zoz_pro_screen_factory_jobs WHERE id=${esc(id)} AND owner_id=${esc(OWNER)} LIMIT 1`); return rows[0] || null; }
async function jobUpdate(id, sets) {
  const parts = Object.entries(sets).map(([k, v]) => `${k}=${typeof v === "string" ? esc(v) : v === null ? "NULL" : j(v)}`);
  await db(`UPDATE zoz_pro_screen_factory_jobs SET ${parts.join(",")} WHERE id=${esc(id)} AND owner_id=${esc(OWNER)}`);
}
function lease(workerId) { const now = new Date(); return { owner: workerId, acquired_at: now.toISOString(), expires_at: new Date(now.getTime() + LEASE_MS).toISOString(), heartbeat_at: now.toISOString() }; }

async function executeJob(jobId, project, screensById, { failFirst = false } = {}) {
  const job = await jobGet(jobId);
  if (!job) throw new Error("job_not_found");
  if (["succeeded", "failed", "cancelled"].includes(job.status)) return { ok: false, error: "job_not_claimable", status: job.status };
  const curLease = job.result?.lease;
  if (job.status === "running" && curLease?.expires_at && Date.parse(curLease.expires_at) > Date.now() && !(curLease.owner || "").startsWith("fixture-harness")) return { ok: false, error: "lease_held" };
  if (job.status === "queued" && job.result?.next_retry_at && Date.parse(job.result.next_retry_at) > Date.now()) return { ok: false, error: "backoff", next_retry_at: job.result.next_retry_at };
  const workerId = "fixture-harness-main"; // stable so a resumed slice renews its own lease
  // atomic claim
  const claimed = await db(`UPDATE zoz_pro_screen_factory_jobs SET status='running', started_at=now(), result=COALESCE(result,'{}'::jsonb)||${j({ lease: lease(workerId) })} WHERE id=${esc(jobId)} AND owner_id=${esc(OWNER)} AND status IN ('awaiting_code_adapter','queued','running') RETURNING id`);
  if (!claimed.length) return { ok: false, error: "job_not_claimable" };
  const screen = screensById[job.screen_id];
  try {
    if (failFirst) throw new Error("writer_simulated_outage"); // exercises retry/recovery for real
    // writer idempotency, same as adapter: request_id = job id
    // job-scoped record first: a post-commit failure (dispatch lost, run cancelled) replays THIS commit
    if (job.commit_sha) {
      // replay the recorded commit; redispatch only if the original dispatch never happened
      const alreadyDispatched = job.result?.writer?.workflow_dispatch != null || job.result?.redispatch != null;
      const dispatch = alreadyDispatched ? "skipped_already_dispatched" : await dispatchBuild();
      note("writer_idempotent_hit", { job: jobId, commit: job.commit_sha, scope: "job", dispatch });
      await jobUpdate(jobId, { status: "running", branch_name: FIXTURE_BRANCH, result: { ...((await jobGet(jobId)).result || {}), lease: lease(workerId + "-idem"), phase: "building", run_misses: 0, idempotent: true, redispatch: dispatch } });
      return { ok: true, idempotent: true, commit: job.commit_sha };
    }
    const projRows = await db(`SELECT metadata FROM zoz_pro_android_app_projects WHERE id=${esc(project.id)} LIMIT 1`);
    const meta = projRows[0]?.metadata || {};
    if (meta.last_factory_generation_request_id === jobId) {
      note("writer_idempotent_hit", { job: jobId, commit: meta.last_factory_generation_commit });
      await jobUpdate(jobId, { status: "running", branch_name: FIXTURE_BRANCH, commit_sha: meta.last_factory_generation_commit, result: { ...((await jobGet(jobId)).result || {}), lease: lease(workerId + "-idem"), phase: "building", run_misses: 0, idempotent: true } });
      return { ok: true, idempotent: true, commit: meta.last_factory_generation_commit };
    }
    const code = await generateScreenSource(project, screen);
    const sha = await commitFiles("factory(" + FIXTURE_KEY + "): implement screen " + screen.screen_key, code.files);
    // record the idempotency key BEFORE dispatch: a post-commit failure must replay this commit, never duplicate it
    await db(`UPDATE zoz_pro_android_app_projects SET metadata=metadata||${j({ last_factory_generation_request_id: jobId, last_factory_generation_commit: sha, last_factory_generation_model: code.model, last_factory_generation_at: new Date().toISOString() })}, updated_at=now() WHERE id=${esc(project.id)}`);
    const dispatch = await dispatchBuild();
    const build = await db(`INSERT INTO zoz_pro_android_app_builds (owner_id,project_id,version_name,branch,commit_sha,build_status,artifact_name,metadata) VALUES (${esc(OWNER)},${esc(project.id)},'0.0.0-fixture',${esc(FIXTURE_BRANCH)},${esc(sha)},'queued',${esc(FIXTURE_KEY + "-android_web")},${j({ factory_code_generation: true, model: code.model, workflow: WORKFLOW, factory_job_id: jobId, screen_key: screen.screen_key, fixture: true })}) RETURNING id`);
    await jobUpdate(jobId, { status: "running", branch_name: FIXTURE_BRANCH, commit_sha: sha, result: { ...(job.result || {}), lease: lease(workerId), phase: "building", run_misses: 0, writer: { request_id: jobId, model: code.model, files: code.files.map(f => f.path), workflow_dispatch: dispatch, build_record_id: build[0].id } } });
    return { ok: true, commit: sha, dispatch };
  } catch (e) {
    const fresh = await jobGet(jobId);
    const retries = Number(fresh.payload?.retry_count || 0);
    if (retries < MAX_RETRIES) {
      const next = new Date(Date.now() + RETRY_BACKOFF_MS * (retries + 1)).toISOString();
      await jobUpdate(jobId, { status: "queued", error_code: "source_writer_failed", error_message: String(e.message).slice(0, 300), payload: { ...(fresh.payload || {}), retry_count: retries + 1 }, result: { ...(fresh.result || {}), lease: null, next_retry_at: next, last_error: { at: new Date().toISOString(), message: String(e.message).slice(0, 300) } } });
      return { ok: false, retried: true, retry_count: retries + 1, next_retry_at: next, error: String(e.message) };
    }
    await jobUpdate(jobId, { status: "failed", error_code: "source_writer_failed", error_message: String(e.message).slice(0, 300) });
    return { ok: false, failed: true, error: String(e.message) };
  }
}

async function tickJob(jobId, project) {
  const job = await jobGet(jobId);
  if (!job || job.status !== "running") return { id: jobId, status: job?.status };
  if (job.result?.phase !== "building") { await jobUpdate(jobId, { result: { ...(job.result || {}), lease: lease(job.result?.lease?.owner || "fixture-harness") } }); return { id: jobId, status: "running", note: "heartbeat_only" }; }
  let run = null;
  if (job.workflow_run_id) { run = await gh("/repos/" + SOURCE_REPO + "/actions/runs/" + job.workflow_run_id).catch(() => null); }
  if (!run && job.commit_sha) {
    const runs = await gh("/repos/" + SOURCE_REPO + "/actions/runs?head_sha=" + encodeURIComponent(job.commit_sha) + "&per_page=10").catch(() => null);
    run = (runs?.workflow_runs || []).find(x => x.path === WORKFLOW) || runs?.workflow_runs?.[0] || null;
  }
  if (!run) { await jobUpdate(jobId, { result: { ...(job.result || {}), lease: lease(job.result?.lease?.owner || "fixture-harness") } }); return { id: jobId, note: "heartbeat_run_not_found_yet" }; }
  if (run.status !== "completed") {
    await jobUpdate(jobId, { workflow_run_id: String(run.id), workflow_run_url: run.html_url, result: { ...(job.result || {}), lease: lease(job.result?.lease?.owner || "fixture-harness"), run_status: run.status } });
    return { id: jobId, status: "running", phase: "building", workflow_run_id: run.id, run_status: run.status };
  }
  if (run.conclusion !== "success") {
    await jobUpdate(jobId, { status: "failed", error_code: "build_" + run.conclusion, error_message: "workflow " + run.id + " concluded " + run.conclusion, workflow_run_id: String(run.id), workflow_run_url: run.html_url });
    return { id: jobId, status: "failed", workflow_run_id: run.id, conclusion: run.conclusion };
  }
  const artifacts = await gh("/repos/" + SOURCE_REPO + "/actions/runs/" + run.id + "/artifacts?per_page=30");
  const artifact = (artifacts?.artifacts || []).find(a => !a.expired && String(a.name).startsWith(FIXTURE_KEY + "-android_web-")) || null;
  if (!artifact) {
    await jobUpdate(jobId, { status: "failed", error_code: "artifact_missing", workflow_run_id: String(run.id), workflow_run_url: run.html_url });
    return { id: jobId, status: "failed", error: "artifact_missing", workflow_run_id: run.id };
  }
  const verification = { artifact_id: String(artifact.id), artifact_name: artifact.name, artifact_size_bytes: artifact.size_in_bytes, workflow_run_id: String(run.id), workflow_run_url: run.html_url, conclusion: run.conclusion, verified_at: new Date().toISOString() };
  await jobUpdate(jobId, { status: "succeeded", workflow_run_id: String(run.id), workflow_run_url: run.html_url, result: { ...(job.result || {}), lease: null, verification, run_status: "completed" } });
  // only now, after tests passed AND a verifiable artifact exists, mark the screen implemented
  await db(`UPDATE zoz_pro_screen_factory_screens SET implementation_status='implemented', last_job_id=${esc(jobId)}, updated_at=now() WHERE id=${esc(job.screen_id)} AND owner_id=${esc(OWNER)} AND project_id=${esc(project.id)}`);
  return { id: jobId, status: "succeeded", ...verification };
}

async function recoverJobs(project) {
  const rows = await db(`SELECT id,status,payload,result FROM zoz_pro_screen_factory_jobs WHERE owner_id=${esc(OWNER)} AND project_id=${esc(project.id)} AND status IN ('running','queued')`);
  const recovered = [];
  for (const job of rows) {
    const exp = job.result?.lease?.expires_at;
    if (job.status === "running" && (!exp || Date.parse(exp) < Date.now())) {
      const count = Number(job.payload?.recovery_count || 0);
      await jobUpdate(job.id, { status: "queued", payload: { ...(job.payload || {}), recovery_count: count + 1 }, result: { ...(job.result || {}), lease: null, recovered_at: new Date().toISOString(), recovery_reason: "lease_expired" } });
      recovered.push({ id: job.id, recovery_count: count + 1 });
    }
  }
  return recovered;
}

// ---------- main ----------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const markerOf = (s) => s.title_ar;

async function main() {
  // 0. live verification of the private source repository (requirement 1, real checks)
  const repo = await gh("/repos/" + SOURCE_REPO);
  if (repo.private !== true || repo.owner?.login !== "hazemnaw48-coder") throw new Error("private_repo_verification_failed");
  note("private_source_repository_verified_live", { repo: SOURCE_REPO, private: repo.private, default_branch: repo.default_branch });

  // 1. fixture project + screens (synthetic rows, marked fixture:true)
  let project;
  const existing = await db(`SELECT id,metadata FROM zoz_pro_android_app_projects WHERE owner_id=${esc(OWNER)} AND project_key=${esc(FIXTURE_KEY)} LIMIT 1`);
  if (existing.length) {
    project = { id: existing[0].id, display_name: "MEHWAR screen-factory fixture (synthetic, non-production)", purpose: "Synthetic non-production fixture proving screen-factory -> source-writer -> build wiring. Not a customer product." };
    note("fixture_project_reused", { project_id: project.id });
  } else {
    const meta = {
      fixture: true, request_type: "owner_mehwar_product_build", platform: "android_web", product_key: FIXTURE_KEY, product_folder: FIXTURE_FOLDER,
      control_plane: { repository_full_name: SOURCE_REPO, private_source_repository_status: "verified_private", private_source_repository_required: true, source_writer_status: "connected", verified_by: "fixture harness live GitHub check", verified_at: new Date().toISOString() }
    };
    const rows = await db(`INSERT INTO zoz_pro_android_app_projects (owner_id,project_key,display_name,purpose,repository,branch,lifecycle_status,metadata) VALUES (${esc(OWNER)},${esc(FIXTURE_KEY)},'MEHWAR screen-factory fixture (synthetic, non-production)','Synthetic non-production fixture proving screen-factory to source-writer to build wiring. Not a customer product.',${esc("https://github.com/" + SOURCE_REPO)},${esc(FIXTURE_BRANCH)},'testing',${j(meta)}) RETURNING id`);
    project = { id: rows[0].id, display_name: "MEHWAR screen-factory fixture (synthetic, non-production)", purpose: "Synthetic non-production fixture proving screen-factory -> source-writer -> build wiring. Not a customer product." };
    note("fixture_project_created", { project_id: project.id });
  }

  const SCREEN_DEFS = [
    { screen_key: "fixture_smoke_auth", title_ar: "شاشة الدخول التجريبية", specification: { fields: ["email", "password"], actions: ["sign_in", "reset"] }, acceptance_criteria: { renders_form: true, arabic_title_visible: true } },
    { screen_key: "fixture_smoke_dashboard", title_ar: "لوحة المؤشرات التجريبية", specification: { cards: ["requests", "tasks", "usage"] }, acceptance_criteria: { renders_cards: true, arabic_title_visible: true } },
    { screen_key: "fixture_smoke_requests", title_ar: "قائمة الطلبات التجريبية", specification: { list: true, filters: ["status", "date"] }, acceptance_criteria: { renders_list: true, arabic_title_visible: true } }
  ].slice(0, SCREEN_COUNT);

  const screensById = {};
  for (const s of SCREEN_DEFS) {
    const found = await db(`SELECT id FROM zoz_pro_screen_factory_screens WHERE owner_id=${esc(OWNER)} AND project_id=${esc(project.id)} AND screen_key=${esc(s.screen_key)} LIMIT 1`);
    if (found.length) { screensById[found[0].id] = s; s.id = found[0].id; continue; }
    const rows = await db(`INSERT INTO zoz_pro_screen_factory_screens (owner_id,project_id,screen_key,title_ar,source_provider,route_path,specification,acceptance_criteria,implementation_status,source_file_path,version_number,notes) VALUES (${esc(OWNER)},${esc(project.id)},${esc(s.screen_key)},${esc(s.title_ar)},'manual','/fixture/${s.screen_key}',${j(s.specification)},${j(s.acceptance_criteria)},'specified',${esc(FIXTURE_FOLDER + "/src/App.tsx")},1,'synthetic fixture screen - owner order 2/5 test') RETURNING id`);
    screensById[rows[0].id] = s; s.id = rows[0].id;
  }
  note("fixture_screens_ready", { screens: SCREEN_DEFS.map(s => ({ id: s.id, key: s.screen_key })) });

  // 2. fixture branch + scaffold (first run only)
  const branchCheck = await gh("/repos/" + SOURCE_REPO + "/git/ref/heads/" + encodeURIComponent(FIXTURE_BRANCH)).catch(() => null);
  if (!branchCheck) {
    // base on products/mehwar: main's workflow copy has a latent manifest-gate bug (slice(0,-12));
    // the mehwar branch carries the fixed check and is where real product builds run. Read-only base;
    // the push trigger there is scoped to the products/mehwar branch only, so fixture pushes stay quiet.
    const mainRef = await gh("/repos/" + SOURCE_REPO + "/git/ref/heads/products/mehwar");
    const mainSha = String(mainRef.object.sha);
    const scaffold = scaffoldFiles();
    const entries = [];
    for (const [path, content] of Object.entries(scaffold)) {
      const blob = await gh("/repos/" + SOURCE_REPO + "/git/blobs", "POST", { content, encoding: "utf-8" });
      entries.push({ path: FIXTURE_FOLDER + "/" + path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const baseCommit = await gh("/repos/" + SOURCE_REPO + "/git/commits/" + mainSha);
    const tree = await gh("/repos/" + SOURCE_REPO + "/git/trees", "POST", { base_tree: baseCommit.tree.sha, tree: entries });
    const commit = await gh("/repos/" + SOURCE_REPO + "/git/commits", "POST", { message: "fixture(" + FIXTURE_KEY + "): non-production screen-factory test scaffold", tree: tree.sha, parents: [mainSha] });
    await gh("/repos/" + SOURCE_REPO + "/git/refs", "POST", { ref: "refs/heads/" + FIXTURE_BRANCH, sha: commit.sha });
    note("fixture_branch_created", { branch: FIXTURE_BRANCH, scaffold_commit: commit.sha });
  } else {
    note("fixture_branch_reused", { branch: FIXTURE_BRANCH });
  }

  // 3. enqueue fixture jobs (same insert shape as v5 enqueue, fixed idempotency keys)
  const jobs = [];
  for (const s of SCREEN_DEFS) {
    const idem = "fixture-" + STAMP + "-" + s.screen_key;
    const existingJob = await db(`SELECT id,status FROM zoz_pro_screen_factory_jobs WHERE owner_id=${esc(OWNER)} AND idempotency_key=${esc(idem)} LIMIT 1`);
    if (existingJob.length) { jobs.push(existingJob[0].id); note("enqueue_idempotent_reused", { job: existingJob[0].id, screen: s.screen_key }); continue; }
    const rows = await db(`INSERT INTO zoz_pro_screen_factory_jobs (owner_id,project_id,screen_id,job_type,payload,status,execution_adapter,idempotency_key) VALUES (${esc(OWNER)},${esc(project.id)},${esc(s.id)},'implement_screen',${j({ screen_key: s.screen_key, source_file_path: FIXTURE_FOLDER + "/src/App.tsx", source_policy: "private_only", requested_via: "fixture_harness", retry_count: 0 })},'awaiting_code_adapter','zoz_private_source_writer',${esc(idem)}) RETURNING id`);
    jobs.push(rows[0].id);
    await db(`UPDATE zoz_pro_screen_factory_screens SET last_job_id=${esc(rows[0].id)}, updated_at=now() WHERE id=${esc(s.id)}`);
    note("enqueued", { job: rows[0].id, screen: s.screen_key, idempotency_key: idem });
  }

  const deadline = Date.now() + (SCREEN_COUNT > 1 ? 55 : 25) * 60 * 1000;
  // 4. execute: single-screen run proves retry/recovery for real; group run executes sequentially
  for (let i = 0; i < jobs.length; i++) {
    const jobId = jobs[i];
    if (i === 0 && SCREEN_COUNT === 1) {
      const drillJob = await jobGet(jobId);
      const drillDone = drillJob?.result?.retry_drill_done === true;
      const failed = await executeJob(jobId, project, screensById, { failFirst: !drillDone && Number(drillJob?.payload?.retry_count || 0) === 0 });
      if (!drillDone) await jobUpdate(jobId, { result: { ...((await jobGet(jobId)).result || {}), retry_drill_done: true } });
      note("retry_path_proven", { job: jobId, first_attempt: failed });
      await jobUpdate(jobId, { result: { ...((await jobGet(jobId)).result || {}), next_retry_at: new Date().toISOString() } }); // skip the 5-min backoff for the fixture
    }
    const pre = await jobGet(jobId);
    if (pre.status === "succeeded") { note("execute_skip_terminal", { job: jobId, status: pre.status }); evidence.jobs.push({ job_id: jobId, commit_sha: pre.commit_sha || null, skipped: "already_succeeded" }); continue; }
    const run = await executeJob(jobId, project, screensById);
    note("executed", { job: jobId, ...run });
    if (!run.ok && !run.retried) throw new Error("execute_failed_" + jobId);
    evidence.jobs.push({ job_id: jobId, commit_sha: run.commit || null });
    // the workflow cancels in-progress runs per branch+product: gate the next dispatch on this build
    if (run.ok && i < jobs.length - 1) {
      while (Date.now() < deadline) {
        const t = await tickJob(jobId, project);
        if (t.status === "succeeded" || t.status === "failed") { note("gated_terminal", { job: jobId, status: t.status, workflow_run_id: t.workflow_run_id || null }); if (t.status !== "succeeded") throw new Error("gated_build_failed_" + jobId); break; }
        await sleep(20000);
      }
    }
  }

  // 5. recovery drill on the last building job: expire its lease artificially, recover, re-lease via tick
  const lastJob = jobs[jobs.length - 1];
  await db(`UPDATE zoz_pro_screen_factory_jobs SET result=result||${j({ lease: { owner: "dead-worker", acquired_at: new Date(Date.now() - 3600000).toISOString(), expires_at: new Date(Date.now() - 3500000).toISOString(), heartbeat_at: new Date(Date.now() - 3500000).toISOString() } })} WHERE id=${esc(lastJob)}`);
  const recovered = await recoverJobs(project);
  note("recovery_path_proven", { recovered });
  const reexec = await executeJob(lastJob, project, screensById); // writer idempotency -> straight back to building, no duplicate commit
  note("reexecute_after_recovery", { job: lastJob, ...reexec });

  // 6. tick until all jobs reach a terminal state
  const pending = new Set(jobs);
  while (pending.size && Date.now() < deadline) {
    for (const jobId of [...pending]) {
      const r = await tickJob(jobId, project);
      if (r.status === "succeeded" || r.status === "failed") { pending.delete(jobId); note("job_terminal", r); const ej = evidence.jobs.find(x => x.job_id === jobId); if (ej) Object.assign(ej, r); }
      else if (r.workflow_run_id) { const ej = evidence.jobs.find(x => x.job_id === jobId); if (ej && !ej.workflow_run_id) { ej.workflow_run_id = String(r.workflow_run_id); note("workflow_run_resolved", { job: jobId, run: r.workflow_run_id, status: r.run_status }); } }
    }
    if (pending.size) await sleep(30000);
  }
  if (pending.size) throw new Error("timeout waiting for builds: " + [...pending].join(","));

  // 7. final screen states + evidence
  const screens = await db(`SELECT screen_key,implementation_status,last_job_id FROM zoz_pro_screen_factory_screens WHERE owner_id=${esc(OWNER)} AND project_id=${esc(project.id)} ORDER BY screen_key`);
  evidence.final_screens = screens;
  evidence.finished_at = new Date().toISOString();
  evidence.ok = evidence.jobs.every(x => x.status === "succeeded");
  const fs = await import("node:fs");
  fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
  console.log("\n==== EVIDENCE ====");
  console.log(JSON.stringify(evidence, null, 2));
  process.exit(evidence.ok ? 0 : 1);
}

main().catch(e => { console.error("FIXTURE RUN FAILED:", e.message); evidence.error = e.message; import("node:fs").then(fs => fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2))); process.exit(1); });
