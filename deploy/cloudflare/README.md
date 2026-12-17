# Deploy on Cloudflare

The whole app runs on Cloudflare:

| Part | Cloudflare product | How |
|---|---|---|
| Express server, PDF tools (poppler), pack generation | Containers | `Dockerfile` here, started by the Worker in `src/worker.ts` |
| Uploaded files and issued packs | R2 | The app writes to `http://files.internal`, which the Worker intercepts and serves from the `FILES` bucket. Only the container can reach it. |
| Database (SQLite) | R2, through Litestream | `start.sh` restores `platform.db` from R2 on start, then Litestream streams every change back (about once a second) and syncs on shutdown. |
| HTTPS, custom domain, optional Cloudflare Access | Workers | Requests reach the Worker, which forwards them to the container. |

Why not D1: the server uses synchronous SQLite with real transactions (`tx()` in `server/db.ts`). D1 has no `BEGIN`/`COMMIT` and would need every query rewritten to async. Litestream keeps the code as it is.

## Limits to know

- **One instance** (`max_instances: 1`). SQLite has one writer and the sign-in rate limit is in memory.
- **Cold start.** The container sleeps after 20 minutes without requests (`sleepAfter` in `src/worker.ts`). The next request starts it again and restores the database first, which takes a few seconds.
- **Recovery point about 1 second.** Litestream replicates asynchronously. If Cloudflare kills the container without a clean stop, the last second of writes can be lost.
- **Scheduling policy.** Cloudflare marks the default scheduling as deprecated in favour of `durable_object` scheduling, which the `Container` class does not support yet. The container keeps no state of its own (data is in R2), so moving later means a redeploy, not a data migration.
- **Cost.** Containers need the Workers Paid plan (US$5/month). `standard-1` (1/2 vCPU, 4 GiB) running 8 hours a day on 22 days costs roughly US$6 to 7 a month on top of that; CPU is billed only when used. `basic` (1 GiB) is cheaper and fits normal use (the full demo peaks near 260 MB), but large PDFs may need more.

## One-time setup

You need the Cloudflare account, on the Workers Paid plan.

1. **R2 bucket:** `npx wrangler r2 bucket create dispute-platform` (or create it in the dashboard). The name must match `bucket_name` and `R2_BUCKET` in `wrangler.jsonc`.
2. **R2 API token for Litestream:** Dashboard, R2, Manage API tokens, create a token with **Object Read & Write** on the `dispute-platform` bucket only. Keep the Access Key ID and Secret Access Key.
3. **Worker secrets** (run in this folder after `npm ci`, signed in with `npx wrangler login`):
   ```bash
   npx wrangler secret put R2_ACCOUNT_ID                 # your Cloudflare account ID
   npx wrangler secret put LITESTREAM_ACCESS_KEY_ID      # from step 2
   npx wrangler secret put LITESTREAM_SECRET_ACCESS_KEY  # from step 2
   npx wrangler secret put ANTHROPIC_API_KEY             # optional: without it the offline template drafts
   ```
   If the Worker does not exist yet, deploy once (step 4) and then set the secrets; the container starts only on the first request.

## Deploy

Wrangler builds the container image with Docker, so deploy from a machine with Docker or from GitHub Actions.

- **GitHub Actions (no Docker needed on your machine):** add repository secrets `CLOUDFLARE_API_TOKEN` (a token from the "Edit Cloudflare Workers" template, plus Containers and R2 edit permissions) and `CLOUDFLARE_ACCOUNT_ID`, then run **Actions, Deploy to Cloudflare, Run workflow**.
- **Local, with Docker running:**
  ```bash
  cd deploy/cloudflare
  npm ci
  npx wrangler deploy
  ```

The first deploy prints a `*.workers.dev` URL. Open it and create the administrator account.

## After the first deploy

- **Custom domain:** Dashboard, Workers & Pages, `dispute-platform`, Settings, Domains & Routes, add for example `dispute.<your-domain>` (the domain must be on this Cloudflare account). Then turn off the `workers.dev` route so there is one address.
- **Cloudflare Access (recommended):** Zero Trust, Access, Applications, add a self-hosted app for that domain with a policy for your team's emails. The app still asks for its own sign-in.
- **Logs:** `npm run logs` (wrangler tail) or the Workers dashboard.
- **Backups:** the database replica lives under `db/` in the bucket and files under `files/` and `packs/`. Restoring a copy locally: `litestream restore -o platform.db s3://dispute-platform/db/platform.db` with the same R2 credentials and endpoint.
