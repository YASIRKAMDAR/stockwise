#!/usr/bin/env bash
# Creates the organisation and the first owner on a new server. Run once:  sudo bash create-owner.sh "Your Hotels"
# The password is typed here and goes straight to the app; it is not written to a file or to the shell history.
set -euo pipefail
ORG="${1:-}"
[ -n "$ORG" ] || { echo 'Usage: sudo bash create-owner.sh "Your Hotels"'; exit 1; }
cd "$(dirname "$0")"
while :; do
  read -r -s -p "Choose the owner password (12+ characters): " PW; echo
  read -r -s -p "Type it again: " PW2; echo
  [ "$PW" = "$PW2" ] && [ "${#PW}" -ge 12 ] && break
  echo "They must match and be at least 12 characters."
done
BOOTSTRAP_OWNER_PASSWORD="$PW" docker compose --env-file ../.env exec -T -e BACKUP_PASSPHRASE= -e BOOTSTRAP_OWNER_PASSWORD api \
  node --import tsx apps/api/src/db/bootstrap.ts --org "$ORG" --owner-code OWNER --owner-name "Owner"
echo "Done. Sign in with code OWNER and the password you just chose."
