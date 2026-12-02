import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const sql = read("../supabase/migrations/20261202120000_zoz_pending_handoff_parents.sql");
const rollback = read("../supabase/rollbacks/20261202120000_zoz_pending_handoff_parents.rollback.sql");
const src = read("../supabase/functions/zoz-company-agent/index.ts");

test("migration is read-only, service_role-only and reversible", () => {
  assert.match(sql, /create or replace function public\.zoz_pending_handoff_parents/);
  assert.match(sql, /\bstable\b/i);
  assert.match(sql, /revoke all on function public\.zoz_pending_handoff_parents\(uuid, integer\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.zoz_pending_handoff_parents\(uuid, integer\) to service_role/);
  const body = sql.replace(/--.*$/gm, "");
  assert.doesNotMatch(body, /\b(insert|update|delete|drop|alter|truncate)\b/i);
  assert.match(rollback, /drop function if exists public\.zoz_pending_handoff_parents/);
});

test("function uses the RPC first and falls back to the narrow REST read when it is missing", () => {
  assert.match(src, /rest\("rpc\/zoz_pending_handoff_parents"/);
  assert.match(src, /catch \(_e\) \{\s*parents = await rest\(/);
});

test("slow-changing metadata is cached", () => {
  assert.match(src, /cachedRest\("zoz_pro_company_departments\?status=eq\.active/);
  assert.match(src, /cachedRest\("zoz_pro_company_agents\?status=eq\.active/);
  assert.match(src, /cachedRest\("zoz_pro_tool_catalog\?tool_key=eq\.gemini/);
});
