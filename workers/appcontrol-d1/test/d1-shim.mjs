/** Minimal D1-shaped shim over node:sqlite (the engine D1 runs on). Tests only. */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function openDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  return { sqlite, db: d1(sqlite) };
}

export function d1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const make = (args) => ({
        first: async () => stmt.get(...args) ?? null,
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => {
          const r = stmt.run(...args);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      });
      const self = make([]);
      return { first: self.first, all: self.all, run: self.run, bind: (...args) => make(args) };
    },
  };
}

export function counter() {
  let failures = 0;
  let passed = 0;
  const check = (name, cond, extra = "") => {
    if (cond) { passed += 1; console.log(`PASS  ${name}`); }
    else { failures += 1; console.log(`FAIL  ${name} ${extra}`); }
  };
  const summary = () => {
    console.log(`\n${passed} passed, ${failures} failed`);
    return failures;
  };
  return { check, summary };
}
