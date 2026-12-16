# zoz-pro-voiceover-render-once

Source reconstructed from the deployed production bundle (project `oxyzxbkwhafzaztraowc`, version 11, deployed 2026-11-04 13:43 EET). The deployed function had no source in the repository and no authentication of any kind.

## Patch in this branch

An auth gate runs before the storage HEAD check, before any Gemini text-to-speech call, and before any signed URL is issued:

- owner Supabase session whose email matches the owner and is confirmed, or
- the internal scheduler credential `x-zoz-autopilot-token` validated through `zoz_check_autopilot_secret`.

Without one of those the request returns 401 with no provider call and no URL. Authorized behaviour is unchanged.
