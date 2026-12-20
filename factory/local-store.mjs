// Local JSON-file store for the agent factory: used by the CLI and the tests only
// (safe environment, no database, no production write).

import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";

export function createLocalStore({ file }) {
  let state = null;

  async function load() {
    if (state) return state;
    try {
      state = JSON.parse(await readFile(file, "utf8"));
    } catch {
      state = { departments: [], agents: [], definitions: [], tasks: [] };
    }
    for (const key of ["departments", "agents", "definitions", "tasks"]) if (!Array.isArray(state[key])) state[key] = [];
    return state;
  }

  async function save() {
    const tmp = file + ".tmp";
    await writeFile(tmp, JSON.stringify(state, null, 2));
    await rename(tmp, file);
  }

  function stamp(row) {
    const now = new Date().toISOString();
    return { id: row.id || randomUUID(), created_at: row.created_at || now, updated_at: now, ...row };
  }

  return {
    kind: "local",
    file,
    async listDepartments() { return (await load()).departments; },
    async listAgents() { return (await load()).agents; },
    async getDepartmentByKey(key) { return (await load()).departments.find((d) => d.department_key === key) || null; },
    async getAgentByKey(key) { return (await load()).agents.find((a) => a.agent_key === key) || null; },
    async getAgentById(id) { return (await load()).agents.find((a) => a.id === id) || null; },
    async insertDepartment(row) { const s = await load(); const r = stamp(row); s.departments.push(r); await save(); return r; },
    async insertAgent(row) { const s = await load(); const r = stamp(row); s.agents.push(r); await save(); return r; },
    async updateAgent(id, patch) { const s = await load(); const r = s.agents.find((a) => a.id === id); if (!r) return null; Object.assign(r, patch, { updated_at: new Date().toISOString() }); await save(); return r; },
    async insertDefinition(row) { const s = await load(); const r = stamp(row); s.definitions.push(r); await save(); return r; },
    async getDefinition(id) { return (await load()).definitions.find((d) => d.id === id) || null; },
    async updateDefinition(id, patch) { const s = await load(); const r = s.definitions.find((d) => d.id === id); if (!r) return null; Object.assign(r, patch, { updated_at: new Date().toISOString() }); await save(); return r; },
    async insertTask(row) { const s = await load(); const r = stamp(row); s.tasks.push(r); await save(); return r; },
    async getTask(id) { return (await load()).tasks.find((t) => t.id === id) || null; }
  };
}
