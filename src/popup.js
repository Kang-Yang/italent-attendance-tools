/**
 * iTalent 出勤统计 - Popup Script
 * 弹出窗口交互逻辑
 */

// DOM 元素
const startBtn = document.getElementById('startBtn');
const statusText = document.getElementById('statusText');
const resultCard = document.getElementById('resultCard');
const settingsCard = document.getElementById('settingsCard');
const todayFirstCardEl = document.getElementById('todayFirstCard');
const todayFirstCardValueEl = document.getElementById('todayFirstCardValue');
const todayFirstCardRefreshBtn = document.getElementById('todayFirstCardRefresh');
const todayLeaveTimeEl = document.getElementById('todayLeaveTime');
const todayLeaveTimeValueEl = document.getElementById('todayLeaveTimeValue');
const standardHoursInput = document.getElementById('standardHours');
const earlyLeaveHoursInput = document.getElementById('earlyLeaveHours');
const autoCurrentMonthCheckbox = document.getElementById('autoCurrentMonth');
const includeTodayCheckbox = document.getElementById('includeToday');
const copyBtn = document.getElementById('copyBtn');
const copyFeedback = document.getElementById('copyFeedback');
const versionText = document.getElementById('versionText');
const changelogLink = document.getElementById('changelogLink');
const changelogModal = document.getElementById('changelogModal');
const changelogVersion = document.getElementById('changelogVersion');
const releaseList = document.getElementById('releaseList');
const closeChangelogBtn = document.getElementById('closeChangelogBtn');
const closeChangelogAction = document.getElementById('closeChangelogAction');
const openFullChangelogBtn = document.getElementById('openFullChangelogBtn');
const updateLink = document.getElementById('updateLink');
const startBtnContent = startBtn.innerHTML;

// 结果显示元素
const totalHoursEl = document.getElementById('totalHours');
const workDaysEl = document.getElementById('workDays');
const expectedHoursEl = document.getElementById('expectedHours');
const netSurplusEl = document.getElementById('netSurplus');
const detailListEl = document.getElementById('detailList');
const copyBtnContent = copyBtn.innerHTML;
let copyFeedbackTimer = null;

// 存储统计结果
let lastResult = null;
const ITALENT_HOME_URL = 'https://www.italent.cn/';
let lastITalentUrl = ITALENT_HOME_URL;
let lastITalentStaffId = '';
const LOGIN_COOKIE_PREFIX = ['key', ''].join('-');
const LOGIN_COOKIE_SEPARATOR = String.fromCharCode(61);

// 节假日数据源：CDN 优先，镜像回退；全部失败则使用扩展内置表
const HOLIDAY_SOURCES = [
  'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master',
  'https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master',
  'https://gcore.jsdelivr.net/gh/NateScarlet/holiday-cn@master'
];
const HOLIDAY_CACHE_KEY = 'holidayDaysCache';
const HOLIDAY_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
// 未覆盖当前年+次年的残缺缓存只短期有效，避免长期占用
const HOLIDAY_PARTIAL_CACHE_TTL = 24 * 60 * 60 * 1000;
const HOLIDAY_FETCH_TIMEOUT = 4000;
// 缓存缺失/过期时首屏最多等这么久；超时先用内置表出结果，抓取完成后再自动纠偏
const HOLIDAY_FIRST_PAINT_WAIT = 1500;
let holidayDaysCache = null;

function getHolidayTargetYears() {
  const year = new Date().getFullYear();
  return [year, year + 1];
}

async function fetchHolidayYear(base, year) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOLIDAY_FETCH_TIMEOUT);
  try {
    const response = await fetch(`${base}/${year}.json`, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const data = await response.json();
    const days = Array.isArray(data) ? data : data && Array.isArray(data.days) ? data.days : null;
    if (!days) return null;
    const valid = days.filter(day => day && /^\d{4}-\d{2}-\d{2}$/.test(String(day.date)));
    return valid.length > 0 ? valid : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadHolidayDaysFromNetwork(years) {
  let best = null;
  for (const base of HOLIDAY_SOURCES) {
    const collected = [];
    const collectedYears = [];
    for (const year of years) {
      const days = await fetchHolidayYear(base, year);
      if (days) {
        collected.push(...days);
        collectedYears.push(year);
      }
    }
    if (collected.length === 0) continue;
    const result = { days: collected, source: base, years: collectedYears };
    if (collectedYears.length === years.length) return result;
    if (!best || collectedYears.length > best.years.length) best = result;
  }
  return best;
}

async function readCachedHolidayDays() {
  try {
    const stored = (await chrome.storage.local.get(HOLIDAY_CACHE_KEY))[HOLIDAY_CACHE_KEY];
    if (stored && Array.isArray(stored.days) && stored.days.length > 0) {
      holidayDaysCache = stored.days;
      return stored;
    }
  } catch (e) {
    console.log('读取节假日缓存失败:', e);
  }
  return null;
}

async function refreshHolidayDays() {
  try {
    const result = await loadHolidayDaysFromNetwork(getHolidayTargetYears());
    if (!result || result.days.length === 0) {
      console.log('[holiday] 未获取到节假日数据，改用内置表');
      return false;
    }
    const { days, source, years } = result;
    holidayDaysCache = days;
    await chrome.storage.local.set({ [HOLIDAY_CACHE_KEY]: { fetchedAt: Date.now(), days, source, years } });
    console.log(`[holiday] 节假日数据已更新：${days.length} 天，来源 ${source}，年份 ${years.join(',')}`);
    return true;
  } catch (e) {
    console.log('刷新节假日数据失败，改用内置表:', e);
    return false;
  }
}

function isHolidayCacheFresh(cache) {
  if (!cache || !Number.isFinite(cache.fetchedAt)) return false;
  const cachedYears = Array.isArray(cache.years) ? cache.years : [];
  const coversTargetYears = getHolidayTargetYears().every(year => cachedYears.includes(year));
  const ttl = coversTargetYears ? HOLIDAY_CACHE_TTL : HOLIDAY_PARTIAL_CACHE_TTL;
  return Date.now() - cache.fetchedAt < ttl;
}

// 确保节假日数据可用：
// - 缓存新鲜：立即返回，不阻塞首屏
// - 缓存缺失/过期：限时等待抓取；超时则先返回，调用方用内置表出结果，抓取完成后据 pending 自动纠偏
async function ensureHolidayDays() {
  const cache = await readCachedHolidayDays();
  if (isHolidayCacheFresh(cache)) return { pending: null };

  const pending = refreshHolidayDays();
  const winner = await Promise.race([
    pending.then(() => 'done'),
    new Promise(resolve => setTimeout(() => resolve('timeout'), HOLIDAY_FIRST_PAINT_WAIT))
  ]);
  return winner === 'done' ? { pending: null } : { pending };
}

// 初始化：加载保存的设置
document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (versionText && chrome.runtime && chrome.runtime.getManifest) {
      versionText.textContent = `v${chrome.runtime.getManifest().version}`;
    }
    maybeShowChangelogAfterUpdate();

    const saved = await chrome.storage.local.get(['standardHours', 'earlyLeaveHours', 'autoCurrentMonth', 'includeToday', 'lastITalentUrl']);
    if (saved.standardHours !== undefined) standardHoursInput.value = saved.standardHours;
    if (saved.earlyLeaveHours !== undefined) earlyLeaveHoursInput.value = saved.earlyLeaveHours;
    autoCurrentMonthCheckbox.checked = saved.autoCurrentMonth !== false;
    includeTodayCheckbox.checked = saved.includeToday === true;
    if (isAllowedITalentUrl(saved.lastITalentUrl)) {
      lastITalentUrl = saved.lastITalentUrl;
    }
  } catch (e) {
    console.log('加载设置失败:', e);
  }

  setupDetailTagInteraction();

  // 激活节假日数据：缓存新鲜立即使用；缺失/过期限时等待，超时先用内置表出结果，抓到数据后自动纠偏重算
  const { pending: pendingHoliday } = await ensureHolidayDays();
  runStatistics({ auto: true });
  if (pendingHoliday) {
    pendingHoliday.then(ok => {
      if (ok) runStatistics({ auto: true, queueIfBusy: true });
    });
  }
});

[standardHoursInput, earlyLeaveHoursInput].forEach(input => {
  input.addEventListener('input', saveSettings);
});
autoCurrentMonthCheckbox.addEventListener('change', saveSettings);
includeTodayCheckbox.addEventListener('change', saveSettings);

if (changelogLink) changelogLink.addEventListener('click', openChangelogModal);

if (closeChangelogBtn) closeChangelogBtn.addEventListener('click', closeChangelogModal);
if (closeChangelogAction) closeChangelogAction.addEventListener('click', closeChangelogModal);
if (changelogModal) {
  changelogModal.addEventListener('click', event => {
    if (event.target === changelogModal) closeChangelogModal();
  });
}
if (openFullChangelogBtn) {
  openFullChangelogBtn.addEventListener('click', () => {
    const changelogUrl = chrome.runtime.getURL('changelog.html');
    chrome.tabs.create({ url: changelogUrl });
  });
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && changelogModal && !changelogModal.classList.contains('hidden')) {
    closeChangelogModal();
  }
});

async function maybeShowChangelogAfterUpdate() {
  if (!changelogModal || !changelogLink) return;
  if (!chrome.storage || !chrome.storage.local || !chrome.runtime || !chrome.runtime.getManifest) return;
  const version = chrome.runtime.getManifest().version;
  const key = 'pendingChangelogVersion';
  try {
    const stored = (await chrome.storage.local.get(key))[key];
    if (stored !== version) return;
    await chrome.storage.local.remove(key);
    await openChangelogModal(version);
  } catch (error) {
    console.warn('[更新日志] 自动展示失败:', error);
  }
}

async function openChangelogModal(focusVersion = '') {
  if (!changelogModal) return;

  const changelogApi = window.ITALENT_ATTENDANCE_CHANGELOG;
  const version = changelogApi
    ? changelogApi.getCurrentVersion()
    : chrome.runtime && chrome.runtime.getManifest
      ? chrome.runtime.getManifest().version
      : '--';
  if (changelogVersion) changelogVersion.textContent = `全部版本记录 · 当前 v${version}`;
  if (releaseList) {
    releaseList.textContent = '正在加载更新日志...';
  }

  changelogModal.classList.remove('hidden');

  if (!releaseList || !changelogApi) return;

  try {
    const entries = await changelogApi.loadEntries();
    changelogApi.renderEntries(releaseList, entries, {
      headingTag: 'h3',
      sectionClass: 'release-section',
      headingClass: 'release-version',
      listClass: 'release-items'
    });
    if (focusVersion) {
      const target = Array.from(releaseList.querySelectorAll('.release-version'))
        .find(node => node.textContent.startsWith(`v${focusVersion}`));
      if (target) target.scrollIntoView({ block: 'nearest' });
    }
  } catch (error) {
    releaseList.textContent = error.message || '更新日志读取失败';
  }
}

function closeChangelogModal() {
  if (!changelogModal) return;
  const focusWasInside = changelogModal.contains(document.activeElement);
  changelogModal.classList.add('hidden');
  if (focusWasInside && changelogLink) changelogLink.blur();
}

// 保存设置
async function saveSettings() {
  try {
    await chrome.storage.local.set({
      standardHours: getNumberInputValue(standardHoursInput, 9),
      earlyLeaveHours: getNumberInputValue(earlyLeaveHoursInput, 2),
      autoCurrentMonth: autoCurrentMonthCheckbox.checked,
      includeToday: includeTodayCheckbox.checked
    });
  } catch (e) {
    console.log('保存设置失败:', e);
  }
}

function isAllowedITalentUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' &&
      (parsed.hostname === 'italent.cn' || parsed.hostname.endsWith('.italent.cn'));
  } catch (e) {
    return false;
  }
}

function getNumberInputValue(input, fallback) {
  const value = parseFloat(input.value);
  return Number.isFinite(value) ? value : fallback;
}

// 显示状态
function showStatus(message, type = 'info') {
  statusText.textContent = message;
  statusText.className = `status ${type}`;
  statusText.classList.remove('hidden');
}

function showITalentRequiredStatus() {
  statusText.textContent = '请先打开 ';

  const link = document.createElement('a');
  link.href = lastITalentUrl;
  link.textContent = 'iTalent 出勤页面';
  link.addEventListener('click', event => {
    event.preventDefault();
    chrome.tabs.create({ url: lastITalentUrl });
  });

  statusText.appendChild(link);
  statusText.appendChild(document.createTextNode('，再点击扩展即可统计'));
  statusText.className = 'status warning';
  statusText.classList.remove('hidden');
}

function getResultFailureMessage(result) {
  if (!result) return '';
  if (result.message) return String(result.message);
  if (typeof result.error === 'string' && result.error !== 'NOT_LOGGED_IN' && result.error !== 'API_UNAVAILABLE') {
    return result.error;
  }
  return '';
}

function showITalentLoginStatus(detail = '') {
  const reason = String(detail || '').trim();
  statusText.textContent = '';

  const lead = document.createElement('span');
  lead.textContent = reason
    ? `iTalent 登录态已失效（${reason}）。请`
    : 'iTalent 登录态已失效。请';
  statusText.appendChild(lead);

  const link = document.createElement('a');
  link.href = 'https://www.italent.cn/';
  link.textContent = '打开 iTalent 登录页';
  link.addEventListener('click', event => {
    event.preventDefault();
    chrome.tabs.create({ url: link.href });
  });

  statusText.appendChild(link);
  statusText.appendChild(document.createTextNode('完成登录后，再回来点击“开始统计”（无需保持出勤页打开）。'));
  statusText.className = 'status error';
  statusText.classList.remove('hidden');
}

const AUTH_COOKIE_NAME_RE = /^(key-\d+|Tita_PC|ssn_Tita_PC)$/i;
const AUTH_COOKIE_SNAPSHOT_KEY = 'italentAuthCookieSnapshot';
const COOKIE_RENEW_EPS_SEC = 60;

function formatCookieExpiry(cookie) {
  if (!cookie) return '未知';
  if (cookie.session) return 'Session（随浏览器会话）';
  if (!Number.isFinite(cookie.expirationDate)) return '未知';
  const expiresAt = new Date(cookie.expirationDate * 1000);
  const remainMs = expiresAt.getTime() - Date.now();
  const remainMin = Math.round(remainMs / 60000);
  const remainText = remainMs <= 0
    ? '已过期'
    : (Math.abs(remainMin) >= 60
      ? `约剩余 ${Math.round(remainMin / 60)} 小时`
      : `约剩余 ${remainMin} 分钟`);
  return `${expiresAt.toISOString()}（本地 ${expiresAt.toLocaleString()}，${remainText}）`;
}

function formatExpiryFromEpochSec(expirationDate, session) {
  return formatCookieExpiry({ expirationDate, session: Boolean(session) });
}

function summarizeAuthCookie(cookie) {
  const isKey = /^key-\d+$/i.test(cookie.name || '');
  const rawValue = String(cookie.value || '');
  return {
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    valuePreview: isKey
      ? rawValue
      : `${rawValue.slice(0, 8)}…(len=${rawValue.length})`,
    expires: formatCookieExpiry(cookie),
    expirationDate: cookie.expirationDate || null,
    session: Boolean(cookie.session),
    httpOnly: Boolean(cookie.httpOnly),
    secure: Boolean(cookie.secure),
    sameSite: cookie.sameSite || ''
  };
}

function buildAuthCookieSnapshot(authCookies, inspectedAt) {
  const cookies = {};
  (authCookies || []).forEach(item => {
    cookies[item.name] = {
      expirationDate: item.expirationDate,
      session: item.session,
      valuePreview: item.valuePreview,
      domain: item.domain
    };
  });
  return { inspectedAt, cookies };
}

function describeAuthCookieChanges(previous, current) {
  if (!previous || !previous.cookies) {
    return {
      status: 'baseline',
      summary: '首次记录 cookie 快照，尚无对比基线',
      changes: []
    };
  }

  const prevMap = previous.cookies || {};
  const currMap = current.cookies || {};
  const names = Array.from(new Set([...Object.keys(prevMap), ...Object.keys(currMap)])).sort();
  const changes = [];

  names.forEach(name => {
    const prev = prevMap[name];
    const curr = currMap[name];
    if (!prev && curr) {
      changes.push({
        name,
        type: '新增',
        previousExpires: null,
        currentExpires: formatExpiryFromEpochSec(curr.expirationDate, curr.session),
        extendedSeconds: null,
        valueChanged: true
      });
      return;
    }
    if (prev && !curr) {
      changes.push({
        name,
        type: '消失',
        previousExpires: formatExpiryFromEpochSec(prev.expirationDate, prev.session),
        currentExpires: null,
        extendedSeconds: null,
        valueChanged: true
      });
      return;
    }

    const prevExp = Number(prev.expirationDate) || 0;
    const currExp = Number(curr.expirationDate) || 0;
    const extendedSeconds = Math.round(currExp - prevExp);
    const valueChanged = prev.valuePreview !== curr.valuePreview;

    if (extendedSeconds > COOKIE_RENEW_EPS_SEC) {
      changes.push({
        name,
        type: valueChanged ? '自动续签（过期延长且值变化）' : '自动续签（仅过期延长）',
        previousExpires: formatExpiryFromEpochSec(prev.expirationDate, prev.session),
        currentExpires: formatExpiryFromEpochSec(curr.expirationDate, curr.session),
        extendedSeconds,
        extendedHours: Math.round((extendedSeconds / 3600) * 10) / 10,
        valueChanged,
        gapFromPreviousInspectSec: previous.inspectedAt
          ? Math.round((Date.parse(current.inspectedAt) - Date.parse(previous.inspectedAt)) / 1000)
          : null
      });
      return;
    }

    if (extendedSeconds < -COOKIE_RENEW_EPS_SEC) {
      changes.push({
        name,
        type: valueChanged ? '过期缩短（值也变化）' : '过期缩短',
        previousExpires: formatExpiryFromEpochSec(prev.expirationDate, prev.session),
        currentExpires: formatExpiryFromEpochSec(curr.expirationDate, curr.session),
        extendedSeconds,
        valueChanged
      });
      return;
    }

    if (valueChanged) {
      changes.push({
        name,
        type: '值变化（过期几乎不变）',
        previousExpires: formatExpiryFromEpochSec(prev.expirationDate, prev.session),
        currentExpires: formatExpiryFromEpochSec(curr.expirationDate, curr.session),
        extendedSeconds,
        valueChanged: true
      });
    }
  });

  const renewed = changes.filter(item => String(item.type).indexOf('自动续签') === 0);
  if (renewed.length) {
    return {
      status: 'renewed',
      summary: `检测到自动续签：${renewed.map(item => `${item.name}(+${item.extendedHours}h)`).join('，')}`,
      previousInspectedAt: previous.inspectedAt,
      currentInspectedAt: current.inspectedAt,
      changes
    };
  }
  if (changes.length) {
    return {
      status: 'changed',
      summary: `cookie 有变化但未见明显续签：${changes.map(item => `${item.name}:${item.type}`).join('；')}`,
      previousInspectedAt: previous.inspectedAt,
      currentInspectedAt: current.inspectedAt,
      changes
    };
  }
  return {
    status: 'unchanged',
    summary: '相对上次快照，会话 cookie 过期时间与值预览均无明显变化',
    previousInspectedAt: previous.inspectedAt,
    currentInspectedAt: current.inspectedAt,
    changes: []
  };
}

async function listITalentAuthCookies() {
  if (!chrome.cookies || !chrome.cookies.getAll) return [];
  const cookies = await chrome.cookies.getAll({ domain: 'italent.cn' });
  return (cookies || [])
    .filter(cookie => AUTH_COOKIE_NAME_RE.test(cookie && cookie.name ? cookie.name : ''))
    .map(summarizeAuthCookie)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function logITalentAuthDiagnostics(reason = '', extra = {}) {
  try {
    const authCookies = await listITalentAuthCookies();
    const keyCookie = authCookies.find(item => /^key-\d+$/i.test(item.name));
    const sessionCookies = authCookies.filter(item => /^(Tita_PC|ssn_Tita_PC)$/i.test(item.name));
    const inspectedAt = new Date().toISOString();
    const currentSnapshot = buildAuthCookieSnapshot(authCookies, inspectedAt);

    let previousSnapshot = null;
    try {
      const saved = await chrome.storage.local.get([AUTH_COOKIE_SNAPSHOT_KEY]);
      previousSnapshot = saved[AUTH_COOKIE_SNAPSHOT_KEY] || null;
    } catch (error) {
      console.log('[iTalent 登录诊断] 读取上次 cookie 快照失败:', error && error.message);
    }

    const renewal = describeAuthCookieChanges(previousSnapshot, currentSnapshot);
    try {
      await chrome.storage.local.set({ [AUTH_COOKIE_SNAPSHOT_KEY]: currentSnapshot });
    } catch (error) {
      console.log('[iTalent 登录诊断] 保存 cookie 快照失败:', error && error.message);
    }

    const payload = {
      reason: reason || '诊断',
      inspectedAt,
      staffId: lastITalentStaffId || (keyCookie ? keyCookie.name.replace(/^key-/i, '') : ''),
      hasKeyCookie: Boolean(keyCookie),
      hasSessionCookie: sessionCookies.length > 0,
      renewal,
      authCookies,
      ...extra
    };
    console.log('[iTalent 登录诊断]', payload);
    if (renewal.status === 'renewed') {
      console.log('[iTalent 续签检测]', renewal.summary, renewal);
    } else {
      console.log('[iTalent 续签检测]', renewal.summary);
    }
    if (authCookies.length) {
      console.table(authCookies.map(item => ({
        name: item.name,
        domain: item.domain,
        expires: item.expires,
        httpOnly: item.httpOnly,
        secure: item.secure,
        sameSite: item.sameSite,
        valuePreview: item.valuePreview
      })));
    } else {
      console.warn('[iTalent 登录诊断] 未读到 key-* / Tita_PC / ssn_Tita_PC');
    }
    return payload;
  } catch (error) {
    console.warn('[iTalent 登录诊断] 失败:', error && error.message);
    return null;
  }
}

// 从浏览器 cookie 读取员工 ID（key-<数字>），不依赖已打开的标签页
async function readStaffIdFromCookies() {
  if (!chrome.cookies || !chrome.cookies.getAll) return '';
  try {
    const cookies = await chrome.cookies.getAll({ domain: 'italent.cn' });
    for (const cookie of cookies) {
      const match = /^key-(\d+)$/i.exec(cookie && cookie.name ? cookie.name : '');
      if (match) {
        lastITalentStaffId = match[1];
        return match[1];
      }
    }
  } catch (error) {
    console.log('[iTalent] 读取 cookie 员工 ID 失败:', error && error.message);
  }
  return '';
}

async function executeAttendanceStatsInExtension(config = {}) {
  const staffId = (await readStaffIdFromCookies()) || config.staffId || lastITalentStaffId || '';
  if (staffId) lastITalentStaffId = staffId;
  await logITalentAuthDiagnostics('扩展直调接口前', {
    lookupTodayFirstCard: Boolean(config.lookupTodayFirstCard),
    staffId
  });
  const result = await executeAttendanceStats({
    ...config,
    staffId,
    runtime: 'extension'
  });
  // 接口成功后可能触发服务端 Set-Cookie 续签，再拍一次对比
  await logITalentAuthDiagnostics(
    result && !result.error ? '扩展直调成功后' : '扩展直调结束后',
    {
      lookupTodayFirstCard: Boolean(config.lookupTodayFirstCard),
      resultError: result && result.error ? result.error : null,
      resultMessage: result ? getResultFailureMessage(result) : ''
    }
  );
  return result;
}

async function executeAttendanceStatsInTab(tab, config = {}) {
  await isITalentLoggedOut(tab);
  rememberITalentUrl(tab.url);
  const merged = {
    ...config,
    staffId: config.staffId || lastITalentStaffId || ''
  };
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: executeAttendanceStats,
    args: [merged]
  });
  return results && results[0] ? results[0].result : null;
}

function isAuthFailureResult(result) {
  if (!result) return false;
  if (result.error === 'NOT_LOGGED_IN') return true;
  const message = result.error === 'API_UNAVAILABLE'
    ? (result.message || '')
    : (typeof result.error === 'string' ? result.error : '');
  return /\bHTTP (401|403|419|302)\b|缺少 biz_data|未登录|登录态/i.test(message);
}

// 隐藏状态
function hideStatus() {
  statusText.classList.add('hidden');
}

async function rememberITalentUrl(url) {
  if (!isAllowedITalentUrl(url)) return;

  lastITalentUrl = url;
  try {
    await chrome.storage.local.set({ lastITalentUrl: url });
  } catch (e) {
    console.log('保存 iTalent 页面地址失败:', e);
  }
}

function readITalentLoginState(tab) {
  return chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: probeITalentCookies,
    args: [LOGIN_COOKIE_PREFIX, LOGIN_COOKIE_SEPARATOR]
  });
}

function probeITalentCookies(loginPrefix, separator) {
  const markers = String(document.cookie || '').split(';');
  let staffId = '';
  let loginFlag = '';
  for (const rawMarker of markers) {
    const marker = rawMarker.trim();
    const valueStart = marker.indexOf(separator);
    if (valueStart <= 0) continue;
    const name = marker.slice(0, valueStart);
    const value = marker.slice(valueStart + separator.length);
    const digits = name.slice(loginPrefix.length);
    if (name.indexOf(loginPrefix) === 0 && digits.length && !digits.replace(/[0-9]/g, '').length) {
      staffId = staffId || digits;
      loginFlag = loginFlag || value;
    }
  }
  return { loggedIn: loginFlag === 'true', staffId };
}

function formatFirstCardTime(value) {
  const text = String(value || '').trim();
  const timeMatch = text.match(/(\d{1,2}):(\d{2})(?::\d{2})?/);
  return timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : text || '--';
}

function setTodayFirstCardState(value, options = {}) {
  if (!todayFirstCardEl || !todayFirstCardValueEl) return;

  const { muted = false, loading = false, title = '今日原始首卡时间' } = options;
  todayFirstCardValueEl.textContent = value || '--';
  todayFirstCardEl.title = title;
  todayFirstCardEl.classList.toggle('is-muted', muted);
  todayFirstCardEl.classList.toggle('is-loading', loading);
  if (todayFirstCardRefreshBtn) {
    todayFirstCardRefreshBtn.disabled = loading;
  }
  if (loading) {
    setTodayLeaveTimeState('--', { muted: true, title: '正在读取今日首卡…' });
  }
}

// 解析 "HH:MM[:SS]" 为分钟数，失败返回 null
function parseClockMinutes(value) {
  const match = String(value || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// 由今日首卡 + 当日标准工时推算最早下班时间（不抵扣净富余）
function computeEarliestLeaveTime(firstCardText, standardHours) {
  const startMinutes = parseClockMinutes(firstCardText);
  if (startMinutes === null || !(standardHours > 0)) return null;

  let minutes = Math.round(startMinutes + standardHours * 60);
  if (minutes >= 24 * 60) minutes = 24 * 60 - 1;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function setTodayLeaveTimeState(value, options = {}) {
  if (!todayLeaveTimeEl || !todayLeaveTimeValueEl) return;
  const { muted = false, title = '最早下班时间' } = options;
  todayLeaveTimeValueEl.textContent = value || '--';
  todayLeaveTimeEl.title = title;
  todayLeaveTimeEl.classList.toggle('is-muted', muted);
}

// 根据统计结果/首卡结果刷新「最早下班」：需要今日标准工时
function updateTodayLeaveTime(result, firstCardText) {
  if (!todayLeaveTimeEl) return;
  const standardHours = result && result.todayStandardHours !== undefined
    ? Number(result.todayStandardHours)
    : NaN;
  if (!(standardHours > 0)) {
    setTodayLeaveTimeState('--', { muted: true, title: '今日为休息日或未取到今日标准工时' });
    return;
  }
  const leave = computeEarliestLeaveTime(firstCardText, standardHours);
  if (!leave) {
    setTodayLeaveTimeState('--', { muted: true, title: '暂无今日首卡，无法推算最早下班' });
    return;
  }
  setTodayLeaveTimeState(leave, { title: `最早下班 ${leave}（按今日标准工时 ${standardHours} 小时）` });
}

// 应用首卡信息：公出/出差早于原始首卡时，以更早的公出/出差开始时间为准
function applyFirstCardInfo(info, rawValue) {
  if (!info || !info.text || info.text === '--') {
    setTodayFirstCardState('暂无记录', {
      muted: true,
      title: '暂无今日打卡记录'
    });
    return;
  }

  const displayText = formatFirstCardTime(info.text);
  if (info.source && info.source !== '原始首卡' && info.reference) {
    const rawPart = info.rawText ? `，原始首卡 ${info.rawText}` : '';
    setTodayFirstCardState(displayText, {
      title: `今日首卡：${displayText}（${info.source} ${info.reference}${rawPart}）`
    });
    return;
  }

  setTodayFirstCardState(displayText, {
    title: `今日原始首卡时间：${rawValue || info.text}`
  });
}

// 候选页面顺序：当前页 → 出勤页 → 其他 iTalent 页面
async function findITalentTabsForLookup() {
  const ordered = [];
  const seen = [];
  const push = tab => {
    if (!tab || !tab.id || seen.indexOf(tab.id) >= 0) return;
    if (!isAllowedITalentUrl(tab.url)) return;
    seen.push(tab.id);
    ordered.push(tab);
  };

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  push(activeTab || null);

  const tabs = (await chrome.tabs.query({ url: ['https://*.italent.cn/*'] }))
    .filter(tab => isAllowedITalentUrl(tab.url));
  const attendanceView = tabs.find(tab => /EmpAttendanceDataList/.test(tab.url));
  push(attendanceView || null);
  tabs.forEach(push);
  return ordered;
}

async function findITalentTabForLookup() {
  const loggedInTab = await findLoggedInITalentTab();
  if (loggedInTab) return loggedInTab;
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return activeTab && isAllowedITalentUrl(activeTab.url) ? activeTab : null;
}

// 只挑真正在做考勤的页面，正式统计时由接口结果统一判定登录态，避免重复探测请求
async function findLoggedInITalentTab() {
  const tabs = await findITalentTabsForLookup();
  for (const tab of tabs) {
    if (isITalentLoginPage(tab.url)) continue;
    await isITalentLoggedOut(tab);
    if (/EmpAttendanceDataList/.test(tab.url)) return tab;
  }
  const anyTab = tabs.find(tab => !isITalentLoginPage(tab.url));
  return anyTab || null;
}

function isITalentLoginPage(url) {
  try {
    const parsed = new URL(url);
    if (!isAllowedITalentUrl(url)) return false;
    return /^\/login/i.test(parsed.pathname) || /[?&]ReturnUrl=/i.test(parsed.search);
  } catch (error) {
    return false;
  }
}

async function isITalentLoggedOut(tab) {
  if (!tab || !tab.url) return 'logged-in';
  if (isITalentLoginPage(tab.url)) return 'logged-out';

  try {
    const [result] = await readITalentLoginState(tab);
    const state = result && result.result;
    if (state && state.staffId) {
      lastITalentStaffId = state.staffId;
    }
    return state && state.staffId ? 'staff-known' : 'staff-unknown';
  } catch (error) {
    console.log('[iTalent 登录态] 无法读取页面 cookie：', tab.url, error && error.message);
    return 'unknown';
  }
}

let todayFirstCardLoading = false;

function applyTodayFirstCardResult(result) {
  if (result && (result.error === 'NOT_LOGGED_IN' || isAuthFailureResult(result))) {
    const reason = getResultFailureMessage(result);
    setTodayFirstCardState('需登录', {
      muted: true,
      title: reason
        ? `iTalent 登录态已失效：${reason}`
        : 'iTalent 登录态已失效，登录后再刷新今日首卡'
    });
    setTodayLeaveTimeState('--', { muted: true, title: 'iTalent 登录态已失效，暂无法推算最早下班' });
    return true;
  }
  if (!result || result.error) {
    setTodayFirstCardState('暂不可用', {
      muted: true,
      title: result && result.error
        ? `读取失败：${result.message || result.error}`
        : '今日首卡读取失败'
    });
    setTodayLeaveTimeState('--', { muted: true, title: '今日首卡读取失败，暂无法推算最早下班' });
    return true;
  }

  if (result.firstCardInfo) {
    applyFirstCardInfo(result.firstCardInfo, result.firstCard);
  } else if (result.firstCard && result.firstCard !== '--') {
    setTodayFirstCardState(formatFirstCardTime(result.firstCard), {
      title: `今日原始首卡时间：${result.firstCard}`
    });
  } else {
    setTodayFirstCardState('暂无记录', {
      muted: true,
      title: '暂无今日打卡记录'
    });
  }
  const firstCardText = result.firstCardInfo && result.firstCardInfo.text && result.firstCardInfo.text !== '--'
    ? result.firstCardInfo.text
    : (result.firstCard && result.firstCard !== '--' ? formatFirstCardTime(result.firstCard) : '');
  updateTodayLeaveTime(result, firstCardText);
  return true;
}

function getAttendanceRules() {
  return {
    standardHours: getNumberInputValue(standardHoursInput, 9),
    earlyLeaveHours: getNumberInputValue(earlyLeaveHoursInput, 2),
    holidayDays: holidayDaysCache
  };
}

async function loadTodayFirstCard() {
  if (todayFirstCardLoading) return;
  todayFirstCardLoading = true;

  setTodayFirstCardState('读取中...', {
    muted: true,
    loading: true,
    title: '正在读取今日原始首卡时间'
  });

  try {
    // 优先：扩展上下文直调接口（不依赖已打开的 iTalent 标签页）
    const config = { ...getAttendanceRules(), lookupTodayFirstCard: true };
    let result = null;
    try {
      result = await executeAttendanceStatsInExtension(config);
      if (result && !result.error) {
        applyTodayFirstCardResult(result);
        return;
      }
      if (isAuthFailureResult(result)) {
        await logITalentAuthDiagnostics('今日首卡判定未登录', {
          apiError: getResultFailureMessage(result) || result.error
        });
        applyTodayFirstCardResult(result);
        return;
      }
    } catch (error) {
      console.log('[今日首卡] 扩展直调失败，尝试页面注入:', error && error.message);
      await logITalentAuthDiagnostics('今日首卡扩展直调异常', {
        exception: error && error.message ? error.message : String(error)
      });
    }

    // 回退：已打开的 iTalent 页面注入（兼容页面筛选 / 旧环境）
    const tab = await findITalentTabForLookup();
    if (!tab) {
      if (result && result.error) {
        applyTodayFirstCardResult(result);
      } else {
        setTodayFirstCardState('需登录', {
          muted: true,
          title: '未读到可用登录态，请先打开 iTalent 登录'
        });
        setTodayLeaveTimeState('--', { muted: true, title: '未读到可用登录态，暂无法推算最早下班' });
      }
      return;
    }

    result = await executeAttendanceStatsInTab(tab, config);
    applyTodayFirstCardResult(result);
  } catch (error) {
    console.error('读取今日首卡失败:', error);
    setTodayFirstCardState('暂不可用', {
      muted: true,
      title: `读取失败：${error.message || String(error)}`
    });
    setTodayLeaveTimeState('--', { muted: true, title: '今日首卡读取失败，暂无法推算最早下班' });
  } finally {
    todayFirstCardLoading = false;
  }
}

if (todayFirstCardRefreshBtn) {
  todayFirstCardRefreshBtn.addEventListener('click', () => {
    loadTodayFirstCard();
  });
}

function updateTodayFirstCardFromResult(result) {
  if (!result || result.todayFirstCard === undefined) return;

  if (result.todayFirstCard === null) {
    setTodayFirstCardState('不在范围', {
      muted: true,
      title: '今天不在当前统计范围内'
    });
    setTodayLeaveTimeState('--', { muted: true, title: '今天不在当前统计范围内' });
    return;
  }

  if (result.todayFirstCardInfo) {
    applyFirstCardInfo(result.todayFirstCardInfo, result.todayFirstCard);
  } else if (result.todayFirstCard && result.todayFirstCard !== '--') {
    setTodayFirstCardState(formatFirstCardTime(result.todayFirstCard), {
      title: `今日原始首卡时间：${result.todayFirstCard}`
    });
  } else {
    setTodayFirstCardState('暂无记录', {
      muted: true,
      title: '暂无今日打卡记录'
    });
  }
  const firstCardText = result.todayFirstCardInfo && result.todayFirstCardInfo.text && result.todayFirstCardInfo.text !== '--'
    ? result.todayFirstCardInfo.text
    : (result.todayFirstCard && result.todayFirstCard !== '--' ? formatFirstCardTime(result.todayFirstCard) : '');
  updateTodayLeaveTime(result, firstCardText);
}

let statisticsLoading = false;
let statisticsRerunPending = false;

// 开始统计
async function runStatistics(options = {}) {
  const { auto = false, queueIfBusy = false } = options;
  if (statisticsLoading) {
    if (queueIfBusy) statisticsRerunPending = true;
    return;
  }
  statisticsLoading = true;

  // 保存设置
  await saveSettings();

  // 获取配置
  const config = {
    ...getAttendanceRules(),
    autoCurrentMonth: autoCurrentMonthCheckbox.checked,
    includeToday: includeTodayCheckbox.checked
  };
  if (lastITalentStaffId) {
    config.staffId = lastITalentStaffId;
  }

  // 更新按钮状态
  startBtn.disabled = true;
  startBtn.innerHTML = '<span class="loading"></span>正在统计...';
  hideStatus();
  resultCard.classList.remove('show');
  setTodayFirstCardState('读取中...', {
    muted: true,
    loading: true,
    title: '正在通过统计接口读取今日原始首卡时间'
  });

  try {
    const applyStatsResult = result => {
      if (!result) {
        showStatus('统计失败，未返回结果', 'error');
        setTodayFirstCardState('暂不可用', {
          muted: true,
          title: '统计脚本未返回结果'
        });
        return;
      }

      if (result.error === 'NOT_LOGGED_IN' || isAuthFailureResult(result)) {
        const reason = getResultFailureMessage(result);
        showITalentLoginStatus(reason);
        setTodayFirstCardState('需登录', {
          muted: true,
          title: reason
            ? `iTalent 登录态已失效：${reason}`
            : 'iTalent 登录态已失效，登录后再开始统计'
        });
        return;
      }

      if (result.error === 'MISSING_COLUMNS') {
        const missingCols = result.missing.join('、');
        showStatus(`请在 iTalent 表格中显示以下列：${missingCols}`, 'error');
        setTodayFirstCardState('暂不可用', {
          muted: true,
          title: `统计失败：缺少列 ${missingCols}`
        });
        return;
      }

      if (result.error === 'DATE_FILTER_FAILED') {
        showStatus(result.message || '自动设置考勤日期失败，请关闭“自动选择本月”后手动选择日期', 'error');
        setTodayFirstCardState('暂不可用', {
          muted: true,
          title: '统计日期筛选失败，未能读取今日首卡'
        });
        if (result.debug) {
          console.log('自动设置考勤日期失败诊断:', result.debug);
        }
        return;
      }

      if (result.error) {
        showStatus(`错误: ${result.message || result.error}`, 'error');
        setTodayFirstCardState('暂不可用', {
          muted: true,
          title: `统计失败：${result.message || result.error}`
        });
        return;
      }

      lastResult = result;
      displayResult(lastResult);
      updateTodayFirstCardFromResult(result);
    };

    // 优先：扩展上下文直调考勤接口（关闭 iTalent 标签页也可统计）
    let result = null;
    try {
      result = await executeAttendanceStatsInExtension(config);
      if (result && !result.error) {
        applyStatsResult(result);
        return;
      }
      if (isAuthFailureResult(result)) {
        const message = getResultFailureMessage(result);
        await logITalentAuthDiagnostics('统计判定未登录', {
          apiError: message || result.error
        });
        applyStatsResult(result.error === 'NOT_LOGGED_IN'
          ? result
          : { error: 'NOT_LOGGED_IN', message });
        return;
      }
      if (result && result.error) {
        await logITalentAuthDiagnostics('统计扩展直调未成功', {
          apiError: getResultFailureMessage(result) || result.error,
          resultError: result.error
        });
      }
    } catch (error) {
      console.log('[统计] 扩展直调失败，尝试页面注入:', error && error.message);
      await logITalentAuthDiagnostics('统计扩展直调异常', {
        exception: error && error.message ? error.message : String(error)
      });
    }

    // 回退：注入已打开的 iTalent 页面（未勾选“仅统计当月”或接口不完整时）
    const tab = await findITalentTabForLookup();
    if (!tab) {
      if (result && result.error) {
        applyStatsResult(result);
      } else {
        showITalentLoginStatus();
        setTodayFirstCardState('需登录', {
          muted: true,
          title: '未读到可用登录态，请先打开 iTalent 登录'
        });
        setTodayLeaveTimeState('--', { muted: true, title: '未读到可用登录态，暂无法推算最早下班' });
      }
      return;
    }

    result = await executeAttendanceStatsInTab(tab, config);
    applyStatsResult(result);
  } catch (error) {
    console.error('统计错误:', error);
    const message = error && error.message ? error.message : String(error);
    const inaccessiblePage = /Cannot access a chrome:\/\/ URL|cannot be scripted|cannot access contents of url|extensions gallery/i.test(message);
    if (inaccessiblePage) {
      showITalentLoginStatus();
      setTodayFirstCardState('需登录', {
        muted: true,
        title: '当前页无法注入，请先保证 iTalent 登录态可用'
      });
    } else {
      showStatus(`错误: ${message}`, 'error');
      setTodayFirstCardState('暂不可用', {
        muted: true,
        title: `统计失败：${message}`
      });
    }
  } finally {
    // 恢复按钮状态
    statisticsLoading = false;
    startBtn.disabled = false;
    startBtn.innerHTML = startBtnContent;
    if (statisticsRerunPending) {
      statisticsRerunPending = false;
      runStatistics({ auto: true });
    }
  }
}

startBtn.addEventListener('click', () => {
  runStatistics();
});

// 分钟 -> "Xh Ym"（满 60 分钟进位，用于富余/净富余等真实时长）
function formatMinutesToHM(minutes) {
  const value = Number(minutes) || 0;
  const sign = value < 0 ? '-' : '';
  const absMinutes = Math.round(Math.abs(value));
  const h = Math.floor(absMinutes / 60);
  const m = absMinutes % 60;
  if (h > 0 && m > 0) return `${sign}${h}h${m}m`;
  if (h > 0) return `${sign}${h}h`;
  return `${sign}${m}m`;
}

// 分钟 -> 中文时长（用于悬停提示）
function formatMinutesCn(minutes) {
  const value = Math.round(Math.abs(Number(minutes) || 0));
  const h = Math.floor(value / 60);
  const m = value % 60;
  if (h > 0 && m > 0) return `${h}小时${m}分钟`;
  if (h > 0) return `${h}小时`;
  return `${m}分钟`;
}

function getDisplayTags(tags) {
  const priority = ['公出', '出差', '加班', '补签'];
  return (tags || [])
    .map((tag, index) => ({ tag, index }))
    .sort((a, b) => {
      if (a.tag === '补签' && b.tag !== '补签') return 1;
      if (b.tag === '补签' && a.tag !== '补签') return -1;
      if (a.tag === '出差' && b.tag === '加班') return -1;
      if (b.tag === '出差' && a.tag === '加班') return 1;
      const aPriority = priority.indexOf(a.tag);
      const bPriority = priority.indexOf(b.tag);
      if (aPriority !== bPriority) return (aPriority < 0 ? priority.length : aPriority) - (bPriority < 0 ? priority.length : bPriority);
      return a.index - b.index;
    })
    .map(item => item.tag);
}

function formatClockTime(value) {
  const match = String(value || '').match(/(\d{1,2}:\d{2})/);
  return match ? match[1].padStart(5, '0') : '';
}

// 公出/出差批准时段的结束时刻（支持 "09:00-12:00, 13:00-18:00" 多段）
function getApprovedEndMinutes(value) {
  const text = String(value || '');
  const ends = [];
  const pattern = /(\d{1,2}):(\d{2})(?::\d{2})?\s*-\s*(\d{1,2}):(\d{2})(?::\d{2})?/g;
  let match;
  while ((match = pattern.exec(text))) {
    const start = Number(match[1]) * 60 + Number(match[2]);
    const end = Number(match[3]) * 60 + Number(match[4]);
    if (start < end && match[1] <= 23 && match[2] <= 59 && match[3] <= 23 && match[4] <= 59) ends.push(end);
  }
  return ends.length > 0 ? Math.max(...ends) : null;
}

// 当日实际下班时刻：实际末卡与公出/出差结束时间取较晚者
function getEffectiveLastCard(record) {
  const cardClock = formatClockTime(record && record.lastCard);
  const cardMinutes = cardClock ? Number(cardClock.slice(0, 2)) * 60 + Number(cardClock.slice(3, 5)) : null;
  const approvedEnd = Math.max(
    getApprovedEndMinutes(record && record.publicOutTime) ?? -1,
    getApprovedEndMinutes(record && record.businessTripTime) ?? -1
  );
  const approved = approvedEnd >= 0 ? approvedEnd : null;
  if (cardMinutes === null && approved === null) return '';
  if (cardMinutes === null) return `${String(Math.floor(approved / 60)).padStart(2, '0')}:${String(approved % 60).padStart(2, '0')}`;
  if (approved === null || approved <= cardMinutes) return cardClock;
  return `${String(Math.floor(approved / 60)).padStart(2, '0')}:${String(approved % 60).padStart(2, '0')}`;
}

function getRecordTimeRange(record) {
  const times = getRecordTimes(record).filter(period =>
    period.label !== '补签' &&
    Number.isFinite(period.start) &&
    Number.isFinite(period.end) &&
    period.start < period.end
  );
  const starts = times.map(period => period.start);
  const ends = times.map(period => period.end);
  const firstCard = formatClockTime(record.firstCard);
  if (firstCard) starts.push(Number(firstCard.slice(0, 2)) * 60 + Number(firstCard.slice(3, 5)));
  const lastCard = formatClockTime(record.lastCard);
  if (lastCard) ends.push(Number(lastCard.slice(0, 2)) * 60 + Number(lastCard.slice(3, 5)));
  const signFixMinutes = getRecordTimes(record)
    .filter(period => period.label === '补签' && Number.isFinite(period.start))
    .map(period => period.start);
  // 补签时刻只补缺失的首末卡展示，不覆盖已有卡，也不参与工时或请假计算
  if (!firstCard && lastCard) {
    const lastCardMinutes = Number(lastCard.slice(0, 2)) * 60 + Number(lastCard.slice(3, 5));
    starts.push(...signFixMinutes.filter(minutes => minutes < lastCardMinutes));
  }
  if (firstCard && !lastCard) {
    const firstCardMinutes = Number(firstCard.slice(0, 2)) * 60 + Number(firstCard.slice(3, 5));
    ends.push(...signFixMinutes.filter(minutes => minutes > firstCardMinutes));
  }
  const approvedEnd = getApprovedEndMinutes([record.publicOutTime, record.businessTripTime].filter(Boolean).join(', '));
  if (approvedEnd !== null) ends.push(approvedEnd);
  if (starts.length === 0 || ends.length === 0) return '';
  const format = minutes => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  return format(Math.min(...starts)) + '-' + format(Math.max(...ends));
}

function formatDuration(hours) {
  const minutes = Math.round((Number(hours) || 0) * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}小时${m === 0 ? '' : `${m}分钟`}`;
}

function getTagClass(tag) {
  const tagMap = {
    '公出': 'tag-public-out',
    '补签': 'tag-sign-fix',
    '出差': 'tag-business-trip',
    '加班': 'tag-overtime'
  };
  if (tag.endsWith('假') || tag === '调休' || tag === '居家办公' || tag === '请假') {
    return 'tag-leave';
  }
  return tagMap[tag] || 'tag-holiday';
}

function getRecordTimes(record) {
  return Array.isArray(record.times) ? record.times : [];
}

function formatReportTag(record, tag) {
  return [tag, ...getRecordTimes(record)
    .filter(item => item.label === tag)
    .map(item => item.text)].join(' ');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderDetailDate(r) {
  const safeDateText = escapeHtml(`${r.date} ${r.weekday}`);
  return `<span class="detail-date"><span class="detail-date-main">${safeDateText}</span></span>`;
}

function renderTagChip(tag) {
  return `<span class="tag ${getTagClass(tag)}">${escapeHtml(tag)}</span>`;
}

function renderDetailTags(r) {
  const tagCandidates = [...getDisplayTags(r.tags)];
  if (r.holidayEve) tagCandidates.push(r.holidayEve);
  if (r.restDayLabel) tagCandidates.push(r.restDayLabel);
  // 同一个标签只展示一次，避免审批与节假日信息重复堆叠
  const allTags = tagCandidates.filter((tag, index) => tag && tagCandidates.indexOf(tag) === index);
  if (allTags.length === 0) return '';
  const visibleTags = allTags.slice(0, 2);
  const collapsedTags = allTags.slice(2);
  const panelId = `detail-collapsed-tags-${String(r.date || 'day').replace(/[^0-9A-Za-z_-]/g, '-')}`;
  const countTrigger = collapsedTags.length > 0
    ? `<button type="button" class="tag tag-count" aria-expanded="false" aria-controls="${escapeHtml(panelId)}" aria-label="被折叠的标签：${escapeHtml(collapsedTags.join('、'))}">+${collapsedTags.length}</button>`
    : '';
  const collapsedPanel = collapsedTags.length > 0
    ? `<span class="detail-collapsed-tags" id="${escapeHtml(panelId)}">${collapsedTags.map(renderTagChip).join('')}</span>`
    : '';
  return `<span class="detail-tags" aria-label="当天标签：${escapeHtml(allTags.join('、'))}">${visibleTags.map(renderTagChip).join('')}${countTrigger}</span>${collapsedPanel}`;
}

function renderDetailRecord(r) {
  const hoursText = formatRecordAttendanceHours(r);
  const timeRange = getRecordTimeRange(r);
  const breakdown = [
    r.workHours > 0 ? `打卡 ${formatDuration(r.workHours)}` : '',
    r.publicOutTime ? `公出 ${r.publicOutTime}` : '',
    r.businessTripTime ? `出差 ${r.businessTripTime}` : '',
    r.overtimeTime ? `加班 ${r.overtimeTime}` : ''
  ].filter(Boolean).join(' / ');
  const title = [timeRange, breakdown].filter(Boolean).join(' / ');
  const safeTimeRange = escapeHtml(timeRange);
  const safeBreakdown = escapeHtml(breakdown);
  const safeTitle = escapeHtml(title);
  let hoursInfo = hoursText;
  if (timeRange) {
    hoursInfo = `<span title="${safeTitle}">${hoursText} · ${safeTimeRange}</span>`;
  } else if (breakdown) {
    hoursInfo = `<span title="${safeBreakdown}">${hoursText}</span>`;
  }

  // 富余与缺勤同源：由分钟差值统一显示为 XhYm，缺勤与系统保持一致
  let surplusInfo = '';
  if (r.surplusMinutes > 0) {
    surplusInfo = `<span class="tag tag-positive" title="富余 ${formatMinutesCn(r.surplusMinutes)}" aria-label="富余 ${formatMinutesCn(r.surplusMinutes)}">+${formatMinutesToHM(r.surplusMinutes)}</span>`;
  } else if (r.deficitMinutes > 0) {
    const deficitHM = formatMinutesToHM(r.deficitMinutes);
    surplusInfo = `<span class="tag tag-negative" title="缺勤 ${deficitHM}" aria-label="缺勤 ${deficitHM}">-${deficitHM}</span>`;
  }

  const difference = surplusInfo
    ? `<span class="detail-difference">${surplusInfo}</span>`
    : '';

  return `
    <span class="detail-date-column">
      ${renderDetailDate(r)}
    </span>
    <span class="detail-hours">
      ${renderDetailTags(r)}
      <span class="detail-hours-line">
        <span class="detail-hours-main">${hoursInfo}</span>
        ${difference}
      </span>
    </span>
  `;
}

let pinnedDetailTagCount = null;

function closeDetailTagPanel(item) {
  if (!item) return;
  item.classList.remove('is-open');
  const trigger = item.querySelector('.tag-count');
  if (trigger) {
    trigger.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function openDetailTagPanel(item) {
  const trigger = item && item.querySelector('.tag-count');
  if (!trigger) return;
  detailListEl.querySelectorAll('.detail-item.is-open').forEach(other => {
    if (other === item) return;
    closeDetailTagPanel(other);
    if (other.querySelector('.tag-count') === pinnedDetailTagCount) pinnedDetailTagCount = null;
  });
  item.classList.add('is-open');
  trigger.classList.add('is-open');
  trigger.setAttribute('aria-expanded', 'true');
}

let detailTagInteractionReady = false;

function setupDetailTagInteraction() {
  if (detailTagInteractionReady) return;
  detailTagInteractionReady = true;
  detailListEl.addEventListener('mouseover', event => {
    const trigger = event.target.closest('.tag-count');
    if (!trigger || !detailListEl.contains(trigger)) return;
    openDetailTagPanel(trigger.closest('.detail-item'));
  });
  detailListEl.addEventListener('mouseout', event => {
    const item = event.target.closest('.detail-item');
    if (!item || (event.relatedTarget && item.contains(event.relatedTarget))) return;
    if (item.querySelector('.tag-count') !== pinnedDetailTagCount) closeDetailTagPanel(item);
  });
  detailListEl.addEventListener('focusin', event => {
    const trigger = event.target.closest('.tag-count');
    if (trigger && detailListEl.contains(trigger)) openDetailTagPanel(trigger.closest('.detail-item'));
  });
  detailListEl.addEventListener('focusout', event => {
    const item = event.target.closest('.detail-item');
    if (!item || (event.relatedTarget && item.contains(event.relatedTarget))) return;
    if (item.querySelector('.tag-count') !== pinnedDetailTagCount) closeDetailTagPanel(item);
  });
  detailListEl.addEventListener('click', event => {
    const trigger = event.target.closest('.tag-count');
    if (!trigger || !detailListEl.contains(trigger)) return;
    const item = trigger.closest('.detail-item');
    const isOpen = item.classList.contains('is-open');
    if (isOpen && pinnedDetailTagCount === trigger) {
      pinnedDetailTagCount = null;
      closeDetailTagPanel(item);
      return;
    }
    pinnedDetailTagCount = trigger;
    openDetailTagPanel(item);
  });
  detailListEl.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const item = event.target.closest('.detail-item.is-open');
    if (!item) return;
    if (pinnedDetailTagCount === item.querySelector('.tag-count')) pinnedDetailTagCount = null;
    closeDetailTagPanel(item);
    const trigger = item.querySelector('.tag-count');
    if (trigger && document.activeElement === trigger) trigger.blur();
  });
  document.addEventListener('click', event => {
    if (event.target.closest('.tag-count')) return;
    pinnedDetailTagCount = null;
    detailListEl.querySelectorAll('.detail-item.is-open').forEach(closeDetailTagPanel);
  });
}

function renderDailyDetails(records) {
  detailListEl.innerHTML = '';
  const visibleRecords = records || [];

  if (visibleRecords.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'detail-empty show';
    empty.textContent = '暂无出勤记录';
    detailListEl.appendChild(empty);
    return;
  }

  visibleRecords.forEach(r => {
    const item = document.createElement('div');
    item.className = 'detail-item';
    if (r.restDayLabel || r.holidayEve) item.className += ' detail-item-rest';
    item.innerHTML = renderDetailRecord(r);
    detailListEl.appendChild(item);
  });
  pinnedDetailTagCount = null;
}

function hideCopyFeedback() {
  if (copyFeedbackTimer) {
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = null;
  }
  if (!copyFeedback) return;
  copyFeedback.classList.remove('show', 'error');
  copyFeedback.textContent = '';
}

function showCopyFeedback(message, isError = false) {
  if (!copyFeedback) return;
  hideCopyFeedback();
  copyFeedback.textContent = message;
  copyFeedback.className = `copy-feedback show${isError ? ' error' : ''}`;
  copyFeedbackTimer = setTimeout(() => {
    if (!copyBtn.disabled) copyBtn.innerHTML = copyBtnContent;
    hideCopyFeedback();
  }, 2500);
}

// 显示结果
function displayResult(result) {
  const { summary, records } = result;
  hideCopyFeedback();

  // 更新统计数字
  totalHoursEl.textContent = `${summary.grandTotalHours}h`;
  totalHoursEl.title = `${summary.grandTotalHours} 小时`;
  workDaysEl.textContent = `${summary.totalActiveDays}天`;
  workDaysEl.title = `${summary.totalActiveDays} 天`;
  expectedHoursEl.textContent = `${summary.expectedHours}h`;
  expectedHoursEl.title = `${summary.expectedHours} 小时`;

  const netSurplus = parseFloat(summary.netSurplus);
  const sign = netSurplus >= 0 ? '+' : '-';
  const hmFormat = formatMinutesToHM(Math.abs(summary.netSurplusMinutes));
  netSurplusEl.textContent = `${sign}${hmFormat}`;
  netSurplusEl.className = `stat-value ${netSurplus >= 0 ? 'positive' : 'negative'}`;
  netSurplusEl.title = `${sign}${Math.abs(summary.netSurplusMinutes)} 分钟`;

  // 更新净富余卡片样式
  const surplusCard = document.getElementById('surplusCard');
  surplusCard.className = `stat-card ${netSurplus >= 0 ? 'positive' : 'negative'}`;

  renderDailyDetails(records);

  // 显示结果卡片
  resultCard.classList.add('show');
}

// 复制报告
function formatReportTitle(dateRange) {
  const dates = (dateRange || '').match(/\d{4}-\d{2}-\d{2}/g);
  if (!dates || dates.length === 0) return '出勤统计报告';

  const formatMonth = (dateStr) => {
    const [year, month] = dateStr.split('-');
    return `${year}年${parseInt(month, 10)}月`;
  };

  const startMonth = formatMonth(dates[0]);
  const endMonth = formatMonth(dates[dates.length - 1]);
  return startMonth === endMonth
    ? `${startMonth}出勤统计报告`
    : `${startMonth}-${endMonth}出勤统计报告`;
}

function formatRecordAttendanceHours(record) {
  return (Number(record.dailyTotal) || 0).toFixed(2) + 'h';
}

function formatSignedMinutes(minutes) {
  const value = Number(minutes) || 0;
  if (value === 0) return '0m';
  return (value > 0 ? '+' : '') + formatMinutesToHM(value);
}

function formatDiffLabel(minutes) {
  const value = Number(minutes) || 0;
  return value === 0 ? '（一致）' : '（差 ' + formatSignedMinutes(value) + '）';
}

function createAttendanceReport(result) {
  const { summary, records, config } = result;
  const reportTitle = formatReportTitle(summary.dateRange);

  let report = `${reportTitle}
=====================================
统计周期: ${summary.dateRange}
应出勤时长: ${summary.expectedHours} 小时
已出勤时长: ${summary.grandTotalHours} 小时
出勤天数:   ${summary.totalActiveDays} 天
净富余时长: ${summary.netSurplusMinutes >= 0 ? '+' : ''}${formatMinutesToHM(summary.netSurplusMinutes)}

打卡出勤: ${summary.workDays} 天 / ${summary.workHours} 小时
公出:     ${summary.publicOutDays} 天 / ${summary.publicOutHours} 小时
出差:     ${summary.businessTripDays} 天 / ${summary.businessTripHours} 小时
请假:     ${summary.leaveDays || 0} 天 / ${summary.leaveHours || '0.00'} 小时
加班:     ${summary.overtimeDays || 0} 天 / ${summary.overtimeHours || '0.00'} 小时

标准工时: ${config.standardHoursPerDay} 小时/天（含午休 1 小时）
日期范围: ${config.targetDateRange || (config.autoCurrentMonth ? '仅统计当月' : '页面当前筛选')}
数据来源: ${config.dataSource === 'api' ? '接口' : '页面采集'}
${config.dataSource !== 'api' && config.dataSourceDetail ? `接口说明: ${config.dataSourceDetail}\n` : ''}包含今天: ${config.includeToday ? '是' : '否'}
=====================================
每日明细:
`;

  records.forEach(r => {
    const lineTags = [];
    if (r.holidayEve) lineTags.push(r.holidayEve);
    if (r.restDayLabel) lineTags.push(r.restDayLabel);
    (r.tags || []).forEach(tag => lineTags.push(formatReportTag(r, tag)));
    const uniqueLineTags = lineTags.filter((tag, index) => lineTags.indexOf(tag) === index);
    const tagText = uniqueLineTags.map(tag => `[${tag}]`).join('');
    const timeRange = getRecordTimeRange(r);
    let line = `${r.date} ${r.weekday}${tagText}: ${formatRecordAttendanceHours(r)}`;
    if (timeRange) line += ` ${timeRange}`;
    if (r.surplusMinutes > 0) line += ` +${formatMinutesToHM(r.surplusMinutes)}`;
    else if (r.deficitMinutes > 0) line += ` -${formatMinutesToHM(r.deficitMinutes)}`;
    report += line + '\n';
    if (Number.isFinite(r.systemWorkHoursMinutes) || Number.isFinite(r.systemAbsenceMinutes) || r.expectedFieldWorkOmission) {
      const expectedFieldWorkOmission = Boolean(r.expectedFieldWorkOmission || (r.fullDayFieldWorkLabel && (!Number.isFinite(r.systemWorkHoursMinutes) || r.systemWorkHoursMinutes === 0)));
      const workSystem = expectedFieldWorkOmission
        ? '未计入（' + r.fullDayFieldWorkLabel + '）'
        : Number.isFinite(r.systemWorkHoursMinutes) ? formatMinutesToHM(r.systemWorkHoursMinutes) : '未返回';
      const workPlugin = Number.isFinite(r.workedMinutes)
        ? formatMinutesToHM(r.workedMinutes) + (expectedFieldWorkOmission ? '（正常）' : '')
        : '未返回';
      const workDiff = Number.isFinite(r.workHoursDifferenceMinutes) && !expectedFieldWorkOmission
        ? formatDiffLabel(r.workHoursDifferenceMinutes) : '';
      const absenceSystem = Number.isFinite(r.systemAbsenceMinutes) ? formatMinutesToHM(r.systemAbsenceMinutes) : '未返回';
      const absencePlugin = Number.isFinite(r.deficitMinutes) ? formatMinutesToHM(r.deficitMinutes) : '未返回';
      const absenceDiff = Number.isFinite(r.absenceDifferenceMinutes)
        ? formatDiffLabel(r.absenceDifferenceMinutes) : '';
      report += '  [数据核对]\n';
      report += '    工作时长：HRIS系统 ' + workSystem + ' / 插件 ' + workPlugin + workDiff + '\n';
      report += '    缺勤时长：HRIS系统 ' + absenceSystem + ' / 插件 ' + absencePlugin + absenceDiff + '\n';
    }
  });

  return report;
}

async function copyAttendanceReport(result) {
  if (!result) return false;

  const report = createAttendanceReport(result);
  copyBtn.disabled = true;
  hideCopyFeedback();
  try {
    await navigator.clipboard.writeText(report);
    showCopyFeedback('出勤统计报告已复制');
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
    </svg>已复制`;
    return true;
  } catch (error) {
    console.error('复制报告失败:', error);
    showCopyFeedback('复制失败，请重试', true);
    copyBtn.innerHTML = copyBtnContent;
    return false;
  } finally {
    copyBtn.disabled = false;
  }
}

copyBtn.addEventListener('click', () => {
  copyAttendanceReport(lastResult);
});

// ========== 注入到页面执行的统计函数 ==========
// ========== 在线更新 ==========
const UPDATE_STATE = { checking: false, applying: false, manifest: null, hasUpdate: false, doneDismissTimer: null };
const updateLinkText = document.getElementById('updateLinkText');
const updateBar = document.getElementById('updateBar');
const updateOverlay = document.getElementById('updateOverlay');
const updateOverlayStatus = document.getElementById('updateOverlayStatus');
const updateOverlayProgress = document.getElementById('updateOverlayProgress');
const updateOverlayProgressFill = document.getElementById('updateOverlayProgressFill');
const updateOverlayPercent = document.getElementById('updateOverlayPercent');

function setUpdaterState() {
  if (!updateLink) return;
  updateLink.classList.remove('hidden');
  updateLink.disabled = false;
  syncUpdateBar();
}

function syncUpdateBar() {
  if (!updateBar || !updateLink) return;
  const overlayVisible = Boolean(updateOverlay && !updateOverlay.classList.contains('hidden'));
  updateBar.classList.toggle('hidden', overlayVisible || updateLink.classList.contains('hidden'));
}

function setUpdateOverlayVisible(visible) {
  if (!updateOverlay) return;
  updateOverlay.classList.toggle('hidden', !visible);
  updateOverlay.setAttribute('aria-hidden', String(!visible));
  syncUpdateBar();
  if (visible) setUpdateOverlayStatus('正在准备更新…');
  else document.removeEventListener('keydown', consumeUpdateOverlayKey, true);
}

function consumeUpdateOverlayKey(event) {
  event.preventDefault();
  event.stopPropagation();
}

function setUpdateOverlayStatus(text) {
  if (updateOverlayStatus) updateOverlayStatus.textContent = text;
}

function setUpdateProgressPercent(percent) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  if (updateOverlayProgress) updateOverlayProgress.setAttribute('aria-valuenow', String(clamped));
  if (updateOverlayProgressFill) updateOverlayProgressFill.style.width = clamped + '%';
  if (updateOverlayPercent) updateOverlayPercent.textContent = clamped + '%';
}

function setUpdateLinkText(text) {
  if (updateLinkText) updateLinkText.textContent = text;
  else if (updateLink) updateLink.textContent = text;
  syncUpdateBadgeLabel();
}

function syncUpdateBadgeLabel() {
  if (!updateLink) return;
  const compact = updateLink.classList.contains('is-idle');
  const text = updateLinkText ? updateLinkText.textContent : updateLink.textContent;
  if (compact) updateLink.setAttribute('aria-label', text);
  else updateLink.removeAttribute('aria-label');
}

function setUpdateBadgeMode(mode) {
  if (!updateLink) return;
  updateLink.classList.toggle('is-idle', mode !== 'prominent');
  updateLink.classList.toggle('is-checking', mode === 'checking');
  updateLink.title = mode === 'prominent' ? '' : '检查更新';
  syncUpdateBadgeLabel();
}

async function checkForUpdate() {
  if (!updateLink || UPDATE_STATE.checking || UPDATE_STATE.applying) return;
  const api = window.ITALENT_ATTENDANCE_UPDATER;
  if (!api || !api.checkForUpdate) return;
  UPDATE_STATE.checking = true;
  updateLink.disabled = true;
  setUpdateBadgeMode('checking');
  setUpdateLinkText('检查更新中…');
  try {
    const result = await api.checkForUpdate();
    UPDATE_STATE.manifest = result.manifest;
    UPDATE_STATE.hasUpdate = result.hasUpdate;
    if (result.hasUpdate) {
      setUpdateBadgeMode('prominent');
      setUpdateLinkText(`发现新版本 v${result.latest}`);
      updateLink.title = `点此更新到 v${result.latest}`;
    } else {
      setUpdateBadgeMode('idle');
      setUpdateLinkText('已是最新');
      updateLink.title = `已是最新 v${result.current}`;
    }
  } catch (error) {
    UPDATE_STATE.manifest = null;
    UPDATE_STATE.hasUpdate = false;
    setUpdateBadgeMode('checking');
    setUpdateLinkText('检查失败，点击重试');
    updateLink.title = error && error.message ? error.message : '检查更新失败';
  } finally {
    UPDATE_STATE.checking = false;
    if (updateLink) {
      updateLink.disabled = false;
      syncUpdateBadgeLabel();
    }
  }
}

async function checkForUpdateOnOpen() {
  if (!updateLink || UPDATE_STATE.checking || UPDATE_STATE.applying) return;
  const api = window.ITALENT_ATTENDANCE_UPDATER;
  if (!api || !api.checkForUpdate) return;
  UPDATE_STATE.checking = true;
  setUpdateBadgeMode('checking');
  setUpdateLinkText('检查更新中…');
  try {
    const result = await api.checkForUpdate();
    if (UPDATE_STATE.applying) return;
    UPDATE_STATE.manifest = result.manifest;
    UPDATE_STATE.hasUpdate = result.hasUpdate;
    if (result.hasUpdate) {
      setUpdateBadgeMode('prominent');
      setUpdateLinkText(`发现新版本 v${result.latest}`);
      updateLink.title = `点此更新到 v${result.latest}`;
    } else {
      setUpdateBadgeMode('idle');
      setUpdateLinkText('检查更新');
      updateLink.title = '';
    }
  } catch (error) {
    if (UPDATE_STATE.applying) return;
    setUpdateBadgeMode('checking');
    setUpdateLinkText('检查失败，点击重试');
  } finally {
    UPDATE_STATE.checking = false;
    if (updateLink) syncUpdateBadgeLabel();
  }
}

async function runExtensionUpdate() {
  if (!updateLink || UPDATE_STATE.applying || UPDATE_STATE.checking || UPDATE_STATE.doneDismissTimer) return;
  const api = window.ITALENT_ATTENDANCE_UPDATER;
  if (!api || !api.applyUpdate) return;
  if (!UPDATE_STATE.hasUpdate || !UPDATE_STATE.manifest) {
    await checkForUpdate();
    if (!UPDATE_STATE.hasUpdate || !UPDATE_STATE.manifest || UPDATE_STATE.applying) return;
  }
  UPDATE_STATE.applying = true;
  updateLink.disabled = true;
  setUpdateOverlayVisible(true);
  setUpdateProgressPercent(0);
  document.addEventListener('keydown', consumeUpdateOverlayKey, true);
  try {
    setUpdateOverlayStatus('正在下载更新包…');
    setUpdateLinkText('正在下载更新包…');
    const summary = await api.applyUpdate(UPDATE_STATE.manifest, (progress) => {
      if (!progress) return;
      if (progress.stage === 'download') {
        if (typeof progress.percent === 'number' && progress.percent >= 0) {
          setUpdateProgressPercent(progress.percent);
          setUpdateOverlayStatus(`正在下载更新包 ${progress.percent}%`);
          setUpdateLinkText(`正在下载更新包 ${progress.percent}%`);
        } else {
          setUpdateOverlayStatus('正在下载更新包…');
          setUpdateLinkText('正在下载更新包…');
        }
      } else if (progress.stage === 'unzip') {
        const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
        setUpdateProgressPercent(pct);
        setUpdateOverlayStatus(`正在解压 ${progress.done}/${progress.total}`);
        setUpdateLinkText(`正在解压 ${progress.done}/${progress.total}`);
      } else if (progress.stage === 'write') {
        const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
        setUpdateProgressPercent(pct);
        setUpdateOverlayStatus(`正在写入文件 ${progress.done}/${progress.total}`);
        setUpdateLinkText(`正在写入文件 ${progress.done}/${progress.total}`);
      }
    });
    setUpdateOverlayStatus(`已更新至 v${summary.version}，正在重新加载…`);
    setUpdateLinkText(`已更新至 v${summary.version}，正在重新加载…`);
    try {
      if (chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ pendingChangelogVersion: summary.version });
      }
    } catch (error) {
      console.warn('[更新] 记录更新版本失败:', error);
    }
    UPDATE_STATE.doneDismissTimer = setTimeout(() => api.reloadExtension(), 1800);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    UPDATE_STATE.hasUpdate = false;
    UPDATE_STATE.manifest = null;
    setUpdateBadgeMode('checking');
    setUpdateOverlayVisible(false);
    setUpdateLinkText('更新失败，点此重试');
    updateLink.title = message || '';
    updateLink.disabled = false;
    console.warn('[更新]', message);
  } finally {
    UPDATE_STATE.applying = false;
  }
}

if (updateLink) {
  setUpdaterState();
  updateLink.addEventListener('click', runExtensionUpdate);
  checkForUpdateOnOpen();
}

async function executeAttendanceStats(config) {
  const STANDARD_HOURS = config.standardHours > 0 ? Number(config.standardHours) : 9;
  const EARLY_LEAVE_HOURS = Math.max(0, config.earlyLeaveHours ?? 2);
  const AUTO_CURRENT_MONTH = config.autoCurrentMonth !== false;
  const INCLUDE_TODAY = config.includeToday === true;
  const TODAY_LOOKUP_ONLY = config.lookupTodayFirstCard === true;
  const RUNTIME_EXTENSION = config.runtime === 'extension';
  const HOLIDAY_EVE_STANDARD = Math.max(0, STANDARD_HOURS - EARLY_LEAVE_HOURS);
  const LUNCH_START = 12 * 60;
  const LUNCH_END = 13 * 60;
  const WORK_TYPES = ['公出', '出差', '加班'];

  function roundHours(value) {
    return Math.round(value * 100) / 100;
  }

  const HOLIDAY_EVES = {
    '2024-12-31': '元旦前', '2025-01-27': '春节前', '2025-04-03': '清明节前',
    '2025-04-30': '劳动节前', '2025-05-30': '端午节前', '2025-09-30': '国庆节前',
    '2025-10-05': '中秋节前', '2025-12-31': '元旦前', '2026-02-14': '春节前',
    '2026-04-03': '清明节前', '2026-04-30': '劳动节前', '2026-06-18': '端午节前',
    '2026-09-24': '中秋节前', '2026-09-30': '国庆节前',
    '2026-12-31': '元旦前',
  };

  const STATUTORY_HOLIDAYS = {
    '2025-01-01': '元旦',
    '2025-01-28': '春节', '2025-01-29': '春节', '2025-01-30': '春节', '2025-01-31': '春节',
    '2025-02-01': '春节', '2025-02-02': '春节', '2025-02-03': '春节', '2025-02-04': '春节',
    '2025-04-04': '清明节', '2025-04-05': '清明节', '2025-04-06': '清明节',
    '2025-05-01': '劳动节', '2025-05-02': '劳动节', '2025-05-03': '劳动节', '2025-05-04': '劳动节', '2025-05-05': '劳动节',
    '2025-05-31': '端午节', '2025-06-01': '端午节', '2025-06-02': '端午节',
    '2025-10-01': '国庆节', '2025-10-02': '国庆节', '2025-10-03': '国庆节', '2025-10-04': '国庆节',
    '2025-10-05': '国庆节', '2025-10-06': '中秋节', '2025-10-07': '国庆节', '2025-10-08': '国庆节',
    '2026-01-01': '元旦', '2026-01-02': '元旦', '2026-01-03': '元旦',
    '2026-02-15': '春节', '2026-02-16': '春节', '2026-02-17': '春节', '2026-02-18': '春节', '2026-02-19': '春节',
    '2026-02-20': '春节', '2026-02-21': '春节', '2026-02-22': '春节', '2026-02-23': '春节',
    '2026-04-04': '清明节', '2026-04-05': '清明节', '2026-04-06': '清明节',
    '2026-05-01': '劳动节', '2026-05-02': '劳动节', '2026-05-03': '劳动节', '2026-05-04': '劳动节', '2026-05-05': '劳动节',
    '2026-06-19': '端午节', '2026-06-20': '端午节', '2026-06-21': '端午节',
    '2026-09-25': '中秋节', '2026-09-26': '中秋节', '2026-09-27': '中秋节',
    '2026-10-01': '国庆节', '2026-10-02': '国庆节', '2026-10-03': '国庆节', '2026-10-04': '国庆节',
    '2026-10-05': '国庆节', '2026-10-06': '国庆节', '2026-10-07': '国庆节',
  };

  const ADJUSTED_WORKDAYS = new Set([
    '2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11',
    '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
  ]);
  const LEAVE_TYPES = [
    '非独生子女护理假', '独生子女护理假', '工会旅游假',
    '调休假', '陪产假', '育儿假', '居家办公',
    '年假', '事假', '病假', '婚假', '产假', '丧假', '哺乳假', '工伤假',
    '调休', '请假'
  ];

  // 由外部节假日数据构建查询表；无数据时回退内置表
  function buildHolidayTables(days) {
    const statutoryHolidays = {};
    const adjustedWorkdays = new Set();

    days.forEach(day => {
      if (!day) return;
      const date = toDashDate(String(day.date || ''));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      if (day.isOffDay === false) {
        adjustedWorkdays.add(date);
      } else {
        statutoryHolidays[date] = String(day.name || '节假日');
      }
    });

    const isWorkdayDate = date => {
      if (statutoryHolidays[date]) return false;
      if (adjustedWorkdays.has(date)) return true;
      const weekday = new Date(`${date}T00:00:00`).getDay();
      return weekday !== 0 && weekday !== 6;
    };
    const shiftDate = (dateStr, delta) => {
      const d = new Date(`${dateStr}T00:00:00`);
      d.setDate(d.getDate() + delta);
      return formatDate(d);
    };

    // 假期开始日前最近的工作日视为“节前”，沿用提前下班规则
    const holidayEves = {};
    const offDates = Object.keys(statutoryHolidays).sort();
    let prevDate = '';
    offDates.forEach(date => {
      const runStart = !prevDate || shiftDate(prevDate, 1) !== date;
      if (runStart) {
        let cursor = shiftDate(date, -1);
        for (let step = 0; step < 14 && !isWorkdayDate(cursor); step++) {
          cursor = shiftDate(cursor, -1);
        }
        if (isWorkdayDate(cursor)) {
          holidayEves[cursor] = `${statutoryHolidays[date]}前`;
        }
      }
      prevDate = date;
    });

    return { holidayEves, statutoryHolidays, adjustedWorkdays };
  }

  function resolveHolidayTables(days) {
    if (!Array.isArray(days) || days.length === 0) {
      return { holidayEves: HOLIDAY_EVES, statutoryHolidays: STATUTORY_HOLIDAYS, adjustedWorkdays: ADJUSTED_WORKDAYS };
    }
    const fetched = buildHolidayTables(days);
    return {
      holidayEves: { ...HOLIDAY_EVES, ...fetched.holidayEves },
      statutoryHolidays: { ...STATUTORY_HOLIDAYS, ...fetched.statutoryHolidays },
      adjustedWorkdays: new Set([...ADJUSTED_WORKDAYS, ...fetched.adjustedWorkdays])
    };
  }

  const HOLIDAY_TABLES = resolveHolidayTables(config.holidayDays);

  function isHolidayEve(dateStr) { return HOLIDAY_TABLES.holidayEves[dateStr] || null; }
  function getStatutoryHoliday(dateStr) { return HOLIDAY_TABLES.statutoryHolidays[dateStr] || null; }
  function isAdjustedWorkday(dateStr) { return HOLIDAY_TABLES.adjustedWorkdays.has(dateStr); }
  function getWeekdayIndex(dateStr) { return new Date(`${dateStr}T00:00:00`).getDay(); }
  function isWeekend(dateStr) {
    const day = getWeekdayIndex(dateStr);
    return day === 0 || day === 6;
  }
  function getRestDayLabel(dateStr) {
    const statutoryHoliday = getStatutoryHoliday(dateStr);
    if (statutoryHoliday) return statutoryHoliday;
    if (isWeekend(dateStr) && !isAdjustedWorkday(dateStr)) return '周末';
    return null;
  }
  // 末卡落在固定午休 [12:00, 13:00) 内时只结清了上午段，当日标准按净 8 小时；13:00 及以后按 9 小时
  function isDuringLunch(minutes) {
    return minutes >= LUNCH_START && minutes < LUNCH_END;
  }
  function getDailyStandardHours(dateStr, lastMinutes) {
    if (getRestDayLabel(dateStr)) return 0;
    const holidayEve = isHolidayEve(dateStr);
    const standard = isDuringLunch(lastMinutes) ? Math.min(STANDARD_HOURS, 8) : STANDARD_HOURS;
    return holidayEve ? Math.min(standard, HOLIDAY_EVE_STANDARD) : standard;
  }
  function parseTimeMinutes(value) {
    const parsed = parseClockTime(value);
    return parsed ? parsed.minutes : null;
  }
  function getTodayDateString() {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function getCurrentMonthRange() {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return {
      startDate: formatDate(start),
      endDate: formatDate(end)
    };
  }

  const delay = ms => new Promise(r => setTimeout(r, ms));

  function toSlashDate(dateStr) {
    return dateStr.replace(/-/g, '/');
  }

  function toDashDate(dateStr) {
    return (dateStr || '').replace(/\//g, '-');
  }

  function getCellValue(row, field) {
    const cell = row && row[field];
    if (!cell) return '';
    return cell.value !== undefined && cell.value !== null ? String(cell.value) :
      cell.text !== undefined && cell.text !== null ? String(cell.text) : '';
  }

  function getCellText(row, field) {
    const cell = row && row[field];
    if (!cell) return '';
    return cell.text !== undefined && cell.text !== null ? String(cell.text) :
      cell.value !== undefined && cell.value !== null ? String(cell.value) : '';
  }

  // 从 "HH:MM[:SS]" 或带日期的时间中提取时刻，统一为 { minutes, text }
  function parseClockTime(value) {
    const match = String(value || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    const s = Number(match[3] || 0);
    if (h > 23 || m > 59 || s > 59) return null;
    return {
      minutes: h * 60 + m,
      text: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    };
  }

  function isFieldWork(period) {
    return period.label === '公出' || period.label === '出差';
  }

  function getEffectiveLastCardForStats(record) {
    const firstCard = parseTimeMinutes(record.firstCard);
    const lastCard = parseTimeMinutes(record.lastCard);
    let latestFieldEnd = null;
    let latestSignFix = null;
    for (const period of record.times || []) {
      if (isFieldWork(period)) {
        latestFieldEnd = latestFieldEnd === null ? period.end : Math.max(latestFieldEnd, period.end);
      }
      // 有首卡、缺末卡时，只有晚于首卡的补签才可能是当天的末卡时刻
      if (lastCard === null && period.label === '补签' && Number.isFinite(period.start) &&
          (firstCard === null || period.start > firstCard)) {
        latestSignFix = latestSignFix === null ? period.start : Math.max(latestSignFix, period.start);
      }
    }
    if (lastCard !== null) return latestFieldEnd === null ? lastCard : Math.max(lastCard, latestFieldEnd);
    // 缺末卡时，已通过的补签时刻与公出/出差结束时间取较晚者；午休时段较短，也不会把有效工时截回更早的结束时间。
    const latestEnd = Math.max(latestFieldEnd ?? -1, latestSignFix ?? -1);
    return latestEnd >= 0 ? latestEnd : null;
  }

  function calculateAttendanceMinutes(record, lastMinutes, standardMinutes) {
    const effectiveOccupied = new Uint8Array(24 * 60);
    const lunchActive = isDuringLunch(lastMinutes);
    if (lunchActive) effectiveOccupied.fill(1, LUNCH_START, LUNCH_END);

    function countFor(target, ranges) {
      let added = 0;
      for (const { start, end } of ranges) {
        for (let minute = start; minute < end; minute++) {
          if (target[minute]) continue;
          target[minute] = 1;
          added++;
        }
      }
      return added;
    }
    function countEffective(ranges) {
      return countFor(effectiveOccupied, ranges);
    }

    const periods = record.times || [];
    const leavePeriods = periods.filter(period => period.label !== '补签' && !WORK_TYPES.includes(period.label));
    const publicOutMinutes = countEffective(periods.filter(period => period.label === '公出'));
    const businessTripMinutes = countEffective(periods.filter(period => period.label === '出差'));
    const leaveMinutes = countEffective(leavePeriods);
    const overtimeMinutes = countEffective(periods.filter(period => period.label === '加班'));
    const firstCard = parseTimeMinutes(record.firstCard);
    const lastCard = parseTimeMinutes(record.lastCard);
    const hasPairedCards = firstCard !== null && lastCard !== null && lastCard > firstCard;
    const reportedMinutes = Number.isFinite(record.workHours) ? Math.max(0, Math.round(record.workHours * 60)) : 0;
    let workMinutes = 0;
    if (hasPairedCards) {
      workMinutes = countEffective([{ start: firstCard, end: lastCard }]);
    } else {
      // 缺卡时 WorkPeriod 作为打卡工时兜底；审批时段独立计入，重叠只留一份。
      const reportedEffectiveMinutes = Math.max(0, reportedMinutes - (lunchActive ? lastMinutes - LUNCH_START : 0));
      const approvedMinutes = publicOutMinutes + businessTripMinutes + leaveMinutes + overtimeMinutes;
      workMinutes = Math.max(0, reportedEffectiveMinutes - approvedMinutes);
    }

    let extraLeaveMinutes = 0;
    if ((record.untimedLeaveTypes || []).length > 0) {
      const baseMinutes = workMinutes + publicOutMinutes + businessTripMinutes + leaveMinutes + overtimeMinutes;
      extraLeaveMinutes = Math.max(0, standardMinutes - baseMinutes);
    }
    const workedMinutes = workMinutes + publicOutMinutes + businessTripMinutes + leaveMinutes + overtimeMinutes + extraLeaveMinutes;
    return {
      workMinutes, publicOutMinutes, businessTripMinutes, leaveMinutes: leaveMinutes + extraLeaveMinutes, overtimeMinutes,
      reportedMinutes, effectiveMinutes: workedMinutes, workedMinutes, hasPairedCards
    };
  }

  // 计算今日有效首卡：原始首卡与已通过公出/出差开始时间取最早的一个
  function buildFirstCardInfo(record) {
    const raw = parseClockTime(record.firstCard);
    const earliest = (record.times || []).find(isFieldWork);
    if (earliest && (!raw || earliest.start < raw.minutes)) {
      return {
        text: earliest.text.split('-')[0] + ':00',
        source: earliest.label,
        reference: earliest.text,
        rawText: raw ? raw.text : ''
      };
    }
    return {
      text: raw ? raw.text : record.firstCard || '--',
      source: '原始首卡',
      reference: '',
      rawText: raw ? raw.text : ''
    };
  }

  function getLeaveTypeFromSegment(segment) {
    const knownType = LEAVE_TYPES.find(type => segment.includes(type));
    if (knownType) return knownType;
    const genericTypes = segment.match(/[\u4e00-\u9fff]{1,12}假/g);
    return genericTypes ? genericTypes[genericTypes.length - 1] : null;
  }

  function parseAttendanceRemark(remark, hasSignFix) {
    const byType = new Map();
    const untimedLeaveTypes = new Set();
    const approvedSignFixTimes = new Set();
    const unmarkedSignFixTimes = new Set();
    const text = String(remark || '');
    const signFixPattern = /补签\s*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2})?\s*(?:(\d{1,2}:\d{2}(?::\d{2})?))?\s*(?:\[([^\]]+)\])?/g;

    // 备注可能逐条带审批状态，也可能把状态放在单独的“补签状态”列。
    let hasExplicitSignFixStatus = false;
    for (const match of text.matchAll(signFixPattern)) {
      const parsedTime = match[1] ? parseClockTime(match[1]) : null;
      const status = match[2];
      if (status) {
        hasExplicitSignFixStatus = true;
        if (status === '已通过') {
          hasSignFix = true;
          if (parsedTime) approvedSignFixTimes.add(parsedTime.text.slice(0, 5));
        }
      } else if (parsedTime) {
        unmarkedSignFixTimes.add(parsedTime.text.slice(0, 5));
      }
    }

    const timePattern = /\b(\d{1,2}:\d{2}(?::\d{2})?)\s*-\s*(\d{1,2}:\d{2}(?::\d{2})?)\b/g;
    for (const match of text.matchAll(/([^\[\]]+)\[已通过\]/g)) {
      const rawSegment = match[1];
      const segment = rawSegment
        .replace(/补签\s*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2})?\s*(?:\d{1,2}:\d{2}(?::\d{2})?)?\s*[，,；;、]?\s*/g, '')
        .replace(/^[，,；;、\s]+/, '')
        .trim();
      if (rawSegment.includes('补签')) hasSignFix = true;
      if (!segment) continue;

      const workType = WORK_TYPES.find(type => segment.includes(type));
      const label = workType || getLeaveTypeFromSegment(segment);
      if (!label) continue;
      const periods = byType.get(label) || new Map();
      for (const range of segment.matchAll(timePattern)) {
        const start = parseClockTime(range[1]);
        const end = parseClockTime(range[2]);
        if (!start || !end || start.minutes >= end.minutes) continue;
        const rangeText = `${start.text.slice(0, 5)}-${end.text.slice(0, 5)}`;
        periods.set(rangeText, { label, text: rangeText, start: start.minutes, end: end.minutes });
      }
      if (periods.size || (!workType && !/\d[:：]/.test(segment))) byType.set(label, periods);
      if (!workType && !/\d{1,2}[:：]\d{2}/.test(segment)) untimedLeaveTypes.add(label);
    }

    const times = Array.from(byType.values()).flatMap(periods => Array.from(periods.values()));
    times.sort((left, right) => left.start - right.start || left.end - right.end);
    const tags = [...WORK_TYPES.filter(type => byType.has(type)), ...Array.from(byType.keys()).filter(type => !WORK_TYPES.includes(type))];
    const remarks = tags.map(type => ({
      type,
      times: times.filter(period => period.label === type).map(period => period.text),
      text: WORK_TYPES.includes(type) ? '' : type
    }));
    if (hasSignFix) {
      const signFixTimes = hasExplicitSignFixStatus ? approvedSignFixTimes : unmarkedSignFixTimes;
      Array.from(signFixTimes).sort().forEach(time => {
        const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
        times.push({ label: '补签', text: time, start: minutes, end: minutes });
      });
      tags.push('补签');
      remarks.push({ type: '补签', times: Array.from(signFixTimes).sort() });
    }
    const approvedTime = type => times.filter(period => period.label === type).map(period => period.text).join(', ') || null;
    const leave = times.filter(period => period.label !== '补签' && !WORK_TYPES.includes(period.label));
    return {
      tags, times, remarks, untimedLeaveTypes: Array.from(untimedLeaveTypes),
      publicOutTime: approvedTime('公出'),
      businessTripTime: approvedTime('出差'),
      overtimeTime: approvedTime('加班'),
      leaveTime: leave.map(period => period.text).join(', ') || null,
      leaveHours: leave.reduce((minutes, period) => minutes + period.end - period.start, 0) / 60
    };
  }

  function getCurrentStaffId() {
    if (config.staffId) return String(config.staffId);
    const staffIdMatch = location.href.match(/(?:StaffId|staffId|staffid)[=/:](\d{4,})/);
    return staffIdMatch ? staffIdMatch[1] : '';
  }

  function getLatestAttendanceTableUrl() {
    const entries = performance.getEntriesByType('resource')
      .map(entry => entry.name)
      .filter(name => name.includes('/api/v2/UI/TableList') &&
        name.includes('Attendance.SingleObjectListView.EmpAttendanceDataList'));
    return entries.length > 0 ? entries[entries.length - 1] : '';
  }

  function buildAttendanceApiUrl() {
    const latestUrl = getLatestAttendanceTableUrl();
    if (latestUrl) return latestUrl;

    const params = new URLSearchParams({
      viewName: 'Attendance.SingleObjectListView.EmpAttendanceDataList',
      metaObjName: 'Attendance.AttendanceStatistics',
      app: 'Attendance',
      'PaaS-SourceApp': 'Attendance',
      'PaaS-CurrentView': 'Attendance.AttendanceDataRecordNavView',
      _qsrcapp: 'attendance'
    });
    return `https://cloud.italent.cn/api/v2/UI/TableList?${params.toString()}`;
  }

  function buildAttendanceApiBody(range) {
    const start = toSlashDate(range.startDate);
    const end = toSlashDate(range.endDate);
    const staffId = getCurrentStaffId();

    const items = [
      {
        name: 'Attendance.AttendanceStatistics.StdIsDeleted',
        text: '',
        value: '0',
        num: '5',
        metaObjName: '',
        metaFieldRelationIDPath: '',
        queryAreaSubNodes: false
      },
      {
        name: 'Attendance.AttendanceStatistics.Status',
        text: '',
        value: '1',
        num: '6',
        metaObjName: '',
        metaFieldRelationIDPath: '',
        queryAreaSubNodes: false
      },
      {
        name: 'Attendance.AttendanceStatistics.SwipingCardDate',
        text: `${start}~${end}`,
        value: `${start}-${end}`,
        num: '2',
        metaObjName: '',
        metaFieldRelationIDPath: '',
        queryAreaSubNodes: false
      }
    ];

    if (staffId) {
      items.unshift({
        name: 'Attendance.AttendanceStatistics.StaffId',
        text: '',
        value: staffId,
        num: '1',
        metaObjName: '',
        metaFieldRelationIDPath: '',
        queryAreaSubNodes: false
      });
    }

    return {
      table_data: {
        advance: {
          cmp_render: {
            viewPath: 'MyAttendanceStatisticsTable',
            status: 'enable'
          }
        },
        hasCheckColumn: true,
        ext_data: {
          ListViewLabel: ''
        },
        columnGroups: null,
        isEnableGlobleCheck: false,
        hasRowHandler: true,
        paging: {
          total: 0,
          capacity: 60,
          page: 0,
          capacityList: [15, 30, 60, 100]
        },
        isAvatars: true,
        viewName: 'Attendance.SingleObjectListView.EmpAttendanceDataList',
        operateColumWidth: 140,
        extendsParam: '',
        isSyncRowHandler: true,
        isFrozenOperationColumnHandler: false,
        isCustomListViewExisted: true,
        getTreeNodeUrl: null,
        sort_fields: [
          {
            sort_column: 'SwipingCardDate',
            sort_dir: 'desc'
          }
        ],
        linkRuleJsonV2: null,
        description: '',
        metaObjName: 'Attendance.AttendanceStatistics',
        isCustomListView: true,
        navViewIsCustom: false,
        navViewName: 'Attendance.AttendanceDataRecordNavView'
      },
      search_data: {
        metaObjName: 'Attendance.AttendanceStatistics',
        searchView: 'Attendance.EmpAttendanceDataSearch',
        items,
        searchFormFilterJson: null
      }
    };
  }

  function normalizeAttendanceColumnTitle(title) {
    return String(title || '')
      .replace(/[（(]\s*(?:分钟|min(?:ute)?s?)\s*[）)]\s*$/i, '')
      .replace(/\s+/g, '')
      .trim();
  }

  function getAttendanceColumnMeta(row, title) {
    if (!row || typeof row !== 'object') return null;
    const target = normalizeAttendanceColumnTitle(title);
    const candidates = [
      ...(Array.isArray(row.sub_cmps) ? row.sub_cmps : []),
      ...(row.cmp_data && Array.isArray(row.cmp_data.sub_cmps) ? row.cmp_data.sub_cmps : [])
    ];
    for (const candidate of candidates) {
      const meta = candidate && candidate.cmp_data;
      if (!meta || normalizeAttendanceColumnTitle(meta.title) !== target) continue;
      const name = String(meta.name || meta.field_name || '').trim();
      if (name) return { ...meta, name };
    }
    return null;
  }

  function getAttendanceColumnName(row, title) {
    const meta = getAttendanceColumnMeta(row, title);
    return meta ? meta.name : '';
  }

  function parseMinuteCell(cell, fallbackUnit = 'minutes') {
    if (cell === undefined || cell === null) return null;
    let valueText = '';
    let displayText = '';
    let unit = '';
    if (typeof cell === 'object') {
      if (cell.value !== undefined && cell.value !== null) valueText = String(cell.value).trim();
      if (cell.text !== undefined && cell.text !== null) displayText = String(cell.text).trim();
      unit = String(cell.unit || cell.controlPack || '').toLowerCase();
    } else {
      valueText = String(cell).trim();
      displayText = valueText;
    }
    const text = displayText || valueText;
    if (!text) return null;

    const clock = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (clock) {
      const hours = Number(clock[1]);
      const minutes = Number(clock[2]);
      const seconds = Number(clock[3] || 0);
      if (hours > 23 || minutes > 59 || seconds > 59) return null;
      return hours * 60 + minutes;
    }

    const composite = text.match(/(-?\d+(?:\.\d+)?)\s*(?:小时|h|hours?)\s*(\d+)\s*(?:分钟|min(?:ute)?s?|m)(?![A-Za-z])/i);
    if (composite) {
      const minutes = Number(composite[1]) * 60 + Number(composite[2]);
      return Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes) : null;
    }

    const explicitHours = text.match(/(-?\d+(?:\.\d+)?)\s*(?:小时|h|hours?)(?![A-Za-z])/i);
    if (explicitHours) {
      const minutes = Number(explicitHours[1]) * 60;
      return Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes) : null;
    }

    const explicitMinutes = text.match(/(-?\d+(?:\.\d+)?)\s*(?:分钟|min(?:ute)?s?)(?![A-Za-z])/i);
    if (explicitMinutes) {
      const minutes = Number(explicitMinutes[1]);
      return Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes) : null;
    }

    const numeric = (valueText || text).match(/^-?\d+(?:\.\d+)?$/);
    if (!numeric) return null;
    const rawNumber = Number(numeric[0]);
    if (!Number.isFinite(rawNumber) || rawNumber < 0) return null;
    const usesHours = fallbackUnit === 'hours' || /hour|小时|^h$/i.test(unit);
    return Math.round(usesHours ? rawNumber * 60 : rawNumber);
  }

  function resolveApiSystemFields(row) {
    const workHoursField = getAttendanceColumnName(row, '工作时长') || 'WorkPeriod';
    const absenceMeta = getAttendanceColumnMeta(row, '缺勤时长');
    const absenceField = absenceMeta ? absenceMeta.name : '';
    const absenceUnit = absenceMeta && /小时|hour|^h$/i.test(String(absenceMeta.unit || absenceMeta.controlPack || '')) ? 'hours' : 'minutes';
    return { workHoursField, absenceField, absenceUnit };
  }

  function parseApiRecord(row, systemFields = resolveApiSystemFields(row)) {
    const dateValue = getCellValue(row, 'SwipingCardDate');
    if (!dateValue) return null;

    const dateText = getCellText(row, 'SwipingCardDate');
    const weekdayMatch = dateText.match(/星期[一二三四五六日]/);
    const date = toDashDate(dateValue);
    const remark = getCellValue(row, 'RetroactiveRemark');
    const signStatus = getCellText(row, 'ApprovalStatus');
    const parsedRemark = parseAttendanceRemark(remark, signStatus === '通过');
    const workHoursText = getCellText(row, systemFields.workHoursField);
    const workHoursRawValue = getCellValue(row, systemFields.workHoursField).trim();
    const workHoursRawText = workHoursText.trim() || workHoursRawValue;
    const parsedWorkHours = parseFloat(workHoursRawText);
    const hasSystemWorkHoursValue = workHoursRawText !== '' && Number.isFinite(parsedWorkHours);
    const workHours = hasSystemWorkHoursValue ? parsedWorkHours : 0;
    const absenceCell = systemFields.absenceField ? row[systemFields.absenceField] : null;
    const absenceText = absenceCell && absenceCell.text !== undefined && absenceCell.text !== null
      ? String(absenceCell.text).trim()
      : absenceCell && absenceCell.value !== undefined && absenceCell.value !== null
        ? String(absenceCell.value).trim()
        : '';
    const absenceUnit = systemFields.absenceUnit || 'minutes';
    const absenceMinutes = parseMinuteCell(absenceCell, absenceUnit);

    return {
      date,
      weekday: weekdayMatch ? weekdayMatch[0] : getWeekday(date),
      workHours,
      hasSystemWorkHoursValue,
      systemWorkHoursRawText: workHoursText,
      systemWorkHoursField: systemFields.workHoursField,
      systemAbsenceField: systemFields.absenceField || '',
      systemAbsenceRawText: absenceText,
      systemAbsenceMinutes: absenceMinutes,
      ...parsedRemark,
      firstCard: getCellValue(row, 'ActualForFirstCard') || '--',
      lastCard: getCellValue(row, 'ActualForLastCard') || '--'
    };
  }
  async function fetchAttendanceRecordsFromApi(range) {
    const url = buildAttendanceApiUrl();
    const body = buildAttendanceApiBody(range);

    const response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json, application/xml, text/play, text/html, */*',
        'Content-Type': 'application/json; charset=utf-8',
        'X-Sourced-By': 'ajax'
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`接口请求失败: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data.biz_data)) {
      throw new Error('接口响应缺少 biz_data');
    }

    const systemFields = resolveApiSystemFields(data);
    const records = data.biz_data
      .map(row => parseApiRecord(row, systemFields))
      .filter(Boolean);
    const total = data.cmp_data && data.cmp_data.paging ? Number(data.cmp_data.paging.total) : records.length;

    return {
      records,
      total: Number.isFinite(total) ? total : records.length,
      source: 'api',
      debug: {
        total,
        received: records.length,
        url,
        staffIdDetected: Boolean(getCurrentStaffId()),
        systemFields: {
          workHoursField: systemFields.workHoursField,
          absenceField: systemFields.absenceField,
          absenceColumnFound: Boolean(systemFields.absenceField),
          absenceUnit: systemFields.absenceUnit,
          absenceValuesParsed: records.filter(record => record.systemAbsenceMinutes !== null).length
        }
      }
    };
  }

  async function requestAttendanceRecords(range) {
    try {
      const apiResult = await fetchAttendanceRecordsFromApi(range);
      return { ...apiResult, reachable: true };
    } catch (error) {
      return { records: [], total: 0, reachable: false, error: error.message || String(error) };
    }
  }

  if (TODAY_LOOKUP_ONLY) {
    const date = getTodayDateString();

    try {
      const apiResult = await requestAttendanceRecords({
        startDate: date,
        endDate: date
      });
      const todayRecord = apiResult.records.find(record => record.date === date) || null;

      if (!todayRecord && !apiResult.reachable) {
        const apiMessage = apiResult.error || '接口不可用';
        const authRejected = /\bHTTP (401|403|419|302)\b|缺少 biz_data/i.test(apiMessage);
        return {
          mode: 'todayFirstCard',
          date,
          firstCard: '--',
          lastCard: '--',
          source: 'api',
          reachable: false,
          error: authRejected ? 'NOT_LOGGED_IN' : `接口不可用：${apiMessage}`,
          message: apiMessage
        };
      }

      return {
        mode: 'todayFirstCard',
        date,
        firstCard: todayRecord && todayRecord.firstCard ? todayRecord.firstCard : '--',
        firstCardInfo: buildFirstCardInfo(todayRecord || {}),
        lastCard: todayRecord && todayRecord.lastCard ? todayRecord.lastCard : '--',
        todayStandardHours: getDailyStandardHours(date, getEffectiveLastCardForStats(todayRecord || {})),
        source: 'api',
        reachable: apiResult.reachable,
        debug: apiResult.debug
      };
    } catch (error) {
      return {
        mode: 'todayFirstCard',
        date,
        firstCard: '--',
        lastCard: '--',
        source: 'api',
        error: error.message || String(error)
      };
    }
  }

  function isVisibleElement(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  }

  function setNativeValue(input, value) {
    input.focus();
    input.click();
    const proto = Object.getPrototypeOf(input);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function findClickableByText(texts, root = document) {
    const clickableSelector = [
      'button',
      'a',
      '[role="button"]',
      '.ant-btn',
      '.btn',
      '.isFocusableButton',
      '.base-button-component',
      '.base-bg-ripple'
    ].join(', ');
    const clickable = Array.from(root.querySelectorAll(clickableSelector))
      .filter(isVisibleElement)
      .find(el => {
        const text = el.innerText ? el.innerText.trim() : '';
        return texts.some(target => text === target || text.includes(target));
      });
    if (clickable) return clickable;

    return Array.from(root.querySelectorAll('span, div'))
      .filter(isVisibleElement)
      .map(el => {
        const text = el.innerText ? el.innerText.trim() : '';
        if (!texts.some(target => text === target || text.includes(target))) return null;
        return el.closest(clickableSelector);
      })
      .find(Boolean);
  }

  function summarizeElement(el) {
    const text = (el.innerText || el.value || el.placeholder || '').trim().replace(/\s+/g, ' ');
    return {
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      title: el.getAttribute('title') || '',
      text: text.slice(0, 40),
      className: String(el.className || '').slice(0, 80)
    };
  }

  function getVisibleSummaries(selector, limit = 8) {
    return Array.from(document.querySelectorAll(selector))
      .filter(isVisibleElement)
      .slice(0, limit)
      .map(summarizeElement);
  }

  function findAttendanceDateField() {
    const fields = Array.from(document.querySelectorAll('.date-range-search, .search-form-field, .bc-form-item'));
    return fields.find(field => {
      const key = field.querySelector('.search-field-key');
      const text = key ? key.innerText.trim() : field.innerText.trim();
      return /考勤日期/.test(text);
    }) || null;
  }

  function parseDateRangeText(text) {
    const dates = (text || '').match(/\d{4}[/-]\d{1,2}[/-]\d{1,2}/g);
    if (!dates || dates.length < 2) return null;

    const normalize = value => {
      const [year, month, day] = value.replace(/\//g, '-').split('-');
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    };

    return {
      startDate: normalize(dates[0]),
      endDate: normalize(dates[1])
    };
  }

  function getPageAttendanceDateRange() {
    const attendanceDateField = findAttendanceDateField();
    if (!attendanceDateField) return null;

    const valueNode = attendanceDateField.querySelector('.search-field-value');
    const rangeFromText = parseDateRangeText(valueNode ? valueNode.innerText : attendanceDateField.innerText);
    if (rangeFromText) return rangeFromText;

    const inputs = Array.from(attendanceDateField.querySelectorAll('input:not([type="hidden"]), textarea'))
      .filter(input => input.value || input.placeholder);
    if (inputs.length >= 2 && inputs[0].value && inputs[1].value) {
      return parseDateRangeText(`${inputs[0].value}~${inputs[1].value}`);
    }

    return null;
  }

  function getDateInputCandidates() {
    const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea'))
      .filter(isVisibleElement);

    const dateInputs = inputs.filter(input => {
      const meta = [
        input.type,
        input.placeholder,
        input.getAttribute('aria-label'),
        input.getAttribute('title'),
        input.name,
        input.id,
        input.value
      ].filter(Boolean).join(' ');
      return input.type === 'date' ||
        /日期|时间|date|yyyy|YYYY|\d{4}-\d{2}-\d{2}/.test(meta);
    });

    return dateInputs;
  }

  function findAttendanceDateInputs() {
    const attendanceDateField = findAttendanceDateField();
    if (attendanceDateField) {
      const inputs = Array.from(attendanceDateField.querySelectorAll('input:not([type="hidden"]), textarea'))
        .filter(isVisibleElement);
      if (inputs.length > 0) return inputs;
    }

    const labelNodes = Array.from(document.querySelectorAll('label, span, div, p'))
      .filter(el => {
        if (!isVisibleElement(el)) return false;
        const text = (el.innerText || '').trim();
        return text.length <= 30 && /考勤日期/.test(text);
      });

    for (const label of labelNodes) {
      let root = label;
      for (let depth = 0; depth < 5 && root; depth++) {
        const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"]), textarea'))
          .filter(isVisibleElement);
        if (inputs.length > 0) return inputs;
        root = root.parentElement;
      }
    }

    return getDateInputCandidates();
  }

  async function applyCurrentMonthFilter(range) {
    const attendanceDateField = findAttendanceDateField();
    if (attendanceDateField) {
      attendanceDateField.click();
      await delay(200);
    }

    const inputs = findAttendanceDateInputs();
    if (inputs.length === 0) {
      return {
        ok: false,
        message: '未找到可操作的考勤日期输入框，请关闭“自动选择本月”后手动选择日期',
        debug: {
          reason: 'NO_DATE_INPUT',
          targetRange: `${range.startDate} ~ ${range.endDate}`,
          attendanceDateField: attendanceDateField ? summarizeElement(attendanceDateField) : null,
          visibleInputs: getVisibleSummaries('input:not([type="hidden"]), textarea')
        }
      };
    }

    if (inputs.length >= 2) {
      setNativeValue(inputs[0], range.startDate);
      setNativeValue(inputs[1], range.endDate);
    } else {
      setNativeValue(inputs[0], `${range.startDate} ~ ${range.endDate}`);
    }

    await delay(200);

    const queryButton = findClickableByText(['确定', '查询', '搜索']);
    if (!queryButton) {
      return {
        ok: false,
        message: '已找到日期输入框，但未找到“确定/查询/搜索”按钮，请关闭“自动选择本月”后手动查询',
        debug: {
          reason: 'NO_QUERY_BUTTON',
          targetRange: `${range.startDate} ~ ${range.endDate}`,
          matchedInputs: inputs.map(summarizeElement),
          visibleButtons: getVisibleSummaries('button, a, [role="button"], .ant-btn, .btn, .isFocusableButton, .base-button-component, .base-bg-ripple')
        }
      };
    }

    queryButton.click();
    await delay(1500);
    return { ok: true, debug: { matchedInputs: inputs.map(summarizeElement), queryButton: summarizeElement(queryButton) } };
  }

  // ========== DOM 解析：获取列名到索引的映射 ==========
  function getColumnIndexMap() {
    const headerCells = document.querySelectorAll('.public_fixedDataTableCell_columnResizerContainer, .fixedDataTableCellGroupLayout_cellGroup .public_fixedDataTableCell_main');
    const columnMap = {};

    // 尝试方式1：通过表头单元格
    if (headerCells.length > 0) {
      headerCells.forEach((cell, index) => {
        const text = cell.innerText.trim();
        if (text) columnMap[text] = index;
      });
    }

    // 尝试方式2：通过 th 元素
    if (Object.keys(columnMap).length === 0) {
      document.querySelectorAll('th').forEach((th, index) => {
        const text = th.innerText.trim();
        if (text) columnMap[text] = index;
      });
    }

    // 尝试方式3：通过第一行的表头样式单元格
    if (Object.keys(columnMap).length === 0) {
      const firstRow = document.querySelector('.fixedDataTableRowLayout_rowWrapper, .public_fixedDataTableRow_main');
      if (firstRow) {
        firstRow.querySelectorAll('.public_fixedDataTableCell_main').forEach((cell, index) => {
          const text = cell.innerText.trim();
          if (text) columnMap[text] = index;
        });
      }
    }

    return columnMap;
  }

  // ========== 检查必要列是否存在 ==========
  function checkRequiredColumns(columnMap) {
    const requiredColumns = ['考勤日期', '工作时长'];
    const missingColumns = requiredColumns.filter(col => columnMap[col] === undefined);
    return {
      valid: missingColumns.length === 0,
      missing: missingColumns
    };
  }

  // ========== DOM 解析：提取表格数据行 ==========
  function extractTableData(columnMap) {
    const records = [];

    // 获取所有数据行（排除表头行）
    const rows = document.querySelectorAll('.fixedDataTableRowLayout_body .fixedDataTableRowLayout_rowWrapper, .public_fixedDataTableRow_main');

    rows.forEach(row => {
      const cells = row.querySelectorAll('.public_fixedDataTableCell_main, .fixedDataTableCellLayout_main');
      if (cells.length === 0) return;

      // 构建单元格文本数组
      const cellTexts = Array.from(cells).map(cell => cell.innerText.trim());

      // 按列名获取数据
      const getColValue = (colName) => {
        const idx = columnMap[colName];
        return idx !== undefined && cellTexts[idx] ? cellTexts[idx] : '';
      };

      // 提取考勤日期
      const dateCell = getColValue('考勤日期');
      const dateMatch = dateCell.match(/(\d{4}-\d{2}-\d{2})\s*(星期[一二三四五六日])?/);
      if (!dateMatch) return;

      const date = dateMatch[1];
      const weekday = dateMatch[2] || getWeekday(date);

      // 提取工作时长
      const workHoursCell = getColValue('工作时长').trim();
      const workHoursMatch = workHoursCell.match(/(-?\d+\.?\d*)/);
      const parsedWorkHours = workHoursMatch ? parseFloat(workHoursMatch[1]) : NaN;
      const hasSystemWorkHoursValue = Number.isFinite(parsedWorkHours);
      const workHours = hasSystemWorkHoursValue ? parsedWorkHours : 0;

      // 接口不返回时页面采集回退：按真实表头读取缺勤时长（分钟）
      const absenceColumn = Object.keys(columnMap).find(name => normalizeAttendanceColumnTitle(name) === '缺勤时长');
      const absenceText = absenceColumn ? getColValue(absenceColumn) : '';
      const absenceMinutes = parseMinuteCell({ text: absenceText }, 'minutes');

      // 提取首卡末卡时间
      const firstCard = getColValue('原始首卡时间') || '--';
      const lastCard = getColValue('原始末卡时间') || '--';

      // 提取补签状态
      const signStatus = getColValue('补签状态');
      const hasSignFix = signStatus === '通过';

      // 提取备注
      const remark = getColValue('备注');
      const parsedRemark = parseAttendanceRemark(remark, hasSignFix);

      records.push({
        date, weekday, workHours, hasSystemWorkHoursValue, firstCard, lastCard, ...parsedRemark,
        systemWorkHoursRawText: workHoursCell,
        systemWorkHoursField: 'WorkPeriod',
        systemAbsenceField: absenceColumn || '',
        systemAbsenceRawText: absenceText,
        systemAbsenceMinutes: absenceMinutes
      });
    });

    return records;
  }

  // 根据日期计算星期
  function getWeekday(dateStr) {
    const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return days[getWeekdayIndex(dateStr)];
  }

  // ========== 兼容旧版：文本解析（作为备用方案） ==========
  function extractVisibleDataFallback() {
    const text = document.body.innerText;
    const lines = text.split('\n');
    let records = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const dateMatch = line.match(/^(\d{4}-\d{2}-\d{2})\s+(星期[一二三四五六日])$/);

      if (dateMatch) {
        const record = { date: dateMatch[1], weekday: dateMatch[2], workHours: 0, firstCard: '--', lastCard: '--' };

        let dataLines = [];
        for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
          const nextLine = lines[j].trim();
          if (nextLine.match(/^\d{4}-\d{2}-\d{2}\s+星期/)) break;
          dataLines.push(nextLine);
        }

        const fullText = dataLines.join(' ');
        const hoursMatch = fullText.match(/(-?\d+\.\d{2})\s+(正常|异常)/);
        if (hoursMatch) record.workHours = parseFloat(hoursMatch[1]);

        const cardMatch = fullText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/g);
        if (cardMatch && cardMatch.length >= 2) { record.firstCard = cardMatch[0]; record.lastCard = cardMatch[1]; }

        records.push({ ...record, ...parseAttendanceRemark(fullText, false) });
      }
    }
    return records;
  }

  // ========== 智能提取：优先 DOM，备用文本 ==========
  function extractVisibleData() {
    const columnMap = getColumnIndexMap();

    // 如果能识别到列名映射，使用 DOM 解析
    if (columnMap['考勤日期'] !== undefined) {
      // 检查必要列
      const columnCheck = checkRequiredColumns(columnMap);
      if (!columnCheck.valid) {
        return { error: 'MISSING_COLUMNS', missing: columnCheck.missing };
      }

      const domRecords = extractTableData(columnMap);
      if (domRecords.length > 0) {
        return domRecords;
      }
    }

    // 否则使用文本解析作为备用
    return extractVisibleDataFallback();
  }

  function clickFirstPage() { const btn = document.querySelector('a[data-index="1"]'); if (btn) { btn.click(); return true; } return false; }
  function clickNextPage() { const btn = document.querySelector('a.paging__btn__next:not(.disabled)'); if (btn) { btn.click(); return true; } return false; }
  function getTotalPages() { const m = document.body.innerText.match(/共(\d+)页/); return m ? parseInt(m[1]) : 1; }
  function getTotalRecords() { const m = document.body.innerText.match(/共(\d+)条/); return m ? parseInt(m[1]) : 0; }
  function getFixedDataTable() { return document.querySelector('.fixedDataTableLayout_main, .public_fixedDataTable_main'); }
  function simulateWheel(el, dy) { el.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true })); }

  const allRecordsMap = new Map();
  const currentMonthRange = getCurrentMonthRange();
  let apiTargetRange = AUTO_CURRENT_MONTH ? currentMonthRange : getPageAttendanceDateRange();
  let dataSource = 'dom';
  let apiDebug = null;
  let apiError = null;

  if (apiTargetRange) {
    try {
      const apiResult = await fetchAttendanceRecordsFromApi(apiTargetRange);
      apiDebug = apiResult.debug;

      // total <= received 视为完整（含本月暂无记录：total=0）
      if (apiResult.total <= apiResult.records.length) {
        apiResult.records.forEach(r => allRecordsMap.set(r.date, r));
        dataSource = 'api';
      } else if (apiResult.records.length === 0) {
        apiError = '接口未返回考勤数据，改按页面当前日期范围读取';
      } else {
        apiError = `接口返回不完整: total=${apiResult.total}, received=${apiResult.records.length}`;
      }
    } catch (e) {
      const message = e.message || String(e);
      // 接口直接拒绝（401 等）说明没登录，不必再走页面采集；接口不稳或页面不对则继续回退
      const rejected = /\bHTTP (401|403|419|302)\b/.test(message) || message === '接口响应缺少 biz_data';
      if (rejected) {
        return { error: 'NOT_LOGGED_IN', message };
      }
      apiError = message;
    }
  } else {
    apiError = '未识别到页面当前考勤日期范围';
  }

  // 接口无数据时，页面可能停在其他月份：按页面实际日期范围再读一次
  if (apiTargetRange && allRecordsMap.size === 0) {
    const pageRange = getPageAttendanceDateRange();
    if (pageRange && (pageRange.startDate !== apiTargetRange.startDate || pageRange.endDate !== apiTargetRange.endDate)) {
      try {
        const retryResult = await fetchAttendanceRecordsFromApi(pageRange);
        if (retryResult.total <= retryResult.records.length) {
          retryResult.records.forEach(r => allRecordsMap.set(r.date, r));
          dataSource = 'api';
          apiTargetRange = pageRange;
          apiError = null;
        }
      } catch (e) {
        apiError = `${apiError}；按页面日期重试失败: ${e.message || String(e)}`;
      }
    }
  }

  // 辅助函数：处理提取结果，检查是否有错误
  function processExtractResult(result) {
    if (result && result.error === 'MISSING_COLUMNS') {
      return { error: true, missing: result.missing };
    }
    if (Array.isArray(result)) {
      result.forEach(r => {
        if (!allRecordsMap.has(r.date)) allRecordsMap.set(r.date, r);
      });
    }
    return { error: false };
  }

  if (dataSource !== 'api') {
    // 扩展上下文没有页面 DOM，接口失败时直接返回，由外层决定是否回退到标签页注入
    if (RUNTIME_EXTENSION) {
      const message = apiError || '接口未返回完整考勤数据';
      const rejected = /\bHTTP (401|403|419|302)\b/.test(message) || message === '接口响应缺少 biz_data';
      return {
        error: rejected ? 'NOT_LOGGED_IN' : 'API_UNAVAILABLE',
        message,
        debug: { apiError, apiDebug, runtime: 'extension' }
      };
    }

    if (AUTO_CURRENT_MONTH) {
      const applied = await applyCurrentMonthFilter(currentMonthRange);
      if (!applied.ok) {
        return {
          error: 'DATE_FILTER_FAILED',
          message: applied.message,
          debug: {
            ...applied.debug,
            apiError,
            apiDebug
          }
        };
      }
    }

    const totalRecords = getTotalRecords();
    const totalPages = getTotalPages();
    const fixedTable = getFixedDataTable();
    const useVirtualScroll = totalPages === 1 && totalRecords > 20 && fixedTable;

    if (useVirtualScroll) {
      // 虚拟滚动模式：强力滚动到顶部
      for (let i = 0; i < 80; i++) { simulateWheel(fixedTable, -800); await delay(20); }
      await delay(800);

      // 收集顶部数据
      const firstResult = processExtractResult(extractVisibleData());
      if (firstResult.error) {
        return { error: 'MISSING_COLUMNS', missing: firstResult.missing };
      }

      // 逐步向下滚动，收集所有数据
      let prevSize = 0, noChangeCount = 0;
      for (let scroll = 0; scroll < 150; scroll++) {
        simulateWheel(fixedTable, 80);
        await delay(60);

        const result = processExtractResult(extractVisibleData());
        if (result.error) {
          return { error: 'MISSING_COLUMNS', missing: result.missing };
        }

        // 检查是否收集完毕
        if (allRecordsMap.size === prevSize) {
          noChangeCount++;
          if (noChangeCount > 15) break;
        } else {
          noChangeCount = 0;
          prevSize = allRecordsMap.size;
        }
      }

      // 最后再滚动一次到底部确保收集完整
      for (let i = 0; i < 30; i++) { simulateWheel(fixedTable, 500); await delay(30); }
      await delay(300);
      processExtractResult(extractVisibleData());

    } else {
      // 分页模式（每页内部可能也是虚拟滚动表格）
      const scrollAndCollect = async () => {
        if (fixedTable) {
          // 滚动到顶部
          for (let i = 0; i < 30; i++) { simulateWheel(fixedTable, -500); await delay(15); }
          await delay(300);
        }

        // 收集当前可见数据
        const result = processExtractResult(extractVisibleData());
        if (result.error) {
          return result;
        }

        if (fixedTable) {
          // 滚动收集页内所有数据
          let prevSize = allRecordsMap.size, noChangeCount = 0;
          for (let scroll = 0; scroll < 80; scroll++) {
            simulateWheel(fixedTable, 60);
            await delay(40);
            const scrollResult = processExtractResult(extractVisibleData());
            if (scrollResult.error) {
              return scrollResult;
            }

            if (allRecordsMap.size === prevSize) {
              noChangeCount++;
              if (noChangeCount > 8) break;
            } else {
              noChangeCount = 0;
              prevSize = allRecordsMap.size;
            }
          }
        }
        return { error: false };
      };

      // 第一页
      clickFirstPage();
      await delay(1000);
      const firstPageResult = await scrollAndCollect();
      if (firstPageResult.error) {
        return { error: 'MISSING_COLUMNS', missing: firstPageResult.missing };
      }

      // 后续页
      for (let page = 2; page <= totalPages; page++) {
        if (clickNextPage()) {
          await delay(1200);
          await scrollAndCollect();
        }
      }
    }
  }

  const todayDate = getTodayDateString();
  const todayRecord = allRecordsMap.get(todayDate) || null;
  const todayInTargetRange = !apiTargetRange ||
    (todayDate >= apiTargetRange.startDate && todayDate <= apiTargetRange.endDate);
  const uniqueRecords = Array.from(allRecordsMap.values())
    .filter(r => {
      const inSelectedRange = !apiTargetRange ||
        (r.date >= apiTargetRange.startDate && r.date <= apiTargetRange.endDate);
      return inSelectedRange && r.date <= todayDate && (INCLUDE_TODAY || r.date !== todayDate);
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const dateRange = uniqueRecords.length > 0 ? `${uniqueRecords[0].date} ~ ${uniqueRecords[uniqueRecords.length - 1].date}` : '无数据';

  // 单一基准：一律先用整数分钟算差值（打卡并集/请假/标准工时都是分钟），再按需转小时（H，两位小数）
  const toHours = minutes => Math.round((minutes / 60) * 100) / 100;
  let totalSurplusMinutes = 0, totalDeficitMinutes = 0;
  let totalExpectedMinutes = 0, totalLeaveMinutes = 0, totalOvertimeDays = 0;
  // 分项小计按分钟累计后再转小时，避免逐日舍入累积误差
  let totalWorkMinutes = 0, totalPublicOutMinutes = 0, totalBusinessTripMinutes = 0, totalOvertimeMinutes = 0;
  let workDays = 0, publicOutDays = 0, businessTripDays = 0, leaveDays = 0;
  const dailyDetails = [];
  let holidayEveDays = [];

  uniqueRecords.forEach(record => {
    const restDayLabel = getRestDayLabel(record.date);
    const holidayEve = restDayLabel ? null : isHolidayEve(record.date);
    const lastMinutes = getEffectiveLastCardForStats(record);
    const dailyStandard = roundHours(getDailyStandardHours(record.date, lastMinutes));
    const standardMinutes = Math.round(dailyStandard * 60);
    const {
      workMinutes, publicOutMinutes, businessTripMinutes, leaveMinutes, overtimeMinutes, reportedMinutes, effectiveMinutes, hasPairedCards
    } = calculateAttendanceMinutes(record, lastMinutes, standardMinutes);
    const workedMinutes = effectiveMinutes;
    const systemWorkHours = toHours(reportedMinutes);
    if (workedMinutes === 0 && standardMinutes === 0) return;

    const surplusMinutes = Math.max(0, workedMinutes - standardMinutes);
    const deficitMinutes = Math.max(0, standardMinutes - workedMinutes);
    const hasSystemWorkHoursValue = record.hasSystemWorkHoursValue !== false;
    const systemWorkHoursMinutes = hasSystemWorkHoursValue ? reportedMinutes : null;
    const fieldWorkMinutes = publicOutMinutes + businessTripMinutes;
    const isFullDayFieldWork = !hasPairedCards && standardMinutes > 0 && workMinutes === 0 &&
      fieldWorkMinutes >= standardMinutes && workedMinutes >= standardMinutes;
    let fullDayFieldWorkLabel = '';
    if (isFullDayFieldWork) {
      if (businessTripMinutes >= standardMinutes && publicOutMinutes === 0) fullDayFieldWorkLabel = '全天出差';
      else if (publicOutMinutes >= standardMinutes && businessTripMinutes === 0) fullDayFieldWorkLabel = '全天公出';
      else fullDayFieldWorkLabel = '全天公出/出差';
    }
    const expectedFieldWorkOmission = Boolean(fullDayFieldWorkLabel) && (!hasSystemWorkHoursValue || reportedMinutes === 0);
    const systemAbsenceMinutes = Number.isFinite(record.systemAbsenceMinutes) ? record.systemAbsenceMinutes : null;
    const workHoursDifferenceMinutes = expectedFieldWorkOmission || systemWorkHoursMinutes === null
      ? null : reportedMinutes - workedMinutes;
    const absenceDifferenceMinutes = systemAbsenceMinutes === null ? null : systemAbsenceMinutes - deficitMinutes;
    totalSurplusMinutes += surplusMinutes;
    totalDeficitMinutes += deficitMinutes;
    totalExpectedMinutes += standardMinutes;
    totalWorkMinutes += workMinutes;
    totalPublicOutMinutes += publicOutMinutes;
    totalBusinessTripMinutes += businessTripMinutes;
    totalLeaveMinutes += leaveMinutes;
    totalOvertimeMinutes += overtimeMinutes;
    if (workMinutes > 0) workDays++;
    if (publicOutMinutes > 0) publicOutDays++;
    if (businessTripMinutes > 0) businessTripDays++;
    if (leaveMinutes > 0) leaveDays++;
    if (overtimeMinutes > 0) totalOvertimeDays++;
    if (holidayEve) holidayEveDays.push({ date: record.date, name: holidayEve });
    dailyDetails.push({
      ...record, rawWorkHours: record.workHours, systemWorkHours, dailyStandard, holidayEve, restDayLabel, workedMinutes, surplusMinutes, deficitMinutes, overtimeMinutes, reportedMinutes,
      systemWorkHoursMinutes,
      fullDayFieldWorkLabel,
      expectedFieldWorkOmission,
      systemAbsenceMinutes,
      systemAbsenceRawText: record.systemAbsenceRawText || '',
      systemWorkHoursRawText: record.systemWorkHoursRawText != null ? record.systemWorkHoursRawText : String(record.workHours ?? ''),
      hasSystemWorkHoursValue,
      workHoursDifferenceMinutes,
      absenceDifferenceMinutes,
      dailyTotal: toHours(workedMinutes),
      workHours: toHours(workMinutes),
      publicOutHours: toHours(publicOutMinutes),
      businessTripHours: toHours(businessTripMinutes),
      leaveHours: toHours(leaveMinutes),
      overtimeHours: toHours(overtimeMinutes),
      surplus: toHours(surplusMinutes),
      deficit: toHours(deficitMinutes)
    });
  });

  dailyDetails.sort((a, b) => b.date.localeCompare(a.date));

  const totalActiveDays = dailyDetails.filter(record => record.workedMinutes > 0).length;
  const grandTotalMinutes = dailyDetails.reduce((sum, record) => sum + record.workedMinutes, 0);
  const grandTotalHours = grandTotalMinutes / 60;
  const avgHours = totalActiveDays > 0 ? grandTotalHours / totalActiveDays : 0;
  // 净富余 = 总富余 − 总缺勤（缺勤已含午休档截断），三者同源、可对账
  const netSurplusMinutes = totalSurplusMinutes - totalDeficitMinutes;
  const netSurplus = toHours(netSurplusMinutes);
  const totalSurplus = toHours(totalSurplusMinutes);
  const totalDeficit = toHours(totalDeficitMinutes);
  const totalExpectedHours = totalExpectedMinutes / 60;
  const parsedLeaveHours = uniqueRecords.reduce((sum, r) => sum + (r.leaveHours || 0), 0);

  return {
    todayFirstCard: todayInTargetRange
      ? (todayRecord && todayRecord.firstCard ? todayRecord.firstCard : '--')
      : null,
    todayFirstCardInfo: todayInTargetRange ? buildFirstCardInfo(todayRecord || {}) : null,
    todayLastCard: todayInTargetRange
      ? (todayRecord && todayRecord.lastCard ? todayRecord.lastCard : '--')
      : null,
    todayStandardHours: todayInTargetRange
      ? getDailyStandardHours(todayDate, getEffectiveLastCardForStats(todayRecord || {}))
      : null,
    config: {
      standardHoursPerDay: STANDARD_HOURS,
      holidayEveStandardHours: HOLIDAY_EVE_STANDARD,
      earlyLeaveHours: EARLY_LEAVE_HOURS,
      autoCurrentMonth: AUTO_CURRENT_MONTH,
      targetDateRange: apiTargetRange
        ? `${apiTargetRange.startDate} ~ ${apiTargetRange.endDate}`
        : '页面当前筛选',
      dataSource,
      dataSourceDetail: dataSource === 'api' ? null : apiError || '页面采集',
      includeToday: INCLUDE_TODAY
    },
    summary: {
      dateRange, totalRecords: uniqueRecords.length, workDays, publicOutDays, businessTripDays, totalActiveDays,
      leaveDays,
      workHours: (totalWorkMinutes / 60).toFixed(2),
      publicOutHours: (totalPublicOutMinutes / 60).toFixed(2),
      businessTripHours: (totalBusinessTripMinutes / 60).toFixed(2),
      leaveHours: (totalLeaveMinutes / 60).toFixed(2),
      overtimeHours: (totalOvertimeMinutes / 60).toFixed(2), overtimeDays: totalOvertimeDays,
      parsedLeaveHours: parsedLeaveHours.toFixed(2),
      grandTotalHours: grandTotalHours.toFixed(2), avgHoursPerDay: avgHours.toFixed(2),
      expectedHours: totalExpectedHours.toFixed(2), totalSurplus: totalSurplus.toFixed(2),
      totalDeficit: totalDeficit.toFixed(2), netSurplus: netSurplus.toFixed(2),
      totalSurplusMinutes, totalDeficitMinutes, netSurplusMinutes,
      totalOvertimeMinutes, totalExpectedMinutes, grandTotalMinutes, holidayEveDays
    },
    records: dailyDetails
  };
}
