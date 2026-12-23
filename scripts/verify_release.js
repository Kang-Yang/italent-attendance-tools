#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fflate = require('../vendor/fflate.js');

const repoRoot = path.resolve(__dirname, '..');
const releaseDir = path.join(repoRoot, 'release');
const includePaths = ['manifest.json', 'popup.html', 'changelog.html', 'CHANGELOG.md', 'LICENSE', 'src', 'icons', 'vendor'];
const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;

function readText(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8').replace(/^\uFEFF/, '');
}

function fail(message) {
  console.error('FAIL ' + message);
  process.exit(1);
}

function pass(message) {
  console.log('PASS ' + message);
}

function parseArgs(argv) {
  const options = {
    tag: null,
    sourceOnly: argv.includes('--source-only'),
    artifactsOnly: argv.includes('--artifacts-only')
  };
  const index = argv.indexOf('--tag');
  if (index >= 0) {
    if (!argv[index + 1]) fail('--tag 需要版本号参数');
    options.tag = argv[index + 1].replace(/^v/, '');
  }
  return options;
}

function listIncludedFiles(relativePath) {
  const source = path.join(repoRoot, relativePath);
  if (fs.statSync(source).isFile()) return [relativePath];
  const result = [];
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const child = relativePath + '/' + entry.name;
    if (entry.isDirectory()) result.push(...listIncludedFiles(child));
    else if (entry.isFile()) result.push(child);
  }
  return result.sort();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(readText('manifest.json'));
  const version = manifest.version;
  if (typeof version !== 'string' || !/^\d+(?:\.\d+)*$/.test(version)) fail('manifest.json 缺少合法的 version');
  pass('manifest.json version = ' + version);

  if (options.tag !== null) {
    if (options.tag !== version) fail('tag 版本（' + options.tag + '）与 manifest.json 版本（' + version + '）不一致');
    pass('tag 版本与 manifest.json 一致（' + options.tag + '）');
  }

  const topHeading = readText('CHANGELOG.md').split(/\r?\n/).find(line => /^##\s+v?\d/.test(line)) || '';
  const heading = /^##\s+v?([\d.]+)\s*\(/.exec(topHeading);
  if (!heading || heading[1] !== version) fail('CHANGELOG.md 顶部版本与 manifest.json 不一致');
  pass('CHANGELOG.md 顶部版本与 manifest.json 一致');

  for (const relativePath of includePaths) {
    if (!fs.existsSync(path.join(repoRoot, relativePath))) fail('缺少打包路径：' + relativePath);
  }
  const expectedFiles = includePaths.flatMap(listIncludedFiles).sort();
  pass('打包包含的源码文件齐全（' + expectedFiles.length + ' 个）');

  if (options.sourceOnly) return;

  const zipName = 'italent-attendance-tools-v' + version + '.zip';
  const latestPath = path.join(releaseDir, 'latest.json');
  if (!fs.existsSync(latestPath)) fail('缺少 release/latest.json');
  let latest;
  try {
    latest = JSON.parse(readText('release/latest.json'));
  } catch (error) {
    fail('release/latest.json 无法解析');
  }
  if (options.artifactsOnly) {
    if (!/^\d+(?:\.\d+)*$/.test(String(latest.version || ''))) fail('release/latest.json 缺少合法的 version');
  }
  const expectedVersion = options.artifactsOnly ? latest.version : version;
  const expectedZipName = 'italent-attendance-tools-v' + expectedVersion + '.zip';
  if (latest.version !== expectedVersion) fail('release/latest.json 版本（' + latest.version + '）与 manifest.json 不一致');
  if (latest.packageUrl !== 'release/' + expectedZipName) fail('release/latest.json 的 packageUrl 不正确：' + latest.packageUrl);
  if (!/^[0-9a-f]{64}$/i.test(String(latest.sha256 || ''))) fail('release/latest.json 缺少有效的 sha256');
  const zipPath = path.join(releaseDir, expectedZipName);
  if (!fs.existsSync(zipPath)) fail('缺少安装包：release/' + expectedZipName);
  const zipBuffer = fs.readFileSync(zipPath);
  const digest = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  if (digest !== String(latest.sha256).toLowerCase()) fail('release/latest.json 的 sha256 与安装包不一致');
  pass('release/latest.json 的版本、路径、sha256 与安装包一致');

  let files;
  try {
    files = fflate.unzipSync(new Uint8Array(zipBuffer));
  } catch (error) {
    fail('安装包无法解压：' + error.message);
  }
  const names = Object.keys(files).sort();
  if (names.length === 0) fail('安装包为空');
  if (names.length > MAX_ZIP_ENTRIES) fail('安装包文件数量过多');
  if (!names.includes('manifest.json')) fail('安装包根目录缺少 manifest.json（疑似带顶层目录，旧版更新器无法正确写回）');
  pass('安装包为扁平结构（manifest.json 位于根目录）');
  if (options.artifactsOnly) {
    // 普通分支的 CI 只核对已提交的 release 产物自身是否自洽，不要求它与尚未发版的源码一致
    let packagedManifest;
    try {
      packagedManifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      fail('安装包内 manifest.json 无法解析');
    }
    if (packagedManifest.version !== latest.version) fail('安装包内 manifest.json 版本与版本清单不一致');
    pass('安装包内 manifest.json 版本与版本清单一致（' + packagedManifest.version + '）');
  } else {
    const extra = names.filter(name => !expectedFiles.includes(name));
    const missing = expectedFiles.filter(name => !names.includes(name));
    if (extra.length || missing.length) fail('安装包文件清单不一致：多余 ' + JSON.stringify(extra) + '，缺少 ' + JSON.stringify(missing));
    let totalBytes = 0;
    for (const name of names) {
      totalBytes += files[name].byteLength;
      // 忽略行尾差异（Windows 工作区为 CRLF，打包内容按仓库 LF 存储）
      const packaged = Buffer.from(files[name]).toString('utf8').replace(/\r\n/g, '\n');
      const source = fs.readFileSync(path.join(repoRoot, name), 'utf8').replace(/\r\n/g, '\n');
      if (packaged !== source) fail('安装包内容与源码不一致：' + name);
    }
    if (totalBytes > MAX_UNCOMPRESSED_BYTES) fail('安装包解压后超过大小限制');
    pass('安装包文件清单与内容均与源码一致');

    let packagedManifest;
    try {
      packagedManifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      fail('安装包内 manifest.json 无法解析');
    }
    if (packagedManifest.version !== version) fail('安装包内 manifest.json 版本与版本清单不一致');
    pass('安装包内 manifest.json 版本一致（' + packagedManifest.version + '）');
  }

  const stale = fs.readdirSync(releaseDir).filter(name => /^italent-attendance-tools-v.*\.zip$/.test(name) && name !== expectedZipName);
  if (stale.length) fail('release 目录残留旧版本安装包：' + stale.join(', '));
  pass('release 目录只保留当前版本安装包');
}

main();
