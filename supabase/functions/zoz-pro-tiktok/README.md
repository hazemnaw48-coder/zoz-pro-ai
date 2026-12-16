# zoz-pro-tiktok

Source reconstructed from the deployed production bundle (project `oxyzxbkwhafzaztraowc`, version 19, `ezbr_sha256` `7ede1101627b47656c44fd61aef93aec1e869b2463ec67fd519ca38d8b3f9699`, deployed 2026-11-09 09:13 EET). This function had no source in the repository.

## Patch in this branch

The internal-worker credential (`x-zoz-autopilot-token`, validated through `zoz_check_autopilot_secret`) previously authenticated as the owner for every action. The internal worker is now refused entirely: `INTERNAL_ALLOWED_ACTIONS` is empty, so every action (`start`, `analytics`, `accounts`, `assets`, `upload_inbox`, `upload_status`) requires an owner session, and any request carrying a secret that `zoz_check_autopilot_secret` accepts gets 403.

Owner-session behaviour is unchanged. Nothing in the project calls this function on a schedule: the 15-minute TikTok snapshots are written by `zoz-pro-agent` (see `DEPLOY.md`).
