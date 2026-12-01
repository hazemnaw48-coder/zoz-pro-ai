// Postgres-backed durable snapshot for the operator queue. Works with any client exposing `query(sql, params)` (pg Pool, PGlite).
// Single logical writer per `id`: every write is guarded by an optimistic `version` check, so a second instance that
// wrote in between makes this store fail loudly (store_conflict) instead of silently overwriting. Writes are serialised.
// Proven on PGlite only. NOT mounted in src/mount.js (needs a real driver + Supabase project: see ACTIVATION_CHECKLIST).
import { JobStore } from "./queue.js";

export const PG_STATE_SQL = [`create table if not exists zoz_operator_state (
  id text primary key, version bigint not null default 0, snapshot jsonb not null, updated_at timestamptz not null default now())`,
  "alter table zoz_operator_state enable row level security"];

export async function openPgJobStore(db, { id = "default", ...storeOpts } = {}) {
  for (const q of PG_STATE_SQL) await db.query(q);
  const store = new JobStore(storeOpts);
  let version = 0;
  const r = await db.query("select version, snapshot from zoz_operator_state where id = $1", [id]);
  if (r.rows.length) { version = Number(r.rows[0].version); store.restore(typeof r.rows[0].snapshot === "string" ? JSON.parse(r.rows[0].snapshot) : r.rows[0].snapshot); }
  let chain = Promise.resolve(), failed = null;
  async function write() {
    const json = JSON.stringify(store.snapshot());
    const res = version === 0
      ? await db.query("insert into zoz_operator_state (id, version, snapshot) values ($1, 1, $2::jsonb) on conflict (id) do nothing returning version", [id, json])
      : await db.query("update zoz_operator_state set version = version + 1, snapshot = $2::jsonb, updated_at = now() where id = $1 and version = $3 returning version", [id, json, version]);
    if (!res.rows.length) { failed = new Error("store_conflict"); store.fatal = "store_conflict"; throw failed; }   // fail closed: the operator stops claiming work
    version = Number(res.rows[0].version);
  }
  store.onChange = () => { chain = chain.then(write).catch((e) => { failed = e; store.fatal ??= String(e?.message ?? e).slice(0, 80); }); };
  store.flush = async () => { await chain; if (failed) throw failed; };
  store.close = store.flush;
  return store;
}
