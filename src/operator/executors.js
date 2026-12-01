// Executors that really exist today, for SAFE kinds only. Kinds without a real implementation are listed in
// UNAVAILABLE and fail non-retryably with "executor_unavailable:<reason>". Nothing here is mocked.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const UNAVAILABLE = {
  analyze: "no analysis provider is wired to the operator (a Gemini key exists in the owner's vault but is not connected here)",
  build_branch: "no coding agent or git push credential is wired to the operator; branch builds stay manual",
  preview: "no Preview deployment target is provisioned or authorised for the operator",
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

export function createSafeExecutors({ repoRoot, store, testTimeoutMs = 120_000 }) {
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
        `executors unavailable: ${Object.keys(UNAVAILABLE).join(", ")}`,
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
  for (const [kind, reason] of Object.entries(UNAVAILABLE)) executors[kind] = async () => ({ ok: false, retryable: false, error: `executor_unavailable: ${reason}` });
  return executors;
}
