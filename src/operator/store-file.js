// Durable local storage for the operator queue: JSON snapshot, atomic write (tmp + rename), mode 0600.
// Single-process design (one writer). The Supabase design in docs/operator/ is for multi-instance use.
import fs from "node:fs";
import path from "node:path";
import { JobStore } from "./queue.js";

// opts.lock: take an exclusive lock file so two processes can never write the same state (stale locks from dead pids are taken over).
export function openFileJobStore(file, opts = {}) {
  const { lock = false, ...storeOpts } = opts;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let release = () => {};
  if (lock) {
    const lf = `${file}.lock`;
    for (let attempt = 0; ; attempt++) {
      try { fs.writeFileSync(lf, String(process.pid), { flag: "wx", mode: 0o600 }); break; }
      catch (e) {
        if (e.code !== "EEXIST" || attempt > 0) throw e;
        const pid = Number(fs.readFileSync(lf, "utf8"));
        let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
        if (alive) throw new Error("store_locked");
        fs.rmSync(lf, { force: true });
      }
    }
    release = () => fs.rmSync(lf, { force: true });
    process.once("exit", release);
  }
  const store = new JobStore(storeOpts);
  store.close = () => { release(); process.removeListener("exit", release); };
  if (fs.existsSync(file)) {
    let snap;
    try { snap = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); snap = null; }
    if (snap) store.restore(snap);
  }
  let n = 0;
  store.onChange = (s) => {
    const tmp = `${file}.${process.pid}.${++n}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s.snapshot()), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return store;
}
