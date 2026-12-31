const { loadUpdater, loadFflate, buildStoredZip } = require('./test_updater.js');
const crypto = require('node:crypto');

const EXTENSION_MANIFEST_BASE = {
  manifest_version: 3,
  name: 'iTalent 出勤统计',
  author: 'Coast',
  description: '统计 iTalent 系统出勤时长，支持打卡、公出、富余时间计算',
  action: {
    default_popup: 'popup.html',
    default_icon: {
      '16': 'icons/icon16.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png'
    }
  }
};

function extensionManifest(version) {
  return Object.assign({}, EXTENSION_MANIFEST_BASE, { version });
}

function bytesOf(text) {
  return Buffer.from(text, 'utf8');
}

function arrayBufferOf(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
  console.log('PASS ' + message);
}

async function expectReject(promise, pattern, message) {
  let caught = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  if (!caught) throw new Error(message + '：未抛出异常');
  if (pattern && !pattern.test(caught.message || '')) {
    throw new Error(`${message}：异常信息不符（${caught.message || caught}）`);
  }
  console.log('PASS ' + message);
}

function createFakeFS(options = {}) {
  const ctx = {
    writes: [],
    activeWrites: 0,
    maxActiveWrites: 0,
    failOnWrite: options.failOnWrite || 0,
    writeFailure: options.writeFailure || new Error('模拟写入失败')
  };

  function makeDir(name, fullPath) {
    const dir = {
      kind: 'dir',
      name,
      path: fullPath,
      files: new Map(),
      dirs: new Map(),
      async queryPermission() { return options.permission || 'granted'; },
      async requestPermission() { return options.permission || 'granted'; },
      async getFileHandle(fileName, opts = {}) {
        if (dir.dirs.has(fileName)) {
          throw Object.assign(new Error('TypeMismatchError'), { name: 'TypeMismatchError' });
        }
        if (!dir.files.has(fileName)) {
          if (!opts.create) {
            throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
          }
          dir.files.set(fileName, Buffer.alloc(0));
        }
        const filePath = `${fullPath}/${fileName}`;
        return {
          async getFile() {
            const content = dir.files.get(fileName);
            return {
              async text() { return content.toString('utf8'); },
              async arrayBuffer() { return arrayBufferOf(content); }
            };
          },
          async createWritable() {
            const chunks = [];
            return {
              async write(data) {
                ctx.writes.push(filePath);
                ctx.activeWrites += 1;
                if (ctx.activeWrites > ctx.maxActiveWrites) ctx.maxActiveWrites = ctx.activeWrites;
                try {
                  if (options.writeDelayMs) {
                    await new Promise(resolve => setTimeout(resolve, options.writeDelayMs));
                  }
                } finally {
                  ctx.activeWrites -= 1;
                }
                if (ctx.failOnWrite && ctx.writes.length === ctx.failOnWrite) {
                  throw ctx.writeFailure;
                }
                chunks.push(Buffer.from(data));
              },
              async close() {
                dir.files.set(fileName, Buffer.concat(chunks));
              }
            };
          }
        };
      },
      async getDirectoryHandle(dirName, opts = {}) {
        if (dir.files.has(dirName)) {
          throw Object.assign(new Error('TypeMismatchError'), { name: 'TypeMismatchError' });
        }
        if (!dir.dirs.has(dirName)) {
          if (!opts.create) {
            throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
          }
          dir.dirs.set(dirName, makeDir(dirName, `${fullPath}/${dirName}`));
        }
        return dir.dirs.get(dirName);
      },
      async removeEntry(entryName) {
        if (dir.files.delete(entryName)) return;
        if (dir.dirs.delete(entryName)) return;
        throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
      },
      _syncDir(dirName) {
        if (!dir.dirs.has(dirName)) {
          dir.dirs.set(dirName, makeDir(dirName, `${fullPath}/${dirName}`));
        }
        return dir.dirs.get(dirName);
      }
    };
    return dir;
  }

  const rootName = options.name || 'italent-attendance-tools';
  const root = makeDir(rootName, rootName);
  for (const [relativePath, content] of Object.entries(options.files || {})) {
    const parts = relativePath.split('/');
    let target = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      target = target._syncDir(parts[i]);
    }
    target.files.set(
      parts[parts.length - 1],
      Buffer.isBuffer(content) ? content : bytesOf(String(content))
    );
  }
  return { root, ctx };
}

function createFakeIndexedDB() {
  const state = { value: null };
  return {
    get value() { return state.value; },
    set value(next) { state.value = next; },
    open() {
      const req = {};
      const db = {
        close() {},
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        transaction: () => {
          const tx = { oncomplete: null, onerror: null };
          tx.objectStore = () => ({
            get: () => {
              const r = {};
              r.result = state.value;
              setTimeout(() => { if (r.onsuccess) r.onsuccess({ target: r }); }, 0);
              return r;
            },
            put: (value) => {
              state.value = value;
              setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
              return {};
            },
            delete: () => {
              state.value = null;
              setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
              return {};
            }
          });
          return tx;
        }
      };
      setTimeout(() => {
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
}

function makeLatest(zipBuffer, version, overrides = {}) {
  return Object.assign({
    version,
    packageUrl: `release/italent-attendance-tools-v${version}.zip`,
    sha256: crypto.createHash('sha256').update(zipBuffer).digest('hex')
  }, overrides);
}

function makeFetch(zip, latest, options = {}) {
  const calls = [];
  const wrapped = (url, init) => {
    calls.push(url);
    const hangHosts = options.hangHosts || (options.hangHost ? [options.hangHost] : []);
    if (hangHosts.some(host => url.includes(host))) {
      return new Promise((_, reject) => {
        const signal = init && init.signal;
        if (!signal) return;
        signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }
    const failHosts = options.failHosts || (options.failHost ? [options.failHost] : []);
    if (failHosts.some(host => url.includes(host))) {
      return Promise.reject(new Error('模拟网络错误'));
    }
    if (url.endsWith('latest.json')) {
      const host = new URL(url).host;
      const data = options.latestByHost && options.latestByHost[host] ? options.latestByHost[host] : latest;
      return Promise.resolve({ ok: true, status: 200, async json() { return data; } });
    }
    const zipHost = new URL(url).host;
    const badZipHosts = options.badZipHosts || [];
    const payload = badZipHosts.includes(zipHost) ? buildStoredZip({ 'stale.txt': bytesOf('stale') }) : zip;
    const zipDelayMs = options.zipDelayMs || 0;
    const respond = () => ({
      ok: true,
      status: 200,
      async arrayBuffer() { return arrayBufferOf(payload); },
      async json() { throw new Error('不应把 zip 当 json 解析'); }
    });
    if (zipDelayMs > 0) {
      return new Promise((resolve, reject) => {
        const signal = init && init.signal;
        const timer = setTimeout(() => resolve(respond()), zipDelayMs);
        if (signal) {
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }
      });
    }
    return Promise.resolve(respond());
  };
  wrapped.calls = calls;
  return wrapped;
}

async function main() {
  const fflate = loadFflate();

  const flatZip = buildStoredZip({
    'manifest.json': bytesOf(JSON.stringify(extensionManifest('9.9.9'))),
    'src/popup.js': bytesOf('// flat new')
  });
  const nestedZip = buildStoredZip({
    'italent-attendance-tools/manifest.json': bytesOf(JSON.stringify(extensionManifest('9.9.9'))),
    'italent-attendance-tools/src/popup.js': bytesOf('// nested new')
  });
  const shaFlat = crypto.createHash('sha256').update(flatZip).digest('hex');
  const latestFlat = { version: '9.9.9', packageUrl: 'release/x.zip', sha256: shaFlat };

  const { api: api1 } = loadUpdater({
    fetch: makeFetch(flatZip, latestFlat),
    chrome: { runtime: { getManifest: () => ({ version: '1.0.11' }) } }
  });
  const check = await api1.checkForUpdate();
  assert(check.hasUpdate && check.latest === '9.9.9', 'checkForUpdate 发现 9.9.9');

  // 首次 HTTP 503 → 自动切到下一个镜像
  const fallbackFetch = makeFetch(flatZip, latestFlat, { failHost: 'cdn.jsdelivr.net' });
  const { api: api2 } = loadUpdater({ fetch: fallbackFetch });
  await api2.fetchLatest();
  const hosts = fallbackFetch.calls.map(url => new URL(url).host);
  assert(hosts[0] === 'cdn.jsdelivr.net' && hosts[1] === 'fastly.jsdelivr.net', '镜像失败自动回退: ' + hosts.join(' → '));

  // 超时镜像回退
  const timeoutFetch = makeFetch(flatZip, latestFlat, { hangHost: 'cdn.jsdelivr.net' });
  const { api: apiTimeout, sandbox: sbTimeout } = loadUpdater({ fetch: timeoutFetch });
  sbTimeout.__ITALENT_UPDATER_TEST__ = { fetchTimeoutMs: 20 };
  const timeoutResult = await apiTimeout.fetchLatest();
  const timeoutHosts = timeoutFetch.calls.map(url => new URL(url).host);
  assert(timeoutResult.version === '9.9.9' && timeoutHosts[1] === 'fastly.jsdelivr.net', '超时镜像回退到 fastly');

  // 首个镜像已返回、其他镜像挂起时，只等短暂宽限就结束检查，不再白等完整超时
  const graceFetch = makeFetch(flatZip, latestFlat, {
    hangHosts: ['fastly.jsdelivr.net', 'gcore.jsdelivr.net', 'raw.githubusercontent.com']
  });
  const { api: apiGrace, sandbox: sbGrace } = loadUpdater({ fetch: graceFetch });
  sbGrace.__ITALENT_UPDATER_TEST__ = { latestGraceMs: 30, fetchTimeoutMs: 30000 };
  const graceStart = Date.now();
  const graceResult = await apiGrace.fetchLatest();
  const graceCost = Date.now() - graceStart;
  assert(graceResult.version === '9.9.9' && graceCost < 1000, '挂起镜像不拖住版本检查（' + graceCost + 'ms）');

  // 单个镜像缓存旧版本时，应取到其他镜像返回的更高版本
  const laggingFetch = makeFetch(flatZip, latestFlat, {
    latestByHost: { 'cdn.jsdelivr.net': Object.assign({}, latestFlat, { version: '9.0.0' }) }
  });
  const { api: apiLagging } = loadUpdater({ fetch: laggingFetch });
  const laggingResult = await apiLagging.fetchLatest();
  const laggingHosts = laggingFetch.calls.map(url => new URL(url).host);
  assert(laggingResult.version === '9.9.9', 'CDN 缓存旧版本时仍取到更高版本 9.9.9');
  assert(laggingHosts.includes('raw.githubusercontent.com'), '镜像列表包含 raw.githubusercontent.com 兜底');
  const rawUrl = laggingFetch.calls.find(url => url.includes('raw.githubusercontent.com'));
  assert(rawUrl === 'https://raw.githubusercontent.com/Kang-Yang/italent-attendance-tools/master/release/latest.json', 'raw 镜像 URL 形态正确: ' + rawUrl);

  // 三个 jsDelivr 镜像全部不可用时，仍可通过 raw 兜底取到清单
  const rawOnlyFetch = makeFetch(flatZip, latestFlat, {
    failHosts: ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net']
  });
  const { api: apiRawOnly } = loadUpdater({ fetch: rawOnlyFetch });
  const rawOnlyResult = await apiRawOnly.fetchLatest();
  assert(rawOnlyResult.version === '9.9.9', 'jsDelivr 全部失败时 raw 兜底取到 9.9.9');

  // 某个镜像缓存了旧字节导致 SHA-256 不匹配时，继续尝试下一个镜像
  const staleZipFetch = makeFetch(flatZip, latestFlat, { badZipHosts: ['cdn.jsdelivr.net'] });
  const staleZipFs = createFakeFS({
    files: { 'manifest.json': JSON.stringify(extensionManifest('1.0.11')) }
  });
  const { api: apiStaleZip, sandbox: sbStaleZip } = loadUpdater({ fetch: staleZipFetch });
  sbStaleZip.indexedDB = createFakeIndexedDB();
  sbStaleZip.showDirectoryPicker = async () => staleZipFs.root;
  await apiStaleZip.applyUpdate(latestFlat);
  assert(staleZipFs.root.files.get('manifest.json').toString().includes('9.9.9'), '镜像 zip 校验失败后换下一个镜像成功');
  const staleZipHosts = staleZipFetch.calls.map(url => new URL(url).host);
  assert(staleZipHosts.filter(host => host === 'cdn.jsdelivr.net').length === 1, '坏镜像只尝试一次');

  // 首个镜像慢/坏、后续镜像可用时，并行下载不等慢镜像，直接采用校验通过的包
  const parallelZipFetch = makeFetch(flatZip, latestFlat, {
    hangHosts: ['cdn.jsdelivr.net', 'fastly.jsdelivr.net'],
    zipDelayMs: 120
  });
  const parallelZipFs = createFakeFS({
    files: { 'manifest.json': JSON.stringify(extensionManifest('1.0.11')) }
  });
  const { api: apiParallelZip, sandbox: sbParallelZip } = loadUpdater({ fetch: parallelZipFetch });
  sbParallelZip.__ITALENT_UPDATER_TEST__ = { fetchTimeoutMs: 30000 };
  sbParallelZip.indexedDB = createFakeIndexedDB();
  sbParallelZip.showDirectoryPicker = async () => parallelZipFs.root;
  const parallelStart = Date.now();
  await apiParallelZip.applyUpdate(latestFlat);
  const parallelCost = Date.now() - parallelStart;
  assert(parallelZipFs.root.files.get('manifest.json').toString().includes('9.9.9'), '慢镜像挂起时并行下载成功');
  assert(parallelCost < 1200, '下载不串行等待慢镜像超时（' + parallelCost + 'ms）');
  const parallelZipHosts = parallelZipFetch.calls.map(url => new URL(url).host);
  assert(parallelZipHosts.includes('gcore.jsdelivr.net') && parallelZipHosts.includes('raw.githubusercontent.com'), '慢镜像与可用镜像同时发起请求');

  // 带顶层目录的 ZIP 应剥离后写回扩展根目录
  const nestedFs = createFakeFS({
    files: { 'manifest.json': JSON.stringify(extensionManifest('1.0.11')), 'src/popup.js': '// old' }
  });
  const nestedZipLatest = makeLatest(nestedZip, '9.9.9');
  const { api: apiNested, sandbox: sbNested } = loadUpdater({ fetch: makeFetch(nestedZip, nestedZipLatest) });
  const nestedDb = createFakeIndexedDB();
  sbNested.indexedDB = nestedDb;
  let pickerCalls = 0;
  sbNested.showDirectoryPicker = async () => { pickerCalls += 1; return nestedFs.root; };
  const nestedSummary = await apiNested.applyUpdate(nestedZipLatest);
  assert(nestedSummary.version === '9.9.9' && nestedFs.root.files.get('manifest.json').toString().includes('9.9.9'), '顶层目录 ZIP 更新到根 manifest');
  assert(!nestedFs.root.dirs.has('italent-attendance-tools'), '没有生成嵌套的 italent-attendance-tools 目录');
  assert(nestedFs.root.dirs.get('src').files.get('popup.js').toString() === '// nested new', '文件写回 src/popup.js');
  assert(pickerCalls === 1, '首次更新弹出目录选择器 1 次');
  assert(nestedDb.value === nestedFs.root, '合法扩展目录句柄已保存');

  // 已保存有效句柄时再次更新不再弹选择器
  const { api: apiNestedAgain, sandbox: sbNestedAgain } = loadUpdater({
    fetch: makeFetch(nestedZip, nestedZipLatest)
  });
  sbNestedAgain.indexedDB = nestedDb;
  sbNestedAgain.showDirectoryPicker = async () => { pickerCalls += 1; return nestedFs.root; };
  await apiNestedAgain.applyUpdate(nestedZipLatest);
  assert(pickerCalls === 1, '已授权目录再次更新不再弹出选择器');

  // 扁平 ZIP 兼容
  const flatFs = createFakeFS({
    files: { 'manifest.json': JSON.stringify(extensionManifest('1.0.11')) }
  });
  const flatLatest = makeLatest(flatZip, '9.9.9');
  const { api: apiFlat, sandbox: sbFlat } = loadUpdater({ fetch: makeFetch(flatZip, flatLatest) });
  sbFlat.indexedDB = createFakeIndexedDB();
  sbFlat.showDirectoryPicker = async () => flatFs.root;
  await apiFlat.applyUpdate(flatLatest);
  assert(flatFs.root.files.get('manifest.json').toString().includes('9.9.9'), '旧扁平 ZIP 仍可更新');

  // 写入并发有上限：多文件写回比纯串行快，同时不无限并发
  const manyFiles = {};
  for (let i = 0; i < 8; i += 1) manyFiles['src/f' + i + '.js'] = bytesOf('// file ' + i);
  manyFiles['manifest.json'] = bytesOf(JSON.stringify(extensionManifest('9.9.9')));
  const manyZip = buildStoredZip(manyFiles);
  const manyLatest = makeLatest(manyZip, '9.9.9');
  const manyFs = createFakeFS({
    files: {
      'manifest.json': JSON.stringify(extensionManifest('1.0.11')),
      'vendor/same.js': '// same content'
    },
    writeDelayMs: 40
  });
  const manyFilesWithSame = Object.assign({}, manyFiles, { 'vendor/same.js': bytesOf('// same content') });
  const manyZipWithSame = buildStoredZip(manyFilesWithSame);
  const manyLatestWithSame = makeLatest(manyZipWithSame, '9.9.9');
  const { api: apiMany, sandbox: sbMany } = loadUpdater({ fetch: makeFetch(manyZipWithSame, manyLatestWithSame) });
  sbMany.indexedDB = createFakeIndexedDB();
  sbMany.showDirectoryPicker = async () => manyFs.root;
  const manyStart = Date.now();
  await apiMany.applyUpdate(manyLatestWithSame);
  const manyCost = Date.now() - manyStart;
  assert(manyFs.ctx.maxActiveWrites >= 2 && manyFs.ctx.maxActiveWrites <= 4, '写回有界并发（峰值 ' + manyFs.ctx.maxActiveWrites + '）');
  assert(manyCost < 9 * 40, '多文件写回快于纯串行（' + manyCost + 'ms）');
  assert(manyFs.root.dirs.get('src').files.get('f7.js').toString() === '// file 7', '并发写回内容完整');
  assert(!manyFs.ctx.writes.some(path => path.endsWith('/vendor/same.js')), '内容一致的文件跳过写入');

  // 清单校验：缺 SHA-256 / SHA 格式错误 / SHA 不匹配
  const { api: apiCheck, sandbox: sbCheck } = loadUpdater({ fetch: makeFetch(flatZip, latestFlat) });
  sbCheck.indexedDB = createFakeIndexedDB();
  sbCheck.showDirectoryPicker = async () => flatFs.root;
  await expectReject(apiCheck.applyUpdate(Object.assign({}, latestFlat, { sha256: '' })), /SHA-256/, '缺少 SHA-256 被拒绝');
  await expectReject(apiCheck.applyUpdate(Object.assign({}, latestFlat, { sha256: 'xyz' })), /SHA-256/, '非法 SHA-256 被拒绝');
  await expectReject(apiCheck.applyUpdate(Object.assign({}, latestFlat, { sha256: 'a'.repeat(64) })), /校验失败/, 'SHA-256 不匹配被拒绝');

  // 非法 packageUrl
  await expectReject(apiCheck.applyUpdate(Object.assign({}, latestFlat, { packageUrl: 'https://evil.example/x.zip' })), /更新包路径不合法/, '外链 packageUrl 被拒绝');
  await expectReject(apiCheck.applyUpdate(Object.assign({}, latestFlat, { packageUrl: 'release/../evil.zip' })), /更新包路径不合法/, '路径穿越 packageUrl 被拒绝');

  // ZIP 内 manifest 版本与清单不一致
  const mismatchZip = buildStoredZip({
    'manifest.json': bytesOf(JSON.stringify(extensionManifest('9.9.8')))
  });
  const mismatchLatest = makeLatest(mismatchZip, '9.9.9');
  const { api: apiMismatch, sandbox: sbMismatch } = loadUpdater({ fetch: makeFetch(mismatchZip, mismatchLatest) });
  sbMismatch.indexedDB = createFakeIndexedDB();
  sbMismatch.showDirectoryPicker = async () => flatFs.root;
  await expectReject(apiMismatch.applyUpdate(mismatchLatest), /版本与版本清单不一致/, 'ZIP 内 manifest 版本不一致被拒绝');

  // ZIP 缺少 manifest.json
  const noManifestZip = buildStoredZip({
    'src\\popup.js': bytesOf('// no manifest')
  });
  const noManifestLatest = makeLatest(noManifestZip, '9.9.9');
  const { api: apiNoManifest, sandbox: sbNoManifest } = loadUpdater({ fetch: makeFetch(noManifestZip, noManifestLatest) });
  sbNoManifest.indexedDB = createFakeIndexedDB();
  sbNoManifest.showDirectoryPicker = async () => flatFs.root;
  await expectReject(apiNoManifest.applyUpdate(noManifestLatest), /缺少 manifest\.json/, 'ZIP 缺少 manifest.json 被拒绝');

  // ZIP 含非法路径
  const evilZip = buildStoredZip({
    'manifest.json': bytesOf(JSON.stringify(extensionManifest('9.9.9'))),
    '../escape.js': bytesOf('evil')
  });
  const evilLatest = makeLatest(evilZip, '9.9.9');
  const { api: apiEvil, sandbox: sbEvil } = loadUpdater({ fetch: makeFetch(evilZip, evilLatest) });
  sbEvil.indexedDB = createFakeIndexedDB();
  sbEvil.showDirectoryPicker = async () => flatFs.root;
  await expectReject(apiEvil.applyUpdate(evilLatest), /非法路径/, 'ZIP 路径穿越被拒绝');

  // 写入中途失败回滚：已存在文件恢复旧内容，新建文件与目录删除
  const rollbackFs = createFakeFS({
    files: {
      'manifest.json': JSON.stringify(extensionManifest('1.0.11')),
      'src/popup.js': '// old'
    },
    failOnWrite: 2
  });
  const rollbackZip = buildStoredZip({
    'manifest.json': bytesOf(JSON.stringify(extensionManifest('9.9.9'))),
    'src/popup.js': bytesOf('// new'),
    'src/extra.js': bytesOf('// extra'),
    'assets/newdir/data.txt': bytesOf('data')
  });
  const rollbackLatest = makeLatest(rollbackZip, '9.9.9');
  const { api: apiRollback, sandbox: sbRollback } = loadUpdater({ fetch: makeFetch(rollbackZip, rollbackLatest) });
  sbRollback.indexedDB = createFakeIndexedDB();
  sbRollback.showDirectoryPicker = async () => rollbackFs.root;
  await expectReject(apiRollback.applyUpdate(rollbackLatest), /模拟写入失败/, '写入失败会向外抛出');
  assert(rollbackFs.root.files.get('manifest.json').toString().includes('1.0.11'), '回滚恢复旧 manifest');
  assert(rollbackFs.root.dirs.get('src').files.get('popup.js').toString() === '// old', '回滚恢复旧 src/popup.js');
  assert(!rollbackFs.root.dirs.get('src').files.has('extra.js'), '回滚删除新建文件');
  assert(!rollbackFs.root.dirs.has('assets'), '回滚删除新建目录');

  // 其他扩展目录被拒绝
  const otherFs = createFakeFS({
    name: 'other-extension',
    files: {
      'manifest.json': JSON.stringify(Object.assign({}, EXTENSION_MANIFEST_BASE, { name: '另一个 iTalent 统计', author: 'Other' }))
    }
  });
  const { api: apiOther, sandbox: sbOther } = loadUpdater({ fetch: makeFetch(flatZip, latestFlat) });
  sbOther.indexedDB = createFakeIndexedDB();
  sbOther.showDirectoryPicker = async () => otherFs.root;
  await expectReject(apiOther.applyUpdate(latestFlat), /不是 iTalent/, '其他扩展目录被拒绝');

  // 失效的已存句柄会被清理并重新选择
  const staleDb = createFakeIndexedDB();
  const staleDir = createFakeFS({
    name: 'stale-dir',
    files: {
      'manifest.json': JSON.stringify(Object.assign({}, EXTENSION_MANIFEST_BASE, { name: '被改名后的扩展' }))
    }
  }).root;
  staleDb.value = staleDir;
  let stalePickerCalls = 0;
  const { api: apiStale, sandbox: sbStale } = loadUpdater({ fetch: makeFetch(flatZip, latestFlat) });
  sbStale.indexedDB = staleDb;
  sbStale.showDirectoryPicker = async () => { stalePickerCalls += 1; return flatFs.root; };
  await apiStale.applyUpdate(latestFlat);
  assert(stalePickerCalls === 1 && staleDb.value === flatFs.root, '失效句柄被清理并重新选择已校验目录');

  // 权限被拒绝
  const deniedFs = createFakeFS({ permission: 'denied' });
  const { api: apiDenied, sandbox: sbDenied } = loadUpdater({ fetch: makeFetch(flatZip, latestFlat) });
  sbDenied.indexedDB = createFakeIndexedDB();
  sbDenied.showDirectoryPicker = async () => deniedFs.root;
  await expectReject(apiDenied.applyUpdate(latestFlat), /未获得该目录的访问权限/, '目录权限被拒绝时中止更新');

  // fflate 能正常解开嵌套 ZIP
  const unzipped = fflate.unzipSync(new Uint8Array(nestedZip));
  assert(unzipped['italent-attendance-tools/manifest.json'] !== undefined, 'fflate 能解开嵌套目录 ZIP');
}

main().catch(error => {
  console.error('FAIL', error && error.message ? error.message : error);
  process.exit(1);
});
