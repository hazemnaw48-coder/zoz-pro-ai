// The Workers AI URL, in one place, so it can be tested instead of hoped for.
//
// Measured on 2026-12-19 with the production token and model:
//   /ai/run/@cf/meta/llama-3.1-8b-instruct-fp8-fast  -> HTTP 200 (served by @cf/meta/llama-3.1-8b-fast-v2)
//   /ai/run/%40cf%2Fmeta%2Fllama-3.1-8b-...          -> HTTP 400, code 7000 "No route for that URI"
// The model id is a PATH, not a value: encoding it turns "/" into "%2F" and the
// router rejects it. The account id is a single segment and stays encoded.

export function workersAiRunUrl(accountId: string, model: string): string {
  const account = encodeURIComponent(String(accountId || "").trim());
  // Keep the model's slashes as path separators; drop only what cannot appear in a path.
  const modelPath = String(model || "")
    .trim()
    .replace(/^\/+/, "")
    .split(/[?#]/)[0]
    .replace(/\s+/g, "");
  return "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/" + modelPath;
}
