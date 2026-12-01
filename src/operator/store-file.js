// Durable local storage for the operator queue: JSON snapshot, atomic write (tmp + rename), mode 0600.
// Single-process design (one writer). The Supabase design in docs/operator/ is for multi-instance use.
import fs from "node:fs";
import path from "node:path";
import { JobStore } from "./queue.js";

export function openFileJobStore(file, opts = {}) {
  const store = new JobStore(opts);
  if (fs.existsSync(file)) {
    let snap;
    try { snap = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); snap = null; }
    if (snap) store.restore(snap);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let n = 0;
  store.onChange = (s) => {
    const tmp = `${file}.${process.pid}.${++n}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s.snapshot()), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return store;
}
