import { assert, assertEquals } from "jsr:@std/assert@1";
import { deliverableMemoryKey, readTextDeliverable, writeTextDeliverable, type RestFn } from "./deliverable_text.ts";
import { buildDeliveryEvidence, decideDelivery } from "./delivery_gate.ts";

const OWNER = "3361f235-cf85-4678-b7ab-87068f06c207";
const TASK = "9474a5b5-8cb3-4d3f-ac09-9d543bd07e5e";

function fakeRest(opts: { failHistory?: boolean; failMemory?: boolean; tamper?: boolean } = {}) {
  const memory: any[] = [];
  const history: any[] = [];
  let seq = 0;
  const rest: RestFn = async (path, init: any = {}) => {
    const method = (init?.method || "GET").toUpperCase();
    const [base, query] = path.split("?");
    const params = new URLSearchParams(query || "");
    if (base === "zoz_pro_agent_memory" && method === "POST") {
      if (opts.failMemory) throw new Error("database_500:memory");
      const row = { id: "mem-" + (++seq), ...JSON.parse(init.body) };
      memory.push(row);
      return [row];
    }
    if (base === "zoz_pro_artifact_history" && method === "POST") {
      if (opts.failHistory) throw new Error("database_500:history");
      const body = JSON.parse(init.body);
      const row = { id: "art-" + (++seq), ...body };
      if (opts.tamper) row.content = { ...row.content, output: { text: "tampered" } };
      history.push(row);
      return [row];
    }
    if (base === "zoz_pro_artifact_history" && method === "GET") {
      const taskId = (params.get("task_id") || "").replace("eq.", "");
      const outType = (params.get("output_type") || "").replace("eq.", "");
      return history.filter((h) => h.task_id === taskId && (!outType || h.output_type === outType));
    }
    if (base === "zoz_pro_artifact_history" && method === "PATCH") {
      return [{}];
    }
    return [];
  };
  return { rest, memory, history };
}

Deno.test("writes a deliverable, binds it to task and run, and verifies the hash", async () => {
  const { rest, history } = fakeRest();
  const res = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK, title: "t", agent_key: "operations_qa" }, runId: "run-main", text: "مخرج نصي حقيقي للمهمة." });
  assertEquals(res.ok, true);
  assertEquals(res.verified_readback, true);
  assertEquals(res.memory_key, deliverableMemoryKey(TASK));
  assertEquals(history.length, 1);
  assertEquals(history[0].task_id, TASK);
  assertEquals(history[0].run_id, "run-main");
  assertEquals(history[0].artifact_sha256, res.sha256);
  const read = await readTextDeliverable({ rest, owner: OWNER, taskId: TASK });
  assertEquals(read.recompute, "pass");
  assertEquals(read.text, "مخرج نصي حقيقي للمهمة.");
});

Deno.test("is idempotent per task", async () => {
  const { rest, history } = fakeRest();
  const a = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r1", text: "نص" });
  const b = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r2", text: "نص" });
  assertEquals(a.ok, true);
  assertEquals(b.reused, true);
  assertEquals(history.length, 1);
});

Deno.test("rejects empty text without writing", async () => {
  const { rest, history } = fakeRest();
  const res = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r", text: "   " });
  assertEquals(res.ok, false);
  assertEquals(history.length, 0);
});

Deno.test("a tampered stored body fails re-hashing", async () => {
  const { rest } = fakeRest({ tamper: true });
  await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r", text: "نص أصلي" });
  const read = await readTextDeliverable({ rest, owner: OWNER, taskId: TASK });
  assertEquals(read.recompute, "fail");
});

Deno.test("missing deliverable reads as no row, not a crash", async () => {
  const { rest } = fakeRest();
  const read = await readTextDeliverable({ rest, owner: OWNER, taskId: TASK });
  assertEquals(read.ok, false);
  assertEquals(read.error, "no_deliverable_row");
});

Deno.test("unreadable store never throws", async () => {
  const rest: RestFn = async () => { throw new Error("database_503"); };
  const read = await readTextDeliverable({ rest, owner: OWNER, taskId: TASK });
  assertEquals(read.ok, false);
  const write = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r", text: "نص" });
  assertEquals(write.ok, false);
});

Deno.test("artifact write failure does not stop the execution path", async () => {
  const { rest } = fakeRest({ failHistory: true });
  const res = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r", text: "نص" });
  assertEquals(res.ok, false);
  // the gate still runs and refuses completion instead of throwing
  const ev = buildDeliveryEvidence({ task: { id: TASK, approval_required: false, input: {} }, mainRun: { id: "run", status: "succeeded" }, reviewRun: { id: "rev", metadata: { review_of_run_id: "run", reviewer_agent: "ceo", verdict: "passed" } }, artifact: { readable: true, deliverable: null }, checkpointSaved: true });
  assertEquals(decideDelivery(ev).decision, "awaiting_owner");
});

Deno.test("memory write failure is reported, not thrown", async () => {
  const { rest } = fakeRest({ failMemory: true });
  const res = await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "r", text: "نص" });
  assertEquals(res.ok, false);
  assert(String(res.error || "").length > 0);
});

Deno.test("a written deliverable satisfies the gate", async () => {
  const { rest } = fakeRest();
  await writeTextDeliverable({ rest, owner: OWNER, task: { id: TASK }, runId: "run-main", text: "نص" });
  const read = await readTextDeliverable({ rest, owner: OWNER, taskId: TASK });
  const ev = buildDeliveryEvidence({
    task: { id: TASK, approval_required: false, input: {}, result: { collaboration: { independent_quality_review: { status: "passed", score: 90, required_fixes: [] } } } },
    mainRun: { id: "run-main", status: "succeeded" },
    reviewRun: { id: "rev", metadata: { review_of_run_id: "run-main", reviewer_agent: "ceo", verdict: "passed" } },
    artifact: { readable: true, deliverable: { artifact_id: "art-1", sha256: read.sha256!, bytes_readable: true, recompute: read.recompute! } },
    checkpointSaved: true,
  });
  assertEquals(decideDelivery(ev).reason_code, "ARTIFACT_OK");
});
