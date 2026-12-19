/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('Debian update flow with simulated service, build and network', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'songie-update-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const old = path.join(dir, 'releases/old');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(old, 'scripts'));
  fs.copyFileSync('scripts/prune-releases.mjs', path.join(old, 'scripts/prune-releases.mjs'));
  fs.copyFileSync('update.sh', path.join(old, 'update.sh'));
  fs.symlinkSync(old, path.join(dir, 'current'));
  function mock(name, script) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/bash\n' + script, { mode: 0o755 });
  }
  for (const name of ['flock', 'chgrp', 'setfacl', 'systemctl', 'sleep']) mock(name, 'exit 0');
  mock('git', 'if [[ "$3" == rev-parse ]]; then echo abc1230000000000000000000000000000000000; elif [[ "$3" == archive ]]; then /usr/bin/tar -cf - -C "$OLD" update.sh scripts; fi');
  mock('tar', '/usr/bin/tar "$@" && cd "$4" && mkdir -p scripts lib && touch lib/archive-db.mjs scripts/backup-existing.mjs scripts/smoke-production.mjs');
  mock('npm', 'if [[ "$FAIL" == build && "$*" == "run build" ]]; then echo "build output"; echo "compiler error" >&2; exit 23; fi');
  mock('sudo', 'echo "$*" >> "$LOG"; [[ "$FAIL" != backup || "$*" != *"start songie-backup.service" || "$1" != "-n" || "$2" == "-l" ]]');
  mock('curl', 'if [[ "$FAIL" == rollback ]]; then echo 503; elif [[ "$FAIL" == health && "$(readlink current)" != "$OLD" ]]; then echo 503; elif [[ "$*" == *api/files ]]; then echo 401; else echo \'{"user":null}\'; fi');
  mock('node', 'if [[ "$1" == -p ]]; then echo 24; else exec "$NODE" "$@"; fi');
  const log = path.join(dir, 'log');
  function run(failure, args = []) {
    return spawnSync('/bin/bash', ['./update.sh', ...args], { cwd: path.join(dir, 'current'),
      env: { PATH: bin + ':/usr/bin:/bin', OLD: old, NODE: process.execPath, LOG: log, FAIL: failure }, encoding: 'utf8' });
  }
  const current = () => fs.realpathSync(path.join(dir, 'current'));
  const logs = path.join(dir, 'logs/updates');
  const latest = path.join(logs, 'latest.log');
  const readLog = () => fs.readFileSync(latest, 'utf8');
  const build = run('build');
  assert.equal(build.status, 23, build.stdout + build.stderr);
  assert.match(build.stdout, /compiler error/);
  assert.match(readLog(), /build output\ncompiler error/);
  assert.match(readLog(), /FAILED during npm run build \(exit 23\)/);
  assert.doesNotMatch(readLog(), /Rollback|SUCCESS/);
  assert.equal(fs.statSync(logs).mode & 0o777, 0o700);
  assert.equal(fs.statSync(latest).mode & 0o777, 0o600);
  const first = fs.realpathSync(latest);
  const expired = path.join(logs, 'update-20000101T000000Z-ABCDEF');
  fs.writeFileSync(expired, 'expired');
  fs.utimesSync(expired, 0, 0);
  const dry = run('', ['--check']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(current(), old);
  assert.equal(fs.existsSync(expired), false);
  assert.notEqual(first, fs.realpathSync(latest));
  assert.match(readLog(), /Checks passed[\s\S]*SUCCESS/);
  assert.match(fs.readFileSync(first, 'utf8'), /compiler error/);
  assert.ok(!fs.existsSync(log));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'releases')), ['old']);
  for (const error of ['backup', 'health']) {
    const failed = run(error);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(readLog(), /Returning to/);
    assert.match(readLog(), error === 'backup' ? /FAILED during Verifying/ : /FAILED during Checking local API/);
    assert.match(readLog(), /Rollback succeeded/);
    assert.doesNotMatch(readLog(), /SUCCESS/);
    assert.equal(current(), old);
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'releases')), ['old']);
  assert.match(readLog(), /HTTP 503/);
  assert.equal(run('rollback').status, 1);
  assert.match(readLog(), /Rollback failed/);
  assert.equal(fs.readdirSync(path.join(dir, 'releases')).length, 2);
  assert.doesNotMatch(readLog(), /SUCCESS/);
  assert.equal(current(), old);
  const success = run('');
  assert.equal(success.status, 0, success.stderr);
  assert.notEqual(current(), old);
  assert.equal(fs.readFileSync(path.join(current(), '.revision'), 'utf8').trim(), 'abc1230000000000000000000000000000000000');
  assert.match(readLog(), /Updated to abc123[\s\S]*SUCCESS/);
  assert.match(run('').stdout, /Already current/);
  assert.match(readLog(), /Already current[\s\S]*SUCCESS/);
  assert.equal(fs.readdirSync(logs).filter(name => name.startsWith('update-')).length, 7);
});

test('only retired releases expire, preserving current, immediate rollback, next newest and manual copies', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'songie-retention-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const releases = path.join(dir, 'releases');
  const helper = path.resolve('scripts/prune-releases.mjs');
  function make(n, retired = true) {
    const sha = n.toString().repeat(40);
    const name = sha.slice(0, 12) + '.AbCd1234';
    const folder = path.join(releases, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, '.revision'), sha);
    fs.writeFileSync(path.join(folder, 'update.sh'), '');
    if (retired) {
      const marker = path.join(folder, '.songie-retired');
      fs.writeFileSync(marker, name);
      fs.utimesSync(marker, n, n);
    }
    return folder;
  }
  const active = make(1);
  const old = make(2, false);
  const expired = make(3);
  const second = make(4);
  const manual = make(5, false);
  const data = make(0);
  fs.mkdirSync(path.join(data, 'data'));
  const link = path.join(releases, 'abcdef123456.AbCd1234');
  fs.symlinkSync(expired, link);
  fs.symlinkSync(active, path.join(dir, 'current'));
  assert.notEqual(spawnSync(process.execPath, [helper, old, manual], { cwd: dir }).status, 0);
  assert.ok(fs.existsSync(expired));
  const run = spawnSync(process.execPath, [helper, old, active], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!fs.existsSync(expired));
  for (const file of [active, old, second, manual, data]) assert.ok(fs.existsSync(file));
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(old, '.songie-retired')));
});
