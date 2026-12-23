#!/usr/bin/env node
const crypto = require('node:crypto');

const MIRRORS = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'];
const RAW_HOST = 'raw.githubusercontent.com';
const REPO = 'gh/Kang-Yang/italent-attendance-tools@master';
const RAW_PREFIX = 'https://raw.githubusercontent.com/Kang-Yang/italent-attendance-tools/master/';
const API_PREFIX = 'https://api.github.com/repos/Kang-Yang/italent-attendance-tools/contents/';
const PURGE_PREFIX = 'https://purge.jsdelivr.net/gh/Kang-Yang/italent-attendance-tools@master/';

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

async function purge(path) {
  try {
    const response = await fetch(PURGE_PREFIX + path);
    if (!response.ok) {
      console.error('purge ' + path + ' 失败: HTTP ' + response.status);
      return { ok: false, throttled: false };
    }
    const text = await response.text();
    let throttled = false;
    let resetSeconds = 0;
    try {
      const body = JSON.parse(text);
      const entries = Object.values((body && body.paths) || {});
      for (const entry of entries) {
        if (entry && entry.throttled) {
          throttled = true;
          resetSeconds = Math.max(resetSeconds, Number(entry.throttlingReset) || 0);
        }
      }
    } catch (error) { /* 响应不是预期 JSON 时按未限流处理 */ }
    if (throttled) {
      console.error('purge ' + path + ' 被限流，约 ' + Math.ceil(resetSeconds / 60) + ' 分钟后才可再刷新，停止重试');
    } else {
      console.log('purge ' + path + ' 已触发');
    }
    return { ok: true, throttled };
  } catch (error) {
    console.error('purge ' + path + ' 失败: ' + error.message);
    return { ok: false, throttled: false };
  }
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
  let needPurge = false;
  let needZipPurge = false;
  let purgeThrottled = false;
  for (;;) {
    attempt += 1;
    // 上一轮发现 jsDelivr 仍是旧版/旧 zip：先补刷再查，避免白等一个轮询间隔
    if (attempt > 1 && !purgeThrottled) {
      if (needPurge) {
        const result = await purge('release/latest.json');
        if (result.throttled) purgeThrottled = true;
      }
      if (needZipPurge && !purgeThrottled) {
        const result = await purge('release/' + zipName);
        if (result.throttled) purgeThrottled = true;
      }
      needPurge = false;
      needZipPurge = false;
    }
    const hosts = MIRRORS.concat(RAW_HOST);
    const results = await Promise.all(hosts.map(host => checkHost(host, options.version, zipName)));
    const staleMirrors = results.filter(result => !result.ok && MIRRORS.includes(result.host));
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

    // 单次 purge 可能仍被旧缓存命中，记录需要补刷的路径，下一轮开始前重试
    if (staleMirrors.length > 0) needPurge = true;
    const zipFailed = results.slice(0, MIRRORS.length).some(result => !result.ok && result.detail.startsWith('zip:'));
    if (zipFailed) needZipPurge = true;
    if (purgeThrottled) {
      // purge 被限流时 CDN 只能等缓存自然过期，缩短等待间隔减少无意义请求
      await new Promise(resolve => setTimeout(resolve, options.intervalSeconds * 1000));
      continue;
    }

    await new Promise(resolve => setTimeout(resolve, options.intervalSeconds * 1000));
  }
}

main();
