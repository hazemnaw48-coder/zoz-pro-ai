#!/usr/bin/env node
// Read-only dry run for the panel -> ZOZ control plane wiring.
// Requires ZOZ_CP_READ_ONLY=1 and ZOZ_CP_QUERY_URL + ZOZ_CP_READ_TOKEN.
// Prints aggregates only. Never writes, never selects content columns.
if (process.env.ZOZ_CP_READ_ONLY !== "1") {
  console.error("refusing to run: set ZOZ_CP_READ_ONLY=1 (this script is read-only by design)");
  process.exit(2);
}
const url = process.env.ZOZ_CP_QUERY_URL;
const token = process.env.ZOZ_CP_READ_TOKEN;
if (!url || !token) {
  console.error("missing ZOZ_CP_QUERY_URL or ZOZ_CP_READ_TOKEN");
  process.exit(2);
}
const QUERIES = {
  agent_runs_7d: "select status, count(*)::int n from zoz_pro_agent_runs where started_at >= now() - interval '7 days' group by 1 order by 2 desc",
  gateway_7d: "select status, count(*)::int n, max(created_at) last from zoz_pro_tool_gateway_audit where created_at >= now() - interval '7 days' group by 1",
  tasks: "select status, count(*)::int n, max(updated_at) last from zoz_pro_company_tasks group by 1 order by 2 desc",
  connections: "select connection_status, count(*)::int n from zoz_pro_tool_connections group by 1",
};
for (const [name, query] of Object.entries(QUERIES)) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ query }),
  });
  const body = await response.json().catch(() => ({}));
  console.log(name, response.status, JSON.stringify(body).slice(0, 600));
}
