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

## One-time setup (dashboard only, no API token)

Use the same Cloudflare account as the other projects. It must be on the Workers Paid plan.

1. **R2 bucket:** R2, Create bucket, name `dispute-platform`. The name must match `bucket_name` and `R2_BUCKET` in `wrangler.jsonc`. If that name is taken, change both and the bucket name below.
2. **R2 key for Litestream:** R2, Manage API tokens, Create API token, permission **Object Read & Write**, limited to the `dispute-platform` bucket. Keep the Access Key ID and Secret Access Key. Litestream writes the database to R2 through its S3 endpoint, which always needs a key; the app's files go through the Worker binding and need none.
3. **Connect the repository (Workers Builds):** Workers & Pages, Create, Import a repository, pick `disputeapp`, then set:
   - Project name: `dispute-platform` (must match `name` in `wrangler.jsonc`)
   - Production branch: the branch to run (for now `prototype/first-build`)
   - Root directory: `deploy/cloudflare`
   - Build command: `npm ci`
   - Deploy command: `npx wrangler deploy`

   Workers Builds builds the container image from the Dockerfile itself, so no Docker is needed on your machine. Every push to the production branch redeploys.
4. **Secrets:** after the first build, open the Worker, Settings, Variables and Secrets, and add as **Secret**:
   - `R2_ACCOUNT_ID`: your account ID (shown on the Workers & Pages overview)
   - `LITESTREAM_ACCESS_KEY_ID` and `LITESTREAM_SECRET_ACCESS_KEY`: from step 2
   - `ANTHROPIC_API_KEY`: optional; without it the offline template drafts

   The container reads these when it starts. If it already started before the secrets were set, redeploy (Deployments, Retry) so it starts fresh.
5. Open the `*.workers.dev` URL and create the administrator account.

Alternative: from a machine with Docker, `npx wrangler login`, then `npm ci && npx wrangler deploy` in this folder, and `npx wrangler secret put <NAME>` for the secrets.

## After the first deploy

- **Custom domain:** Dashboard, Workers & Pages, `dispute-platform`, Settings, Domains & Routes, add for example `dispute.<your-domain>` (the domain must be on this Cloudflare account). Then turn off the `workers.dev` route so there is one address.
- **Cloudflare Access (recommended):** Zero Trust, Access, Applications, add a self-hosted app for that domain with a policy for your team's emails. The app still asks for its own sign-in.
- **Logs:** `npm run logs` (wrangler tail) or the Workers dashboard.
- **Backups:** the database replica lives under `db/` in the bucket and files under `files/` and `packs/`. Restoring a copy locally: `litestream restore -o platform.db s3://dispute-platform/db/platform.db` with the same R2 credentials and endpoint.
