// Runs one queued task through the REAL engine source, locally.
//
// The engine build executed is the deployed bundle extracted by extract.mjs; the database is a
// local PostgREST-compatible store seeded from the factory's local store; the model call is a
// real provider call. Nothing is written to Supabase, nothing is deployed, no service is touched.
//
//   GEMINI_API_KEY=... node factory/local-engine/run.mjs \
//     --store .agent-factory/store.json --task <task_id> --engine-dir .agent-factory/engine \
//     --out .agent-factory/proof --owner <uuid> --owner-email <email>
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDb } from "./db.mjs";
import { installShims } from "./env.mjs";

const argv = process.argv.slice(2);
const args = {};
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args[camel(argv[i].slice(2))] = argv[i + 1];

if (!args.store || !args.task || !args.engineDir || !args.owner) {
  console.error("usage: run.mjs --store <file> --task <id> --engine-dir <dir> --out <dir> --owner <uuid> [--owner-email <email>]");
  process.exit(2);
}

const store = JSON.parse(await readFile(args.store, "utf8"));
const task = (store.tasks || []).find((t) => t.id === args.task);
if (!task) throw new Error("task not found in local store: " + args.task);

const db = createDb({
  zoz_pro_company_departments: store.departments || [],
  zoz_pro_company_agents: store.agents || [],
  // Always start from a clean queued row so a re-run is a real run, not a replay of the last one.
  zoz_pro_company_tasks: [{
    ...task,
    status: "queued",
    result: null,
    error_message: null,
    assigned_agent_id: null,
    owner_id: args.owner,
    // Drop any dispatch backoff left by an earlier local attempt, so this is a fresh run.
    input: Object.fromEntries(Object.entries(task.input || {}).filter(([k]) => k !== "_dispatch"))
  }],
  zoz_pro_agent_tool_access: [],
  zoz_pro_agent_memory: [],
  zoz_pro_agent_runs: [],
  zoz_pro_company_model_runs: [],
  zoz_pro_tool_gateway_audit: [],
  zoz_pro_managed_app_audit: [],
  zoz_operator_kill: [],
  zoz_pro_company_memory: [],
  // The engine refuses a run when the owner has no tool-connection row at all.
  zoz_pro_tool_connections: [{ id: "conn-1", owner_id: args.owner, tool_id: null, connection_status: "connected" }]
}, {
  rpc: {
    zoz_pending_handoff_parents: [],
    zoz_check_autopilot_secret: false,
    zoz_internal_owner_id: args.owner,
    zoz_get_external_tool_secret: ""
  }
});

const modelCalls = [];
const calls = installShims({
  db,
  env: {
    SUPABASE_URL: "http://local.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "local-service-key",
    SUPABASE_ANON_KEY: "local-anon-key",
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
    ZOZ_PEACH_ACTIVATION_APPROVED: ""
  },
  supabaseUrl: "http://local.invalid",
  ownerId: args.owner,
  ownerEmail: args.ownerEmail || "owner@local.invalid",
  onModelCall: async (url, init, prompt, meta = {}) => {
    const model = (url.match(/models\/([^:]+):/) || [])[1] || "unknown";
    const usage = meta.usage || {};
    const record = {
      at: new Date().toISOString(),
      provider: "google",
      model,
      prompt_chars: prompt ? prompt.length : 0,
      http_status: meta.status ?? null,
      input_tokens: usage.promptTokenCount ?? null,
      output_tokens: usage.candidatesTokenCount ?? null,
      total_tokens: usage.totalTokenCount ?? null,
      finish_reason: meta.finish ?? null
    };
    if (prompt && !modelCalls.prompt) {
      modelCalls.prompt = prompt;
      record.prompt_sha256 = createHash("sha256").update(prompt).digest("hex");
    }
    modelCalls.push(record);
  }
});

const engineEntry = path.resolve(args.engineDir, "functions/zoz-company-agent/index.ts");
await import(pathToFileURL(engineEntry).href);
const handler = globalThis.__engineHandler;
if (typeof handler !== "function") throw new Error("engine did not register a handler");

const startedAt = new Date().toISOString();
const response = await handler(new Request("http://local.invalid/functions/v1/zoz-company-agent", {
  method: "POST",
  headers: {
    authorization: "Bearer local-owner-jwt",
    apikey: "local-anon-key",
    "content-type": "application/json"
  },
  body: JSON.stringify({ action: "run_next" })
}));
const status = response.status;
const payload = await response.json().catch(() => ({}));
const finishedAt = new Date().toISOString();

const outDir = path.resolve(args.out || ".agent-factory/proof");
await mkdir(outDir, { recursive: true });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const taskRow = (db.tables.zoz_pro_company_tasks || [])[0] || {};
const result = taskRow.result || payload.output || {};
const deliverable = String(result.deliverable_markdown || "");
const outputJson = JSON.stringify(payload, null, 2);
const runRecord = {
  engine_entry: engineEntry,
  engine_bundle_sha256: JSON.parse(await readFile(path.join(args.engineDir, "EXTRACTED.json"), "utf8")).bundle_sha256,
  started_at: startedAt,
  finished_at: finishedAt,
  http_status: status,
  action: "run_next",
  agent_id: taskRow.assigned_agent_id || null,
  agent_key: payload.agent || null,
  task_id: taskRow.id || args.task,
  task_status: taskRow.status || payload.status || null,
  reviewer: payload.reviewer || null,
  department_action: payload.department_action || null,
  model_calls: modelCalls.filter((c) => typeof c === "object" && c.at),
  prompt_sha256: modelCalls.prompt ? createHash("sha256").update(modelCalls.prompt).digest("hex") : null,
  provider: result._provider || null,
  // Provenance of the verdict: a real provider call (provider + model + token counts) or the
  // engine's deterministic fallback. Template text can never be reported as a model verdict.
  model_provider: null,
  model_name: null,
  tokens_in: null,
  tokens_out: null,
  verdict_source: result._provider === "deterministic_fallback" ? "deterministic_fallback" : (result._provider ? "model_call" : "unknown"),
  // Two distinct hashes, both computed from the bytes actually written to disk:
  //  - output_sha256: the engine's raw JSON response file (what the engine returned)
  //  - deliverable_sha256: the final saved deliverable file — this is the reference in the record
  output_sha256: null,
  deliverable_sha256: null,
  deliverable_chars: deliverable.length,
  hash_reference: "deliverable_sha256 is the reference for the saved output; output_sha256 is the raw engine response file"
};

const realCall = modelCalls.find((c) => typeof c === "object" && c.at && c.input_tokens != null);
if (realCall) {
  runRecord.model_provider = realCall.provider;
  runRecord.model_name = realCall.model;
  runRecord.tokens_in = realCall.input_tokens;
  runRecord.tokens_out = realCall.output_tokens;
}

await writeFile(path.join(outDir, "engine-response.json"), outputJson);
if (modelCalls.prompt) await writeFile(path.join(outDir, "engine-prompt.txt"), modelCalls.prompt);
if (deliverable) await writeFile(path.join(outDir, "deliverable.md"), deliverable);
// Hash the files as written, not the in-memory strings.
runRecord.output_sha256 = sha256(await readFile(path.join(outDir, "engine-response.json")));
if (deliverable) runRecord.deliverable_sha256 = sha256(await readFile(path.join(outDir, "deliverable.md")));
await writeFile(path.join(outDir, "run-record.json"), JSON.stringify(runRecord, null, 2));
await writeFile(path.join(outDir, "db-calls.json"), JSON.stringify(db.log, null, 2));

// Keep the local store in step with what the engine produced (local file only).
task.status = taskRow.status || task.status;
task.result = taskRow.result || null;
task.error_message = taskRow.error_message || null;
task.assigned_agent_id = taskRow.assigned_agent_id || null;
task.run_record = runRecord;
await writeFile(args.store, JSON.stringify(store, null, 2));

console.log(JSON.stringify(runRecord, null, 2));
