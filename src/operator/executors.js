// Executors that really exist today, for SAFE kinds only. Kinds without a real implementation are listed in
// UNAVAILABLE and fail non-retryably with "executor_unavailable:<reason>". Nothing here is mocked.
import { execFile } from "node:child_process";
import net from "node:net";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Kinds that cannot run in this environment, with the exact missing resource. Currently none: analyze always has the
// built-in static analysis; the optional model analysis needs GEMINI_API_KEY + GEMINI_MODEL (see LIMITS.analyze).
export function describeUnavailable(env = process.env) { return {}; }
export const modelAnalysisConfigured = (env) => Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL);
// Limits that are true even when the executor runs (reported with evidence, never hidden).
export const LIMITS = {
  analyze: "built-in STATIC analysis (syntax check + risky-pattern and secret-shape scan, locations only); model-based analysis of a README/docs file needs GEMINI_API_KEY + GEMINI_MODEL on the host and is not tested against Google",
  build_branch: "creates and builds a LOCAL branch from HEAD in a temp worktree; it writes no code (no coding agent) and does not push (no push credential on the operator)",
  preview: "boots the app as a LOCAL process and checks it responds; it is not a deployed Vercel/Cloudflare Preview (no deploy target authorised)",
};

const MINIMAL_ENV = (extra = {}) => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", NODE_ENV: "test", ...extra });

function runNodeTest({ repoRoot, target, signal, timeoutMs }) {
  return new Promise((resolve) => {
    const args = ["--test", ...(target ? [target] : [])];
    execFile(process.execPath, args, { cwd: repoRoot, env: MINIMAL_ENV(), timeout: timeoutMs, signal, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), killed: Boolean(err?.killed) });
    });
  });
}

export function createSafeExecutors({ repoRoot, store, testTimeoutMs = 120_000, env = process.env, fetchImpl = fetch }) {
  const UNAVAILABLE = describeUnavailable(env);
  const root = fs.realpathSync(repoRoot);
  const within = (rel) => {
    const abs = path.resolve(root, rel);
    const real = fs.existsSync(abs) ? fs.realpathSync(abs) : abs;
    return real === root || real.startsWith(root + path.sep) ? real : null;
  };
  const executors = {
    // Runs the repository's own `node --test` (fixed argv, no shell). Success needs exit 0, pass > 0, fail 0.
    async run_tests(job, { signal }) {
      const m = /\btest\/[\w.-]+\.test\.m?js\b/.exec(job.text);
      let target = null;
      if (m) { const abs = within(m[0]); if (!abs || !fs.existsSync(abs)) return { ok: false, retryable: false, error: "test_target_not_found" }; target = m[0]; }
      const r = await runNodeTest({ repoRoot: root, target, signal, timeoutMs: testTimeoutMs });
      const pass = Number(/^# pass (\d+)/m.exec(r.stdout)?.[1] ?? NaN), fail = Number(/^# fail (\d+)/m.exec(r.stdout)?.[1] ?? NaN);
      if (r.killed) return { ok: false, error: "tests_timed_out" };
      if (r.code !== 0 || !(fail === 0) || !(pass > 0)) return { ok: false, error: `tests_failed exit=${r.code} pass=${pass} fail=${fail}` };
      return { ok: true, evidence: [`node --test${target ? " " + target : ""}: ${pass} passed, 0 failed (exit 0)`] };
    },
    async status() {
      const h = store.health(Date.now());
      return { ok: true, evidence: [
        `jobs: ${JSON.stringify(h.counts)}`,
        `worker heartbeat: ${h.workerAlive ? "alive" : "not alive"}`,
        `executors available: ${Object.keys(executors).filter((k) => !(k in UNAVAILABLE)).join(", ")}`,
        `executors unavailable: ${Object.keys(UNAVAILABLE).join(", ") || "none"}`,
      ] };
    },
    async report() {
      const jobs = store.list().slice(-8).map((j) => `${j.id} ${j.kind ?? "-"} ${j.state}`);
      return { ok: true, evidence: jobs.length ? jobs : ["no jobs yet"] };
    },
    async followup(job) {
      const id = /\bJ-\d{4}\b/.exec(job.text)?.[0];
      const t = id ? store.get(id) : null;
      if (!t) return { ok: false, retryable: false, error: "job_id_not_found_in_command" };
      return { ok: true, evidence: [`${t.id}: ${t.state}, attempts ${t.attempts}/${t.maxAttempts}${t.error ? ", last error: " + t.error : ""}`] };
    },
    // Read-only: README.md or docs/*.md inside the repository only.
    async read(job) {
      const rel = /\b(README\.md|docs\/[\w./-]+\.md)\b/.exec(job.text)?.[0];
      if (!rel) return { ok: false, retryable: false, error: "read_supports_README_or_docs_md_only" };
      const abs = within(rel);
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { ok: false, retryable: false, error: "file_not_found" };
      const buf = fs.readFileSync(abs);
      const head = buf.toString("utf8").split("\n").filter(Boolean).slice(0, 3).join(" | ").slice(0, 300);
      return { ok: true, evidence: [`${rel}: ${buf.length} bytes, sha256 ${createHash("sha256").update(buf).digest("hex").slice(0, 12)}`, head] };
    },
  };
  const sh = (cmd, args, opts = {}) => new Promise((resolve) => execFile(cmd, args, { env: MINIMAL_ENV(), maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), killed: Boolean(err?.killed) })));
  // build_branch: LOCAL branch + build verification. Fixed argv, sanitized name, never pushes.
  executors.build_branch = async (job, { signal }) => {
    const raw = /\bbranch\s+([\w.-]{1,50})\b/i.exec(job.text)?.[1];
    const name = `operator/${raw && !/^(for|to|from|the|a)$/i.test(raw) ? raw : job.id.toLowerCase()}`;
    if (!/^operator\/[\w.-]{1,50}$/.test(name) || name.includes("..")) return { ok: false, retryable: false, error: "invalid_branch_name" };
    if ((await sh("git", ["rev-parse", "--verify", "HEAD"], { cwd: root })).code !== 0) return { ok: false, retryable: false, error: "not_a_git_repo_or_no_commits" };
    if ((await sh("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: root })).code === 0) return { ok: false, retryable: false, error: "branch_already_exists" };
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), "op-wt-"));
    try {
      const add = await sh("git", ["worktree", "add", "-q", "-b", name, path.join(wt, "w"), "HEAD"], { cwd: root });
      if (add.code !== 0) return { ok: false, error: "worktree_add_failed" };
      const w = path.join(wt, "w");
      const pkg = fs.existsSync(path.join(w, "package.json")) ? JSON.parse(fs.readFileSync(path.join(w, "package.json"), "utf8")) : {};
      if (!pkg.scripts?.build) return { ok: false, retryable: false, error: "no_build_script_in_package_json" };
      const b = await sh("npm", ["run", "build"], { cwd: w, signal, timeout: testTimeoutMs });
      const sha = (await sh("git", ["rev-parse", "--short", "HEAD"], { cwd: w })).stdout.trim();
      if (b.code !== 0) return { ok: false, error: `build_failed exit=${b.code}` };
      return { ok: true, evidence: [`local branch ${name} at ${sha}: npm run build exit 0`, `limits: ${LIMITS.build_branch}`] };
    } finally {
      await sh("git", ["worktree", "remove", "--force", path.join(wt, "w")], { cwd: root });
      fs.rmSync(wt, { recursive: true, force: true });
    }
  };
  // preview: boot the app locally with a throwaway data dir and token, probe it, stop it.
  executors.preview = async (job, { signal }) => {
    const entry = path.join(root, "src", "start.js");
    if (!fs.existsSync(entry)) return { ok: false, retryable: false, error: "preview_entry_src_start_js_missing" };
    const port = await new Promise((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); s.on("error", rej); });
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "op-prev-"));
    const child = (await import("node:child_process")).spawn(process.execPath, [entry], { cwd: root, stdio: "ignore",
      env: MINIMAL_ENV({ PORT: String(port), ZOZ_DATA_DIR: data, ZOZ_CONTROL_TOKEN: randomBytes(16).toString("hex") }) });
    try {
      let health = null;
      for (let i = 0; i < 60 && !signal.aborted; i++) {
        await new Promise((r) => setTimeout(r, 250));
        try { const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }); if (r.status === 200) { health = r.status; break; } } catch {}
      }
      if (health !== 200) return { ok: false, error: "preview_health_not_200" };
      const home = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status).catch(() => 0);
      if (home !== 200) return { ok: false, error: `preview_root_status_${home}` };
      return { ok: true, evidence: [`local preview process: GET /api/health 200, GET / 200`, `limits: ${LIMITS.preview}`] };
    } finally { child.kill("SIGKILL"); fs.rmSync(data, { recursive: true, force: true }); }
  };
  // analyze: (1) static analysis, always available, real; (2) model analysis of one README/docs file when the host has Gemini env.
  const SKIP = new Set(["node_modules", ".git", "dist", "build", "outputs", "uploads", "android", "ffmpeg-wasm", "_site"]);
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out); else if (/\.(m?js)$/.test(e.name)) out.push(p);
      if (out.length >= 400) break;
    }
    return out;
  };
  const RISK = [["child_process exec()", /\bexec\(|\bexecSync\(/], ["eval/new Function", /\beval\(|new Function\(/], ["secret-shaped literal", /(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/]];
  async function staticAnalysis(signal) {
    const files = walk(root).filter((f) => !f.endsWith(path.join("src", "operator", "executors.js")));
    const bad = [], risky = new Map();
    for (const f of files) {
      if (signal.aborted) return { ok: false, error: "aborted" };
      const rel = path.relative(root, f);
      if ((await sh(process.execPath, ["--check", f], { timeout: 15_000 })).code !== 0) bad.push(rel);
      const lines = fs.readFileSync(f, "utf8").split("\n");
      lines.forEach((ln, n) => { for (const [name, re] of RISK) if (re.test(ln)) { const k = `${name}`; (risky.get(k) ?? risky.set(k, []).get(k)).push(`${rel}:${n + 1}`); } });
    }
    if (!files.length) return { ok: false, retryable: false, error: "no_js_files_found" };
    const ev = [`static analysis of ${files.length} JS files (cap 400): ${bad.length} syntax errors${bad.length ? " in " + bad.slice(0, 5).join(", ") : ""}`];
    for (const [k, locs] of risky) ev.push(`${k}: ${locs.length} locations (first: ${locs.slice(0, 3).join(", ")})`);
    if (!risky.size) ev.push("no risky patterns or secret-shaped literals matched");
    ev.push(`limits: ${LIMITS.analyze}`);
    return { ok: true, evidence: ev };
  }
  executors.analyze = async (job, { signal }) => {
    const rel = /\b(README\.md|docs\/[\w./-]+\.md)\b/.exec(job.text)?.[0];
    if (!rel || !modelAnalysisConfigured(env)) return await staticAnalysis(signal);
    const abs = within(rel);
    if (!abs || !fs.existsSync(abs)) return { ok: false, retryable: false, error: "analyze_file_not_found" };
    const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY }, signal,
      body: JSON.stringify({ contents: [{ parts: [{ text: `Summarise the risks and gaps in this document in 5 bullets.\n\n${fs.readFileSync(abs, "utf8").slice(0, 20000)}` }] }] }),
    });
    const d = await r.json().catch(() => ({}));
    const text = d?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!r.ok || !text) return { ok: false, error: `analyze_provider_http_${r.status}` };
    return { ok: true, evidence: [`model output for ${rel} (unverified model text): ${String(text).slice(0, 600)}`] };
  };
  for (const [kind, reason] of Object.entries(UNAVAILABLE)) executors[kind] = async () => ({ ok: false, retryable: false, error: `executor_unavailable: ${reason}` });
  return executors;
}
