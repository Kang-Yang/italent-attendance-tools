/**
 * 扩展自更新：拉取版本清单 → 下载 zip → 校验 → 解压 → 写回扩展目录 → 重载
 * 依赖 vendor/fflate.js 提供的 unzipSync
 */
(function initExtUpdater(global) {
  const REPO_OWNER = 'Kang-Yang';
  const REPO_NAME = 'italent-attendance-tools';
  const BRANCH = 'master';
  const MIRRORS = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net', 'raw.githubusercontent.com'];
  const HANDLE_DB = 'italent-attendance-updater';
  const HANDLE_STORE = 'dir-handle';
  const HANDLE_KEY = 'extension-dir';
  const FETCH_TIMEOUT_MS = 30000;
  // 版本清单很小，单独用更短超时，避免全部镜像无响应时长时间停在“检查更新中”
  const LATEST_TIMEOUT_MS = 8000;
  // 检查更新时，首个镜像返回后再短暂收集其他镜像的版本，避免个别节点慢/挂起拖住整次检查
  const LATEST_GRACE_MS = 1200;
  // 写回文件时的并发上限，减少 File System Access API 串行往返耗时
  const WRITE_CONCURRENCY = 4;
  const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;
  const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 2000;

  function effectiveMirrors() {
    const override = global.__ITALENT_UPDATER_TEST__;
    if (override && typeof override.baseUrl === 'string' && override.baseUrl) {
      return [override.baseUrl.replace(/\/+$/, '')];
    }
    return MIRRORS;
  }

  function mirrorUrl(host, path) {
    if (/^https?:\/\//i.test(host)) return `${host}/${path}`;
    if (host === 'raw.githubusercontent.com') {
      return `https://${host}/${REPO_OWNER}/${REPO_NAME}/${BRANCH}/${path}`;
    }
    return `https://${host}/gh/${REPO_OWNER}/${REPO_NAME}@${BRANCH}/${path}`;
  }

  function fetchTimeoutMs() {
    const override = global.__ITALENT_UPDATER_TEST__;
    const value = override && Number(override.fetchTimeoutMs);
    return Number.isFinite(value) && value > 0 ? value : FETCH_TIMEOUT_MS;
  }

  function latestTimeoutMs() {
    const override = global.__ITALENT_UPDATER_TEST__;
    const value = override && Number(override.latestTimeoutMs);
    if (Number.isFinite(value) && value > 0) return value;
    const fallback = override && Number(override.fetchTimeoutMs);
    if (Number.isFinite(fallback) && fallback > 0) return fallback;
    return LATEST_TIMEOUT_MS;
  }

  function latestGraceMs() {
    const override = global.__ITALENT_UPDATER_TEST__;
    const value = override && Number(override.latestGraceMs);
    return Number.isFinite(value) && value >= 0 ? value : LATEST_GRACE_MS;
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
    const headers = response.headers && typeof response.headers.get === 'function' ? response.headers : null;
    const declaredTotal = headers ? Number(headers.get('content-length')) || 0 : 0;
    if (declaredTotal > MAX_PACKAGE_BYTES) {
      throw new Error('更新包过大');
    }
    if (!onProgress || !response.body || typeof response.body.getReader !== 'function') {
      const buffer = await response.arrayBuffer();
      if (buffer && Number(buffer.byteLength) > MAX_PACKAGE_BYTES) {
        throw new Error('更新包过大');
      }
      return buffer;
    }
    const total = declaredTotal;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.length > MAX_PACKAGE_BYTES) {
        try { await reader.cancel(); } catch (error) { /* 忽略取消异常 */ }
        throw new Error('更新包过大');
      }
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

  async function fetchAllMirrors(path, asArrayBuffer, onProgress) {
    const mirrors = effectiveMirrors();
    const errors = [];
    const controllers = [];
    const pending = mirrors.map(async host => {
      const url = mirrorUrl(host, path);
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      if (controller) controllers.push(controller);
      let timer = null;
      try {
        if (controller) {
          timer = setTimeout(() => controller.abort(), asArrayBuffer ? fetchTimeoutMs() : latestTimeoutMs());
        }
        const options = { cache: 'no-store' };
        if (controller) options.signal = controller.signal;
        const response = await fetch(url, options);
        if (!response.ok) {
          errors.push(`${host}: HTTP ${response.status}`);
          return null;
        }
        if (!asArrayBuffer) return { host, value: await response.json() };
        return { host, value: await readResponseBuffer(response, onProgress) };
      } catch (error) {
        const reason = error && error.name === 'AbortError'
          ? '请求超时'
          : error && error.message ? error.message : error;
        errors.push(`${host}: ${reason}`);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    });
    const results = await collectMirrorResults(pending, latestGraceMs(), () => {
      controllers.forEach(controller => {
        try { controller.abort(); } catch (error) { /* 忽略取消异常 */ }
      });
    });
    const found = results.filter(Boolean);
    if (found.length === 0) {
      throw new Error(`更新源不可用（${errors.join('；')}）`);
    }
    return found;
  }

  function collectMirrorResults(pending, graceMs, onFinish) {
    return new Promise(resolve => {
      const results = new Array(pending.length).fill(null);
      let remaining = pending.length;
      let graceTimer = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (graceTimer) clearTimeout(graceTimer);
        graceTimer = null;
        if (typeof onFinish === 'function') onFinish();
        resolve(results);
      };
      pending.forEach((request, index) => {
        request.then(value => { results[index] = value; }, () => { results[index] = null; }).then(() => {
          remaining -= 1;
          if (settled) return;
          if (remaining === 0) {
            finish();
          } else if (!graceTimer && results.some(Boolean)) {
            graceTimer = setTimeout(finish, graceMs);
          }
        });
      });
    });
  }

  async function fetchLatest() {
    // 单个 CDN 节点可能缓存滞后，这里向全部镜像询问并取版本最高的一份清单
    const found = await fetchAllMirrors('release/latest.json', false);
    let best = null;
    const invalid = [];
    for (const item of found) {
      try {
        const manifest = validateManifest(item.value);
        if (!best || compareVersions(manifest.version, best.version) > 0) best = manifest;
      } catch (error) {
        invalid.push(`${item.host}: ${error && error.message ? error.message : error}`);
      }
    }
    if (!best) {
      throw new Error(`版本清单无效（${invalid.join('；')}）`);
    }
    return best;
  }

  function normalizePackagePath(value) {
    const path = String(value || '').trim();
    if (!path ||
      path.includes('\\') ||
      path.startsWith('/') ||
      /^[a-z][a-z0-9+.-]*:/i.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..') ||
      !/^release\/[A-Za-z0-9._/-]+\.zip$/i.test(path)) {
      throw new Error('版本清单中的更新包路径不合法');
    }
    return path;
  }

  function isValidSha256(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
  }

  function validateManifest(manifest) {
    if (!manifest || typeof manifest !== 'object') {
      throw new Error('版本清单格式不正确');
    }
    if (typeof manifest.version !== 'string' || !/^\d+(?:\.\d+)*$/.test(manifest.version)) {
      throw new Error('版本清单格式不正确');
    }
    normalizePackagePath(manifest.packageUrl || `release/italent-attendance-tools-v${manifest.version}.zip`);
    if (!isValidSha256(manifest.sha256)) {
      throw new Error('版本清单缺少有效的 SHA-256 校验值');
    }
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
    const stored = await getUsableStoredHandle();
    if (stored) return stored;
    if (!prompt) return null;
    if (typeof global.showDirectoryPicker !== 'function') {
      throw new Error('当前浏览器不支持选择目录，请手动解压更新');
    }
    const picked = await global.showDirectoryPicker({ mode: 'readwrite', id: 'italent-attendance-dir' });
    const granted = await ensurePermission(picked);
    if (!granted) throw new Error('未获得该目录的访问权限');
    if (!(await looksLikeExtensionDir(picked))) {
      throw new Error('所选目录不是 iTalent 出勤统计扩展目录，请重新选择');
    }
    await storeHandle(picked);
    return picked;
  }

  async function clearStoredHandle() {
    try {
      const db = await openHandleDb();
      try {
        await new Promise(resolve => {
          const tx = db.transaction(HANDLE_STORE, 'readwrite');
          const store = tx.objectStore(HANDLE_STORE);
          const finish = () => resolve();
          tx.oncomplete = finish;
          tx.onerror = finish;
          if (typeof store.delete === 'function') {
            store.delete(HANDLE_KEY);
          } else {
            finish();
          }
        });
      } finally {
        db.close();
      }
    } catch (error) {
      /* 清理旧目录授权失败时继续流程，重新选择即可 */
    }
  }

  async function getUsableStoredHandle() {
    let handle = null;
    try {
      handle = await readStoredHandle();
    } catch (error) {
      return null;
    }
    if (!handle) return null;
    try {
      const granted = await ensurePermission(handle);
      if (granted && await looksLikeExtensionDir(handle)) return handle;
    } catch (error) {
      /* 句柄失效或权限变化，走重新选择 */
    }
    await clearStoredHandle();
    return null;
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
    const raw = String(path || '').replace(/\\/g, '/');
    if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
      throw new Error(`压缩包包含非法路径：${path}`);
    }
    const clean = raw.replace(/^(\.\/)+/, '');
    if (!clean || clean.endsWith('/')) return null;
    const parts = clean.split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) {
      throw new Error(`压缩包包含非法路径：${path}`);
    }
    return parts.join('/');
  }

  function collectZipEntries(files) {
    const entries = [];
    for (const [rawPath, bytes] of Object.entries(files)) {
      const path = normalizeZipPath(rawPath);
      if (!path) continue;
      entries.push({ rawPath, path, bytes });
    }
    if (entries.length === 0) throw new Error('更新包为空');

    // 打包脚本会把扩展放进 italent-attendance-tools/ 顶层目录，写回时剥离该目录。
    const firstRoot = entries[0].path.split('/')[0];
    const allUnderRoot = entries.every(entry => {
      const parts = entry.path.split('/');
      return parts.length > 1 && parts[0] === firstRoot;
    });
    if (allUnderRoot) {
      entries.forEach(entry => {
        entry.path = entry.path.split('/').slice(1).join('/');
      });
    }

    const seen = new Set();
    entries.forEach(entry => {
      if (seen.has(entry.path)) throw new Error(`压缩包包含重复路径：${entry.path}`);
      seen.add(entry.path);
    });
    return entries;
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    return String.fromCharCode.apply(null, Array.from(bytes || []));
  }

  function validatePackageEntries(entries, manifest) {
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new Error('更新包文件数量过多');
    }
    let totalBytes = 0;
    let manifestEntry = null;
    for (const entry of entries) {
      const size = entry.bytes && typeof entry.bytes.byteLength === 'number' ? entry.bytes.byteLength : 0;
      totalBytes += size;
      if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
        throw new Error('更新包解压后过大');
      }
      if (entry.path === 'manifest.json') manifestEntry = entry;
    }
    if (!manifestEntry) {
      throw new Error('更新包缺少 manifest.json');
    }
    let packaged;
    try {
      packaged = JSON.parse(decodeUtf8(manifestEntry.bytes));
    } catch (error) {
      throw new Error('更新包 manifest.json 无法解析');
    }
    if (!isOurExtensionManifest(packaged)) {
      throw new Error('更新包不是 iTalent 出勤统计扩展');
    }
    if (packaged.version !== manifest.version) {
      throw new Error('更新包版本与版本清单不一致');
    }
  }

  async function rollbackWrites(records, createdDirs) {
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const record = records[index];
      try {
        if (record.existed && record.backup) {
          const handle = await record.target.getFileHandle(record.name, { create: true });
          const writable = await handle.createWritable();
          await writable.write(record.backup);
          await writable.close();
        } else if (!record.existed) {
          await record.target.removeEntry(record.name);
        }
      } catch (error) {
        // 尽力恢复其余文件，避免单个回滚失败中断后续恢复。
      }
    }
    for (let index = createdDirs.length - 1; index >= 0; index -= 1) {
      const item = createdDirs[index];
      try {
        await item.parent.removeEntry(item.name);
      } catch (error) {
        // 目录可能已有其他文件，保留即可。
      }
    }
  }

  async function writeZipEntries(dir, entries, onProgress) {
    const records = [];
    const createdDirs = [];
    let done = 0;
    try {
      for (const entry of entries) {
        const parts = entry.path.split('/');
        let target = dir;
        for (let i = 0; i < parts.length - 1; i += 1) {
          const segment = parts[i];
          let child = null;
          try {
            child = await target.getDirectoryHandle(segment);
          } catch (error) {
            child = null;
          }
          if (!child) {
            child = await target.getDirectoryHandle(segment, { create: true });
            createdDirs.push({ parent: target, name: segment });
          }
          target = child;
        }
        const fileName = parts[parts.length - 1];
        let fileHandle = null;
        let existed = false;
        try {
          fileHandle = await target.getFileHandle(fileName);
          existed = true;
        } catch (error) {
          fileHandle = null;
        }
        if (!fileHandle) {
          fileHandle = await target.getFileHandle(fileName, { create: true });
        }
        const record = { target, name: fileName, existed, backup: null, entry };
        records.push(record);
        if (existed) {
          const file = await fileHandle.getFile();
          record.backup = await file.arrayBuffer();
          // 内容完全一致的文件（如 vendor/fflate.js、图标）跳过写入，减少磁盘往返
          record.unchanged = record.backup.byteLength === entry.bytes.byteLength &&
            new Uint8Array(record.backup).every((value, index) => value === entry.bytes[index]);
        }
      }

      let cursor = 0;
      let firstError = null;
      const workers = new Array(Math.min(WRITE_CONCURRENCY, records.length)).fill(null).map(async () => {
        for (;;) {
          if (firstError) return;
          const index = cursor;
          cursor += 1;
          if (index >= records.length) return;
          const record = records[index];
          try {
            if (record.unchanged) {
              done += 1;
              if (onProgress) onProgress(done, entries.length);
              continue;
            }
            const handle = record.existed
              ? await record.target.getFileHandle(record.name)
              : await record.target.getFileHandle(record.name, { create: true });
            const writable = await handle.createWritable();
            await writable.write(record.entry.bytes);
            await writable.close();
            done += 1;
            if (onProgress) onProgress(done, entries.length);
          } catch (error) {
            if (!firstError) firstError = error;
            return;
          }
        }
      });
      await Promise.all(workers.map(worker => worker.catch(error => error)));
      if (firstError) throw firstError;
    } catch (error) {
      await rollbackWrites(records, createdDirs);
      throw error;
    }
  }

  async function downloadPackage(manifest, onProgress) {
    validateManifest(manifest);
    const path = normalizePackagePath(manifest.packageUrl || `release/italent-attendance-tools-v${manifest.version}.zip`);
    const expected = String(manifest.sha256).toLowerCase();
    const errors = [];
    const controllers = [];
    let maxPercent = -1;
    const reportDownloadProgress = (percent, received, total) => {
      // 多镜像同时下载时只让进度前进，避免不同镜像的回调把进度条来回拉
      if (typeof percent === 'number' && percent >= 0 && percent > maxPercent) {
        maxPercent = percent;
        if (onProgress) onProgress(percent, received, total);
      } else if (percent === -1 && maxPercent < 0 && onProgress) {
        onProgress(percent, received, total);
      }
    };
    const attempts = effectiveMirrors().map(async host => {
      const url = mirrorUrl(host, path);
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      if (controller) controllers.push(controller);
      let timer = null;
      try {
        if (controller) {
          timer = setTimeout(() => controller.abort(), fetchTimeoutMs());
        }
        const options = { cache: 'no-store' };
        if (controller) options.signal = controller.signal;
        const response = await fetch(url, options);
        if (!response.ok) {
          errors.push(`${host}: HTTP ${response.status}`);
          return null;
        }
        const buffer = await readResponseBuffer(response, reportDownloadProgress);
        const actual = await sha256Hex(buffer);
        if (actual !== expected) {
          // 单个镜像可能缓存了旧字节，其他镜像仍在校验中
          errors.push(`${host}: SHA-256 不匹配`);
          return null;
        }
        controllers.forEach(other => {
          if (other !== controller) {
            try { other.abort(); } catch (error) { /* 忽略取消异常 */ }
          }
        });
        return buffer;
      } catch (error) {
        const reason = error && error.name === 'AbortError'
          ? '请求超时'
          : error && error.message ? error.message : error;
        errors.push(`${host}: ${reason}`);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    });
    const results = await Promise.all(attempts);
    const succeeded = results.find(Boolean);
    if (succeeded) return succeeded;
    if (errors.length > 0 && errors.every(detail => /SHA-256 不匹配/.test(detail))) {
      throw new Error('更新包校验失败，已取消更新');
    }
    throw new Error(`更新包下载失败（${errors.join('；')}）`);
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
    if (zipTotal > MAX_ZIP_ENTRIES) throw new Error('更新包文件数量过多');
    if (!fflate.Unzip || !fflate.UnzipInflate) {
      const files = fflate.unzipSync(new Uint8Array(buffer));
      const names = Object.keys(files);
      let totalBytes = 0;
      names.forEach(name => {
        totalBytes += files[name].byteLength;
        if (totalBytes > MAX_UNCOMPRESSED_BYTES) throw new Error('更新包解压后过大');
      });
      names.forEach((name, index) => { if (onFile) onFile(name, index + 1, names.length); });
      return files;
    }
    const files = {};
    let declaredBytes = 0;
    let writtenBytes = 0;
    const unzipper = new fflate.Unzip();
    unzipper.register(fflate.UnzipInflate);
    unzipper.onfile = (file) => {
      // 先按 ZIP 头声明的大小拦截压缩炸弹，避免解压阶段分配过量内存
      const declared = Number(file.originalSize);
      if (Number.isFinite(declared) && declared > 0) {
        declaredBytes += declared;
        if (declaredBytes > MAX_UNCOMPRESSED_BYTES) throw new Error('更新包解压后过大');
      }
      const chunks = [];
      file.ondata = (err, data, final) => {
        if (err) throw err;
        if (data) {
          writtenBytes += data.length;
          if (writtenBytes > MAX_UNCOMPRESSED_BYTES) throw new Error('更新包解压后过大');
          chunks.push(data);
        }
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
    validateManifest(manifest);
    // 目录选择器需要用户手势触发；在下载/解压前先完成目录授权与校验。
    const dir = await resolveDirectoryHandle({ prompt: true });
    if (!dir || !(await looksLikeExtensionDir(dir))) {
      throw new Error('所选目录不是 iTalent 出勤统计扩展目录，请重新选择');
    }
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
    const entries = collectZipEntries(files);
    validatePackageEntries(entries, manifest);
    reportProgress(onProgress, 'unzip', { done: entries.length, total: entries.length });
    await writeZipEntries(dir, entries, (done, total) => {
      reportProgress(onProgress, 'write', { done, total });
    });
    reportProgress(onProgress, 'done', { total: entries.length });
    return { version: manifest.version, fileCount: entries.length, directory: dir.name || '' };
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
