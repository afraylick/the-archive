#!/usr/bin/env bash
# Run from /opt/songie/current as the deployment user, never root.
set -Eeuo pipefail
umask 022
die() { echo "$*" >&2; exit 1; }
[[ $EUID != 0 ]] || die "Run as the deployment user."
# Resolve the release first when invoked through the current symlink.
old=$(cd "$(dirname "$0")" && pwd -P)
base=$(dirname "$(dirname "$old")")
cd "$base"
[[ -L current && "$(cd current && pwd -P)" == "$old" && "$old" == "$base/releases/"* ]] ||
  die "Run cd /opt/songie/current && ./update.sh from the active release."
exec 9>.update.lock
flock -n 9 || die "Another update is running."
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || die "Node 24 required."
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]] || die "Usage: ./update.sh [--check]"
git -C source fetch --no-tags origin refs/heads/main
revision=$(git -C source rev-parse --verify 'FETCH_HEAD^{commit}')
if [[ -f current/.revision ]]; then
  previous=$(cat current/.revision)
  [[ "$previous" != "$revision" ]] || { echo "Already current ($revision)."; exit 0; }
  git -C source merge-base --is-ancestor "$previous" "$revision" || die "History diverged. Review before updating."
fi
echo "Preparing $revision"
release=$(mktemp -d "$base/releases/${revision:0:12}.XXXXXXXX")
chmod 755 "$release"
git -C source archive "$revision" | tar -xf - -C "$release"
(
  cd "$release"
  [[ -x update.sh && -f scripts/backup-existing.mjs && -f lib/archive-db.mjs && ! -e data ]] || die "Invalid release layout."
  for file in .env*; do
    [[ ! -e "$file" || "$file" == .env.example ]] || die "Refusing packaged environment files."
  done
  unset ARCHIVE_STORAGE_FORMAT ARCHIVE_STORAGE_DIR ARCHIVE_ACCOUNT_CODES ARCHIVE_AUTH_SECRET ARCHIVE_LEGACY_AUTH_DIR ARCHIVE_ALLOWED_HOSTS NODE_ENV
  npm ci
  npm audit --omit=dev --audit-level=high
  npm test
  npm run lint
  npm run build
  node scripts/smoke-production.mjs
  mkdir -p .next/cache
  chgrp -R songie .next/cache
  chmod -R g+rwX .next/cache
  echo "$revision" > .revision
)
if [[ ${1:-} == --check ]]; then
  echo "Checks passed. Site unchanged. Staged at $release"
  exit 0
fi
ctl() { sudo -n /usr/bin/systemctl "$@"; }
activate() {
  node -e 'const fs=require("node:fs"); const tmp=".current-"+process.pid;
    fs.symlinkSync(process.argv[1],tmp); fs.renameSync(tmp,"current")' "$1"
}
healthy() {
  for ((i=0; i<30; i++)); do
    if [[ $(curl -s --max-time 2 -o /dev/null -w '%{http_code}' -H 'Host: archive.cineaf.com' http://127.0.0.1:3000/api/files) == 401 ]] &&
       curl -fsS --max-time 3 -H 'Host: archive.cineaf.com' http://127.0.0.1:3000/api/session |
         node -e 'process.stdin.on("data",c=>s+=c).on("end",()=>{if(JSON.parse(s).user!==null)process.exit(1)});let s=""'; then
      return 0
    fi
    sleep 1
  done
  return 1
}
rollback() {
  trap - EXIT INT TERM HUP
  echo "Update interrupted. Returning to $old without restoring or replacing data." >&2
  ctl stop songie.service && activate "$old" && ctl start songie.service && healthy ||
    echo "Recovery needs attention. Check systemctl status songie.service." >&2
  exit 1
}
systemctl is-active --quiet songie.service || die "Service must be running before a routine update."
for command in "stop songie.service" "start songie.service" "start songie-backup.service"; do
  sudo -n -l /usr/bin/systemctl "${command%% *}" "${command#* }" >/dev/null
done
trap rollback EXIT
trap 'exit 1' INT TERM HUP
ctl stop songie.service
echo "Verifying a stopped-service backup..."
ctl start songie-backup.service
activate "$release"
ctl start songie.service
healthy || die "New release failed the local API checks."
trap - EXIT INT TERM HUP
echo "Updated to $revision. Previous release retained at $old."
echo "Use cd /opt/songie/current before the next update."
