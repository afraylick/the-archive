// Offline, copy-only conversion. The service must be stopped or the input
// must be a verified snapshot. Never replace the source or an existing target.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createDatabase, databaseName, markerName, storageFormat } from '../lib/archive-db.mjs';
import { inspectBackup, readStoredRecords } from './verify-backup.mjs';

const metadata = new Set(['data.json', databaseName, markerName]);
const otherFiles = manifest => Object.fromEntries(Object.entries(manifest.files).filter(([file]) => !metadata.has(file)));

export async function convertStorage(mode, input, output) {
  if (!['sqlite', 'json'].includes(mode) || !input || !output) {
    throw new Error('Usage: node scripts/convert-storage.mjs sqlite|json EXISTING_SOURCE NEW_DIRECTORY');
  }
  const root = fs.realpathSync(input);
  const parent = fs.realpathSync(path.dirname(path.resolve(output)));
  const dest = path.join(parent, path.basename(path.resolve(output)));
  if (dest === root || dest.startsWith(root + path.sep)) throw new Error('Destination must be outside source');
  if (fs.existsSync(dest)) throw new Error('Destination already exists');
  if (storageFormat(root) === mode) throw new Error('Source is already in the requested format');
  const original = await inspectBackup(root);
  const records = readStoredRecords(root);
  const pending = fs.mkdtempSync(path.join(parent, '.pending-conversion-'));
  for (const entry of fs.readdirSync(root)) {
    if (!metadata.has(entry)) fs.cpSync(path.join(root, entry), path.join(pending, entry), {
      recursive: true, force: false, errorOnExist: true, mode: fs.constants.COPYFILE_FICLONE,
    });
  }
  if (mode === 'sqlite') createDatabase(pending, records);
  else fs.writeFileSync(path.join(pending, 'data.json'), JSON.stringify(records), { mode: 0o600, flag: 'wx' });

  const converted = await inspectBackup(pending);
  if (!isDeepStrictEqual(records, readStoredRecords(pending)) ||
      !isDeepStrictEqual(otherFiles(original), otherFiles(converted))) throw new Error('Archive conversion did not match the source');
  // A second source scan catches edits during the copy, including sidecars.
  if (!isDeepStrictEqual(original, await inspectBackup(root))) throw new Error('Source changed during conversion');
  if (fs.existsSync(dest)) throw new Error('Destination appeared during conversion');
  fs.renameSync(pending, dest);
  return { format: mode, recordings: records.length, filesVerified: Object.keys(otherFiles(original)).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.umask(0o077);
  try { console.log(await convertStorage(...process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
