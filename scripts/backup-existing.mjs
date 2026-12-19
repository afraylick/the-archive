// Invoked by the backup unit with the application stopped.
import './check-existing.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { inspectBackup } from './verify-backup.mjs';
import { isDeepStrictEqual } from 'node:util';

process.umask(0o077);
const root = fs.realpathSync(process.env.ARCHIVE_STORAGE_DIR);
const parent = fs.realpathSync(process.argv[2] || '/srv/songie/backups');
const legacy = process.env.ARCHIVE_LEGACY_AUTH_DIR && fs.realpathSync(process.env.ARCHIVE_LEGACY_AUTH_DIR);
for (const source of [root, legacy].filter(Boolean)) {
  if (parent === source || parent.startsWith(source + path.sep)) throw new Error('Backup destination inside source');
}
const dir = fs.mkdtempSync(path.join(parent, '.pending-'));
const before = await inspectBackup(root);
const copy = path.join(dir, 'data');
fs.cpSync(root, copy, { recursive: true, force: false, errorOnExist: true });
if (!isDeepStrictEqual(before, await inspectBackup(copy))) throw new Error('Backup mismatch');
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
const destination = path.join(parent, new Date().toISOString() + '-' + path.basename(dir).slice(-6));
fs.renameSync(dir, destination);
console.log('Verified archive backup', destination);
