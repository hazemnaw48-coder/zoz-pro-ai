import test from "node:test";
import assert from "node:assert/strict";
import { runE2E } from "../scripts/operator-e2e.mjs";

test("e2e: signed synthetic message -> queue -> worker -> read by consumer -> automatic follow-up (MOCK adapter), measured", async () => {
  const r = await runE2E({ text: "status" });
  const t = Object.fromEntries(r.timeline.map((x) => [x.step, x.msSinceArrival]));
  const v = r.timeline.map((x) => x.msSinceArrival);
  assert.deepEqual([...v].sort((a, b) => a - b), v, "timeline is ordered");
  assert.ok(t["processed (succeeded)"] <= t["read (events_read ack)"] && t["read (events_read ack)"] <= t["automatic follow-up (followup_sent)"]);
  assert.equal(r.adapter, "MOCK_ADAPTER_NOT_WHATSAPP");
  assert.equal(r.followupStatus, "sent");   // sent to the MOCK adapter only
  assert.ok(r.ms.arrivalToFollowup < 10_000, "sanity bound only");
});
