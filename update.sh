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
# Keep logs outside releases and storage. Do not trace commands or dump the
# environment: deploy credentials and private configuration must stay private.
logs="$base/logs/updates"
mkdir -p -m 700 "$logs"
chmod 700 "$logs"
log=$(mktemp "$logs/update-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
echo "Update log: $log"
# Redirect once, leaving the update's exit status and signal handling intact.
stream_log() {
  # Keep writing during rollback even if the terminal disconnects.
  trap '' HUP INT TERM
  if [[ $OSTYPE == linux* ]]; then
    exec tee --output-error=warn-nopipe -a "$log"
  fi
  exec tee -a "$log"
}
exec > >(stream_log) 2>&1
stamp() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*"; }
stage() { step=$1; stamp "$step"; }
cutover=0
release=''
discard_candidate() {
  # Only this invocation's mktemp directory, and only with the old site active.
  [[ -n "$release" && "$release" == "$base/releases/"* && -d "$release" && ! -L "$release" ]] || return 0
  [[ ! -e "$release/data" && "$(cd "$base/current" && pwd -P)" == "$old" ]] || return 0
  (cd "$base" && rm -rf -- "$release") && stamp "Removed temporary build $release"
}
finish() {
  local code=$?
  trap - EXIT
  trap '' INT TERM HUP
  if (( code != 0 )); then
    stamp "FAILED during $step (exit $code)"
    if (( cutover )); then
      systemctl show songie.service songie-backup.service -p Id -p ActiveState -p Result -p ExecMainStatus || true
      stamp "Service details: journalctl -u songie -u songie-backup --since @$started"
      rollback
    fi
  else
    stamp "SUCCESS"
  fi
  if (( ! cutover )); then
    discard_candidate || stamp "WARNING: Could not remove temporary build $release"
  fi
  stamp "Finished in ${SECONDS}s. Log: $log"
  exit "$code"
}
started=$(date +%s)
step=preflight
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
stamp "Starting update from $old"
[[ ${1:-} != --check ]] || stamp "Check only. No cutover."
exec 9>.update.lock
flock -n 9 || die "Another update is running."
ln -sfn "${log##*/}" "$logs/latest.log"
find "$logs" -type f -name 'update-????????T??????Z-??????' -mtime +30 -delete
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || die "Node 24 required."
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]] || die "Usage: ./update.sh [--check]"
stage "Fetching main"
git -C source fetch --no-tags origin refs/heads/main
revision=$(git -C source rev-parse --verify 'FETCH_HEAD^{commit}')
if [[ -f current/.revision ]]; then
  previous=$(cat current/.revision)
  [[ "$previous" != "$revision" ]] || { echo "Already current ($revision)."; exit 0; }
  git -C source merge-base --is-ancestor "$previous" "$revision" || die "History diverged. Review before updating."
fi
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || die "Expected a Git commit ID."
stage "Preparing $revision"
release=$(mktemp -d "$base/releases/${revision:0:12}.XXXXXXXX")
chmod 755 "$release"
git -C source archive "$revision" | tar -xf - -C "$release"
cd "$release"
[[ -x update.sh && -f scripts/backup-existing.mjs && -f scripts/prune-releases.mjs && -f lib/archive-db.mjs && ! -e data ]] || die "Invalid release layout."
for file in .env*; do
  [[ ! -e "$file" || "$file" == .env.example ]] || die "Refusing packaged environment files."
done
unset ARCHIVE_STORAGE_FORMAT ARCHIVE_STORAGE_DIR ARCHIVE_ACCOUNT_CODES ARCHIVE_AUTH_SECRET ARCHIVE_LEGACY_AUTH_DIR ARCHIVE_ALLOWED_HOSTS NODE_ENV
stage "npm ci"
npm ci
stage "npm audit --omit=dev --audit-level=high"
npm audit --omit=dev --audit-level=high
stage "npm test"
npm test
stage "npm run lint"
npm run lint
stage "npm run build"
npm run build
stage "node scripts/smoke-production.mjs"
node scripts/smoke-production.mjs
stage "Preparing release permissions"
mkdir -p .next/cache
chgrp -R songie .next/cache
chmod -R g+rwX .next/cache
# The app creates nested cache directories with umask 077. Let the deployer
# remove them later without granting it access to private archive data.
find .next/cache -type d -exec setfacl -m "d:u:$(id -un):rwx,d:o::---" {} +
echo "$revision" > .revision
cd "$base"
if [[ ${1:-} == --check ]]; then
  echo "Checks passed. Site unchanged."
  exit 0
fi
ctl() { sudo -n /usr/bin/systemctl "$@"; }
activate() {
  node -e 'const fs=require("node:fs"); const tmp=".current-"+process.pid;
    fs.symlinkSync(process.argv[1],tmp); fs.renameSync(tmp,"current")' "$1"
}
healthy() {
  local i status
  for ((i=0; i<30; i++)); do
    status=$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' -H 'Host: archive.cineaf.com' http://127.0.0.1:3000/api/files) || status=unreachable
    if [[ $status == 401 ]] &&
       curl -fsS --max-time 3 -H 'Host: archive.cineaf.com' http://127.0.0.1:3000/api/session |
         node -e 'process.stdin.on("data",c=>s+=c).on("end",()=>{if(JSON.parse(s).user!==null)process.exit(1)});let s=""'; then
      return 0
    fi
    if (( i == 0 || i == 29 )); then
      stamp "Health attempt $((i+1)): /api/files HTTP $status (expected 401), session check incomplete"
    fi
    sleep 1
  done
  return 1
}
rollback() {
  echo "Update interrupted. Returning to $old without restoring or replacing data." >&2
  if ctl stop songie.service && activate "$old" && ctl start songie.service && healthy; then
    cutover=0
    stamp "Rollback succeeded. Previous release is healthy."
  else
    stamp "Rollback failed. Check systemctl status songie.service."
  fi
}
stage "Checking service and sudo permissions"
systemctl is-active --quiet songie.service || die "Service must be running before a routine update."
for command in "stop songie.service" "start songie.service" "start songie-backup.service"; do
  sudo -n -l /usr/bin/systemctl "${command%% *}" "${command#* }" >/dev/null
done
stage "Stopping songie.service"
cutover=1
ctl stop songie.service
stage "Verifying stopped-service metadata backup (media excluded)"
ctl start songie-backup.service
stage "Activating $release"
activate "$release"
stage "Starting songie.service"
ctl start songie.service
stage "Checking local API health"
healthy || die "New release failed the local API checks."
cutover=0
stage "Retaining the active release and two rollback releases"
node "$old/scripts/prune-releases.mjs" "$old" "$release" ||
  stamp "WARNING: Release cleanup incomplete. The new site is healthy."
echo "Updated to $revision. Previous release retained at $old."
echo "Use cd /opt/songie/current before the next update."
