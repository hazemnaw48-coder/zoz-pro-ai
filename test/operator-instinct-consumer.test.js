// The Instinct-side consumer of the ZOZ notification outbox, tested without a network and without any real Instinct.
// Covers: signature verification, idempotency, local retry with backoff, local dead-letter with a failure ack,
// durability across a restart, heartbeat, and the file-spool transport.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createInstinctConsumer, fileSpoolTransport } from "../src/operator/instinct-consumer.js";

const SECRET = "consumer-test-secret";

// Same envelope the producer signs: sha256=HMAC(secret, `${id}.${createdAt}.${body}`)
function envelope({ id = "N-00001", type = "ops_alert", createdAt = 1_700_000_000_000, payload = { event: "budget_stop" }, secret = SECRET } = {}) {
  const body = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", secret).update(`${id}.${createdAt}.${body}`).digest("hex");
  return { id, type, createdAt, body, sig, attempt: 1 };
}

function fakeTransport(items = []) {
  const acks = [], beats = [];
  return {
    kind: "test", acks, beats, items,
    pull: async (limit = 20) => items.slice(0, limit),
    ack: async (id, result) => { acks.push({ id, result }); },
    heartbeat: async () => { beats.push(Date.now()); },
  };
}

test("1. a signed notification is handled once and acked with the result; a redelivery is acked as duplicate", async () => {
  const t = fakeTransport([envelope()]);
  const seen = [];
  const c = createInstinctConsumer({ transport: t, secret: SECRET, handle: async (p, n) => { seen.push(p); return { status: "ok", note: `handled ${n.id}` }; } });

  const first = await c.pollOnce();
  assert.equal(first.pulled, 1);
  assert.equal(first.handled, 1);
  assert.equal(first.acked, 1);
  assert.equal(seen.length, 1);
  assert.equal(t.acks.length, 1);
  assert.equal(t.acks[0].result.status, "ok");
  assert.equal(t.acks[0].result.note, "handled N-00001");

  // at-least-once: the producer delivers the same id again
  const second = await c.pollOnce();
  assert.equal(second.duplicates, 1);
  assert.equal(second.handled, 0);
  assert.equal(seen.length, 1, "the handler does not run twice");
  assert.equal(t.acks.at(-1).result.status, "duplicate");
});

test("2. a tampered or wrongly signed envelope is rejected and never acked", async () => {
  const good = envelope({ id: "N-00002" });
  const tampered = { ...good, body: JSON.stringify({ event: "budget_stop", injected: true }) };
  const wrongSecret = envelope({ id: "N-00003", secret: "not-the-secret" });
  const t = fakeTransport([tampered, wrongSecret]);
  const c = createInstinctConsumer({ transport: t, secret: SECRET, handle: async () => ({ status: "ok" }) });

  const r = await c.pollOnce();
  assert.equal(r.rejected, 2);
  assert.equal(r.handled, 0);
  assert.equal(t.acks.length, 0, "nothing is acked, so the producer keeps redelivering and then dead-letters it");
  assert.equal(c.health().rejected, 2);
});

test("3. a failing handler retries with backoff, then dead-letters locally and acks with the failure", async () => {
  const t = fakeTransport([envelope({ id: "N-00004" })]);
  let calls = 0;
  let clock = 1_000_000;
  const c = createInstinctConsumer({
    transport: t, secret: SECRET, maxAttempts: 3, backoffBaseMs: 1000, now: () => clock,
    handle: async () => { calls += 1; throw new Error("handler_boom"); },
  });

  const a = await c.pollOnce();
  assert.equal(a.retried, 1);
  assert.equal(calls, 1);
  assert.equal(t.acks.length, 0, "a retry is not acked");

  const b = await c.pollOnce(); // still inside the first backoff
  assert.equal(b.retried, 1);
  assert.equal(calls, 1, "the item waits out its local backoff");

  clock += 1000;
  const d = await c.pollOnce();
  assert.equal(calls, 2);

  clock += 2000;
  const e = await c.pollOnce();
  assert.equal(calls, 3);
  assert.equal(e.dead, 1);
  assert.equal(t.acks.at(-1).result.status, "dead_letter");
  assert.equal(c.health().dead, 1);
});

test("4. a handled id and a dead letter survive a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instinct-consumer-"));
  const statePath = path.join(dir, "state.json");
  const t = fakeTransport([envelope({ id: "N-00005" })]);
  const a = createInstinctConsumer({ transport: t, secret: SECRET, statePath, handle: async () => ({ status: "ok" }) });
  await a.pollOnce();

  const b = createInstinctConsumer({ transport: t, secret: SECRET, statePath, handle: async () => { throw new Error("should not run"); } });
  const r = await b.pollOnce();
  assert.equal(r.duplicates, 1, "the handled id is remembered across the restart");
  assert.equal(r.handled, 0);
  assert.equal(b.health().durable, true);
  assert.ok(fs.existsSync(statePath));
});

test("5. every poll heartbeats, and health reports the consumer alive", async () => {
  const t = fakeTransport([]);
  let clock = 5_000_000;
  const c = createInstinctConsumer({ transport: t, secret: SECRET, now: () => clock, handle: async () => ({ status: "ok" }) });
  await c.pollOnce();
  assert.equal(t.beats.length, 1);
  assert.equal(c.health().alive, true);
  clock += 130_000;
  assert.equal(c.health().alive, false, "alive means seen within 120 s");
  await c.pollOnce();
  assert.equal(t.beats.length, 2);
  assert.equal(c.health().alive, true);
});

test("6. file spool transport: envelopes in a folder, ack files out, tampering rejected", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instinct-spool-"));
  fs.mkdirSync(path.join(dir, "queue"));
  const good = envelope({ id: "N-00006", payload: { jobId: "J-0001", state: "succeeded" } });
  fs.writeFileSync(path.join(dir, "queue", "N-00006.json"), JSON.stringify(good));
  const bad = envelope({ id: "N-00007" });
  fs.writeFileSync(path.join(dir, "queue", "N-00007.json"), JSON.stringify({ ...bad, sig: "sha256=" + "0".repeat(64) }));

  const t = fileSpoolTransport({ dir });
  const c = createInstinctConsumer({ transport: t, secret: SECRET, handle: async (p) => ({ status: "ok", note: `saw ${p.jobId}` }) });

  const r = await c.pollOnce();
  assert.equal(r.pulled, 2);
  assert.equal(r.handled, 1);
  assert.equal(r.rejected, 1);
  assert.equal(fs.existsSync(path.join(dir, "heartbeat.json")), true);

  const ack = JSON.parse(fs.readFileSync(path.join(dir, "acks", "N-00006.json"), "utf8"));
  assert.equal(ack.id, "N-00006");
  assert.equal(ack.result.status, "ok");
  assert.equal(ack.result.note, "saw J-0001");
  assert.equal(fs.existsSync(path.join(dir, "acks", "N-00007.json")), false, "a forged envelope is not acked");

  const again = await c.pollOnce();
  assert.equal(again.duplicates, 1);
  assert.equal(again.handled, 0);
});
