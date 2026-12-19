/* eslint-disable @typescript-eslint/no-require-imports */
// Disposable rating edits only. Run with Node 24 from the project root.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (name, parent, ...rest) { return resolve.call(this, name.startsWith('@/') ? path.join(root, name.slice(2)) : name, parent, ...rest); };
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-benchmark-'));
process.env.ARCHIVE_STORAGE_DIR = scratch;
const auth = require('../lib/auth.ts');
auth.getSessionUser = () => ({ id: 'adam', isAdmin: true });
const { PUT } = require('../app/api/files/[id]/rating/route.ts');
const { NextRequest } = require('next/server');
const { createDatabase } = require('../lib/archive-db.mjs');
const { recordingStore } = require('../lib/recordings.ts');
const waveformPeaks = [Array.from({ length: 4000 }, (_, i) => Number(Math.sin(i).toFixed(4)))];
const rows = Array.from({ length: 1000 }, (_, i) => ({ id: i + '.wav', name: 'Test ' + i, waveformPeaks }));
const id = rows[500].id;
async function measure(mode) {
  const dir = path.join(scratch, mode);
  fs.mkdirSync(dir);
  process.env.ARCHIVE_STORAGE_DIR = dir;
  process.env.ARCHIVE_STORAGE_FORMAT = mode;
  if (mode === 'sqlite') createDatabase(dir, rows);
  else fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(rows));
  const times = [];
  for (let i = 0; i <= 9; i++) {
    const rating = i % 5 + 1;
    const request = new NextRequest('http://localhost/api/files/' + id + '/rating', {
      method: 'PUT', body: JSON.stringify({ rating }),
    });
    const start = performance.now();
    const response = await PUT(request, { params: Promise.resolve({ id }) });
    if (i) times.push(performance.now() - start);
    if (!response.ok || (await response.json()).ratings.adam !== rating) throw new Error('Rating failed');
  }
  console.log(mode, 'median ms', times.sort((a,b) => a-b)[4].toFixed(2));
}
(async () => {
  try {
    await measure('json');
    await measure('sqlite');
  } finally {
    recordingStore()?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
})();
