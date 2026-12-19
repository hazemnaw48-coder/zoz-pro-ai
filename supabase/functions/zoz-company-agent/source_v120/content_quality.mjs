// Content quality for a department result.
//
// Valid JSON is not a good result. The department contract asks for a customer-facing
// answer of at least 250 characters; a reply that parses but says almost nothing is a
// failure the parser cannot see. Measured on 2026-12-19: a live Workers AI reply passed
// every JSON check and carried a 103-character `customer_result`.
//
// This module is read-only and decides nothing: it reports what the content is, and the
// shadow record carries that report beside the legacy outcome.

export const CUSTOMER_RESULT_MIN_CHARS = 250;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Assess the content of a task result.
 *
 * `ok` is true only when the customer answer meets the contract length. Everything else
 * is reported with the exact measured length so the record is evidence, not an opinion.
 */
export function assessContentQuality(result, minChars = CUSTOMER_RESULT_MIN_CHARS) {
  const body = result && typeof result === "object" ? result : {};
  const customer = text(body.customer_result);
  const deliverable = text(body.deliverable_markdown);
  if (!customer && !deliverable) {
    return {
      ok: false,
      reason: "no_customer_result",
      customer_result_chars: 0,
      deliverable_chars: 0,
      min_required: minChars,
    };
  }
  if (customer.length < minChars) {
    return {
      ok: false,
      reason: "customer_result_too_short",
      customer_result_chars: customer.length,
      deliverable_chars: deliverable.length,
      min_required: minChars,
    };
  }
  return {
    ok: true,
    reason: "ok",
    customer_result_chars: customer.length,
    deliverable_chars: deliverable.length,
    min_required: minChars,
  };
}
