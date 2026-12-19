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

// This service owns the private backup directory. Rotate only after publishing
// a verified copy, always protecting that copy even if the clock moved back.
async function pruneMetadata() {
  const keep = 10;
  const candidates = fs.readdirSync(parent, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^metadata-\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z-[a-zA-Z0-9]{6}$/.test(entry.name))
    .map(entry => entry.name).filter(name => name !== path.basename(destination)).sort().reverse();
  if (candidates.length < keep) return;
  let verified = 1;
  for (const name of candidates) {
    const folder = path.join(parent, name);
    try {
      const entries = fs.readdirSync(folder, { withFileTypes: true });
      if (!entries.every(e => e.name === 'manifest.json' ? e.isFile() :
        ['data', 'legacy'].includes(e.name) && e.isDirectory())) continue;
      const data = path.join(folder, 'data');
      if (fs.readdirSync(data).some(file => mediaFolders.has(file))) continue;
      const credentials = path.join(folder, 'legacy');
      if (fs.existsSync(credentials) && !fs.readdirSync(credentials, { withFileTypes: true })
        .every(e => e.isFile() && ['users.json', 'accounts.json'].includes(e.name))) continue;
      const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
      if (manifest.version !== 2 || manifest.scope !== 'metadata') continue;
      const checked = await inspectBackup(data, { metadataOnly: true, requireMedia: false });
      if (!isDeepStrictEqual({ ...checked, files: { ...checked.files } }, manifest)) {
        throw new Error('Metadata manifest mismatch');
      }
      if (++verified <= keep) continue;
      fs.rmSync(folder, { recursive: true });
      console.log('Removed old metadata snapshot', name);
    } catch {
      console.warn('WARNING: Could not verify or remove snapshot', name);
    }
  }
}
try { await pruneMetadata(); }
catch { console.warn('WARNING: Metadata cleanup incomplete. New backup verified.'); }
