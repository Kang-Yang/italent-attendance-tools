const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const sandboxRoot = path.join(repoRoot, 'dist', 'local-update-test');
const extDir = path.join(sandboxRoot, 'extension');
const updaterPath = path.join(extDir, 'src', 'updater.js');
const port = Number(process.env.PORT || 8123);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
const origin = `http://127.0.0.1:${port}`;
const originalUpdater = fs.readFileSync(path.join(repoRoot, 'src', 'updater.js'), 'utf8');
const isReal = (pathname) => { const relative = path.relative(repoRoot, pathname); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative); };
if (!isReal(extDir) || !fs.existsSync(extDir) || !isReal(updaterPath) || !isReal(path.join(extDir, 'manifest.json')) || fs.lstatSync(path.join(extDir, 'manifest.json')).isSymbolicLink()) throw new Error('sandbox extension is missing or invalid');

const marker = '(function initExtUpdater(global) {';
if (!originalUpdater.includes(marker)) throw new Error('marker not found');
const feed = JSON.parse(fs.readFileSync(path.join(sandboxRoot, 'feed', 'release', 'latest.json'), 'utf8'));
if (!(feed.sources && feed.sources[0] === origin + '/release/' + path.basename(feed.packageUrl))) {
  throw new Error('local feed is not ready for the selected port');
}
const assignment = `\n  global.__ITALENT_UPDATER_TEST__ = { baseUrl: '${origin}' };`;
const sandboxUpdater = originalUpdater.replace(marker, marker + assignment);
if (sandboxUpdater !== originalUpdater) fs.writeFileSync(updaterPath, sandboxUpdater);

const manifestPath = path.join(extDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const realManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'manifest.json'), 'utf8'));
const realVersion = realManifest.version;
const parts = realVersion.split('.').map(Number);
parts[2] = Math.max(0, parts[2] - 1);
const oldVersion = parts.join('.');
const permissions = realManifest.host_permissions || [];
for (let index = manifest.host_permissions.length - 1; index >= 0; index -= 1) {
  if (!permissions.includes(manifest.host_permissions[index])) manifest.host_permissions.splice(index, 1);
}
manifest.host_permissions = [...permissions, origin + '/*'];
manifest.version = oldVersion;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(extDir, '.dev-local-update.js'), JSON.stringify({ targetVersion: realVersion, port }) + '\n');
console.log('sandbox updater -> ' + origin);
