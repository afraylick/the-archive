/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createDatabase, openDatabase, storageFormat } = require('../lib/archive-db.mjs');

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'songie-db-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const row = { id: 'one.wav', ratings: { adam: 4, member: 2 }, waveformPeaks: [[0.1, -0.5]], likedBy: ['member'] };

test('offline migration, verified backup and reverse export include post-cutover ratings', async t => {
  const { convertStorage } = await import('../scripts/convert-storage.mjs');
  const root = scratch(t);
  const source = path.join(root, 'input');
  const target = path.join(root, 'database');
  const dest = path.join(root, 'export');
  const rows = [row, { id: 'two.wav', projectId: row.id, trashedAt: '2025', stems: { id: 'two.zip' } }];
  for (const name of ['uploads', 'stems']) fs.mkdirSync(path.join(source, name), { recursive: true });
  for (const file of ['uploads/one.wav', 'uploads/two.wav', 'stems/two.zip']) fs.writeFileSync(path.join(source, file), Buffer.from([0,255,1]));
  fs.writeFileSync(path.join(source, 'data.json'), JSON.stringify(rows));
  fs.writeFileSync(path.join(source, 'users.json'), '{"adam":"fixture"}');
  await assert.rejects(convertStorage('sqlite', source, path.join(source, 'bad')), /outside/);
  await convertStorage('sqlite', source, target);
  await assert.rejects(convertStorage('sqlite', source, target), /exists/);
  const db = openDatabase(target);
  try {
    assert.deepEqual(db.records('full'), rows);
    const edit = db.read(row.id);
    edit.ratings.member = 5;
    db.save([edit], { id: row.id });
  } finally { db.close(); }
  const backups = path.join(root, 'backups');
  fs.mkdirSync(backups);
  fs.mkdirSync(path.join(target, 'transcoded'));
  fs.writeFileSync(path.join(target, 'transcoded', 'audio.mp3'), 'cache');
  const backup = () => execFileSync(process.execPath, ['scripts/backup-existing.mjs', backups, '--read-only'], {
    stdio: 'pipe', env: { ARCHIVE_STORAGE_DIR: target, ARCHIVE_STORAGE_FORMAT: 'sqlite', ARCHIVE_ALLOWED_HOSTS: 'test', ARCHIVE_AUTH_SECRET: 'fixture-secret' },
  });
  const stem = path.join(target, 'stems/two.zip');
  fs.renameSync(stem, stem + '.missing');
  assert.throws(backup, /Missing or unsafe/);
  fs.renameSync(stem + '.missing', stem);
  backup();
  const snapshot = path.join(backups, fs.readdirSync(backups)[0], 'data');
  assert.deepEqual(fs.readdirSync(snapshot).sort(), ['recordings.sqlite', 'storage-format.json', 'users.json']);
  // Restore from two independent sources before checking every reference.
  const restored = path.join(root, 'restored');
  fs.cpSync(snapshot, restored, { recursive: true });
  for (const folder of ['uploads', 'stems']) {
    fs.cpSync(path.join(source, folder), path.join(restored, folder), { recursive: true });
  }
  await convertStorage('json', restored, dest);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(source, 'data.json'))), rows);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, 'data.json'))), [{ ...row, ratings: { adam: 4, member: 5 } }, rows[1]]);
  assert.deepEqual(fs.readFileSync(path.join(dest, 'users.json')), fs.readFileSync(path.join(source, 'users.json')));
  fs.writeFileSync(path.join(target, 'recordings.sqlite-journal'), 'unfinished');
  await assert.rejects(convertStorage('json', target, path.join(root, 'unsafe')), /journal/);
});

test('SQLite rolls back partial batches and removes samples only on explicit removal or deletion', t => {
  const root = scratch(t);
  createDatabase(root, [row]);
  const db = openDatabase(root);
  try {
    const revision = db.revision();
    assert.throws(() => db.save([{ ...row, likedBy: [] }, row]), /Duplicate/);
    assert.equal(db.revision(), revision);
    assert.deepEqual(db.records('full'), [row]);
    db.save([{ id: 'second' }], { append: true });
    assert.throws(() => db.save([row], { append: true }), /Duplicate/);
    db.save(db.records());
    assert.deepEqual(db.waveform(row.id), row.waveformPeaks);
    db.save([{ id: 'second' }]);
    assert.equal(db.waveform(row.id), undefined);
    db.verify();
  } finally { db.close(); }
  fs.writeFileSync(path.join(root, 'data.json'), '[]');
  assert.throws(() => storageFormat(root), /mixed/);
  fs.unlinkSync(path.join(root, 'data.json'));
  fs.unlinkSync(path.join(root, 'recordings.sqlite'));
  assert.throws(() => openDatabase(root), /Incomplete/);
});
