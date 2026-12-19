// Called under the updater lock after the new release passed its health check.
// Only retire releases we actually saw serving the site, never arbitrary builds.
import fs from 'node:fs';
import path from 'node:path';

const [previous, active] = process.argv.slice(2);
const base = process.cwd();
const releases = path.join(base, 'releases');
const current = () => fs.realpathSync(path.join(base, 'current'));
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const marker = '.songie-retired';
const keepPrevious = 2;

function managed(dir) {
  const name = path.basename(dir);
  if (!/^[a-f0-9]{12}\.[a-zA-Z0-9]{8}$/.test(name) || !stat(dir)?.isDirectory()) return false;
  const revision = path.join(dir, '.revision');
  if (!stat(revision)?.isFile() || !stat(path.join(dir, 'update.sh'))?.isFile()) return false;
  const sha = fs.readFileSync(revision, 'utf8').trim();
  return /^[a-f0-9]{40}$/.test(sha) && name.startsWith(sha.slice(0, 12)) &&
    !stat(path.join(dir, 'data')) && !stat(path.join(dir, '.git'));
}

if (fs.realpathSync(releases) !== releases || path.dirname(previous) !== releases ||
    path.dirname(active) !== releases || current() !== active || previous === active) {
  throw new Error('Unexpected release paths. Skipping cleanup.');
}
if (managed(previous)) {
  const file = path.join(previous, marker);
  if (!stat(file)) fs.writeFileSync(file, path.basename(previous), { flag: 'wx', mode: 0o600 });
  else if (stat(file).isFile()) fs.utimesSync(file, new Date(), new Date());
}

const retired = [];
for (const name of fs.readdirSync(releases)) {
  const dir = path.join(releases, name);
  if (dir === active || dir === previous || !managed(dir)) continue;
  const file = path.join(dir, marker);
  const info = stat(file);
  if (info?.isFile() && fs.readFileSync(file, 'utf8') === name) retired.push({ dir, time: info.mtimeMs });
}
retired.sort((a, b) => b.time - a.time);
for (const { dir } of retired.slice(keepPrevious - 1)) {
  if (current() !== active) throw new Error('Active release changed. Stopping cleanup.');
  fs.rmSync(dir, { recursive: true });
  console.log('Removed retired release', dir);
}
