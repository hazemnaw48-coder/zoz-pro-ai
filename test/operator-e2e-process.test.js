import test from "node:test";
import assert from "node:assert/strict";
import { runProcessE2E } from "../scripts/operator-e2e-process.mjs";

test("process-level e2e: signed webhook stored, server SIGKILLed, new process takes over, processes, feed read+ack, follow-up (MOCK adapter)", async () => {
  const r = await runProcessE2E();
  assert.equal(r.webhookStatus, 200); assert.equal(r.badSignatureStatus, 401); assert.equal(r.replayStatus, 200);
  assert.deepEqual(r.queuedBeforeCrash, { queued: 1 }, "stored durably, not executed, before the crash");
  assert.deepEqual(r.finalCounts, { succeeded: 1 }, "one job despite the replay and the crash");
  assert.equal(r.followup.ok, true); assert.equal(r.adapter, "MOCK_ADAPTER_NOT_WHATSAPP");
  const order = ["webhook POST to server A", "job stored, worker not run yet", "server A SIGKILLed", "server B started on same data dir", "processed by server B (job_state succeeded)", "read (events_read ack)", "follow-up sent (mock adapter)"];
  assert.deepEqual(r.steps.map((s) => s.step), order);
  const t = r.steps.map((s) => s.t); assert.deepEqual([...t].sort((a, b) => a - b), t);
});
