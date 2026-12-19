import { createDatabase } from '../lib/archive-db.mjs';
// Exercise the built Next server with a fake archive and both proxy Host values.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'songie-smoke-'));
createDatabase(root, []);
const hosts = ['192.168.3.30', 'archive.cineaf.com'];
const passcode = randomBytes(24).toString('hex');
const port = 39741;
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'production', ARCHIVE_STORAGE_DIR: root, ARCHIVE_STORAGE_FORMAT: 'sqlite', ARCHIVE_LEGACY_AUTH_DIR: '',
    ARCHIVE_AUTH_SECRET: randomBytes(48).toString('hex'), ARCHIVE_ACCOUNT_CODES: JSON.stringify({ adam: passcode }),
    ARCHIVE_ALLOWED_HOSTS: hosts.join(',') },
});
const exited = once(server, 'exit');
function request(host, url, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET',
      headers: { host, 'x-forwarded-proto': 'https', ...headers }, signal: AbortSignal.timeout(5000) }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
try {
  for (let i = 0; i < 100; i++) {
    await delay(100);
    assert.equal(server.exitCode, null);
    if (await request(hosts[0], '/login').catch(() => null)) break;
  }
  assert.equal((await request('wrong.example', '/login')).status, 403);
  for (const host of hosts) {
    const redirect = await request(host, '/manage');
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.location, 'https://' + host + '/login?next=%2Fmanage');
    assert.equal((await request(host, '/api/files')).status, 401);
    const headers = { 'content-type': 'application/json', origin: 'https://' + host };
    assert.equal((await request(host, '/api/session', { ...headers, origin: 'https://other.example' }, '{}')).status, 403);
    const login = await request(host, '/api/session', headers, JSON.stringify({ passcode }));
    assert.equal(login.status, 200);
    const session = login.headers['set-cookie'][0];
    assert.match(session, /Secure/i);
    assert.match(session, /HttpOnly/i);
    const cookie = session.split(';')[0];
    const library = await request(host, '/api/files?view=metadata', { cookie });
    assert.equal(library.status, 200);
    assert.match(library.headers['cache-control'], /no-store/);
    assert.deepEqual(JSON.parse(library.text), []);
    assert.equal((await request(host, '/', { cookie })).status, 200);
    console.log('Production proxy checks passed for', host);
  }
} finally {
  server.kill();
  await exited;
  fs.rmSync(root, { recursive: true, force: true });
}
