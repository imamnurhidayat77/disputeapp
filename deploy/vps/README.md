# Deploy on a VPS (with Cloudflare Tunnel)

The app runs in Docker on the VPS. Cloudflare Tunnel publishes it at your domain with HTTPS, without opening
any port on the server. The database is streamed to R2 by Litestream as a backup; uploaded files and packs
stay on the VPS disk (the `data` Docker volume).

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
ssh-keygen -t ed25519 -N "" -f ~/.ssh/disputeapp -C disputeapp-vps
cat ~/.ssh/disputeapp.pub
```

Add the printed key to GitHub: repository `disputeapp`, Settings, Deploy keys, Add deploy key (read-only, leave "Allow write access" off). Then:

```bash
printf 'Host github.com\n  IdentityFile ~/.ssh/disputeapp\n' >> ~/.ssh/config
git clone -b prototype/first-build git@github.com:imamnurhidayat77/disputeapp.git /opt/disputeapp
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

- Restarts: both containers restart on crash and after a server reboot.
- Database backup: Litestream keeps the copy in R2 under `db/` (about one second behind). On a new server, the app restores it on first start if the `data` volume is empty.
- File backup: uploaded files and packs are only on the VPS disk. Turn on the Hostinger VPS backups (hPanel, VPS, Backups) until they are copied to R2 too.
- Check without the tunnel: `docker compose exec app node -e "fetch('http://localhost:3001/api/auth/state').then(r=>console.log(r.status))"`.
- The app publishes no port, so it does not clash with other Docker apps on the same VPS.
