const { loadUpdater, loadFflate } = require('./test_updater.js');
const { buildStoredZip } = require('./test_updater.js');
const crypto = require('node:crypto');

async function main() {
  const fflate = loadFflate();
  const zip = buildStoredZip({
    'manifest.json': Buffer.from(JSON.stringify({ name: 'iTalent 出勤统计', version: '9.9.9' })),
    'src/popup.js': Buffer.from('// new')
  });
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  const latest = { version: '9.9.9', packageUrl: 'release/x.zip', sha256: sha };

  const written = {};
  const fakeDir = {
    name: 'italent-attendance-tools',
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(name) { return this._file(name); },
    async getDirectoryHandle(name) { return this; },
    _file(name) {
      return {
        async getFile() {
          if (name === 'manifest.json') return { async text() { return JSON.stringify({ manifest_version: 3, name: 'iTalent 出勤统计', author: 'Coast', description: '统计 iTalent 系统出勤时长，支持打卡、公出、富余时间计算', action: { default_popup: 'popup.html', default_icon: { '16': 'icons/icon16.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png' } } }); } };
          return { async text() { return ''; } };
        },
        async createWritable() {
          return {
            async write(data) { written[name] = Buffer.from(data).toString('utf8'); },
            async close() {}
          };
        }
      };
    }
  };

  let fetchCount = 0;
  let failFirstMirror = false;
  const fetchImpl = async (url) => {
    fetchCount += 1;
    if (url.endsWith('latest.json')) {
      if (failFirstMirror && url.includes('cdn.jsdelivr.net')) return { ok: false, status: 503 };
      return { ok: true, status: 200, async json() { return latest; } };
    }
    return { ok: true, status: 200, async arrayBuffer() { return zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength); } };
  };

  const { api } = loadUpdater({ fetch: fetchImpl, chrome: { runtime: { getManifest: () => ({ version: '1.0.11' }) } } });
  const result = await api.checkForUpdate();
  if (!result.hasUpdate || result.latest !== '9.9.9') throw new Error('checkForUpdate 失败: ' + JSON.stringify(result));
  console.log('PASS checkForUpdate 发现 9.9.9');

  // 首次 fetch 503 → 自动切到下一个镜像
  const usedHost = [];
  failFirstMirror = true;
  const fetchCounting = async (url) => { usedHost.push(new URL(url).host); return fetchImpl(url); };
  const { api: api2, sandbox: sb2 } = loadUpdater({ fetch: fetchCounting });
  sb2.showDirectoryPicker = async () => fakeDir;
  sb2.indexedDB = {
    open() {
      const req = { result: null };
      const db = {
        close() {},
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        transaction: () => { const tx = { oncomplete: null, onerror: null }; tx.objectStore = () => ({
          get: () => { const r = {}; setTimeout(() => r.onsuccess && r.onsuccess({ target: { result: null } }), 0); return r; },
          put: () => { setTimeout(() => tx.oncomplete && tx.oncomplete(), 0); return {}; }
        }); return tx; }
      };
      setTimeout(() => { req.result = db; if (req.onupgradeneeded) req.onupgradeneeded(); if (req.onsuccess) req.onsuccess(); }, 0);
      return req;
    }
  };
  await api2.fetchLatest();
  if (usedHost[0] !== 'cdn.jsdelivr.net' || usedHost[1] !== 'fastly.jsdelivr.net') throw new Error('兜底顺序不对: ' + usedHost.join(','));
  console.log('PASS 镜像失败自动回退: ' + usedHost.join(' → '));

    const summary = await api2.applyUpdate(latest);
    if (summary.version !== '9.9.9') throw new Error('applyUpdate 返回版本不对');
  console.log('PASS applyUpdate 解压并写回: ' + JSON.stringify(summary));

  const otherDir = {
    name: 'other-extension',
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(name) {
      if (name === 'manifest.json') return { async getFile() { return { async text() { return JSON.stringify({ manifest_version: 3, name: '另一个 iTalent 统计', author: 'Other', description: 'other', action: { default_popup: 'popup.html', default_icon: { '16': 'icons/icon16.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png' } } }); } }; } };
      throw new Error('not found');
    },
    async getDirectoryHandle() { return this; }
  };
  const { api: api3, sandbox: sb3 } = loadUpdater({ fetch: fetchImpl, chrome: { runtime: { getManifest: () => ({ version: '1.0.11' }) } } });
  sb3.showDirectoryPicker = async () => otherDir;
  sb3.indexedDB = sb2.indexedDB;
  let otherRejected = false;
  try { await api3.applyUpdate(Object.assign({}, latest, { packageUrl: 'release/x.zip' }), null); }
  catch (error) { otherRejected = /不是 iTalent/.test(error.message); }
  if (!otherRejected) throw new Error('其他扩展目录没有被拒绝');
  console.log('PASS 其他扩展目录被拒绝');

}

main().catch(e => { console.error('FAIL', e.message); process.exit(1); });
