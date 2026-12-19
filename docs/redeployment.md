# Redeploying an existing Songie archive

Use one Node 24 process with local persistent storage. These examples assume a Debian VM on Proxmox with systemd, Caddy and a dedicated cloudflared connector. The same listeners and storage rules apply to other service managers. Reserve the server address first. Replace every occurrence of 192.168.3.30 if it changes.

| Entry point | Route | Protection |
| --- | --- | --- |
| https://192.168.3.30 | LAN → Caddy 443 → 127.0.0.1:3000 | Trusted LAN firewall rule, local TLS, archive login |
| https://archive.cineaf.com | Cloudflare Tunnel → 127.0.0.1:8080 → Caddy → 127.0.0.1:3000 | Cloudflare filtering and rate limits, archive login |

Keep the public hostname resolving through Cloudflare on Wi-Fi and cellular. The IP works independently during an Internet outage and for large uploads. IP access bypasses edge filtering, so restrict it to trusted devices or a management VLAN. Never forward ports at the router. Block unsolicited WAN traffic on IPv4 and IPv6. Keep guest Wi-Fi off the archive subnet. If all devices can use a VPN, another option is a private route through Cloudflare One Client with no public application.

## Preserve the authoritative archive

1. On the old host identify the actual service working directory, storage path, signing secret and any configured account codes. A missing storage variable historically meant the service working directory's data folder. Do not assume this Mac holds the latest archive. Preserve the old release and environment securely. Do not print secrets into logs.
2. Check whether the old release read a separate working-directory data/users.json or data/accounts.json alongside external storage. Earlier releases merged these automatically. Keep that production directory separately backed up and set ARCHIVE_LEGACY_AUTH_DIR to its absolute path if needed. The new code only merges a second directory explicitly. Primary entries win. Never point it at a developer checkout. If credentials exist only as environment codes, preserve them and test login on a private copy to persist the password hashes before using the existing-installation guard.
3. Stage the new code separately. Stop the old writer before copying. Use a private, encrypted backup destination outside storage. Run from the new release with the old absolute ARCHIVE_STORAGE_DIR exported. Confirm the variable is correct first.

```sh
set -eu
umask 077
: "${ARCHIVE_STORAGE_DIR:?set the existing absolute storage path}"
backup=$(mktemp -d /mnt/backups/songie-XXXXXXXX)
node scripts/verify-backup.mjs "$ARCHIVE_STORAGE_DIR" --record "$backup/manifest.json"
cp -a "$ARCHIVE_STORAGE_DIR" "$backup/data"
node scripts/verify-backup.mjs "$backup/data" --check "$backup/manifest.json"
```

The manifest hashes every file, parses JSON and checks recording and attachment references. A mismatch, missing recording or unfinished write needs investigation before cutover. Preserve all files including trash, account IDs, archive membership, credentials, comments, ratings, versions, playlists, inbox and stems. Keep a second backup off-host. Test restoration to a new empty path and check it against the same manifest **before starting the app**. Login and first-use setup can legitimately change files. Never run two processes against one copy.

## Prepare a release

- Install Node 24 LTS, current ffmpeg, Caddy 2.11 or later and cloudflared through trusted package sources. Use a dedicated unprivileged songie account. Put code in a versioned release under /opt/songie/releases and use /opt/songie/current as a symlink to the active release. Keep the data and environment outside the code tree. Do not ship .checkpoints, .env files, developer data, node_modules or old builds.
- In the new release run the following commands before switching the symlink. The smoke test temporarily uses 127.0.0.1:39741 and disposable storage.

```sh
npm ci
npm audit
npm test
npm run lint
npm run build
node scripts/smoke-production.mjs
```

## Convert the stopped archive once

Run the conversion from the staged release as an account that can read the verified source and create the new directory. Use local disk with room for the old archive, a full new copy, the backup and temporary files. Keep the old writer stopped. If /srv/songie/data already exists, choose an unused sibling instead and adjust the environment and both systemd units. Keep the parent private and make sure songie can traverse it. The destination must **not** exist.

```sh
node scripts/convert-storage.mjs sqlite "$ARCHIVE_STORAGE_DIR" /srv/songie/data
```

Proceed only on success. The tool compares every recording, including ratings, order, versions, trash and waveform samples. It verifies media and other files by SHA-256, checks SQLite integrity and scans the source again before publishing the new directory. A failed conversion may leave a private .pending-conversion-* directory. Never use it as live storage. The old directory remains untouched. Ensure the new tree is owned by songie with private permissions. Run checks as that user.

Keep recordings.sqlite and storage-format.json together with **all** the other files. There must be no data.json in that directory. Use a single process. The settings, accounts, permissions, collections and inbox remain separate files. Never copy a live database or discard a journal after a crash. Allow SQLite to recover on a writable copy first and verify the recovered archive. Code updates never convert storage automatically.

## Configure the new service

- Put the following in /etc/songie/archive.env with root-only permissions. Substitute the existing secret exactly. Use the verified conversion destination. Update both storage paths in the service file if different. Only enable x-real-ip with the provided proxy isolation and a trusted local host. Otherwise leave it unset for shared throttling.

```dotenv
ARCHIVE_STORAGE_DIR=/srv/songie/data
ARCHIVE_STORAGE_FORMAT=sqlite
ARCHIVE_AUTH_SECRET=REPLACE_WITH_EXISTING_VALUE
ARCHIVE_ALLOWED_HOSTS=archive.cineaf.com,192.168.3.30
ARCHIVE_TRUSTED_IP_HEADER=x-real-ip
# ARCHIVE_LEGACY_AUTH_DIR=/srv/songie/legacy-auth
```

- From the release, with these variables exported to the service account, run `node scripts/check-existing.mjs --full`. This checks a populated installation, stored credentials and media references. It cannot establish that the secret is correct. Verify a real login on the restored test copy. Check original and member ratings, comments, likes, private collections, access boundaries, stems and seeking. Test a new rating and restart on the copy. Avoid write tests on the original.
- Install [songie.service](../deploy/songie.service) in /etc/systemd/system. Verify the Node binary path, create .next/cache and grant songie write access only to that cache and storage. Ensure any legacy folder is readable. The unit expects an already populated installation. Run `systemctl daemon-reload` and `systemctl enable --now songie`. Inspect `journalctl -u songie -n 60`. Check the IP reservation exists on the host before starting Caddy.
- Install [Caddyfile](../deploy/Caddyfile) in /etc/caddy, merging carefully if other sites use Caddy. Validate with `caddy validate --config /etc/caddy/Caddyfile` and reload the Caddy service. For a shared Caddy instance review global options first. Keep the Caddy remote_ip range and the firewall in sync. The template allows TCP 443 from 192.168.1.0/24, the trusted client subnet. Adjust the range to match your network. Keep port 3000 on loopback. For a LAN-only installation omit the final cloudflared listener until tunnel setup. Use HTTPS explicitly. No port 80 listener is required.
- Install the Caddy local **root certificate only** on managed clients via a trusted channel after verifying its fingerprint. The typical Linux service path is /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt. Protect the CA private key. Never distribute the key or disable TLS verification. Separate IP and domain logins are expected. See [Caddy local HTTPS](https://caddyserver.com/docs/automatic-https#local-https).

## Connect Cloudflare last

1. Use the archive login only. No Cloudflare Access application or friend enrollment is needed. The login page will be public. Review all active accounts and replace weak or shared passwords before enabling the route. Use a password manager for long, unique passwords. Set a [Cloudflare rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/) for POST requests to /api/session on this hostname where the plan permits. Keep the application throttle enabled and verify that the connector supplies the true client IP.
2. Create a [remotely managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/). Install the connector as a persistent service on this host using the dashboard instructions. Keep its token in protected service configuration. Confirm the connector is healthy. Use a published application route for archive.cineaf.com to **http://127.0.0.1:8080**. Set HTTP Host Header to **archive.cineaf.com**. This HTTP hop stays on loopback. Never publish Node or the LAN IP as the tunnel service.
3. Check for conflicting old A, AAAA or CNAME records before creating the tunnel DNS route. Require HTTPS at Cloudflare and bypass edge caching for this hostname, including audio, APIs and authenticated pages. Preserve cookies and byte-range requests. Apply login rate limits at the edge if available. Keep the application login enabled.
4. Confirm public access first on cellular, then on Wi-Fi. Large multipart requests may exceed [Cloudflare upload limits](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/) such as 100 MB on Free and Pro. Use the LAN URL for large batches, WAV files and stems. Avoid publishing a direct DNS record to work around size limits.

## Isolate failures

| Check | Expected result and next action |
| --- | --- |
| On server, `curl -i -H 'Host: archive.cineaf.com' http://127.0.0.1:3000/api/files` | 401 means Node is reachable and requires login. Connection refused means check service logs, working directory, Node and mount. |
| On server, `curl -I -H 'Host: archive.cineaf.com' http://127.0.0.1:8080/` | 307 to the public HTTPS login. Check Caddy listener, Host override and host allowlist if wrong. |
| Trusted LAN, `curl --cacert root.crt -I https://192.168.3.30/` | 307 to the IP login. For timeout check reservation, subnet routing, VLAN isolation and firewall. For certificate failure check IP and root trust. |
| DNS name works only on cellular | Compare Wi-Fi resolver answers with public DNS, including AAAA. Look for stale local overrides, router DNS filters or a previous direct WAN address. A tunnel needs no router hairpin NAT. |
| Public 502 or tunnel unavailable | Check connector health, outbound connectivity, local listener and service URL. A container's loopback is its own network namespace. |
| Login loops or writes return 403 | Confirm HTTPS, exact Host and Origin, cookie storage, proxy configuration and signing secret. Never disable secure cookies to make HTTP work. |

## Rollback and maintenance

Keep users off the new release until checks pass. On failure stop it, preserve its storage separately and switch the symlink and service configuration back. Restore a verified matching snapshot to a separate path if credential formats or initializations changed. Reconcile any new activity before restoring older data. Never overwrite newer ratings with an old snapshot. Schedule recurring filesystem snapshots or stopped-writer backups with restore drills. Recheck security advisories, OS packages and connector health regularly.

If users have already made changes and a JSON release is needed, stop all writers, back up the complete current directory and export to another unused location. Run from the SQLite-capable release.

```sh
node scripts/convert-storage.mjs json /srv/songie/data /srv/songie/json-export
```

Verify login, access and recent edits on the export with compatible code before reopening. Point the service and mounts at the export and remove ARCHIVE_STORAGE_FORMAT=sqlite for JSON. Reverse export preserves current recording data, including edits since cutover. It does not downgrade credentials or other file schemas. Never point an older JSON-only server at SQLite storage.

## One-time Debian updater setup

Use a separate tunnel dedicated to Songie in the Debian VM. Keep the existing connector VM and its other routes intact. Reusing its tunnel token here would add a replica with different loopback destinations. A dedicated tunnel avoids that issue and avoids opening a trusted proxy listener between VMs.

The updater assumes the initial release has already been installed and verified. Run it as the deployment account, separate from the service account. Keep /opt/songie and releases writable by the deployer only, with traversal for songie. Keep the storage and backups private. Grant the deployer membership in the songie group for assigning the cache group. Install Debian's `acl` package. The updater sets default ACLs on .next/cache directories so the deployment account can remove app-created cache entries when a release expires. For the initial release, run the following as root after confirming the deployment account and cache path.

```sh
find /opt/songie/current/.next/cache -type d -exec setfacl -m u:songie-deploy:rwx,d:u:songie-deploy:rwx,d:o::--- {} +
```

Create /srv/songie/backups owned by songie with mode 0700. Give the service write access to the initial .next/cache. Install [songie-backup.service](../deploy/songie-backup.service) next to the main unit and reload systemd. Adjust both units for custom paths.

Create /opt/songie/source as a full Git clone of the trusted repository with read-only credentials for the deployer. Ensure main includes the intended release and executable update.sh before using this command. Initial releases built from Git should contain a .revision file holding the exact commit ID. Leave it absent for an initial manually installed source package. The updater executes the code on main, so protect that branch and review changes before merging. It never pushes or modifies the checkout.

Use visudo to allow only the following service commands, substituting the deployment username for songie-deploy. The noninteractive grants let rollback work after a long backup.

```text
songie-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl stop songie.service, /usr/bin/systemctl start songie.service, /usr/bin/systemctl start songie-backup.service
```

## Routine updates

From /opt/songie/current run `./update.sh` as the deployment user. From a root console use `cd /opt/songie/current && runuser -u songie-deploy -- ./update.sh`. Updates leave /etc/caddy/Caddyfile and the firewall unchanged. Re-enter that directory after each update because the symlink has changed. Use `./update.sh --check` to test a temporary candidate without stopping the service. The check removes its build on exit. Both commands skip an already installed revision.

The script fetches main, builds in a fresh directory, runs the production dependency check, tests, lint, build guard and disposable smoke test. The old site stays online during this phase. It stops the service to make and verify a metadata-only backup, atomically switches the release symlink, starts the service and checks the local API. The service stays offline while the script checks media references, copies metadata and verifies the copy. Use a persistent terminal such as tmux. Inspect the backup log with `journalctl -u songie-backup.service`. Monitor disk space and retain off-host backups.

### Automatic retention

- After a successful health check, the updater keeps the active release and two prior working releases. It marks the release it just replaced with `.songie-retired`. Only matching Git revision directories with that marker can expire. Unmarked and manually installed releases are preserved.
- Temporary check builds and failed builds are removed on exit when the previous site remains active. A failed rollback preserves the candidate for troubleshooting. A hard kill may leave an unmarked directory that needs manual review.
- After publishing a verified metadata snapshot, the backup service keeps the new snapshot and the nine newest verified predecessors. This happens before activation, even if the later service restart fails. Full backups, incomplete directories, symlinks and unverified snapshots are excluded. Check the backup journal for deletions or warnings.
- Cleanup failures are logged and do not roll back a healthy deployment. Keep space for one additional build and snapshot during each update. Retention does not affect live media, independent backups or the original installation.

### Metadata-only update snapshots

New directories under /srv/songie/backups start with `metadata-`. Existing full backups remain untouched. The updater saves SQLite, the format marker, JSON files and any configured split credential files. It checks that referenced upload and stem files exist without hashing or copying their contents. It excludes uploads/, stems/ and transcoded/. Keep separate backups of the media, signing secret and environment. The regular migration and full verification tools still check media contents.

To verify a snapshot, set SNAPSHOT to its absolute directory and run `node scripts/verify-backup.mjs "$SNAPSHOT/data" --check "$SNAPSHOT/manifest.json"`. This verifies the metadata manifest only. If present, keep legacy/ separately for split credentials. To restore, stop writes and preserve the latest archive. Copy the snapshot's data/ to a new location, restore the matching uploads/ and stems/ from the independent backup, and recreate the empty transcoded/ cache. Restore permissions and any separate credentials. Run `node scripts/check-existing.mjs --full` with the restored environment pointing at the new location and confirm login and playback before cutover. A snapshot alone cannot recover media.

If a normal cutover fails, the script attempts to reactivate the old code without replacing any data. An abrupt VM shutdown or hard kill can interrupt recovery. Confirm the current symlink and service state after reboot. This routine is for compatible code updates only. Review changes to storage formats, systemd, environment variables, Caddy or Cloudflare separately. Check the public hostname and login after updating.

### Update logs and planned stops

Each invocation from the active release creates a private, timestamped file under `/opt/songie/logs/updates`. The last run to acquire the update lock is available at `latest.log`, including checks and already-current runs. The script keeps at least 30 days of logs and removes older updater logs on subsequent runs. Read the logs as root or the deployment account.

```sh
tail -n 100 /opt/songie/logs/updates/latest.log
journalctl -u songie -u songie-backup --since today
```

The log captures terminal output, UTC stage timestamps, exit status on failure, elapsed time and rollback results. Service and backup output stays in the system journal. For a failed cutover the log includes a journal command scoped to that run. Review logs for private details before sharing them. An abrupt power loss or forced kill may leave a partial file.

Next.js exits with code 143 after handling SIGTERM. The service unit accepts this as a clean stop and forces a restart for an unexpected 143 outside a systemd stop job. On existing installations, apply the two exit status settings from the unit and run `systemctl daemon-reload`. An app update alone does not replace the installed systemd unit.
