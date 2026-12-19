// Where a review's score comes from, and how sure we are of it.
//
// The gate used to read only `metadata.score`, which the engine never wrote, so
// every review looked scoreless while the number sat in `result_summary`
// ("مراجعة جودة مستقلة: passed · 98/100"). This reader recovers the number from
// the text WITHOUT loosening the gate: the threshold is unchanged, a score that
// cannot be read stays missing, and the source is always recorded with the
// decision so nobody has to guess where the number came from.

export type ScoreSource = "metadata" | "result_summary" | "none";

export interface ResolvedScore {
  score: number | null;
  source: ScoreSource;
  /** true when metadata and the summary disagree; metadata still wins */
  conflict: boolean;
  /** the number found in the summary, when one was found */
  summary_score: number | null;
  /** why the summary produced no number */
  reason?: "no_number" | "ambiguous" | "out_of_range" | null;
}

/** Strict, single-value extraction. Anything uncertain returns null: never a guess. */
export function parseScoreFromSummary(text: unknown): { score: number | null; reason: ResolvedScore["reason"] } {
  if (typeof text !== "string" || !text.trim()) return { score: null, reason: "no_number" };
  const found: number[] = [];
  // "98/100", "98 / 100" — the shape the engine actually writes
  for (const m of text.matchAll(/(\d{1,3})\s*\/\s*100\b/g)) found.push(Number(m[1]));
  // "score: 98" / "score=98" / "الدرجة 98" — only when no x/100 token exists
  if (found.length === 0) {
    for (const m of text.matchAll(/(?:score|الدرجة|درجة)\s*[:=]?\s*(\d{1,3})\b/gi)) found.push(Number(m[1]));
  }
  const unique = [...new Set(found)];
  if (unique.length === 0) return { score: null, reason: "no_number" };
  if (unique.length > 1) return { score: null, reason: "ambiguous" };
  const value = unique[0];
  if (!Number.isFinite(value) || value < 0 || value > 100) return { score: null, reason: "out_of_range" };
  return { score: value, reason: null };
}

/** The flag is off unless someone asks for it by name. */
export function reviewScoreFromSummaryEnabled(value: string | null | undefined): boolean {
  const mode = String(value || "").trim().toLowerCase();
  return mode === "result_summary" || mode === "summary";
}

/**
 * Resolve the review score for one review record.
 * enabled=false keeps today's behaviour exactly: metadata only.
 */
export function resolveReviewScore(input: {
  metadata_score: unknown;
  summary: unknown;
  enabled: boolean;
}): ResolvedScore {
  const meta = typeof input.metadata_score === "number" && Number.isFinite(input.metadata_score)
    ? input.metadata_score
    : null;
  const parsed = parseScoreFromSummary(input.summary);
  const summaryScore = parsed.score;

  if (meta !== null) {
    return {
      score: meta,
      source: "metadata",
      conflict: summaryScore !== null && summaryScore !== meta,
      summary_score: summaryScore,
      reason: parsed.reason,
    };
  }
  if (!input.enabled) return { score: null, source: "none", conflict: false, summary_score: summaryScore, reason: parsed.reason };
  if (summaryScore === null) return { score: null, source: "none", conflict: false, summary_score: null, reason: parsed.reason };
  return { score: summaryScore, source: "result_summary", conflict: false, summary_score: summaryScore, reason: null };
}
