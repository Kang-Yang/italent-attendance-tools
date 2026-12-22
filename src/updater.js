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

  function effectiveMirrors() {
    const override = global.__ITALENT_UPDATER_TEST__;
    if (override && typeof override.baseUrl === 'string' && override.baseUrl) {
      return [override.baseUrl.replace(/\/+$/, '')];
    }
    return MIRRORS;
  }

  function mirrorUrl(host, path) {
    if (/^https?:\/\//i.test(host)) return `${host}/${path}`;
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

  async function readResponseBuffer(response, onProgress) {
    if (!onProgress || !response.body || typeof response.body.getReader !== 'function') {
      return response.arrayBuffer();
    }
    const total = Number(response.headers.get('content-length')) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress(total ? Math.min(100, Math.round((received / total) * 100)) : -1, received, total);
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return merged.buffer;
  }

  async function fetchFromMirrors(path, asArrayBuffer, onProgress) {
    const errors = [];
    for (const host of effectiveMirrors()) {
      const url = mirrorUrl(host, path);
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) {
          errors.push(`${host}: HTTP ${response.status}`);
          continue;
        }
        if (!asArrayBuffer) return await response.json();
        return await readResponseBuffer(response, onProgress);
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

  function isOurExtensionManifest(manifest) {
    return Boolean(
      manifest &&
      manifest.manifest_version === 3 &&
      manifest.name === 'iTalent 出勤统计' &&
      manifest.author === 'Coast' &&
      manifest.description === '统计 iTalent 系统出勤时长，支持打卡、公出、富余时间计算' &&
      manifest.action && manifest.action.default_popup === 'popup.html' &&
      manifest.action.default_icon && manifest.action.default_icon['16'] === 'icons/icon16.png' &&
      manifest.action.default_icon['48'] === 'icons/icon48.png' &&
      manifest.action.default_icon['128'] === 'icons/icon128.png'
    );
  }

  async function looksLikeExtensionDir(dir) {
    if (!(await fileExists(dir, 'manifest.json'))) return false;
    let manifest;
    try {
      const file = await (await dir.getFileHandle('manifest.json')).getFile();
      manifest = JSON.parse(await file.text());
    } catch (error) {
      return false;
    }
    return isOurExtensionManifest(manifest);
  }

  function normalizeZipPath(path) {
    const clean = path.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!clean || clean.endsWith('/')) return null;
    if (clean.includes('..') || clean.startsWith('/')) throw new Error(`压缩包包含非法路径：${path}`);
    return clean;
  }

  async function writeZipEntries(dir, files, onProgress) {
    const entries = Object.entries(files);
    let done = 0;
    for (const [rawPath, bytes] of entries) {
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
      done += 1;
      if (onProgress) onProgress(done, entries.length);
    }
  }

  async function downloadPackage(manifest, onProgress) {
    const path = manifest.packageUrl || `release/italent-attendance-tools-v${manifest.version}.zip`;
    const buffer = await fetchFromMirrors(path, true, onProgress);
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

  function reportProgress(onProgress, stage, payload) {
    if (typeof onProgress !== 'function') return;
    try { onProgress(Object.assign({ stage }, payload)); } catch (error) { /* 忽略回调异常 */ }
  }

  function countZipEntries(buffer) {
    const view = new DataView(buffer);
    const length = view.byteLength;
    for (let i = length - 22; i >= 0; i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) {
        return view.getUint16(i + 10, true);
      }
    }
    return 0;
  }

  function unzipWithProgress(buffer, onFile) {
    const fflate = global.fflate;
    const zipTotal = countZipEntries(buffer);
    if (!fflate.Unzip || !fflate.UnzipInflate) {
      const files = fflate.unzipSync(new Uint8Array(buffer));
      const names = Object.keys(files);
      names.forEach((name, index) => onFile(name, index + 1, names.length));
      return files;
    }
    const files = {};
    const unzipper = new fflate.Unzip();
    unzipper.register(fflate.UnzipInflate);
    unzipper.onfile = (file) => {
      const chunks = [];
      file.ondata = (err, data, final) => {
        if (err) throw err;
        chunks.push(data);
        if (!final) return;
        const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.length;
        }
        files[file.name] = merged;
        if (onFile) onFile(file.name, Object.keys(files).length, zipTotal || Object.keys(files).length);
      };
      file.start();
    };
    unzipper.push(new Uint8Array(buffer), true);
    return files;
  }

  async function applyUpdate(manifest, onProgress) {
    reportProgress(onProgress, 'download', { percent: 0 });
    const buffer = await downloadPackage(manifest, (percent, received, total) => {
      reportProgress(onProgress, 'download', { percent, received, total });
    });
    reportProgress(onProgress, 'download', { percent: 100 });
    if (!global.fflate || !global.fflate.unzipSync) {
      throw new Error('缺少解压组件，请使用手动更新');
    }
    const files = unzipWithProgress(buffer, (name, done, total) => {
      reportProgress(onProgress, 'unzip', { done, total: total || done, name });
    });
    reportProgress(onProgress, 'unzip', { done: Object.keys(files).length, total: Object.keys(files).length });
    const dir = await resolveDirectoryHandle({ prompt: true });
    if (!(await looksLikeExtensionDir(dir))) {
      throw new Error('所选目录不是 iTalent 出勤统计扩展目录，请重新选择');
    }
    await writeZipEntries(dir, files, (done, total) => {
      reportProgress(onProgress, 'write', { done, total });
    });
    reportProgress(onProgress, 'done', { total: Object.keys(files).length });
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
