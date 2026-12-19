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
