// Supabase Edge Function entrypoint (Deno). All logic lives in pump-http.mjs / pump-core.mjs so it is testable in Node.
//
// No `jsr:@supabase/functions-js/edge-runtime.d.ts` import here on purpose. That package is type-only (we use no
// Supabase client types), and its own edge-runtime.d.ts pulls `npm:openai@^4.52.5` types, which made `deno check
// index.ts` fail while resolving third-party types. Dropping the unused import makes this file type-check with the
// Deno built-ins alone, so `deno check index.ts` is a real check of this function and not of Supabase's type package.
import { handle } from "./pump-http.mjs";

const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPERATOR_PUMP_SECRET", "OPERATOR_PUMP_LEASE_OWNER"] as const;

function env(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_KEYS) out[k] = Deno.env.get(k) ?? "";
  return out;
}

Deno.serve((req: Request) => handle(req, env()));
