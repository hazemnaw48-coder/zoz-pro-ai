# Deploy package — v117 candidate (v115 + the model-path fix)

**Nothing here has been deployed.** This file describes what would be uploaded, how
it would be verified, and how it would be rolled back.

## What would be deployed

The nine modules in this directory, unchanged except for one line in `index.ts`:

```
- ... + "/ai/run/" + encodeURIComponent(CF_MODEL), {
+ ... + "/ai/run/" + CF_MODEL, {
```

`index.ts` is the entrypoint (`entrypoint_path` of version 116 ends in
`.../source/supabase/functions/zoz-company-agent/index.ts`). The other eight are
imported by it.

## The build

There is no bundler in this repository and no CI job that deploys functions
(checked: ten workflows, none runs `supabase functions deploy`). Version 116 was
bundled by Supabase when it was deployed, so the natural path is the same: upload
the source and let Supabase bundle it. The ESZIP produced here cannot be built
locally, and byte-patching it is explicitly excluded.

## Verification after deploy (all read-only)

1. `GET /v1/projects/{ref}/functions` → the function must report the new version
   number and a new `updated_at`.
2. `GET /v1/projects/{ref}/functions/zoz-company-agent/body` → download the new
   bundle and record its SHA-256.
3. In that bundle, the module `functions/zoz-company-agent/index.ts` must contain
   `"/ai/run/" + CF_MODEL` and must not contain `encodeURIComponent(CF_MODEL)`.
4. Every other module must still appear verbatim, byte for byte, as it does in
   this directory (same offsets are not required; the bytes are).

## Rollback

The current artifact is saved and verified:

| item | value |
| --- | --- |
| bundle | `zoz-company-agent_deployed_bundle_2b4c9dab.bin` |
| bytes | 1,367,900 |
| sha256 | `2b4c9dab07562fd855984a2a93d7800dcfc86495c2ea126f4a5b06697323544a` |

It was downloaded **from the API** (`/body`) and its hash matched the stored copy
exactly, so it is the live artifact and not a reconstruction. Restoring means
deploying those bytes again and re-downloading to confirm the hash matches.

## Limits

- The multipart shape of the deploy call is not verified in this run: no deploy
  token was used, and no request was sent.
- Whether Supabase produces a bundle whose module bytes match this source exactly
  can only be checked after a deploy.
