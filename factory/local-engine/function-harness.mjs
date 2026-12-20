// Runs the deployed edge function source under Node with a Deno shim and a local database, so its
// authorization path can be executed instead of only read. The function source itself is not
// modified; only Deno.env, Deno.serve and the network are provided.
import { pathToFileURL } from "node:url";
import path from "node:path";
import { createDb } from "./db.mjs";

export async function loadFunction({ functionDir, store, ownerId, ownerEmail, intruderId = "99999999-9999-4999-8999-999999999999" }) {
  const db = createDb({
    zoz_pro_company_departments: store.departments || [],
    zoz_pro_company_agents: store.agents || [],
    zoz_pro_agent_definitions: store.definitions || [],
    zoz_pro_company_tasks: store.tasks || []
  });

  const env = {
    SUPABASE_URL: "http://local.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "local-service-key",
    SUPABASE_ANON_KEY: "local-anon-key",
    ZOZ_OWNER_ID: ownerId,
    ZOZ_OWNER_EMAIL: ownerEmail
  };
  globalThis.Deno = {
    env: { get: (k) => (k in env ? env[k] : undefined), toObject: () => ({ ...env }) },
    serve: (handler) => {
      globalThis.__factoryHandler = handler;
      return { finished: Promise.resolve(), shutdown: async () => {} };
    },
    version: { deno: "shim", v8: "shim" }
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("http://local.invalid/rest/v1/")) {
      return db.handle((init.method || "GET").toUpperCase(), url.slice("http://local.invalid/rest/v1/".length), init);
    }
    if (url.startsWith("http://local.invalid/auth/v1/user")) {
      const token = String((init.headers && init.headers.authorization) || "").replace(/^Bearer\s+/i, "");
      const users = {
        "owner-token": { id: ownerId, email: ownerEmail },
        "intruder-token": { id: intruderId, email: "someone-else@example.invalid" }
      };
      if (!users[token]) return new Response(JSON.stringify({ message: "invalid token" }), { status: 401 });
      return new Response(JSON.stringify(users[token]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("http://local.invalid/functions/v1/")) {
      return new Response(JSON.stringify({ ok: false, error: "function_unavailable_in_local_harness" }), { status: 404 });
    }
    return realFetch(input, init);
  };

  const entry = path.resolve(functionDir, "index.ts");
  await import(pathToFileURL(entry).href);
  const handler = globalThis.__factoryHandler;
  if (typeof handler !== "function") throw new Error("function did not register a handler");

  async function call({ body, token }) {
    const headers = { "content-type": "application/json", apikey: "local-anon-key" };
    if (token) headers.authorization = "Bearer " + token;
    const response = await handler(new Request("http://local.invalid/functions/v1/zoz-agent-factory", {
      method: "POST",
      headers,
      body: JSON.stringify(body || {})
    }));
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  return { call, db };
}
