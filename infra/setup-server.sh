#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 22.04 / 24.04 server for Stockwise. Safe to run again: it updates and restarts.
#
#   sudo bash setup-server.sh <domain>            e.g.  sudo bash setup-server.sh stockwise-hotels.duckdns.org
#
# What it does: firewall + automatic security updates, Docker, downloads the code to /opt/stockwise,
# writes /opt/stockwise/.env with freshly generated secrets (kept only on this server), starts the app with HTTPS,
# and adds the hourly job that raises the hotels' scheduled warehouse requests.
set -euo pipefail

DOMAIN="${1:-}"
[ -n "$DOMAIN" ] || { echo "Usage: sudo bash setup-server.sh <domain>"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
DIR=/opt/stockwise
REPO=https://github.com/YASIRKAMDAR/stockwise.git
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

say "System packages, firewall, automatic security updates"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl git ufw openssl unattended-upgrades
ufw allow OpenSSH >/dev/null; ufw allow 80,443/tcp >/dev/null; ufw allow 443/udp >/dev/null; ufw --force enable >/dev/null
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades

# A small server runs out of memory while building; 2 GB of swap prevents that.
if ! swapon --show | grep -q .; then
  say "Adding 2 GB swap"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker (from Docker's own package repository)"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

say "Code"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$DIR"; fi

if [ ! -f "$DIR/.env" ]; then
  say "Writing $DIR/.env with new secrets"
  rnd() { openssl rand -hex "$1"; }
  sed -e "s|^STOCKWISE_DOMAIN=.*|STOCKWISE_DOMAIN=$DOMAIN|" \
      -e "s|^APP_BASE_URL=.*|APP_BASE_URL=https://$DOMAIN|" \
      -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(rnd 24)|" \
      -e "s|^SESSION_SECRET=.*|SESSION_SECRET=$(rnd 48)|" \
      -e "s|^CRON_SECRET=.*|CRON_SECRET=$(rnd 32)|" \
      -e "s|^BACKUP_PASSPHRASE=.*|BACKUP_PASSPHRASE=$(rnd 32)|" \
      -e "/^DATABASE_URL=/d" "$DIR/.env.example" > "$DIR/.env"
  chmod 600 "$DIR/.env"
else
  # Keep the secrets; only follow a change of address.
  sed -i -e "s|^STOCKWISE_DOMAIN=.*|STOCKWISE_DOMAIN=$DOMAIN|" -e "s|^APP_BASE_URL=.*|APP_BASE_URL=https://$DOMAIN|" "$DIR/.env"
fi

say "Building and starting (the first build takes a few minutes)"
cd "$DIR/infra"
docker compose --env-file ../.env up -d --build

say "Hourly job for scheduled warehouse requests"
cat > /usr/local/bin/stockwise-schedules <<'JOB'
#!/bin/sh
# Raises the requests hotels have scheduled. The secret stays in /opt/stockwise/.env.
S=$(grep '^CRON_SECRET=' /opt/stockwise/.env | cut -d= -f2-)
D=$(grep '^STOCKWISE_DOMAIN=' /opt/stockwise/.env | cut -d= -f2-)
[ -n "$S" ] && curl -fsS -m 60 -X POST -H "Authorization: Bearer $S" "https://$D/api/v1/internal/run-schedules" >/dev/null
JOB
chmod 700 /usr/local/bin/stockwise-schedules
echo '7 * * * * root /usr/local/bin/stockwise-schedules' > /etc/cron.d/stockwise

say "Waiting for https://$DOMAIN to answer"
ok=""
for i in $(seq 1 40); do
  if curl -fsS -m 10 "https://$DOMAIN/health/ready" >/dev/null 2>&1; then ok=1; break; fi
  sleep 6
done
if [ -n "$ok" ]; then
  echo "Up: https://$DOMAIN"
else
  echo "Not answering yet. Check that $DOMAIN points at this server's IP, then: cd $DIR/infra && docker compose --env-file ../.env logs --tail 50 caddy api"
fi

cat <<NEXT

Next, once:
  1. Create your organisation and owner sign-in (you choose the password, 12+ characters; it is not stored in any file):
       sudo bash $DIR/infra/create-owner.sh "Your Hotels"
  2. Voice: put your Google key in $DIR/.env (GEMINI_API_KEY=..., VOICE_PROVIDER=gemini), then run this script again.
  3. Backups: fill the BACKUP_* lines in $DIR/.env (see README "Backups"). BACKUP_PASSPHRASE was generated for you:
     copy it somewhere safe off this server, because a backup cannot be opened without it.
NEXT
