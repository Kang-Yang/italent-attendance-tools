const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const sandboxRoot = path.join(repoRoot, 'dist', 'local-update-test');
const feedDir = path.join(sandboxRoot, 'feed');
const releaseDir = path.join(repoRoot, 'release');
const port = Number(process.env.PORT || 8123);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
const origin = `http://127.0.0.1:${port}`;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

const latest = readJson(path.join(releaseDir, 'latest.json'));
const zipName = 'italent-attendance-tools-v' + latest.version + '.zip';
const zipSrc = path.join(releaseDir, zipName);
if (!fs.existsSync(zipSrc)) throw new Error('release zip not found: ' + zipSrc);

function assertInsideSandbox(target) {
  const relative = path.relative(sandboxRoot, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('path outside sandbox');
}
if (!fs.existsSync(sandboxRoot) || !fs.existsSync(feedDir)) {
  throw new Error('run scripts/dev_local_update_prepare.js first');
}
const feedReleaseDir = path.join(feedDir, 'release');
for (const directory of [sandboxRoot, feedDir]) {
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('sandbox path must not be a symbolic link');
}
if (fs.existsSync(feedReleaseDir)) {
  const relative = path.relative(sandboxRoot, feedReleaseDir);
  if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || fs.lstatSync(feedReleaseDir).isSymbolicLink()) {
    throw new Error('feed release outside sandbox');
  }
  for (const name of fs.readdirSync(feedReleaseDir)) {
    if (!name.endsWith('.zip') || name === zipName) continue;
    const staleZip = path.join(feedReleaseDir, name);
    if (!fs.lstatSync(staleZip).isFile()) continue;
    const staleRelative = path.relative(sandboxRoot, staleZip);
    if (!staleRelative || staleRelative.startsWith('..' + path.sep) || path.isAbsolute(staleRelative)) {
      throw new Error('stale zip outside sandbox');
    }
    fs.rmSync(staleZip);
  }
}
fs.mkdirSync(feedReleaseDir, { recursive: true });
fs.copyFileSync(zipSrc, path.join(feedReleaseDir, zipName));

const sha = crypto.createHash('sha256').update(fs.readFileSync(zipSrc)).digest('hex');
const feedLatest = {
  version: latest.version,
  packageUrl: 'release/' + zipName,
  sha256: sha,
  notes: latest.notes || [],
  sources: [origin + '/release/' + zipName]
};
fs.writeFileSync(path.join(feedDir, 'release', 'latest.json'), JSON.stringify(feedLatest, null, 2) + '\n');
console.log('feed ready: version ' + latest.version + ', zip ' + zipName + ', sha256 ' + sha);