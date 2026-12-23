#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fflate = require('../vendor/fflate.js');

const repoRoot = path.resolve(__dirname, '..');
const distDir = path.join(repoRoot, 'dist');
const releaseDir = path.join(repoRoot, 'release');
const includePaths = ['manifest.json', 'popup.html', 'changelog.html', 'CHANGELOG.md', 'LICENSE', 'src', 'icons', 'vendor'];
// 固定本地时间，DOS 时间字段在各时区一致，重复打包结果可复现
const FIXED_MTIME = new Date(2000, 0, 1, 0, 0, 0);
const SOURCES = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net', 'raw.githubusercontent.com'];
const TEXT_EXTENSIONS = ['.js', '.json', '.html', '.md', '.svg', '.txt', '.css'];
const TEXT_FILENAMES = ['license'];

function normalizeLineEndings(name, bytes) {
  const lower = name.toLowerCase();
  if (!TEXT_FILENAMES.includes(lower) && !TEXT_EXTENSIONS.some(ext => lower.endsWith(ext))) return bytes;
  const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(text, 'utf8');
}

function readText(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8').replace(/^\uFEFF/, '');
}

function readChangelog() {
  const notes = [];
  let inLatest = false;
  let header = null;
  for (const line of readText('CHANGELOG.md').split(/\r?\n/)) {
    const heading = /^##\s+v?([\d.]+)\s*\(/.exec(line);
    if (heading) {
      if (inLatest) break;
      header = heading[1];
      inLatest = true;
      continue;
    }
    const item = /^\s*[-*]\s+(.+)$/.exec(line);
    if (inLatest && item) notes.push(item[1].trim());
  }
  return { header, notes };
}

function collectFiles(relativePath) {
  const source = path.join(repoRoot, relativePath);
  if (fs.statSync(source).isFile()) return [[relativePath, normalizeLineEndings(relativePath, fs.readFileSync(source))]];
  const entries = fs.readdirSync(source, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  for (const entry of entries) {
    const child = relativePath + '/' + entry.name;
    if (entry.isDirectory()) files.push(...collectFiles(child));
    else if (entry.isFile()) files.push([child, normalizeLineEndings(child, fs.readFileSync(path.join(repoRoot, child)))]);
  }
  return files;
}

function buildZip(files) {
  const input = {};
  for (const [name, bytes] of files) {
    input[name] = [new Uint8Array(bytes), { mtime: FIXED_MTIME, level: 6 }];
  }
  return Buffer.from(fflate.zipSync(input));
}

function buildReleaseNotes(version, zipName, digest, notes) {
  return [
    '## 更新内容',
    '',
    ...notes.map(note => '- ' + note),
    '',
    '## 安装',
    '',
    '下载 `' + zipName + '`，解压到任意目录（压缩包内即扩展文件本身，无顶层文件夹），在 Chrome 或 Edge 的扩展管理页加载该目录。',
    '',
    'SHA-256：`' + digest + '`',
    '',
    '已安装在线更新版时，可在扩展内检查更新；若目录授权失效，需要重新选择实际加载的扩展目录。',
    ''
  ].join('\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const manifest = JSON.parse(readText('manifest.json'));
  const version = manifest.version;
  if (typeof version !== 'string' || !/^\d+(?:\.\d+)*$/.test(version)) {
    throw new Error('manifest.json 缺少合法的 version');
  }
  const { header, notes } = readChangelog();
  if (header !== version) {
    throw new Error('CHANGELOG.md 顶部版本（' + header + '）与 manifest.json 版本（' + version + '）不一致');
  }
  if (notes.length === 0) {
    throw new Error('CHANGELOG.md 顶部 ' + version + ' 缺少更新条目');
  }
  const files = [];
  for (const relativePath of includePaths) {
    if (!fs.existsSync(path.join(repoRoot, relativePath))) throw new Error('Required package path is missing: ' + relativePath);
    files.push(...collectFiles(relativePath));
  }
  const zip = buildZip(files);
  const digest = crypto.createHash('sha256').update(zip).digest('hex');
  if (checkOnly) {
    console.log('OK v' + version + ': ' + zip.length + ' bytes, ' + files.length + ' files, sha256 ' + digest);
    return;
  }
  const zipName = 'italent-attendance-tools-v' + version + '.zip';
  const packageUrl = 'release/' + zipName;
  const sources = SOURCES.map(host => host === 'raw.githubusercontent.com'
    ? 'https://raw.githubusercontent.com/Kang-Yang/italent-attendance-tools/master/' + packageUrl
    : 'https://' + host + '/gh/Kang-Yang/italent-attendance-tools@master/' + packageUrl);
  const latest = { version, packageUrl, sha256: digest, notes, sources };
  const latestJson = JSON.stringify(latest, null, 2) + '\n';

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, zipName), zip);
  fs.writeFileSync(path.join(distDir, 'latest.json'), latestJson);
  fs.writeFileSync(path.join(distDir, 'release-notes.md'), buildReleaseNotes(version, zipName, digest, notes));

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(path.join(releaseDir, zipName), zip);
  for (const name of fs.readdirSync(releaseDir)) {
    if (name !== zipName && /^italent-attendance-tools-v.*\.zip$/.test(name)) {
      fs.rmSync(path.join(releaseDir, name), { force: true });
    }
  }
  fs.writeFileSync(path.join(releaseDir, 'latest.json'), latestJson);

  console.log('Package created: ' + path.join(distDir, zipName));
  console.log('Release zip synced: ' + path.join(releaseDir, zipName));
  console.log('latest.json updated: ' + path.join(releaseDir, 'latest.json'));
  console.log('sha256: ' + digest + ' (' + zip.length + ' bytes, ' + files.length + ' files)');
}

main();
