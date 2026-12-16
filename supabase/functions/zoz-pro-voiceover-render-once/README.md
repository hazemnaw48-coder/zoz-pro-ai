# zoz-pro-voiceover-render-once

Source reconstructed from the deployed production bundle (project `oxyzxbkwhafzaztraowc`, version 11, deployed 2026-11-04 13:43 EET). The deployed function had no source in the repository and no authentication of any kind.

## Patch in this branch

An auth gate runs before the storage HEAD check, before any Gemini text-to-speech call, and before any signed URL is issued:

- owner Supabase session whose email matches the owner and is confirmed, or
- the internal scheduler credential `x-zoz-autopilot-token` validated through `zoz_check_autopilot_secret`.

Without one of those the request returns 401 with no provider call and no URL. Authorized behaviour is unchanged.

## Decision record (2026-12-16, owner)

The internal scheduler path (`x-zoz-autopilot-token`) stays. No caller of this function is known, so removing a credential path before proving nobody uses it could break an unattended job. The gate is enough: anonymous access is closed, and the scheduler credential is checked server-side through `zoz_check_autopilot_secret`.

## Bounded fix: what this change does and does not do

This is a bounded fix, and the bounds are explicit:

**Restricted to method, path and action.**

- Method: `POST` only. Any other method returns 405 before anything else runs.
- Path: the function's own route only. Any other path returns 404.
- Action: an optional JSON body may name `action: "render_once"`. Any other action returns 400.

**Not narrowed: the scheduler credential itself.** The internal credential (`x-zoz-autopilot-token`) keeps whole-function scope, because this function is a single-purpose tool: one POST renders one fixed preview clip and returns one signed URL. There is no per-action surface to attach a narrower grant to, so narrowing the credential would mean inventing actions that do not exist. What limits it is the route and action surface above, plus the server-side check of the credential itself.

**Order of checks (nothing runs before authentication):**

1. method check;
2. server configuration check;
3. `authorize(req)` — owner session (email match plus confirmed email) or the scheduler credential validated through `zoz_check_autopilot_secret`;
4. route check, then action check;
5. only then the storage HEAD check, the Gemini provider call, the storage write, and `sign()`.

So an unauthenticated or out-of-scope request never consumes a provider call, never touches storage, and never receives a signed URL.

## Tests: rejection outside the scope

| Case | Result | Provider calls | Storage calls |
|---|---|---|---|
| secret, exact path, no body | 200, audio_url | 1 | 3 |
| secret, exact path, `action=render_once` | 200, audio_url | 1 | 3 |
| secret, exact path, `action=delete_all` | 400 Unsupported action | 0 | 0 |
| secret, other path | 404 Unknown route | 0 | 0 |
| secret, PUT | 405 | 0 | 0 |
| owner session, exact path, no body | 200, audio_url | 1 | 3 |
| no auth | 401 | 0 | 0 |
| GET | 405 | 0 | 0 |
