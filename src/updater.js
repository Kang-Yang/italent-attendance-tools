/**
 * 扩展自更新：拉取版本清单 → 下载 zip → 校验 → 解压 → 写回扩展目录 → 重载
 * 依赖 vendor/fflate.js 提供的 unzipSync
 */
(function initExtUpdater(global) {
  const REPO_OWNER = 'Kang-Yang';
  const REPO_NAME = 'italent-attendance-tools';
  const BRANCH = 'master';
  const MIRRORS = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'];
  const HANDLE_DB = 'italent-attendance-updater';
  const HANDLE_STORE = 'dir-handle';
  const HANDLE_KEY = 'extension-dir';

  function mirrorUrl(host, path) {
    return `https://${host}/gh/${REPO_OWNER}/${REPO_NAME}@${BRANCH}/${path}`;
  }

  function compareVersions(a, b) {
    const pa = String(a || '').split('.').map(Number);
    const pb = String(b || '').split('.').map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const x = pa[i] || 0;
      const y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  function currentVersion() {
    return global.chrome && chrome.runtime && chrome.runtime.getManifest
      ? chrome.runtime.getManifest().version
      : '0.0.0';
  }

  async function fetchFromMirrors(path, asArrayBuffer) {
    const errors = [];
    for (const host of MIRRORS) {
      const url = mirrorUrl(host, path);
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) {
          errors.push(`${host}: HTTP ${response.status}`);
          continue;
        }
        return asArrayBuffer ? await response.arrayBuffer() : await response.json();
      } catch (error) {
        errors.push(`${host}: ${error.message || error}`);
      }
    }
    throw new Error(`更新源不可用（${errors.join('；')}）`);
  }

  async function fetchLatest() {
    const manifest = await fetchFromMirrors('release/latest.json', false);
    if (!manifest || !manifest.version) throw new Error('版本清单格式不正确');
    return manifest;
  }

  async function sha256Hex(arrayBuffer) {
    const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function openHandleDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(HANDLE_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(HANDLE_STORE)) {
          request.result.createObjectStore(HANDLE_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('无法打开目录授权存储'));
    });
  }

  async function readStoredHandle() {
    const db = await openHandleDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE, 'readonly');
        const req = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error('读取目录授权失败'));
      });
    } finally {
      db.close();
    }
  }

  async function storeHandle(handle) {
    const db = await openHandleDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE, 'readwrite');
        tx.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('保存目录授权失败'));
      });
    } finally {
      db.close();
    }
  }

  async function ensurePermission(handle) {
    const opts = { mode: 'readwrite' };
    if (handle.queryPermission) {
      const state = await handle.queryPermission(opts);
      if (state === 'granted') return true;
    }
    if (handle.requestPermission) {
      const state = await handle.requestPermission(opts);
      return state === 'granted';
    }
    return true;
  }

  async function resolveDirectoryHandle({ prompt }) {
    let handle = null;
    try {
      handle = await readStoredHandle();
    } catch (error) {
      handle = null;
    }
    if (handle) {
      const granted = await ensurePermission(handle);
      if (granted) return handle;
    }
    if (!prompt) return null;
    if (typeof global.showDirectoryPicker !== 'function') {
      throw new Error('当前浏览器不支持选择目录，请手动解压更新');
    }
    const picked = await global.showDirectoryPicker({ mode: 'readwrite', id: 'italent-attendance-dir' });
    const granted = await ensurePermission(picked);
    if (!granted) throw new Error('未获得该目录的访问权限');
    await storeHandle(picked);
    return picked;
  }

  async function fileExists(dir, name) {
    try {
      await dir.getFileHandle(name);
      return true;
    } catch (error) {
      return false;
    }
  }

  async function looksLikeExtensionDir(dir) {
    if (!(await fileExists(dir, 'manifest.json'))) return false;
    const file = await (await dir.getFileHandle('manifest.json')).getFile();
    const manifest = JSON.parse(await file.text());
    return manifest && typeof manifest.name === 'string' && manifest.name.includes('iTalent');
  }

  function normalizeZipPath(path) {
    const clean = path.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!clean || clean.endsWith('/')) return null;
    if (clean.includes('..') || clean.startsWith('/')) throw new Error(`压缩包包含非法路径：${path}`);
    return clean;
  }

  async function writeZipEntries(dir, files) {
    for (const [rawPath, bytes] of Object.entries(files)) {
      const path = normalizeZipPath(rawPath);
      if (!path) continue;
      const parts = path.split('/');
      let target = dir;
      for (let i = 0; i < parts.length - 1; i += 1) {
        target = await target.getDirectoryHandle(parts[i], { create: true });
      }
      const fileName = parts[parts.length - 1];
      const handle = await target.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
    }
  }

  async function downloadPackage(manifest) {
    const path = manifest.packageUrl || `release/italent-attendance-tools-v${manifest.version}.zip`;
    const buffer = await fetchFromMirrors(path, true);
    if (manifest.sha256) {
      const actual = await sha256Hex(buffer);
      if (actual !== String(manifest.sha256).toLowerCase()) {
        throw new Error('更新包校验失败，已取消更新');
      }
    }
    return buffer;
  }

  async function checkForUpdate() {
    const manifest = await fetchLatest();
    const current = currentVersion();
    return {
      current,
      latest: manifest.version,
      hasUpdate: compareVersions(manifest.version, current) > 0,
      manifest
    };
  }

  async function applyUpdate(manifest) {
    const buffer = await downloadPackage(manifest);
    if (!global.fflate || !global.fflate.unzipSync) {
      throw new Error('缺少解压组件，请使用手动更新');
    }
    const files = global.fflate.unzipSync(new Uint8Array(buffer));
    const dir = await resolveDirectoryHandle({ prompt: true });
    if (!(await looksLikeExtensionDir(dir))) {
      throw new Error('所选目录不是 iTalent 出勤统计扩展目录，请重新选择');
    }
    await writeZipEntries(dir, files);
    return { version: manifest.version, fileCount: Object.keys(files).length, directory: dir.name || '' };
  }

  function reloadExtension() {
    if (global.chrome && chrome.runtime && chrome.runtime.reload) {
      chrome.runtime.reload();
    }
  }

  global.ITALENT_ATTENDANCE_UPDATER = {
    MIRRORS,
    checkForUpdate,
    fetchLatest,
    applyUpdate,
    resolveDirectoryHandle,
    reloadExtension,
    compareVersions,
    currentVersion
  };
})(typeof window !== 'undefined' ? window : globalThis);
