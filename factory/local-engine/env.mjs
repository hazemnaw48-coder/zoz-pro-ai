// Minimal Deno + network shim so the unmodified engine source can run under Node for a local test.
// Only the Supabase REST/auth surface is emulated; model calls go to the real provider.
export function installShims({ db, env, supabaseUrl, ownerId, ownerEmail, onModelCall }) {
  const calls = { model: 0, rest: 0, other: [] };
  globalThis.Deno = {
    env: { get: (k) => (k in env ? env[k] : undefined), toObject: () => ({ ...env }) },
    serve: (handler) => {
      globalThis.__engineHandler = handler;
      return { finished: Promise.resolve(), shutdown: async () => {} };
    },
    version: { deno: "shim", v8: "shim" },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith(supabaseUrl + "/rest/v1/")) {
      calls.rest++;
      const rest = url.slice((supabaseUrl + "/rest/v1/").length);
      return db.handle((init.method || "GET").toUpperCase(), rest, init);
    }
    if (url.startsWith(supabaseUrl + "/auth/v1/user")) {
      return new Response(JSON.stringify({ id: ownerId, email: ownerEmail }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith(supabaseUrl + "/functions/v1/")) {
      calls.other.push(url);
      return new Response(JSON.stringify({ ok: false, error: "function_unavailable_in_local_harness" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    if (url.includes("generativelanguage.googleapis.com")) {
      calls.model++;
      let prompt = "";
      try { prompt = JSON.parse(init.body)?.contents?.[0]?.parts?.[0]?.text || ""; } catch {}
      const res = await realFetch(input, init);
      // Record what the provider actually answered: status, token usage and finish reason come
      // from the response body, not from the request, so a fallback cannot be mistaken for a call.
      let meta = { status: res.status, usage: null, finish: null };
      try {
        const body = await res.clone().json();
        meta.usage = body?.usageMetadata || null;
        meta.finish = body?.candidates?.[0]?.finishReason || null;
      } catch {}
      if (onModelCall) await onModelCall(url, init, prompt, meta);
      return res;
    }
    calls.other.push(url);
    return new Response(JSON.stringify({ ok: false, error: "blocked_by_local_harness", url }), { status: 403, headers: { "content-type": "application/json" } });
  };
  return calls;
}
