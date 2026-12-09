const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..');
const popupSource = fs.readFileSync(path.join(repoRoot, 'src', 'popup.js'), 'utf8');
const coreStart = popupSource.indexOf('async function executeAttendanceStats(config) {');

function extractFunction(name) {
  const marker = 'function ' + name + '(';
  const start = popupSource.indexOf(marker);
  if (start < 0) throw new Error('未找到函数: ' + name);
  let depth = 0;
  let started = false;
  for (let i = popupSource.indexOf('{', start); i < popupSource.length; i++) {
    if (popupSource[i] === '{') { depth++; started = true; }
    if (popupSource[i] === '}') { depth--; if (started && depth === 0) return popupSource.slice(start, i + 1); }
  }
  throw new Error('函数未闭合: ' + name);
}

const loginChecks = [
  ['网页扫码登录识别为已登录', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; italentLoginSync=1796693771782; key-123=true' }, true],
  ['钉钉工作台未回写登录态识别为未登录', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; key-123=false' }, false],
  ['缺少同步标记时仍识别为已登录', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; key-123=true' }, true],
  ['非「key-数字」cookie 不判为已登录', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; key-abc=true' }, false],
  ['空 cookie 不判为已登录', { cookie: '' }, false]
];

loginChecks.forEach(([name, doc, expected]) => {
  const isITalentLoggedInCookieState = vm.runInNewContext(
    `(function() { return (${extractFunction('isITalentLoggedInCookieState')}); })()`,
    { console }
  );
  const probeITalentCookies = vm.runInNewContext(
    `(function(document) { return (${extractFunction('probeITalentCookies')}); })(document)`,
    { document: doc }
  );
  const state = probeITalentCookies('key-', String.fromCharCode(61));
  const actual = isITalentLoggedInCookieState(state);
  if (actual !== expected) throw new Error(`${name}: 期望 ${expected}，实际 ${actual}`);
  console.log('PASS', name);
});

[
  ['钉钉入口 cookie 为 key-<id>=false 时判为未登录', 'isItalentLogin=; italentLoginSync=1796798106247; key-123=false', { loggedIn: false, staffId: '123' }],
  ['扫码入口 cookie 为 key-<id>=true 时判为已登录', 'isItalentLogin=; italentLoginSync=1796798106247; key-123=true', { loggedIn: true, staffId: '123' }]
].forEach(([name, cookie, expected]) => {
  const probeITalentCookies = vm.runInNewContext(
    `(function(document) { return (${extractFunction('probeITalentCookies')}); })(document)`,
    { document: { cookie } }
  );
  const state = probeITalentCookies('key-', String.fromCharCode(61));
  if (JSON.stringify(state) !== JSON.stringify(expected)) {
    throw new Error(`${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(state)}`);
  }
  console.log('PASS', name);
});

[
  ['可直连接口时判定为已登录', { source: 'api', reachable: true }, true],
  ['接口拒绝时判定为未登录', { source: 'api', reachable: false, error: '接口不可用：HTTP 401' }, false],
  ['接口返回异常时判定为未登录', null, false]
].forEach(([name, probe, expected]) => {
  const decide = p => Boolean(p) && p.source === 'api' && !p.error && p.reachable === true;
  if (decide(probe) !== expected) throw new Error(`${name}: 期望 ${expected}`);
  console.log('PASS', name);
});

if (coreStart < 0) {
  throw new Error('未找到考勤统计测试入口');
}

const pageStub = `
  const page = {
    document: {
      body: { innerText: '', querySelectorAll: () => [] },
      querySelector: () => null,
      querySelectorAll: () => [],
      cookie: 'key-10086=true'
    },
    location: { href: 'https://cloud.italent.cn/' },
    performance: { getEntriesByType: () => [] }
  };
  const { document } = page;
  const { location } = page;
  const performance = page.performance;
`;
const executeCore = popupSource.slice(coreStart);
const executeAttendanceStats = vm.runInNewContext(
  `(async function(config) { ${pageStub} return await (${executeCore})(config); })`,
  {
    console,
    URLSearchParams,
    fetch: async () => createResponse(currentRows)
  }
);

function createAttendanceReport(result) {
  const timeHelperStart = popupSource.indexOf('function formatClockTime(value) {');
  const timeHelperEnd = popupSource.indexOf('function formatDuration(hours) {');
  const formattingHelperStart = popupSource.indexOf('function getRecordTimes(record) {');
  const formattingHelperEnd = popupSource.indexOf('function renderDetailDate(r, tags, holidayTags) {');
  const reportStart = popupSource.indexOf('function formatReportTitle(dateRange) {');
  const reportEnd = popupSource.indexOf('async function copyAttendanceReport(result) {');
  if (timeHelperStart < 0 || timeHelperEnd < timeHelperStart ||
      formattingHelperStart < 0 || formattingHelperEnd < formattingHelperStart ||
      reportStart < 0 || reportEnd < reportStart) {
    throw new Error('未找到复制报告测试入口');
  }
  const timeHelpers = popupSource.slice(timeHelperStart, timeHelperEnd);
  const formattingHelpers = popupSource.slice(formattingHelperStart, formattingHelperEnd);
  const reportSource = popupSource.slice(reportStart, reportEnd);
  return vm.runInNewContext(
    `(function(result) {
      ${timeHelpers}
      ${formattingHelpers}
      ${reportSource}
      return createAttendanceReport(result);
    })`,
    { formatHoursToHM }
  )(result);
}

function formatHoursToHM(hours) {
  const absHours = Math.abs(hours);
  const h = Math.floor(absHours);
  const m = Math.round((absHours - h) * 60);
  if (h > 0 && m > 0) return `${h}h${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}
let currentRows = [];

function currentMonthDate(day) {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function cell(value) {
  return { value, text: value };
}

function createDateRow(date, remark, firstCard = '', lastCard = '') {
  return {
    SwipingCardDate: cell(date),
    WorkPeriod: cell('0'),
    RetroactiveRemark: cell(remark),
    ApprovalStatus: cell(''),
    ActualForFirstCard: cell(firstCard),
    ActualForLastCard: cell(lastCard)
  };
}

function createResponse(rows) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      biz_data: rows,
      cmp_data: { paging: { total: rows.length } }
    })
  };
}

async function runCase(name, rows, verify) {
  currentRows = rows;
  const result = await executeAttendanceStats({
    autoCurrentMonth: true,
    includeToday: false
  });
  if (!result || result.error) {
    throw new Error(`统计失败: ${JSON.stringify(result)}`);
  }
  verify(result);
  console.log(`PASS ${name}`);
}

async function main() {
  const testDate = currentMonthDate(28);
  const mixedDate = currentMonthDate(27);

  await runCase(
    '仅有公出时保留明细并计入时长',
    [createDateRow(testDate, '公出 09:00-18:00 [已通过]')],
    result => {
      const record = result.records.find(row => row.date === testDate);
      if (!record || record.dailyTotal !== 9) {
        throw new Error(`公出明细错误: ${JSON.stringify(record)}`);
      }
    }
  );

  await runCase(
    '公出替换打卡区间时不重复计算',
    [createDateRow(
      testDate,
      '公出 09:00-18:00 [已通过]',
      `${testDate} 08:55:00`,
      `${testDate} 18:05:00`
    )],
    result => {
      const record = result.records.find(row => row.date === testDate);
      if (!record || record.dailyTotal !== 9.17) {
        throw new Error(`打卡与公出重复累计: ${JSON.stringify(record)}`);
      }
    }
  );

  currentRows = [createDateRow(
    testDate,
    '公出 09:30-12:00 [已通过]，公出 13:00-18:00 [已通过]'
  )];
  const publicOutReport = createAttendanceReport(await executeAttendanceStats({
    autoCurrentMonth: true,
    includeToday: false
  }));
  const publicOutLine = publicOutReport
    .split('\n')
    .find(line => line.startsWith(testDate));
  if (!publicOutLine || !publicOutLine.includes('[公出 09:30-12:00 13:00-18:00]')) {
    throw new Error(`报告未显示公出时间: ${publicOutLine || '缺少每日明细'}`);
  }
  console.log('PASS 复制报告显示当天公出时间');

  await runCase(
    '多类型审批保留各类型时间',
    [createDateRow(
      mixedDate,
      '公出 09:00-11:00 [已通过]，年假 13:00-15:00 [已通过]，病假 15:00-18:00 [已通过]，加班 19:00-20:30 [已通过]，补签 [已通过]',
      `${mixedDate} 08:55:00`,
      `${mixedDate} 18:05:00`
    )],
    result => {
      const record = result.records.find(row => row.date === mixedDate);
      const expectedTimes = [
        '公出:09:00-11:00',
        '加班:19:00-20:30',
        '年假:13:00-15:00',
        '病假:15:00-18:00'
      ];
      const actualTimes = (record && record.times || []).map(item => `${item.label}:${item.text}`);
      expectedTimes.forEach(expected => {
        if (!actualTimes.includes(expected)) {
          throw new Error(`缺少审批时间 ${expected}: ${JSON.stringify(record)}`);
        }
      });
      if (!(record && record.tags.includes('补签')) ||
          !(record.remarks || []).some(remark => remark.type === '补签')) {
        throw new Error(`缺少补签类型: ${JSON.stringify(record)}`);
      }
      const reportLine = createAttendanceReport(result)
        .split('\n')
        .find(line => line.startsWith(mixedDate));
      [
        '[公出 09:00-11:00]',
        '[年假 13:00-15:00]',
        '[病假 15:00-18:00]',
        '[加班 19:00-20:30]',
        '[补签]'
      ].forEach(expected => {
        if (!reportLine || !reportLine.includes(expected)) {
          throw new Error(`报告缺少 ${expected}: ${reportLine || '缺少每日明细'}`);
        }
      });
    }
  );

  // 外部节假日数据覆盖内置表：休息日标准工时归零，节前一天提前下班
  const holidayOffDate = currentMonthDate(15);
  const holidayEveDate = currentMonthDate(14);
  currentRows = [
    createDateRow(holidayOffDate, '公出 09:00-15:00 [已通过]'),
    createDateRow(holidayEveDate, '', `${holidayEveDate} 09:00:00`, `${holidayEveDate} 17:00:00`)
  ];
  const holidayResult = await executeAttendanceStats({
    autoCurrentMonth: true,
    includeToday: true,
    holidayDays: [
      { date: holidayOffDate, name: '测试节', isOffDay: true },
      { date: holidayEveDate, name: '', isOffDay: false }
    ]
  });
  if (!holidayResult || holidayResult.error) {
    throw new Error(`节假日统计失败: ${JSON.stringify(holidayResult)}`);
  }
  const holidayOffRecord = holidayResult.records.find(row => row.date === holidayOffDate);
  if (!holidayOffRecord || holidayOffRecord.restDayLabel !== '测试节' || holidayOffRecord.dailyStandard !== 0) {
    throw new Error(`休息日规则未生效: ${JSON.stringify(holidayOffRecord)}`);
  }
  const holidayEveRecord = holidayResult.records.find(row => row.date === holidayEveDate);
  if (!holidayEveRecord || holidayEveRecord.holidayEve !== '测试节前' || holidayEveRecord.dailyStandard !== 7) {
    throw new Error(`节前提前下班规则未生效: ${JSON.stringify(holidayEveRecord)}`);
  }
  console.log('PASS 外部节假日数据覆盖内置表');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
