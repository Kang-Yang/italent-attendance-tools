#!/usr/bin/env node
const crypto = require('node:crypto');

const MIRRORS = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'];
const RAW_HOST = 'raw.githubusercontent.com';
const REPO = 'gh/Kang-Yang/italent-attendance-tools@master';
const RAW_PREFIX = 'https://raw.githubusercontent.com/Kang-Yang/italent-attendance-tools/master/';
const API_PREFIX = 'https://api.github.com/repos/Kang-Yang/italent-attendance-tools/contents/';

function parseArgs(argv) {
  const options = { version: null, timeoutSeconds: 180, intervalSeconds: 5 };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--timeout') {
      options.timeoutSeconds = Number(argv[++index]) || options.timeoutSeconds;
    } else if (!options.version) {
      options.version = argv[index].replace(/^v/, '');
    }
  }
  if (!options.version) {
    console.error('用法: node scripts/wait_for_cdn.js <version> [--timeout 秒]');
    process.exit(1);
  }
  return options;
}

function manifestUrl(host, path) {
  if (host === RAW_HOST) return RAW_PREFIX + path;
  return 'https://' + host + '/' + REPO + '/' + path;
}

async function fetchManifest(host) {
  if (host === RAW_HOST) {
    // raw.githubusercontent.com 有约 5 分钟缓存，用 GitHub Contents API 读 master 最新内容
    const headers = { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'italent-release-check' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
    const response = await fetch(API_PREFIX + 'release/latest.json?ref=master', { headers });
    if (response.ok) return JSON.parse((await response.text()).replace(/^\uFEFF/, ''));
    // API 不可用时退回 raw（可能滞后最多约 5 分钟）
    console.error('GitHub API 读取 latest.json 失败: HTTP ' + response.status + ', 改用 raw');
  }
  const response = await fetch(manifestUrl(host, 'release/latest.json'));
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return JSON.parse((await response.text()).replace(/^\uFEFF/, ''));
}

async function checkHost(host, version, zipName) {
  try {
    const manifest = await fetchManifest(host);
    if (manifest.version !== version) return { host, ok: false, detail: 'version ' + manifest.version };
    if (manifest.packageUrl !== 'release/' + zipName) return { host, ok: false, detail: 'packageUrl ' + manifest.packageUrl };
    return { host, ok: true, detail: 'v' + manifest.version, manifest };
  } catch (error) {
    return { host, ok: false, detail: error.message };
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const deadline = Date.now() + options.timeoutSeconds * 1000;
  const zipName = 'italent-attendance-tools-v' + options.version + '.zip';
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const hosts = MIRRORS.concat(RAW_HOST);
    const results = await Promise.all(hosts.map(host => checkHost(host, options.version, zipName)));
    const allOk = results.every(result => result.ok);

    if (allOk) {
      try {
        const manifest = await fetchManifest(MIRRORS[0]);
        const response = await fetch('https://' + MIRRORS[0] + '/' + REPO + '/release/' + zipName);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const buffer = Buffer.from(await response.arrayBuffer());
        const digest = crypto.createHash('sha256').update(buffer).digest('hex');
        if (digest !== String(manifest.sha256).toLowerCase()) throw new Error('sha256 不一致');
        console.log('PASS CDN 已生效：' + results.map(result => result.host + '=' + result.detail).join(', ') + ', zip ' + buffer.length + ' bytes');
        return;
      } catch (error) {
        const index = results.findIndex(result => result.host === MIRRORS[0]);
        results[index] = { host: MIRRORS[0], ok: false, detail: 'zip: ' + error.message };
      }
    }

    if (Date.now() >= deadline) {
      console.error('WARN CDN 在 ' + options.timeoutSeconds + ' 秒内未全部生效（不阻断发布，客户端会取多镜像中版本最高的一份）');
      results.forEach(result => console.error('  ' + result.host + ': ' + result.detail));
      process.exit(0);
    }

    console.log('waiting #' + attempt + ': ' + results.map(result => result.host + '=' + result.detail).join(', '));

    await new Promise(resolve => setTimeout(resolve, options.intervalSeconds * 1000));
  }
}

main();
