import { databaseName, openDatabase, storageFormat } from '../lib/archive-db.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function readStoredRecords(root, full = true) {
  if (storageFormat(root) === 'json') return JSON.parse(fs.readFileSync(path.join(root, 'data.json'), 'utf8'));
  const db = openDatabase(root, true);
  try {
    db.verify();
    return db.records(full ? 'full' : 'metadata');
  } finally { db.close(); }
}

export const mediaFolders = new Set(['uploads', 'stems', 'transcoded']);

// Full manifests remain the default for migration, export and disaster recovery.
// A metadata snapshot can be verified without its separately stored media.
export async function inspectBackup(root, { metadataOnly = false, requireMedia = true } = {}) {
  const files = Object.create(null);
  async function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(dir, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (entry.name.startsWith(databaseName + '-')) throw new Error('Unfinished SQLite journal. Stop the writer and recover the database before copying.');
      if (entry.isSymbolicLink()) throw new Error('Backup contains a symlink');
      if (entry.name.startsWith('.incoming-') || entry.name.endsWith('.tmp')) throw new Error('Backup contains unfinished writes; stop the service before copying');
      if (metadataOnly && mediaFolders.has(relative)) {
        if (!entry.isDirectory()) throw new Error('Invalid media directory');
        continue;
      }
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) {
        if (metadataOnly && relative !== databaseName && !entry.name.endsWith('.json')) {
          throw new Error('Unknown file outside media directories. Review before backing up metadata.');
        }
        const hash = createHash('sha256');
        for await (const chunk of fs.createReadStream(absolute)) hash.update(chunk);
        files[relative] = hash.digest('hex');
        if (entry.name.endsWith('.json')) JSON.parse(fs.readFileSync(absolute, 'utf8'));
      } else throw new Error('Unsupported backup entry');
    }
  }
  await walk(root);
  const records = readStoredRecords(root, false);
  if (!Array.isArray(records)) throw new Error('Invalid archive metadata');
  const ids = new Set();
  for (const record of records) {
    if (typeof record.id !== 'string' || ids.has(record.id)) throw new Error('Missing or duplicate recording ID');
    ids.add(record.id);
    for (const [folder, id] of [['uploads', record.id], ['stems', record.stems?.id]]) {
      if (id === undefined) continue;
      if (typeof id !== 'string' || !id || id.includes('..') || /[/\\]/.test(id)) throw new Error('Missing or unsafe recording/attachment reference');
      if (metadataOnly && !requireMedia) continue;
      const exists = metadataOnly
        ? fs.lstatSync(path.join(root, folder, id), { throwIfNoEntry: false })?.isFile()
        : files[`${folder}/${id}`];
      if (!exists) throw new Error('Missing or unsafe recording/attachment reference');
    }
  }
  if (metadataOnly) return { version: 2, scope: 'metadata', excluded: [...mediaFolders], recordings: records.length, files };
  return { version: 1, recordings: records.length, files };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [root, mode, manifestPath] = process.argv.slice(2);
    if (!root || !['--record', '--check'].includes(mode) || !manifestPath) throw new Error('Usage: node scripts/verify-backup.mjs STORAGE --record|--check MANIFEST_OUTSIDE_STORAGE');
    const relative = path.relative(path.resolve(root), path.resolve(manifestPath));
    if (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) throw new Error('Keep the manifest outside storage');
    const expected = mode === '--check' ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
    const metadataOnly = expected?.version === 2 && expected.scope === 'metadata';
    const manifest = await inspectBackup(path.resolve(root), { metadataOnly, requireMedia: false });
    if (mode === '--record') fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    else {
      if (JSON.stringify(expected) !== JSON.stringify(manifest)) throw new Error('Backup differs from the recorded manifest');
    }
    console.log(`Verified ${metadataOnly ? 'metadata only for ' : ''}${manifest.recordings} recordings and ${Object.keys(manifest.files).length} files.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
