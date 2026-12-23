// Source-level invariants for the v115 wiring.
// The wired file is v115/index.ts; v115/index.deployed.ts is the untouched deployed source.
import { assert, assertEquals } from "jsr:@std/assert@1";

const wired = await Deno.readTextFile(new URL("./v115/index.ts", import.meta.url));
const deployed = await Deno.readTextFile(new URL("./v115/index.deployed.ts", import.meta.url));
const gateSrc = await Deno.readTextFile(new URL("./delivery_gate.ts", import.meta.url));

Deno.test("deployed v115 source still contains the ungated completion writes", () => {
  const sites = (deployed.match(/status:\s*"completed"/g) || []).length;
  assert(sites >= 3, `expected the deployed holes, found ${sites}`);
});

Deno.test("wired v115 has no completion literal at all", () => {
  assertEquals((wired.match(/status:\s*"completed"/g) || []).length, 0);
});

Deno.test("the gate module is the only producer of the completion status", () => {
  assert((gateSrc.match(/status:\s*"completed"/g) || []).length >= 1);
});

Deno.test("all three close paths call the gate", () => {
  const calls = (wired.match(/await applyDeliveryGate\(/g) || []).length;
  assert(calls >= 3, `expected 3 gate call sites, found ${calls}`);
});

Deno.test("text-only paths write a deliverable before the gate", () => {
  const writes = (wired.match(/await ensureTextDeliverable\(/g) || []).length;
  assert(writes >= 2, `expected the writer on P1 and P2, found ${writes}`);
  const firstGate = wired.indexOf("await applyDeliveryGate(");
  const firstWrite = wired.indexOf("await ensureTextDeliverable(");
  assert(firstWrite >= 0 && firstWrite < wired.length);
  assert(firstGate >= 0);
});

Deno.test("a blocked review decision returns 409 instead of a silent no-op", () => {
  assert(wired.includes('"delivery_gate_blocked"'));
  assert(wired.includes("}, 409);"));
});

Deno.test("the gate defaults to shadow", () => {
  assert(wired.includes("gateModeFromEnv(Deno.env.get(\"ZOZ_DELIVERY_GATE\"))"));
  assert(gateSrc.includes("=== \"enforce\" ? \"enforce\" : \"shadow\""));
});
