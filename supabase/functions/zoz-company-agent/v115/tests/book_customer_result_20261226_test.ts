// 2026-12-26: the book path must hand the delivery gate a customer-facing answer.
// Run: deno test supabase/functions/zoz-company-agent/v115/tests/book_customer_result_20261226_test.ts
import { assertEquals, assert } from "jsr:@std/assert@1";
import { bookCustomerResult, BOOK_CUSTOMER_RESULT_MIN_CHARS } from "../book_customer_result.ts";

const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));

Deno.test("a finished book produces a customer answer above the gate floor", () => {
  const text = bookCustomerResult("من الفكرة إلى السوق", 12, 2720);
  assert(text.length >= BOOK_CUSTOMER_RESULT_MIN_CHARS, "length " + text.length + " < " + BOOK_CUSTOMER_RESULT_MIN_CHARS);
  assert(text.includes("من الفكرة إلى السوق"), "names the book");
  assert(text.includes("12"), "states the real section count");
  assert(text.includes("2720"), "states the real word count");
  assert(text.includes("EPUB") && text.includes("Word"), "says which files follow");
});

Deno.test("an empty title still yields a usable answer", () => {
  const text = bookCustomerResult("", 8, 2200);
  assert(text.length >= BOOK_CUSTOMER_RESULT_MIN_CHARS);
  assert(text.includes("كتابك"));
});

Deno.test("the book success return carries customer_result", () => {
  // The return that ends a finished book, not the per-section contract (which forbids the key).
  assert(source.includes("customer_result: bookCustomerResult(plan.book_title, written.length, totalWords)"),
    "book return must compose customer_result from the produced book");
});

Deno.test("the per-section prompt still forbids customer_result inside a section", () => {
  assert(source.includes("Do not return deliverable_markdown, summary, customer_result or any other key"),
    "section contract stays as it was; the answer is composed once at the end");
});

Deno.test("a gate-completed task records the accepted decision", () => {
  assert(source.includes('decision_source: "delivery_gate"'),
    "close path must write owner_review when the gate completes the task");
  assert(source.includes("if (gateCompletes && !output.owner_review)"),
    "the gate's decision is recorded only when no acceptance exists yet");
});

Deno.test("no book answer leaks the vendor name", () => {
  const text = bookCustomerResult("كتاب", 10, 2400);
  assertEquals(/ZOZ|زوز/i.test(text), false);
});
