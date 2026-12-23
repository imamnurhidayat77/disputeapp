# Deploy on a VPS (with Cloudflare Tunnel)

The app runs in Docker on the VPS. Cloudflare Tunnel publishes it at your domain with HTTPS, without opening
any port on the server. The database is streamed to R2 by Litestream as a backup. Uploaded files and packs
stay on the VPS disk (the `data` Docker volume) and are copied to R2 every hour.

Needs: a VPS with Ubuntu 22.04 or 24.04 and at least 2 GB RAM, a domain on Cloudflare, the R2 bucket
`dispute-platform` and an R2 token with Object Read & Write on that bucket only.

## 1. Cloudflare Tunnel (dashboard)

Zero Trust, Networks, Tunnels, Create a tunnel, type Cloudflared, name `dispute-platform`.
- On "Install and run connectors", copy the token (the long value after `--token`). Do not run the command shown.
- Public hostname: subdomain `dispute`, your domain, Service type `HTTP`, URL `app:3001`.

Optional: Zero Trust, Access, Applications, add a self-hosted app for `dispute.<domain>` with a policy for your team's emails.

## 2. Server (Hostinger hPanel, VPS, Terminal, or SSH as root)

```bash
docker compose version || apt-get install -y docker.io docker-compose-v2   # skip if Docker is already there
apt-get install -y git
git clone -b prototype/first-build https://github.com/imamnurhidayat77/disputeapp.git /opt/disputeapp
cd /opt/disputeapp/deploy/vps
cp .env.example .env && chmod 600 .env
nano .env        # fill in TUNNEL_TOKEN, R2_ACCOUNT_ID, the two LITESTREAM keys, optional ANTHROPIC_API_KEY
docker compose up -d --build
docker compose logs -f app   # wait for "Dispute platform API on http://localhost:3001", then Ctrl+C
```

Open `https://dispute.<domain>` and create the administrator account.

## Update to the latest code

```bash
cd /opt/disputeapp && git pull && cd deploy/vps && docker compose up -d --build
```

## Good to know

- Restarts: all containers restart on crash and after a server reboot.
- Database backup: Litestream keeps the copy in R2 under `db/` (about one second behind). On a new server, the app restores it on first start if the `data` volume is empty.
- File backup: the `files-backup` service copies uploaded files and packs to R2 under `files/` and `packs/` every hour, with the same R2 token as Litestream. A file deleted forever in the app moves to `deleted/<date>/` in the bucket on the next run and is removed 30 days later. To remove one at once, delete it under `deleted/` in the R2 dashboard.
- Check the file backup: `docker compose logs --tail 5 files-backup` ends with `files-backup: done`. Copy now: `docker compose exec files-backup sh /files-backup.sh once`. Compare every file with R2: `docker compose exec files-backup sh -c 'rclone check /data/files "R2:$R2_BUCKET/files"'`.
- Know when the backup stops: `docker compose ps` shows `files-backup` as unhealthy after two hours without a good copy. To get an email instead, create a check at a monitor such as healthchecks.io (period 1 hour, grace 2 hours), put its address in `.env` as `BACKUP_PING_URL=` and run `docker compose up -d`.
- Restore the files on a new server, after the app has started once and restored the database: `docker compose run --rm -v vps_data:/restore --entrypoint sh files-backup -c 'for d in files packs; do rclone copy "R2:$R2_BUCKET/$d" "/restore/$d"; done'`. Until then the backup leaves R2 as it is, because it never treats an empty disk as deleted files.
- Check without the tunnel: `docker compose exec app node -e "fetch('http://localhost:3001/api/auth/state').then(r=>console.log(r.status))"`.
- The app publishes no port, so it does not clash with other Docker apps on the same VPS.
