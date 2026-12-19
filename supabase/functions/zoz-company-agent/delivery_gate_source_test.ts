// Source-level invariant: no code path writes the completed status except the gate module.
// This is the "write-site inventory" the owner asked for, enforced as a test.
import { assert, assertEquals } from "jsr:@std/assert@1";

const indexSrc = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const gateSrc = await Deno.readTextFile(new URL("./delivery_gate.ts", import.meta.url));

function writeSites(src: string): string[] {
  // every PATCH body that carries a task status
  const out: string[] = [];
  const re = /method:\s*"PATCH"[\s\S]{0,400}?status:\s*"(completed|blocked|awaiting_owner|queued|running|failed|cancelled)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
}

Deno.test("index.ts contains no completed-status literal at all", () => {
  assertEquals(indexSrc.includes('status: "completed"'), false);
  assertEquals(indexSrc.includes("status:'completed'"), false);
  assertEquals(indexSrc.includes('status: "completed"'), false);
});

Deno.test("the only producer of the completed status is the gate module", () => {
  const gateSites = (gateSrc.match(/status:\s*"completed"/g) || []).length;
  assert(gateSites >= 1, "gate must own the completion patch");
  const indexSites = (indexSrc.match(/status:\s*"completed"/g) || []).length;
  assertEquals(indexSites, 0);
});

Deno.test("every task PATCH in index.ts spreads a gate patch or is a non-completion transition", () => {
  const sites = writeSites(indexSrc);
  // only non-completion transitions may appear literally
  for (const status of sites) {
    assert(status !== "completed", "a literal completed write survived");
  }
});

Deno.test("the three close paths call the gate", () => {
  const calls = (indexSrc.match(/await applyDeliveryGate\(/g) || []).length;
  assert(calls >= 3, `expected at least 3 gate call sites, found ${calls}`);
});

Deno.test("gate is imported from the module, not re-implemented", () => {
  assert(indexSrc.includes('from "./delivery_gate.ts"'));
  assert(indexSrc.includes("gateOutcome"));
});
