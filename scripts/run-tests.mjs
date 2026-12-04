// npm test entrypoint. The agent/autonomy suites load .ts Edge Function sources and need Node >= 22.18.
// CI pins Node 20 (workflow not editable here), where those suites would silently skip.
// So on older Node this runs the same `node --test` under Node 22 fetched with npx.
// If Node 22 cannot be obtained, it FAILS instead of skipping, unless ZOZ_ALLOW_NODE_SKIP=1 (local only).
import { spawnSync } from "node:child_process";

const [maj, min] = process.versions.node.split(".").map(Number);
const ok = maj > 22 || (maj === 22 && min >= 18);
const args = ["--test", ...process.argv.slice(2)];
const run = (cmd, a) => spawnSync(cmd, a, { stdio: "inherit", env: { ...process.env, ZOZ_TEST_RUNNER: "1" } });

if (ok) process.exit(run(process.execPath, args).status ?? 1);

console.error(`[run-tests] Node ${process.versions.node} < 22.18: re-running the suite under Node 22 via npx`);
const r = run(process.platform === "win32" ? "npx.cmd" : "npx", ["--yes", "-p", "node@22", "node", ...args]);
if (r.status === 0) process.exit(0);
if (r.error || r.status === 127 || r.status === null) {
  console.error("[run-tests] could not start Node 22 through npx");
  if (process.env.ZOZ_ALLOW_NODE_SKIP === "1") process.exit(run(process.execPath, args).status ?? 1);
}
process.exit(r.status ?? 1);
