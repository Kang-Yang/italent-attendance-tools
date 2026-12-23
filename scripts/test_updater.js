const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '..');

function loadFflate() {
  const code = fs.readFileSync(path.join(root, 'vendor', 'fflate.js'), 'utf8');
  const sandbox = { console };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'fflate.js' });
  return sandbox.fflate;
}

function loadUpdater(overrides = {}) {
  const src = fs.readFileSync(path.join(root, 'src', 'updater.js'), 'utf8');
  const sandbox = {
    console,
    crypto: crypto.webcrypto,
    fetch: overrides.fetch,
    indexedDB: overrides.indexedDB,
    setTimeout,
    clearTimeout,
    AbortController,
    TextDecoder
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.chrome = overrides.chrome || { runtime: { getManifest: () => ({ version: '1.0.11' }) } };
  sandbox.fflate = overrides.fflate || loadFflate();
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'updater.js' });
  return { api: sandbox.ITALENT_ATTENDANCE_UPDATER, sandbox };
}

module.exports = { loadUpdater, loadFflate };

function assert(cond, msg) {
  if (!cond) { console.error('FAIL ' + msg); process.exit(1); }
  console.log('PASS ' + msg);
}

if (require.main === module) {
  const { api } = loadUpdater();
  const cases = [['1.0.12', '1.0.11', 1], ['1.0.11', '1.0.12', -1], ['1.0.12', '1.0.12', 0], ['1.0.9', '1.0.10', -1]];
  for (const [a, b, want] of cases) {
    const got = api.compareVersions(a, b);
    if (got !== want) { console.error(`compareVersions(${a},${b}) = ${got}, want ${want}`); process.exit(1); }
  }
  console.log('PASS compareVersions');
  assert(api.currentVersion() === '1.0.11', 'currentVersion');
  const ff = loadFflate();
  assert(typeof ff.unzipSync === 'function' && typeof ff.strToU8 === 'function', 'fflate UMD 提供 unzipSync/strToU8');

  // 用 node:zlib 造一个真实的 zip（stored 方法）来验证解压
  const files = {
    'manifest.json': Buffer.from(JSON.stringify({ name: 'iTalent 出勤统计', version: '9.9.9' })),
    'src/popup.js': Buffer.from('// new popup'),
    'vendor/fflate.js': Buffer.from('// lib')
  };
  const zip = buildStoredZip(files);
  const unzipped = ff.unzipSync(new Uint8Array(zip));
  assert(Object.keys(unzipped).length === 3 && unzipped['manifest.json'] !== undefined, 'fflate 能解开真实 zip');
  const parsed = JSON.parse(Buffer.from(unzipped['manifest.json']).toString('utf8'));
  assert(parsed.version === '9.9.9', '解压内容正确');
}

function buildStoredZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(crc >>> 0, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

module.exports.buildStoredZip = buildStoredZip;
