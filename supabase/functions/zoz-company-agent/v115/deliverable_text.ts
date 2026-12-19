// deliverable_text: gives a text-only task a real, retrievable artifact.
//
// Contract (owner-approved 2026-12-19):
//  - Written by the engine inside the completion path, before the delivery gate.
//  - Two rows: a memory row `dept_deliverable_<task_id>` holding the text, and an
//    `zoz_pro_artifact_history` row holding the fingerprint of the canonical core.
//  - Read back by loading the memory row named by the artifact's memory_id, stripping
//    `sha256`, re-serialising with stableStringify and re-hashing.
//  - Never throws: a failure returns { ok:false } so the execution path continues.
//  - Idempotent per task: an existing deliverable row is reused, not duplicated.

import { sha256Hex, stableStringify, verifyArtifact } from "./delivery_gate.ts";

export type RestFn = (path: string, init?: any) => Promise<any>;

export interface TextDeliverableDeps {
  rest: RestFn;
  owner: string;
  task: { id: string; title?: string | null; agent_key?: string | null; assigned_agent_id?: string | null };
  runId: string | null;
  text: string;
  now?: string;
}

export interface TextDeliverableResult {
  ok: boolean;
  error?: string;
  artifact_id?: string;
  memory_id?: string;
  memory_key?: string;
  sha256?: string;
  bytes?: number;
  records?: number;
  verified_readback?: boolean;
  reused?: boolean;
}

export function deliverableMemoryKey(taskId: string): string {
  return "dept_deliverable_" + String(taskId || "").trim();
}

export function buildDeliverableCore(input: {
  taskId: string;
  agentKey: string | null;
  text: string;
  now: string;
}): Record<string, unknown> {
  const text = String(input.text || "");
  const summary = text.replace(/\s+/g, " ").trim().slice(0, 600);
  return {
    agent_key: input.agentKey || "company_task",
    operation: "deliverable_text",
    output_type: "deliverable_text",
    generated_at: input.now,
    summary,
    task_id: input.taskId,
    datasets: [{ dataset: "task_result", status: "read", adapter: "engine_result", tool_key: null, verified_at: input.now, records_read: 1 }],
    output: { text },
  };
}

/** Write (or reuse) the text deliverable for a task. Never throws. */
export async function writeTextDeliverable(deps: TextDeliverableDeps): Promise<TextDeliverableResult> {
  const now = deps.now || new Date().toISOString();
  const taskId = String(deps.task?.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return { ok: false, error: "invalid_task_id" };
  if (typeof deps.text !== "string" || !deps.text.trim()) return { ok: false, error: "empty_deliverable" };
  const memoryKey = deliverableMemoryKey(taskId);

  try {
    const existing = await deps.rest(
      "zoz_pro_artifact_history?task_id=eq." + encodeURIComponent(taskId) +
      "&owner_id=eq." + encodeURIComponent(deps.owner) +
      "&output_type=eq.deliverable_text&select=id,memory_id,memory_key,artifact_sha256,artifact_bytes,records&limit=1"
    );
    const prior = Array.isArray(existing) ? existing[0] : null;
    if (prior && prior.artifact_sha256) {
      // Reuse only a row that still reproduces its own hash. A stale or damaged
      // row is never silently replaced: it is reported and the gate refuses.
      const check = await readTextDeliverable({ rest: deps.rest, owner: deps.owner, taskId });
      if (!check.ok || check.recompute !== "pass") {
        return { ok: false, error: "existing_deliverable_invalid", artifact_id: String(prior.id), memory_id: prior.memory_id || null, sha256: String(prior.artifact_sha256) };
      }
      return {
        ok: true, reused: true, artifact_id: String(prior.id), memory_id: prior.memory_id || null,
        memory_key: prior.memory_key || memoryKey, sha256: String(prior.artifact_sha256),
        bytes: Number(prior.artifact_bytes || 0), records: Number(prior.records || 0), verified_readback: true,
      };
    }
  } catch (_error) {
    // A failed lookup must not create a duplicate; fall through and try the write,
    // which is itself guarded by the unique index on (task_id, output_type).
  }

  try {
    const core = buildDeliverableCore({ taskId, agentKey: deps.task?.agent_key || null, text: deps.text, now });
    const sha256 = await sha256Hex(stableStringify(core));
    const content = { ...core, sha256 };
    const bytes = new TextEncoder().encode(stableStringify(core)).length;

    const memory = await deps.rest("zoz_pro_agent_memory?on_conflict=owner_id,memory_key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({
        owner_id: deps.owner,
        memory_key: memoryKey,
        project: "ZOZ Pro",
        title: "ZOZ Pro — مخرج نصي: " + String(deps.task?.title || taskId).slice(0, 120),
        content: { version: 1, memory_type: "deliverable_text", last_task: { at: now, task_id: taskId, run_id: deps.runId }, specialty: content },
        status: "active",
        updated_at: now,
      }),
    });
    const memoryRow = Array.isArray(memory) ? memory[0] : memory;
    const memoryId = memoryRow?.id ? String(memoryRow.id) : null;
    if (!memoryId) return { ok: false, error: "memory_write_failed" };

    const history = await deps.rest("zoz_pro_artifact_history", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        owner_id: deps.owner,
        task_id: taskId,
        run_id: deps.runId,
        memory_id: memoryId,
        memory_key: memoryKey,
        agent_key: deps.task?.agent_key || "company_task",
        operation: "deliverable_text",
        output_type: "deliverable_text",
        artifact_sha256: sha256,
        artifact_bytes: bytes,
        records: 1,
        content,
        generated_at: now,
        verified_at: null,
      }),
    });
    const historyRow = Array.isArray(history) ? history[0] : history;
    const artifactId = historyRow?.id ? String(historyRow.id) : null;
    if (!artifactId) return { ok: false, error: "artifact_history_write_failed", memory_id: memoryId, memory_key: memoryKey, sha256 };

    // Read back and verify before reporting success.
    const readBack = await readTextDeliverable({ rest: deps.rest, owner: deps.owner, taskId });
    const verified = readBack.ok && readBack.recompute === "pass";
    if (verified) {
      await deps.rest("zoz_pro_artifact_history?id=eq." + encodeURIComponent(artifactId), {
        method: "PATCH",
        body: JSON.stringify({ verified_at: now }),
      }).catch(() => null);
    }
    return {
      ok: true, artifact_id: artifactId, memory_id: memoryId, memory_key: memoryKey,
      sha256, bytes, records: 1, verified_readback: verified,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "deliverable_write_failed" };
  }
}

/** Load the stored deliverable through its memory row and re-hash its bytes. Never throws. */
export async function readTextDeliverable(input: {
  rest: RestFn;
  owner: string;
  taskId: string;
}): Promise<{ ok: boolean; error?: string; sha256?: string | null; recompute?: "pass" | "fail" | "unavailable"; text?: string; memory_id?: string | null; task_id?: string | null; run_id?: string | null }> {
  let rows: any = null;
  try {
    rows = await input.rest(
      "zoz_pro_artifact_history?task_id=eq." + encodeURIComponent(input.taskId) +
      "&owner_id=eq." + encodeURIComponent(input.owner) +
      "&output_type=eq.deliverable_text&select=id,task_id,run_id,memory_id,artifact_sha256,content&order=generated_at.desc&limit=1"
    );
  } catch (error) {
    return { ok: false, error: "deliverable_store_unreadable: " + (error instanceof Error ? error.message : "read_failed") };
  }
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return { ok: false, error: "no_deliverable_row" };

  let core: Record<string, unknown> | null = null;
  if (row.memory_id) {
    try {
      const mem = await input.rest("zoz_pro_agent_memory?id=eq." + encodeURIComponent(String(row.memory_id)) + "&select=id,content&limit=1");
      const memRow = Array.isArray(mem) ? mem[0] : null;
      const specialty = memRow?.content?.specialty;
      if (specialty && typeof specialty === "object") core = { ...specialty };
    } catch (error) {
      return { ok: false, error: "deliverable_memory_unreadable: " + (error instanceof Error ? error.message : "read_failed"), memory_id: row.memory_id || null };
    }
  }
  if (!core && row.content && typeof row.content === "object") core = { ...row.content };
  if (!core) return { ok: false, error: "deliverable_bytes_unavailable", memory_id: row.memory_id || null };
  delete core.sha256;
  const recompute = await verifyArtifact(stableStringify(core), row.artifact_sha256);
  const output = (core.output && typeof core.output === "object" ? (core.output as any).text : "") || "";
  return {
    ok: true,
    sha256: row.artifact_sha256,
    recompute,
    text: String(output),
    memory_id: row.memory_id || null,
    task_id: row.task_id || null,
    run_id: row.run_id || null,
  };
}
