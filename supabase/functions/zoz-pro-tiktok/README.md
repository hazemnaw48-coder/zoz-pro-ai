# zoz-pro-tiktok

Source reconstructed from the deployed production bundle (project `oxyzxbkwhafzaztraowc`, version 19, `ezbr_sha256` `7ede1101627b47656c44fd61aef93aec1e869b2463ec67fd519ca38d8b3f9699`, deployed 2026-11-09 09:13 EET). This function had no source in the repository.

## Patch in this branch

The internal-worker credential (`x-zoz-autopilot-token`, validated through `zoz_check_autopilot_secret`) previously authenticated as the owner for every action. It is now limited to `analytics` (the read-only display-API sync). `start`, `accounts`, `assets`, `upload_inbox` and `upload_status` require an owner session.

Allowed actions for the internal worker are listed in `INTERNAL_ALLOWED_ACTIONS`. Owner-session behaviour is unchanged.
