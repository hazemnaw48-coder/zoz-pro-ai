# zoz-pro-voiceover-render-once

Source reconstructed from the deployed production bundle (project `oxyzxbkwhafzaztraowc`, version 11, deployed 2026-11-04 13:43 EET). The deployed function had no source in the repository and no authentication of any kind.

## Patch in this branch

An auth gate runs before the storage HEAD check, before any Gemini text-to-speech call, and before any signed URL is issued:

- owner Supabase session whose email matches the owner and is confirmed, or
- the internal scheduler credential `x-zoz-autopilot-token` validated through `zoz_check_autopilot_secret`.

Without one of those the request returns 401 with no provider call and no URL. Authorized behaviour is unchanged.

## Decision record (2026-12-16, owner)

The internal scheduler path (`x-zoz-autopilot-token`) stays. No caller of this function is known, so removing a credential path before proving nobody uses it could break an unattended job. The gate is enough: anonymous access is closed, and the scheduler credential is checked server-side through `zoz_check_autopilot_secret`.

## Scope of the internal scheduler credential

This function is a single-purpose tool: one POST renders one fixed preview clip and returns one signed URL. There is no per-action surface to narrow, so the credential's scope equals the whole function by construction; that is why it stays, and the gate plus the route/action checks are what limit it.

Enforced before any work:

- method must be POST (anything else 405);
- path must be the function's own route (any other path 404);
- an optional JSON body may name `action: "render_once"` only; any other action is 400;
- the credential itself is validated server-side through `zoz_check_autopilot_secret`, and an owner session must pass the email and confirmation check.

Tests against the mock Supabase (stubbed Gemini, no production calls):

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
