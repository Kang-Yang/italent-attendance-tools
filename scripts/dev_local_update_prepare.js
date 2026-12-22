const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const sandboxRoot = path.join(repoRoot, 'dist', 'local-update-test');
const extDir = path.join(sandboxRoot, 'extension');
const feedDir = path.join(sandboxRoot, 'feed');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

const include = ['manifest.json', 'popup.html', 'changelog.html', 'CHANGELOG.md', 'LICENSE', 'src', 'icons', 'vendor'];

fs.mkdirSync(extDir, { recursive: true });
fs.mkdirSync(feedDir, { recursive: true });

for (const rel of include) {
  const from = path.join(repoRoot, rel);
  if (!fs.existsSync(from)) throw new Error('missing ' + rel);
  const to = path.join(extDir, rel);
  if (fs.statSync(from).isDirectory()) copyDir(from, to);
  else fs.copyFileSync(from, to);
}

const manifestPath = path.join(extDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const realVersion = manifest.version;
const parts = realVersion.split('.').map(Number);
parts[2] = Math.max(0, parts[2] - 1);
const oldVersion = parts.join('.');
manifest.version = oldVersion;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log('sandbox extension version: ' + oldVersion + ' (real ' + realVersion + ')');
