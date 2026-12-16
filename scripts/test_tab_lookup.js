const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..');
const popupSource = fs.readFileSync(path.join(repoRoot, 'src', 'popup.js'), 'utf8');

function extractFunction(name) {
  const marker = 'function ' + name + '(';
  const start = popupSource.indexOf(marker);
  if (start < 0) throw new Error('未找到函数: ' + name);
  const fnStart = popupSource.slice(start - 6, start) === 'async ' ? start - 6 : start;
  let depth = 0;
  let started = false;
  for (let i = popupSource.indexOf('{', start); i < popupSource.length; i++) {
    if (popupSource[i] === '{') { depth++; started = true; }
    if (popupSource[i] === '}') { depth--; if (started && depth === 0) return popupSource.slice(fnStart, i + 1); }
  }
  throw new Error('函数未闭合: ' + name);
}

const functionNames = [
  'isAllowedITalentUrl',
  'isITalentLoginPage',
  'readITalentLoginState',
  'probeITalentCookies',
  'isITalentLoggedOut',
  'findITalentTabsForLookup',
  'findLoggedInITalentTab',
  'findITalentTabForLookup'
];
const lookupSource = 'const LOGIN_COOKIE_PREFIX = "key-";\n' +
  'const LOGIN_COOKIE_SEPARATOR = "=";\n' +
  'let lastITalentStaffId = "";\n' +
  functionNames.map(extractFunction).join('\n') +
  '\nresult = await findITalentTabForLookup();';

async function runCase(name, activeTab, italentTabs, expectedUrl) {
  const injectedTabIds = [];
  const chrome = {
    tabs: {
      query: async query => {
        if (query.url) return italentTabs;
        return [activeTab];
      }
    },
    scripting: {
      executeScript: async options => {
        injectedTabIds.push(options.target.tabId);
        return [{ result: { loggedIn: true, staffId: '123' } }];
      }
    }
  };
  const context = { chrome, URL, console, result: null, setTimeout, clearTimeout };
  vm.createContext(context);
  await vm.runInContext(`(async () => { ${lookupSource} })()`, context, { timeout: 1000 });
  if (context.errorResult) throw context.errorResult;
  const actualUrl = context.result ? context.result.url : null;
  const nonITalentInjected = injectedTabIds.includes(1) && activeTab.url && !activeTab.url.startsWith('https://cloud.italent.cn');
  if (actualUrl !== expectedUrl || nonITalentInjected) {
    throw new Error(`${name}: 期望 ${expectedUrl}，实际 ${actualUrl}，注入过 tabId: ${injectedTabIds.join(',')}`);
  }
  console.log('PASS', name);
}

(async () => {
  const newTab = { id: 1, url: 'chrome://newtab/' };
  const fileTab = { id: 1, url: 'file:///C:/temp/readme.txt' };
  const updateTab = { id: 1, url: 'update.googleapis.com' };
  const cloudTab = { id: 2, url: 'https://cloud.italent.cn/attendance/EmpAttendanceDataList' };
  const otherTab = { id: 3, url: 'https://www.italent.cn/portal/iTalentHome/' };

  await runCase('新标签页且没有 iTalent 页面时不注入任何页面', newTab, [], null);
  await runCase('本地文件且没有 iTalent 页面时不注入任何页面', fileTab, [], null);
  await runCase('扩展更新页且没有 iTalent 页面时不注入任何页面', updateTab, [], null);
  await runCase('新标签页但后台有 iTalent 页面时使用 iTalent 页面', newTab, [cloudTab], cloudTab.url);
  await runCase('新标签页有多个 iTalent 页面时优先出勤页', newTab, [otherTab, cloudTab], cloudTab.url);
  await runCase('当前页是 iTalent 页面时直接使用当前页', cloudTab, [cloudTab], cloudTab.url);
})().catch(error => {
  console.error('FAIL', error.message);
  process.exit(1);
});
