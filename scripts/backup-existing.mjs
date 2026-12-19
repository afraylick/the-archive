// Invoked by the backup unit with the application stopped.
import './check-existing.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { inspectBackup, mediaFolders } from './verify-backup.mjs';
import { isDeepStrictEqual } from 'node:util';

process.umask(0o077);
const root = fs.realpathSync(process.env.ARCHIVE_STORAGE_DIR);
const parent = fs.realpathSync(process.argv[2] || '/srv/songie/backups');
const legacy = process.env.ARCHIVE_LEGACY_AUTH_DIR && fs.realpathSync(process.env.ARCHIVE_LEGACY_AUTH_DIR);
for (const source of [root, legacy].filter(Boolean)) {
  if (parent === source || parent.startsWith(source + path.sep)) throw new Error('Backup destination inside source');
}
const before = await inspectBackup(root, { metadataOnly: true });
const dir = fs.mkdtempSync(path.join(parent, '.pending-'));
const copy = path.join(dir, 'data');
fs.mkdirSync(copy);
for (const name of fs.readdirSync(root)) {
  if (mediaFolders.has(name)) continue;
  fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true, force: false, errorOnExist: true });
}
const copied = await inspectBackup(copy, { metadataOnly: true, requireMedia: false });
if (!isDeepStrictEqual(before, copied)) throw new Error('Metadata backup mismatch');
if (legacy && legacy !== root) {
  fs.mkdirSync(path.join(dir, 'legacy'));
  for (const name of ['users.json', 'accounts.json']) {
    const file = path.join(legacy, name);
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    JSON.parse(bytes.toString());
    const target = path.join(dir, 'legacy', name);
    fs.writeFileSync(target, bytes, { flag: 'wx' });
    if (!fs.readFileSync(target).equals(bytes)) throw new Error('Legacy credential backup mismatch');
  }
}
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(before), { flag: 'wx' });
const destination = path.join(parent, 'metadata-' + new Date().toISOString() + '-' + path.basename(dir).slice(-6));
fs.renameSync(dir, destination);
console.log('Verified metadata-only backup for', before.recordings, 'recordings (media excluded)', destination);
