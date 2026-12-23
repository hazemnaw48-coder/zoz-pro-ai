## Patch in this branch

An auth gate runs before the storage HEAD check, before any Gemini text-to-speech call, and before any signed URL is issued. **Only an owner Supabase session is accepted**: a session whose email matches the owner and is confirmed. Anything else returns 401 with no provider call, no storage call and no URL.

An explicit `action` is required. A body that is empty, not JSON, not an object, or without a string `action` returns 400 before anything runs; an `action` other than `render_once` returns 400.

## Decision record (2026-12-16, owner)

The internal scheduler credential (`x-zoz-autopilot-token`) is **removed** from this function, matching the same decision taken for `zoz-pro-tiktok`: every action requires an owner session, and a request carrying a valid internal secret is refused.

An earlier revision of this branch kept the scheduler path on the argument that no caller was known. The owner overruled it: no caller of this function is known in the evidence, so the credential bought nothing and widened the gate.

## Bounded fix: what this change does and does not do

**Restricted to method, path and action.**

- Method: `POST` only. Any other method returns 405 before anything else runs.
- Path: the function's own route only. Any other path returns 404.
- Action: the body must name `action: "render_once"`. A missing or different action returns 400.

**Order of checks (nothing runs before authentication):**

1. method check;
2. server configuration check;
3. `authorize(req)` — owner session only;
4. route check, then the explicit-action check;
5. only then the storage HEAD check, the Gemini provider call, the storage write, and `sign()`.

So an unauthenticated, out-of-scope or malformed request never consumes a provider call, never touches storage, and never receives a signed URL.

## Tests

`test/auth-matrix.mjs` counts every backend call the function makes (provider, storage, signed URL) and refuses and counts any host it does not mock. Nine cases, 9 of 9 pass on this branch:

| Case | Result | Provider | Storage | Signed URL |
|---|---|---|---|---|
| no auth / `render_once` | 401 | 0 | 0 | 0 |
| non-owner session / `render_once` | 401 | 0 | 0 | 0 |
| old internal secret / `render_once` | 401 | 0 | 0 | 0 |
| owner / empty body | 400 | 0 | 0 | 0 |
| owner / invalid JSON | 400 | 0 | 0 | 0 |
| owner / no `action` | 400 | 0 | 0 | 0 |
| owner / wrong `action` | 400 | 0 | 0 | 0 |
| owner / `render_once`, object absent | 200, `audio_url` | 1 | 2 | 1 |
| owner / `render_once`, object present | 200, `reused` | 0 | 0 | 1 |

Run it with `LABEL=branch FN_PATH=<index.ts with the jsr import line removed> node --experimental-strip-types test/auth-matrix.mjs`.
