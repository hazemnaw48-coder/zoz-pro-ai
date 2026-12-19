// The runtime label is derived from what is actually running, never typed by hand.
//
// The engine used to write runtime: "zoz-company-agent-v62" — a literal that was
// already stale inside the deployed v115 bundle, so every task result claimed an
// older runtime than the one serving it. The label now comes from the deployed
// bundle fingerprint; when that fingerprint is unknown the label says so instead
// of inventing a version.

export const UNKNOWN_RUNTIME = "zoz-company-agent@unknown";

export function runtimeLabel(bundleSha256: string | null | undefined): string {
  const sha = String(bundleSha256 || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) return UNKNOWN_RUNTIME;
  return "zoz-company-agent@" + sha.slice(0, 12);
}
