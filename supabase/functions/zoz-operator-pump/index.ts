// Supabase Edge Function entrypoint (Deno). All logic lives in pump-http.mjs / pump-core.mjs so it is testable in Node.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { handle } from "./pump-http.mjs";

const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPERATOR_PUMP_SECRET", "OPERATOR_PUMP_LEASE_OWNER"] as const;

function env() {
  const out: Record<string, string> = {};
  for (const k of ENV_KEYS) out[k] = Deno.env.get(k) ?? "";
  return out;
}

Deno.serve((req: Request) => handle(req, env()));
