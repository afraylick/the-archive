/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('deployment guard refuses missing mounts, credentials and missing audio', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'songie-preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const check = () => spawnSync(process.execPath, ['scripts/check-existing.mjs', '--full'], {
    env: { ARCHIVE_AUTH_SECRET: 'test-only', ARCHIVE_STORAGE_DIR: root, ARCHIVE_ALLOWED_HOSTS: 'test.local' },
  }).status;
  assert.equal(check(), 1);
  assert.deepEqual(fs.readdirSync(root), []);
  fs.mkdirSync(path.join(root, 'uploads'));
  fs.writeFileSync(path.join(root, 'data.json'), '[{"id":"a.wav","ratings":{"adam":4}}]');
  assert.equal(check(), 1);
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify({ adam: 'a'.repeat(43) }));
  assert.equal(check(), 1);
  fs.writeFileSync(path.join(root, 'uploads', 'a.wav'), 'audio');
  assert.equal(check(), 0);
});

test('updater snapshots ratings and split credentials without media, and rejects missing media', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'songie-snapshot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ARCHIVE_STORAGE_DIR: path.join(dir, 'archive'), ARCHIVE_LEGACY_AUTH_DIR: path.join(dir, 'legacy'),
    ARCHIVE_AUTH_SECRET: 'test-only', ARCHIVE_ALLOWED_HOSTS: 'test.local' };
  const dest = path.join(dir, 'backups');
  const run = () => spawnSync(process.execPath, ['scripts/backup-existing.mjs', dest, '--read-only'], { env }).status;
  fs.mkdirSync(dest);
  fs.mkdirSync(env.ARCHIVE_LEGACY_AUTH_DIR);
  fs.mkdirSync(path.join(env.ARCHIVE_STORAGE_DIR, 'uploads'), { recursive: true });
  const user = JSON.stringify({ adam: 'a'.repeat(43) });
  const records = '[{"id":"song.wav","ratings":{"adam":4}}]';
  fs.writeFileSync(path.join(env.ARCHIVE_LEGACY_AUTH_DIR, 'users.json'), user);
  fs.writeFileSync(path.join(env.ARCHIVE_STORAGE_DIR, 'data.json'), records);
  assert.equal(run(), 1);
  fs.writeFileSync(path.join(env.ARCHIVE_STORAGE_DIR, 'uploads/song.wav'), 'audio');
  assert.equal(run(), 0);
  const complete = fs.readdirSync(dest).filter(name => !name.startsWith('.'));
  assert.equal(complete.length, 1);
  const snapshot = path.join(dest, complete[0]);
  assert.equal(fs.readFileSync(path.join(snapshot, 'data/data.json'), 'utf8'), records);
  assert.equal(fs.readFileSync(path.join(snapshot, 'legacy/users.json'), 'utf8'), user);
  assert.ok(!fs.existsSync(path.join(snapshot, 'data/uploads')));
  assert.equal(fs.readFileSync(path.join(env.ARCHIVE_STORAGE_DIR, 'uploads/song.wav'), 'utf8'), 'audio');
  const manifest = path.join(snapshot, 'manifest.json');
  assert.equal(JSON.parse(fs.readFileSync(manifest)).scope, 'metadata');
  const verify = () => spawnSync(process.execPath, ['scripts/verify-backup.mjs', path.join(snapshot, 'data'), '--check', manifest]).status;
  assert.equal(verify(), 0);
  fs.writeFileSync(path.join(snapshot, 'data/data.json'), '[]');
  assert.equal(verify(), 1);
});

test('backup rotation keeps ten verified snapshots and skips corrupt, pending, linked and full backups', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'songie-rotation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source');
  const dest = path.join(dir, 'backups');
  fs.mkdirSync(dest);
  fs.mkdirSync(path.join(source, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(source, 'uploads', 'a.wav'), 'audio');
  fs.writeFileSync(path.join(source, 'users.json'), '{"adam":"fixture"}');
  fs.writeFileSync(path.join(source, 'data.json'), '[{"id":"a.wav"}]');
  const run = () => spawnSync(process.execPath, ['scripts/backup-existing.mjs', dest, '--read-only'], {
    env: { ARCHIVE_STORAGE_DIR: source, ARCHIVE_AUTH_SECRET: 'fixture', ARCHIVE_ALLOWED_HOSTS: 'test' },
  }).status;
  assert.equal(run(), 0);
  const fresh = path.join(dest, fs.readdirSync(dest)[0]);
  const snapshot = n => path.join(dest, 'metadata-2000-01-01T00:00:00.' + String(n).padStart(3,'0') + 'Z-abcdef');
  for (let i = 0; i < 12; i++) fs.cpSync(fresh, snapshot(i), { recursive: true });
  fs.mkdirSync(path.join(snapshot(0), 'data/uploads'));
  fs.writeFileSync(path.join(snapshot(11), 'data/data.json'), '[]');
  fs.symlinkSync(fresh, snapshot(12));
  for (const name of ['.pending-abc123', '2026-01-01T00:00:00.000Z-abcdef']) fs.mkdirSync(path.join(dest, name));
  fs.renameSync(path.join(source, 'uploads/a.wav'), path.join(source, 'uploads/b.wav'));
  assert.equal(run(), 1);
  assert.ok(fs.existsSync(snapshot(1)));
  fs.renameSync(path.join(source, 'uploads/b.wav'), path.join(source, 'uploads/a.wav'));
  assert.equal(run(), 0);
  for (const i of [1, 2]) assert.ok(!fs.existsSync(snapshot(i)));
  for (const i of [0, 3, 10, 11, 12]) assert.ok(fs.existsSync(snapshot(i)));
  assert.equal(fs.readdirSync(dest).length, 15);
});
