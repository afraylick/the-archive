import { databaseName, storageFormat, openDatabase } from '../lib/archive-db.mjs';
// Existing installations only. Refuse to initialize an empty or missing mount.
import fs from 'node:fs';
import path from 'node:path';
import { inspectBackup } from './verify-backup.mjs';

const { ARCHIVE_AUTH_SECRET: secret, ARCHIVE_STORAGE_DIR: root, ARCHIVE_LEGACY_AUTH_DIR: legacy,
  ARCHIVE_ALLOWED_HOSTS: hosts } = process.env;
if (!root || !path.isAbsolute(root) || !hosts?.trim()) throw new Error('Set absolute ARCHIVE_STORAGE_DIR and ARCHIVE_ALLOWED_HOSTS');
if (!secret?.trim() || ['REPLACE_WITH_EXISTING_VALUE', 'songie-local-dev-secret', 'replace-with-a-long-random-secret'].includes(secret.trim())) {
  throw new Error('Restore the existing production signing secret');
}
if (legacy && (!path.isAbsolute(legacy) || !fs.statSync(legacy).isDirectory())) throw new Error('Check legacy credential directory');
fs.accessSync(root, fs.constants.R_OK | fs.constants.X_OK | (process.argv.includes("--read-only") ? 0 : fs.constants.W_OK));
const mode = storageFormat(root);
if (process.env.ARCHIVE_STORAGE_FORMAT && mode !== process.env.ARCHIVE_STORAGE_FORMAT) throw new Error('Wrong recording storage format');
let count;
if (mode === 'sqlite') {
  const readOnly = process.argv.includes('--read-only');
  if (!readOnly) fs.accessSync(path.join(root, databaseName), fs.constants.W_OK);
  const db = openDatabase(root, readOnly);
  try { count = db.count(); } finally { db.close(); }
} else {
  const records = JSON.parse(fs.readFileSync(path.join(root, 'data.json'), 'utf8'));
  if (!Array.isArray(records) || !records.length) throw new Error('Expected an existing populated archive');
  count = records.length;
}
if (!count) throw new Error('Expected an existing populated archive');
if (!fs.statSync(path.join(root, 'uploads')).isDirectory()) throw new Error('Missing uploads');
const primary = path.join(root, 'users.json');
if (!fs.existsSync(primary) && (fs.existsSync(path.join(root, 'credentials-initialized.json')) || !legacy)) {
  throw new Error('Missing stored credentials. Check paths before starting.');
}
const passwords = JSON.parse(fs.readFileSync(fs.existsSync(primary) ? primary : path.join(legacy, 'users.json'), 'utf8'));
if (!passwords || typeof passwords !== 'object' || Array.isArray(passwords) || !Object.keys(passwords).length) {
  throw new Error('Expected stored passwords');
}
if (process.argv.includes('--full')) await inspectBackup(root);
console.log('Existing archive found:', mode, count, 'records including versions and trash.');
