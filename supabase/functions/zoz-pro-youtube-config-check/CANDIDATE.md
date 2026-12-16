# Candidate for deployment

**Candidate: `65583ef22a32e396a4a2dfc0248976a480b59038`** — branch `fix/youtube-config-check-owner-session`, tag `candidate/config-check-owner-session`.

This is the reference for releasing `zoz-pro-youtube-config-check`. It supersedes `32a788d16fa582cfe660a0a85225aed6dd97f8e1` (the branch `chore/verify-jwt-youtube-config-check`, PR #136) for release purposes: `32a788d` carries the `verify_jwt = true` setting alone, and this candidate adds the owner-session gate that makes access actually owner-only.

## What the candidate contains

| Layer | Where | Effect |
|---|---|---|
| Gateway | `supabase/config.toml` | `verify_jwt = true` for `zoz-pro-youtube-config-check`: rejects a request with no JWT or an invalid one |
| Function | `index.ts` lines 16–28, called at line 34 | Owner session required: `/auth/v1/user`, owner email, confirmed email; 401 before either table probe |

The report body is unchanged.

## Verification recorded for this candidate

- Auth matrix `test/auth-matrix.mjs`: **8 of 8 pass**.
- Every refused request makes **zero** `select` calls on the two report tables; the only backend call in a refusal is `/auth/v1/user`.
- No external call in any of the eight cases.
- `OPTIONS` returns 204 with no body; non-`GET` returns 405 with no data.

## State

Not deployed. Production `zoz-pro-youtube-config-check` is v16. Deploying this candidate is an owner decision and a new version (v17); rollback is a redeploy of v16, two to three minutes, no data impact.

The commits after this tag are documentation only. The function code and tests are identical to the tag: `git diff candidate/config-check-owner-session..HEAD -- index.ts test/` is empty.
