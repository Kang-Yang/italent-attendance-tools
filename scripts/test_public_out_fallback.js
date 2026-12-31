const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');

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
  ['同步标记不影响 cookie 判定', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; key-123=true' }, true],
  ['非「key-数字」cookie 不算登录 cookie', { cookie: 'isItalentLogin=; iTalent-tenantId=608842; key-abc=true' }, false],
  ['空 cookie 不算登录 cookie', { cookie: '' }, false]
];

loginChecks.forEach(([name, doc, expected]) => {
  const probeITalentCookies = vm.runInNewContext(
    `(function(document) { return (${extractFunction('probeITalentCookies')}); })(document)`,
    { document: doc }
  );
  const state = probeITalentCookies('key-', String.fromCharCode(61));
  const actual = state.loggedIn;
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
const fixtureToday = '2026-12-30';

class FixtureDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : [fixtureToday + 'T12:00:00']));
  }
}

const executeCore = popupSource.slice(coreStart);
const executeAttendanceStats = vm.runInNewContext(
  `(async function(config) { ${pageStub} return await (${executeCore})(config); })`,
  {
    console,
    Date: FixtureDate,
    URLSearchParams,
    fetch: async () => createResponse(currentRows)
  }
);

function createAttendanceReport(result) {
  const timeHelperStart = popupSource.indexOf('function formatClockTime(value) {');
  const timeHelperEnd = popupSource.indexOf('function formatDuration(hours) {');
  const formattingHelperStart = popupSource.indexOf('function getDisplayTags(tags) {');
  const detailHelperStart = popupSource.indexOf('function renderDetailRecord(r) {');
  const detailHelperEnd = popupSource.indexOf('function hideCopyFeedback() {');
  const reportStart = popupSource.indexOf('function formatSignedMinutes(minutes) {');
  const titleStart = popupSource.indexOf('function formatReportTitle(dateRange) {');
  const reportEnd = popupSource.indexOf('async function copyAttendanceReport(result) {');
  if (timeHelperStart < 0 || timeHelperEnd < timeHelperStart ||
      formattingHelperStart < 0 || formattingHelperStart > reportEnd ||
      detailHelperStart < 0 || detailHelperEnd < detailHelperStart ||
      reportStart < 0 || reportEnd < reportStart) {
    throw new Error('未找到复制报告测试入口');
  }
  const timeHelpers = popupSource.slice(timeHelperStart, timeHelperEnd);
  const formattingHelpers = popupSource.slice(formattingHelperStart, detailHelperStart);
  const detailHelpers = popupSource.slice(detailHelperStart, detailHelperEnd);
  const reportSource = popupSource.slice(titleStart, reportEnd);
  const signedMinutesSource = popupSource.slice(reportStart, titleStart);
  return vm.runInNewContext(
    `(function(result) {
      ${timeHelpers}
      ${formattingHelpers}
      ${detailHelpers}
      ${signedMinutesSource}
      ${reportSource}
      return createAttendanceReport(result);
    })`,
    { formatMinutesToHM }
  )(result);
}

// 与 src/popup.js 保持同一实现，避免测试用旧口径掩盖回归
const formatMinutesToHM = vm.runInNewContext(`(${extractFunction('formatMinutesToHM')})`);
const formatMinutesCn = vm.runInNewContext(`(${extractFunction('formatMinutesCn')})`);

function renderNetSurplus(summary) {
  const els = { totalHours: {}, workDays: {}, expectedHours: {}, netSurplus: {} };
  const sandbox = {
    hideCopyFeedback() {},
    totalHoursEl: els.totalHours,
    workDaysEl: els.workDays,
    expectedHoursEl: els.expectedHours,
    netSurplusEl: els.netSurplus,
    formatMinutesToHM,
    renderDailyDetails() {},
    resultCard: { classList: { add() {} } },
    document: { getElementById: () => ({ className: '' }) },
    __summary: summary
  };
  vm.runInNewContext(`${extractFunction('displayResult')}; displayResult({ summary: __summary, records: [] });`, sandbox);
  return els.netSurplus;
}
const renderDetailDate = vm.runInNewContext(`(function(record, tags, holidayTags) {
  ${extractFunction('getTagClass')}
  ${extractFunction('escapeHtml')}
  ${extractFunction('renderDetailDate')}
  return renderDetailDate(record, tags, holidayTags);
})`);
// 真实顶层启动顺序：状态变量必须在其使用方之前完成初始化
vm.runInNewContext(popupSource, {
  console,
  document: {
    getElementById: () => ({ innerHTML: '', value: '', checked: false, title: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {} }),
    addEventListener() {},
    createElement: () => ({ classList: { add() {}, remove() {} } })
  },
  window: {},
  chrome: { runtime: {}, storage: { local: { get: async () => ({}), set: async () => {} } }, tabs: {}, cookies: {}, scripting: {} },
  navigator: { clipboard: { writeText: async () => {} } },
  setTimeout,
  clearTimeout
});
console.log('PASS 弹窗脚本顶层初始化顺序正确');

const renderDetailRecord = vm.runInNewContext(`(function(record) {
  ${['formatClockTime', 'getApprovedEndMinutes', 'getRecordTimes', 'getRecordTimeRange', 'formatDuration', 'formatRecordAttendanceHours',
      'getDisplayTags', 'getTagClass', 'escapeHtml', 'formatMinutesToHM', 'formatMinutesCn', 'renderDetailDate', 'renderTagChip',
      'renderDetailTags', 'renderDetailRecord']
    .map(extractFunction).join('\n')}
  return renderDetailRecord(record);
})`, { formatMinutesToHM, formatMinutesCn });

let currentRows = [];
let currentColumns = [];

function currentMonthDate(day) {
  return fixtureToday.slice(0, 8) + String(day).padStart(2, '0');
}

function cell(value) {
  return { value, text: value };
}

function column(name, title) {
  return { cmp_data: { name, title } };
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
      cmp_data: { paging: { total: rows.length } },
      sub_cmps: currentColumns || []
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
  [
    [22, '22m'],
    [44, '44m'],
    [60, '1h'],
    [132, '2h12m'],
    [150, '2h30m'],
    [-162, '-2h42m'],
    [307, '5h7m'],
    [312, '5h12m'],
    [540, '9h'],
    [0, '0m']
  ].forEach(([input, expected]) => {
    const actual = formatMinutesToHM(input);
    if (actual !== expected) throw new Error(`formatMinutesToHM(${input}) 期望 ${expected}，实际 ${actual}`);
    console.log(`PASS 分钟格式化 ${input} -> ${expected}`);
  });

  [
    [307, '5小时7分钟'],
    [540, '9小时'],
    [5, '5分钟'],
    [0, '0分钟']
  ].forEach(([input, expected]) => {
    const actual = formatMinutesCn(input);
    if (actual !== expected) throw new Error(`formatMinutesCn(${input}) 期望 ${expected}，实际 ${actual}`);
    console.log(`PASS 分钟中文格式化 ${input} -> ${expected}`);
  });

  const negativeNet = renderNetSurplus({ netSurplus: '-2.70', netSurplusMinutes: -162, grandTotalHours: '0', totalActiveDays: 0, expectedHours: '0' });
  if (negativeNet.textContent !== '-2h42m' || negativeNet.title !== '-162 分钟') {
    throw new Error(`负净富余显示错误: ${JSON.stringify(negativeNet)}`);
  }
  const positiveNet = renderNetSurplus({ netSurplus: '2.70', netSurplusMinutes: 162, grandTotalHours: '0', totalActiveDays: 0, expectedHours: '0' });
  if (positiveNet.textContent !== '+2h42m' || positiveNet.title !== '+162 分钟') {
    throw new Error(`正净富余显示错误: ${JSON.stringify(positiveNet)}`);
  }
  console.log('PASS 净富余按真实分钟显示且负值不出现双负号');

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
      const s = result.summary;
      const partsSum = Number(s.workHours) + Number(s.publicOutHours) + Number(s.businessTripHours) + Number(s.leaveHours);
      if (Math.abs(partsSum - Number(s.grandTotalHours)) > 0.001) {
        throw new Error(`分项之和 ${partsSum} 与总工时 ${s.grandTotalHours} 不一致`);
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

  // 统计卡片与复制报告使用同一套命名和顺序，防止后续改文案时两边漂移
  const expectedCardLabels = ['应出勤时长', '已出勤时长', '出勤天数', '净富余时长'];
  const popupHtml = fs.readFileSync(path.join(repoRoot, 'popup.html'), 'utf8');
  const cardLabels = [...popupHtml.matchAll(/<div class="stat-label"[^>]*>([^<]+)<\/div>/g)].map(match => match[1].trim());
  if (JSON.stringify(cardLabels) !== JSON.stringify(expectedCardLabels)) {
    throw new Error(`统计卡片命名/顺序错误: ${JSON.stringify(cardLabels)}`);
  }
  const reportLines = publicOutReport.split('\n');
  const summaryLabels = ['应出勤时长:', '已出勤时长:', '出勤天数:', '净富余时长:'];
  const summaryIndexes = summaryLabels.map(label => reportLines.findIndex(line => line.startsWith(label)));
  if (summaryIndexes.some(index => index < 0) || summaryIndexes.some((index, i) => i > 0 && index <= summaryIndexes[i - 1])) {
    throw new Error(`复制报告汇总命名/顺序错误: ${JSON.stringify(summaryIndexes)}`);
  }
  if (reportLines.some(line => /^(总工时|应出勤工时|净富余):/.test(line))) {
    throw new Error('复制报告仍含旧文案');
  }
  console.log('PASS 统计卡片与复制报告命名、顺序一致');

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

  // 富余按真实钟表分钟：09:24-18:46 = 9h22m，超出标准 9h 的 22 分钟
  await runCase(
    '打卡富余按真实分钟计算',
    [createDateRow(
      testDate,
      '',
      `${testDate} 09:24:00`,
      `${testDate} 18:46:00`
    )],
    result => {
      const record = result.records.find(row => row.date === testDate);
      if (!record || record.surplusMinutes !== 22 || record.surplus !== 0.37) {
        throw new Error(`真实分钟富余错误: ${JSON.stringify(record)}`);
      }
      if (result.summary.netSurplusMinutes !== 22) {
        throw new Error(`净富余分钟错误: ${JSON.stringify(result.summary)}`);
      }
      const line = createAttendanceReport(result)
        .split('\n')
        .find(item => item.startsWith(testDate));
      if (!line || !line.includes('9.37h') || !line.includes('+22m')) {
        throw new Error(`报告未显示真实富余分钟: ${line || '缺少每日明细'}`);
      }
    }
  );

  // 真实钟表不足 9h（8h57m，差 3 分钟）：单一分钟基准，富余 0、缺勤 3 分钟、净富余 -3 分钟
  await runCase(
    '打卡不足时富余归零且缺勤按真实分钟',
    [createDateRow(
      testDate,
      '',
      `${testDate} 09:38:00`,
      `${testDate} 18:35:00`
    )],
    result => {
      const record = result.records.find(row => row.date === testDate);
      if (!record || record.surplusMinutes !== 0 || record.deficitMinutes !== 3 || record.deficit !== 0.05) {
        throw new Error(`不足工时明细错误: ${JSON.stringify(record)}`);
      }
      if (result.summary.netSurplusMinutes !== -3) {
        throw new Error(`负净富余分钟错误: ${JSON.stringify(result.summary)}`);
      }
      const line = createAttendanceReport(result)
        .split('\n')
        .find(item => item.startsWith(testDate));
      if (!line || !line.includes('-3m')) {
        throw new Error(`缺勤未按真实分钟显示: ${line || '缺少每日明细'}`);
      }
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
  if (!renderDetailRecord(holidayOffRecord).includes('6.00h · 09:00-15:00')) {
    throw new Error('节假日出勤明细未显示右侧时间范围: ' + renderDetailRecord(holidayOffRecord));
  }
  const holidayEveRecord = holidayResult.records.find(row => row.date === holidayEveDate);
  if (!holidayEveRecord || holidayEveRecord.holidayEve !== '测试节前' || holidayEveRecord.dailyStandard !== 7) {
    throw new Error(`节前提前下班规则未生效: ${JSON.stringify(holidayEveRecord)}`);
  }
  console.log('PASS 外部节假日数据覆盖内置表');

  // ===== 各类考勤状态矩阵 =====
  const apiRow = (date, remark, firstCard, lastCard, workPeriod, extra = {}) => ({
    SwipingCardDate: cell(date),
    WorkPeriod: cell(String(workPeriod || '0')),
    RetroactiveRemark: cell(remark || ''),
    ApprovalStatus: cell(extra.approvalStatus || ''),
    ActualForFirstCard: cell(firstCard || ''),
    ActualForLastCard: cell(lastCard || ''),
    ...extra.fields
  });
  const at = (date, time) => `${date} ${time}:00`;
  const runApi = async (rows, options = {}, columns = null) => {
    currentRows = rows;
    currentColumns = columns;
    const result = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true, ...options });
    if (!result || result.error) throw new Error(`统计失败: ${JSON.stringify(result)}`);
    return result;
  };
  const expectCase = (name, actual, expected) => {
    Object.keys(expected).forEach(key => {
      if (actual[key] !== expected[key]) {
        throw new Error(`${name}: ${key} 期望 ${expected[key]}，实际 ${actual[key]}（${JSON.stringify(actual)}）`);
      }
    });
    console.log('PASS ' + name);
  };

  // 1) 正常打卡
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:00'), at(d, '18:00'), '9.00')]);
    const rec = r.records[0];
    expectCase('正常打卡 09:00-18:00', rec, {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 2) 迟到（早晚整体后移，满 9h 不扣）
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:30'), at(d, '18:30'), '9.00')]);
    expectCase('迟到 09:30-18:30 满 9h 不扣', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 3) 早退
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:00'), at(d, '16:00'), '7.00')]);
    expectCase('早退 09:00-16:00 缺勤 120 分钟', r.records[0], {
      dailyTotal: 7, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 120, deficit: 2
    });
  }

  // 4) 午休档末卡 09:12-12:05（截图行）：8h 标准；固定午休 12:00-13:00 不计入有效出勤，
  //    有效出勤截到 12:00 = 168m = 2.80h，缺勤 480-168=312 分钟（5h12m），与系统缺勤列一致
  {
    const d = currentMonthDate(22);
    const r = await runApi([apiRow(d, '', at(d, '09:12'), at(d, '12:05'), '2.88')]);
    expectCase('午休档 09:12-12:05', r.records[0], {
      dailyTotal: 2.8, systemWorkHours: 2.88, reportedMinutes: 173, workedMinutes: 168,
      dailyStandard: 8, surplusMinutes: 0, deficitMinutes: 312, deficit: 5.2
    });
    if (r.summary.grandTotalMinutes !== 168 || r.summary.grandTotalHours !== '2.80') {
      throw new Error('顶部已出勤应使用有效分钟: ' + JSON.stringify(r.summary));
    }
    if (r.summary.totalDeficitMinutes !== 312) throw new Error('汇总缺勤分钟应为 312: ' + r.summary.totalDeficitMinutes);
    if (r.summary.netSurplusMinutes !== -312) throw new Error('净富余应为 -312: ' + r.summary.netSurplusMinutes);
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('2.80h') || line.includes('2.88h') || line.includes('有效') || !line.includes('-5h12m')) {
      throw new Error('午休档报告行应只显示有效工时: ' + (line || '缺少每日明细'));
    }
  }

  // 4b) 12-29 同型：09:31-18:14 = 523m = 8.72h，标准 9h=540m，缺勤 540-523=17 分钟（0.28h）
  {
    const d = currentMonthDate(29);
    const r = await runApi([apiRow(d, '', at(d, '09:31'), at(d, '18:14'), '8.72')]);
    expectCase('09:31-18:14 缺勤 17 分钟', r.records[0], {
      dailyTotal: 8.72, systemWorkHours: 8.72, reportedMinutes: 523, workedMinutes: 523,
      dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 17, deficit: 0.28
    });
    if (r.summary.grandTotalMinutes !== 523 || r.summary.grandTotalHours !== '8.72') {
      throw new Error('09:31-18:14 已出勤小时错误: ' + JSON.stringify(r.summary));
    }
    if (r.summary.totalDeficitMinutes !== 17 || r.summary.netSurplusMinutes !== -17) {
      throw new Error('汇总缺勤/净富余应为 17: ' + JSON.stringify(r.summary));
    }
    const line = createAttendanceReport(r)
      .split('\n')
      .find(item => item.startsWith(d));
    if (!line || !line.includes('8.72h') || !line.includes('-17m')) {
      throw new Error('12-29 同型报告行错误: ' + (line || '缺少每日明细'));
    }
    if (line.includes('有效')) throw new Error('系统值与有效值相同时不应重复显示: ' + line);
    const netLine = createAttendanceReport(r).split('\n').find(item => item.startsWith('净富余时长:'));
    if (!netLine || !netLine.includes('-17m') || netLine.includes('分钟') || /[（(]/.test(netLine)) {
      throw new Error('净富余报告行不应附带括号分钟说明: ' + (netLine || '缺少该行'));
    }
    const stdLine = createAttendanceReport(r).split('\n').find(item => item.startsWith('标准工时:'));
    if (!stdLine || !stdLine.includes('9 小时/天') || !stdLine.includes('（含午休 1 小时）')) {
      throw new Error('标准工时报告行缺少午休说明: ' + (stdLine || '缺少该行'));
    }
  }

  // 5) 12:00 整归午休档（8h）
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:00'), at(d, '12:00'), '3.00')]);
    expectCase('12:00 整末卡归 8h 档', r.records[0], {
      dailyStandard: 8, deficitMinutes: 300
    });
  }

  // 6) 13:00 整归 9h 档
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:00'), at(d, '13:00'), '4.00')]);
    expectCase('13:00 整末卡归 9h 档', r.records[0], {
      dailyStandard: 9, deficitMinutes: 300
    });
  }

  // 7) 公出全天（无卡）
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '公出 09:00-18:00 [已通过]', '', '', '0')]);
    expectCase('公出全天无卡', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 8) 出差全天（无卡）
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '出差 09:00-18:00 [已通过]', '', '', '0')]);
    expectCase('出差全天无卡', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 9) 全天年假
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '年假 09:00-18:00 [已通过]', '', '', '0')]);
    expectCase('全天年假无卡', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
    const annualHtml = renderDetailRecord(r.records[0]);
    if (!annualHtml.includes('9.00h · 09:00-18:00') || annualHtml.includes('detail-record-time')) {
      throw new Error('年假行未统一为右侧工时与时间范围: ' + annualHtml);
    }
    const annualLeft = renderDetailDate(r.records[0], r.records[0].tags, '');
    if (!annualLeft.includes('2026-12-10 星期四') || annualLeft.includes('年假') || annualLeft.includes('09:00-18:00')) {
      throw new Error('年假行左侧只应保留日期与周几: ' + annualLeft);
    }
    if (!annualHtml.includes('detail-tags') || !annualHtml.includes('tag tag-leave">年假</span>')) {
      throw new Error('单标签未放在右侧工时左边: ' + annualHtml);
    }
  }

  // 9.1) 全天出差：HRIS 的 WorkPeriod 返回空值或 0，不能误报成 -9h
  {
    const d = currentMonthDate(25);
    for (const rawWorkPeriod of ['', '0', '0.00']) {
      const row = apiRow(d, '出差 09:00-18:00 [已通过]', '', '', rawWorkPeriod);
      row.WorkPeriod = { value: rawWorkPeriod, text: rawWorkPeriod };
      if (!rawWorkPeriod) row.WorkPeriod = { value: null, text: null, unit: '' };
      const r = await runApi([row]);
      expectCase('12-25 全天出差插值正常 ' + (rawWorkPeriod || '空值'), r.records[0], {
        dailyTotal: 9, dailyStandard: 9, workedMinutes: 540,
        fullDayFieldWorkLabel: '全天出差',
        expectedFieldWorkOmission: true
      });
      if (!rawWorkPeriod) {
        if (Number.isFinite(r.records[0].systemWorkHoursMinutes)) throw new Error('HRIS 空工时不应被当成 0m: ' + JSON.stringify(r.records[0]));
      } else {
        expectCase('12-25 HRIS 0 工时仍保留原值', r.records[0], { systemWorkHoursMinutes: 0 });
      }
      const report = createAttendanceReport(r);
      if (!report.includes('  [数据核对]\n    工作时长：HRIS系统 未计入（全天出差） / 插件 9h（正常）') || report.includes('差 -9h')) {
        throw new Error('全天出差复制报告未正确标注 HRIS 未计入: ' + report);
      }
      if (!rawWorkPeriod && !report.includes('缺勤时长：HRIS系统 未返回 / 插件 0m')) {
        throw new Error('HRIS 工时为空且缺勤未返回时核对文案不完整: ' + report);
      }
    }
    const withAbsence = apiRow(d, '出差 09:00-18:00 [已通过]', '', '', '0', {
      fields: { AbsenceLengthX: cell('0 分钟') }
    });
    const rAbsence = await runApi([withAbsence], {}, [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长(分钟)')]);
    expectCase('12-25 出差缺勤为 0 时保留 HRIS 工时相关性', rAbsence.records[0], {
      systemAbsenceMinutes: 0, absenceDifferenceMinutes: 0, expectedFieldWorkOmission: true
    });
    const reportAbsence = createAttendanceReport(rAbsence);
    if (!reportAbsence.includes('  [数据核对]\n    工作时长：HRIS系统 未计入（全天出差） / 插件 9h（正常）\n    缺勤时长：HRIS系统 0m / 插件 0m（一致）')) {
      throw new Error('全天出差且 HRIS 缺勤为 0 时对账文案错误: ' + reportAbsence);
    }
  }

  // 9.2) 部分时段出差仍有真实打卡/差额，不能被“全天出差”规则吞掉
  {
    const d = currentMonthDate(25);
    const r = await runApi([apiRow(d, '出差 09:00-13:00 [已通过]', at(d, '09:00'), at(d, '18:00'), '5.00')]);
    expectCase('部分时段出差保留系统工时差额', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, systemWorkHoursMinutes: 300,
      workHoursDifferenceMinutes: -240, expectedFieldWorkOmission: false, fullDayFieldWorkLabel: ''
    });
    const report = createAttendanceReport(r);
    if (!report.includes('[数据核对]\n    工作时长：HRIS系统 5h / 插件 9h（差 -4h）')) {
      throw new Error('部分时段出差对账被误改: ' + report);
    }
  }

  // 10) 半天年假 + 下午打卡：年假 09:00-12:00 = 180 分钟，下午打卡 13:00-18:00 = 300 分钟，合计 480 = 8h，缺勤 60 分钟
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '年假 09:00-12:00 [已通过]', at(d, '13:00'), at(d, '18:00'), '5.00')]);
    expectCase('半天年假+下午打卡', r.records[0], {
      dailyTotal: 8, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 60
    });
  }

  // 11) 半天年假且下午没打卡：只有审批 3h，缺勤 360 分钟
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '年假 09:00-12:00 [已通过]', '', '', '0')]);
    expectCase('半天年假下午没卡', r.records[0], {
      dailyTotal: 3, dailyStandard: 9, deficitMinutes: 360
    });
  }

  // 12) 补签有 WorkPeriod
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '补签 [已通过]', '', '', '9.20')]);
    expectCase('补签 WorkPeriod=9.20', r.records[0], {
      dailyTotal: 9.2, dailyStandard: 9, surplusMinutes: 12, deficitMinutes: 0
    });
  }

  // 13) 补签但 WorkPeriod=0（无卡）：不再是 0 工时，而是满额缺勤 540 分钟
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '补签 [已通过]', '', '', '0')]);
    expectCase('补签 WorkPeriod=0 记满额缺勤', r.records[0], {
      dailyTotal: 0, dailyStandard: 9, deficitMinutes: 540
    });
    if (r.summary.totalActiveDays !== 0) throw new Error('无工时不应计出勤天数: ' + r.summary.totalActiveDays);
  }

  // 14) 加班单独时段（与打卡区间不重叠）
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '加班 19:00-21:00 [已通过]', at(d, '09:00'), at(d, '18:00'), '9.00')]);
    expectCase('加班 19:00-21:00 计入工时与富余', r.records[0], {
      dailyTotal: 11, dailyStandard: 9, surplusMinutes: 120, deficitMinutes: 0
    });
    if (r.summary.overtimeHours !== '2.00' || r.summary.overtimeDays !== 1) {
      throw new Error('加班汇总错误: ' + JSON.stringify(r.summary));
    }
  }

  // 15) 休息日加班（周六）
  {
    const d = currentMonthDate(5);
    currentRows = [apiRow(d, '', at(d, '09:00'), at(d, '15:00'), '6.00')];
    const r = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true });
    expectCase('休息日加班 09:00-15:00', r.records[0], {
      dailyTotal: 6, dailyStandard: 0, surplusMinutes: 360, deficitMinutes: 0
    });
    if (!renderDetailRecord(r.records[0]).includes('6.00h · 09:00-15:00')) {
      throw new Error('休息日出勤明细未显示右侧时间范围: ' + renderDetailRecord(r.records[0]));
    }
  }

  // 16) 旷工/缺卡：无卡无审批 → 计入应出勤 + 满额缺勤 540 分钟
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', '', '', '0')]);
    expectCase('旷工无卡记满额缺勤', r.records[0], {
      dailyTotal: 0, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 540
    });
    if (r.summary.expectedHours !== '9.00' || r.summary.totalDeficitMinutes !== 540) {
      throw new Error('旷工未计入应出勤/缺勤: ' + JSON.stringify(r.summary));
    }
  }

  // 17) 只有首卡漏末卡
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:12'), '', '0')]);
    expectCase('只有首卡漏末卡', r.records[0], {
      dailyTotal: 0, dailyStandard: 9, deficitMinutes: 540
    });
  }

  // 18) 只有末卡漏首卡
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', '', at(d, '18:00'), '0')]);
    expectCase('只有末卡漏首卡', r.records[0], {
      dailyTotal: 0, dailyStandard: 9, deficitMinutes: 540
    });
  }

  // 19) 补签状态列通过 + 无备注
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', '', '', '9.00', { approvalStatus: '通过' })]);
    expectCase('补签状态列通过按 WorkPeriod 计', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 19b) 12-07 真实截图：首卡 09:38、末卡为空、补签通过，备注给出补签时刻 18:50。
  //      补签时刻只用于展示，不换算成请假，也不改变系统 WorkPeriod 9.20h。
  {
    const d = currentMonthDate(7);
    const r = await runApi([apiRow(d, '补签2026-12-07 18:50[已通过]', at(d, '09:38'), '', '9.20', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('12-07 补签保留系统工时', rec, {
      dailyTotal: 9.2, systemWorkHours: 9.2, dailyStandard: 9, surplusMinutes: 12, deficitMinutes: 0,
    });
    if (!rec.times.some(item => item.label === '补签' && item.text === '18:50') ||
        !rec.remarks.some(item => item.type === '补签' && item.times.includes('18:50'))) {
      throw new Error('补签时刻未保留: ' + JSON.stringify(rec));
    }
    if (Number(rec.leaveHours || 0) !== 0 || r.summary.leaveMinutes) {
      throw new Error('补签被误算为请假: ' + JSON.stringify({ rec, summary: r.summary }));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[补签 18:50]') || !line.includes('9.20h') || !line.includes('09:38-18:50') || !line.includes('+12m')) {
      throw new Error('12-07 补签报告行错误: ' + (line || '缺少每日明细'));
    }
  }

  // 19c) 缺末卡且补签落在午休：12:05 只用于判断午休档与截断，不增加工时
  {
    const d = currentMonthDate(8);
    const r = await runApi([apiRow(d, '补签2026-12-08 12:05[已通过]', at(d, '09:12'), '', '2.88', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('12-08 午休补签按 8h 档截断', rec, {
      dailyTotal: 2.8, systemWorkHours: 2.88, reportedMinutes: 173, workedMinutes: 168,
      dailyStandard: 8, surplusMinutes: 0, deficitMinutes: 312
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[补签 12:05]') || !line.includes('09:12-12:05') ||
        !line.includes('2.80h') || !line.includes('-5h12m') || line.includes('2.88h')) {
      throw new Error('午休补签报告行错误: ' + (line || '缺少每日明细'));
    }
  }

  // 19c2) 补签有公出延续时，以公出结束时刻判断午休档，补签午休不截断整段
  {
    const d = currentMonthDate(11);
    const r = await runApi([apiRow(d, '补签2026-12-11 12:05[已通过]，公出 14:00-18:00[已通过]', at(d, '09:12'), '', '3.00', { approvalStatus: '通过' })]);
    expectCase('12-11 午休补签叠加下午公出按 9h 档', r.records[0], {
      dailyTotal: 4, dailyStandard: 9, workedMinutes: 240, deficitMinutes: 300
    });
  }

  // 19c3) 缺末卡时，较早结束的公出不能盖过更晚的已通过补签时刻
  {
    const d = currentMonthDate(14);
    const r = await runApi([apiRow(d, '公出 10:00-11:00[已通过]，补签2026-12-14 12:05[已通过]', at(d, '09:12'), '', '2.88', { approvalStatus: '通过' })]);
    expectCase('12-14 早公出不盖过更晚午休补签', r.records[0], {
      dailyTotal: 2.8, systemWorkHours: 2.88, reportedMinutes: 173, workedMinutes: 168,
      dailyStandard: 8, surplusMinutes: 0, deficitMinutes: 312
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('09:12-12:05') || !line.includes('2.80h') || !line.includes('-5h12m')) {
      throw new Error('早公出叠加午休补签报告行错误: ' + (line || '缺少每日明细'));
    }
  }

  // 19c4) 午休内公出结束但更晚补签到 18:50：以更晚补签判断为 9h 档且不截断午休
  {
    const d = currentMonthDate(15);
    const r = await runApi([apiRow(d, '公出 12:00-12:30[已通过]，补签2026-12-15 18:50[已通过]', at(d, '09:00'), '', '9.00')]);
    expectCase('12-15 午休公出不截断更晚补签', r.records[0], {
      dailyTotal: 9, dailyStandard: 9, workedMinutes: 540, surplusMinutes: 0, deficitMinutes: 0
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('09:00-18:50') || !line.includes('9.00h')) {
      throw new Error('午休公出叠加晚补签报告行错误: ' + (line || '缺少每日明细'));
    }
  }

  // 19c5) 备注不带审批状态、审批结果在“补签状态”列时，仍保留补签时刻
  {
    const d = currentMonthDate(17);
    const r = await runApi([apiRow(d, '补签2026-12-17 18:50', at(d, '09:38'), '', '9.20', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    if (!rec.times.some(item => item.label === '补签' && item.text === '18:50') || rec.dailyTotal !== 9.2) {
      throw new Error('状态列通过的纯时刻补签未保留: ' + JSON.stringify(rec));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[补签 18:50]') || !line.includes('09:38-18:50') || !line.includes('9.20h')) {
      throw new Error('状态列通过的纯时刻补签报告行错误: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 状态列通过的纯时刻补签仍显示时刻');
  }

  // 19c6) 备注不带状态但“补签状态”列未通过时不显示补签时刻
  {
    const d = currentMonthDate(18);
    const r = await runApi([apiRow(d, '补签2026-12-18 18:50', at(d, '09:38'), '', '9.20', { approvalStatus: '审批中' })]);
    if (r.records[0].times.some(item => item.label === '补签') || createAttendanceReport(r).includes('18:50')) {
      throw new Error('状态列未通过的纯时刻补签不应显示: ' + JSON.stringify(r.records[0]));
    }
    console.log('PASS 状态列未通过的纯时刻补签不显示时刻');
  }

  // 19d) 同一备注混有未通过和已通过的补签：只保留已通过的 18:55
  {
    const d = currentMonthDate(9);
    const r = await runApi([apiRow(d, '补签2026-12-09 18:50[已撤销]，补签2026-12-09 18:55[已通过]', at(d, '09:38'), '', '9.20', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    const signTimes = rec.times.filter(item => item.label === '补签').map(item => item.text);
    if (JSON.stringify(signTimes) !== JSON.stringify(['18:55']) || rec.leaveHours !== 0 || r.summary.leaveMinutes) {
      throw new Error('混合状态补签应只保留已通过时刻且不计请假: ' + JSON.stringify({ rec, summary: r.summary }));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[补签 18:55]') || line.includes('18:50') || !line.includes('09:38-18:55') || !line.includes('9.20h')) {
      throw new Error('混合状态补签报告行错误: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 混合状态补签仅保留已通过时刻');
  }

  // 19e) 首末卡齐全时，补签时刻不参与末卡分档或工时
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '补签2026-12-10 12:05[已通过]', at(d, '09:00'), at(d, '18:00'), '9.00', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('12-10 有末卡时补签不改变午休档', rec, {
      dailyTotal: 9, dailyStandard: 9, surplusMinutes: 0, deficitMinutes: 0
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('09:00-18:00') || line.includes('12:05-')) {
      throw new Error('有末卡时补签不应覆盖时间范围: ' + (line || '缺少每日明细'));
    }
  }

  // 19f) 真实末卡落在午休档时，更晚的已通过补签也不能覆盖已有末卡
  {
    const d = currentMonthDate(16);
    const r = await runApi([apiRow(d, '补签2026-12-16 18:50[已通过]', at(d, '09:00'), at(d, '12:05'), '2.88', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('12-16 更晚补签不覆盖真实午休末卡', rec, {
      dailyTotal: 3, dailyStandard: 8, workedMinutes: 180, deficitMinutes: 300
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('09:00-12:05') || !line.includes('3.00h')) {
      throw new Error('午休末卡叠加晚补签报告行错误: ' + (line || '缺少每日明细'));
    }
  }

  // 19g) 同一段备注里未标状态的补签与已通过的审批并存时，补签不吞掉审批时段
  {
    const d = currentMonthDate(22);
    const r = await runApi([apiRow(d, '补签2026-12-22 18:50，公出 09:00-12:00[已通过]', at(d, '09:00'), '', '3.00', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('补签与已通过公出同段时保留公出', rec, {
      dailyTotal: 3, publicOutHours: 3, dailyStandard: 9, deficitMinutes: 360
    });
    if (!rec.times.some(item => item.label === '公出' && item.text === '09:00-12:00') ||
        !rec.times.some(item => item.label === '补签' && item.text === '18:50')) {
      throw new Error('同段补签吞掉公出: ' + JSON.stringify(rec));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[公出 09:00-12:00]') || !line.includes('[补签 18:50]') || !line.includes('3.00h')) {
      throw new Error('同段补签/公出报告行错误: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 同段补签不吞掉已通过公出');
  }

  // 19h) 只有末卡时，较晚补签不能拼出倒置的首末区间
  {
    const d = currentMonthDate(23);
    const r = await runApi([apiRow(d, '补签2026-12-23 18:50[已通过]', '', at(d, '12:05'), '2.88', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('仅末卡时更晚补签不生成倒置区间', rec, {
      dailyTotal: 2.8, dailyStandard: 8, deficitMinutes: 312
    });
    if (!rec.times.some(item => item.label === '补签' && item.text === '18:50')) {
      throw new Error('仅末卡时补签时刻不应丢失: ' + JSON.stringify(rec));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || line.includes('18:50-12:05') || line.includes('09:00-12:05')) {
      throw new Error('仅末卡时拼出了错误时间范围: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 仅末卡时更晚补签不生成倒置区间');
  }

  // 19i) 只有首卡时，较早补签不能拼出倒置的首末区间
  {
    const d = currentMonthDate(24);
    const r = await runApi([apiRow(d, '补签2026-12-24 08:30[已通过]', at(d, '09:00'), '', '2.88', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('仅首卡时更早补签不生成倒置区间', rec, {
      dailyTotal: 2.88, dailyStandard: 9, deficitMinutes: 367
    });
    if (!rec.times.some(item => item.label === '补签' && item.text === '08:30')) {
      throw new Error('仅首卡时补签时刻不应丢失: ' + JSON.stringify(rec));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || line.includes('08:30-09:00') || line.includes('09:00-08:30')) {
      throw new Error('仅首卡时拼出了错误时间范围: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 仅首卡时更早补签不生成倒置区间');
  }

  // 19j) 有首卡、缺末卡时，早于首卡的补签属于补首卡，不能作为当日下班时刻参与午休档或工时截断
  {
    const d = currentMonthDate(25);
    const r = await runApi([apiRow(d, '补签2026-12-25 12:05[已通过]', at(d, '13:00'), '', '4.00', { approvalStatus: '通过' })]);
    const rec = r.records[0];
    expectCase('早于首卡的补签不参与午休档', rec, {
      dailyTotal: 4, dailyStandard: 9, deficitMinutes: 300
    });
    if (!rec.times.some(item => item.label === '补签' && item.text === '12:05')) {
      throw new Error('早于首卡的补签时刻不应丢失: ' + JSON.stringify(rec));
    }
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || line.includes('12:05-13:00') || line.includes('13:00-12:05')) {
      throw new Error('早于首卡的补签拼出了错误时间范围: ' + (line || '缺少每日明细'));
    }
    console.log('PASS 早于首卡的补签不参与午休档');
  }

  // 20) 公出覆盖末卡：打卡 09:26-12:56，公出 09:26-18:26（已通过）→ 并集 09:26-18:26 = 9.00h，按 9h 档，无富余无缺勤
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '公出 09:26-18:26 [已通过]', at(d, '09:26'), at(d, '12:56'), '3.50')]);
    expectCase('公出覆盖末卡 09:26-18:26', r.records[0], {
      dailyStandard: 9, dailyTotal: 9, surplusMinutes: 0, deficitMinutes: 0
    });
    const line = createAttendanceReport(r).split('\n').find(item => item.startsWith(d));
    if (!line || !line.includes('[公出 09:26-18:26]') || !line.includes('9.00h') ||
        !line.includes('09:26-18:26') || line.includes('3.50h') || line.includes('有效')) {
      throw new Error('12-08 公出报告行应只显示有效工时: ' + (line || '缺少每日明细'));
    }
  }

  // 21) 未来日期不参与统计（不会把未到的日子当旷工）
  {
    const future = currentMonthDate(31);
    currentRows = [apiRow(future, '', '', '', '0')];
    const r = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true });
    if (r.records.length !== 0 || r.summary.totalDeficitMinutes !== 0) {
      throw new Error('未来日期不应参与统计: ' + JSON.stringify(r.summary));
    }
    console.log('PASS 未来日期不参与统计');
  }

  const workday = currentMonthDate(29);
  const dayCases = [
    ['午休开始前一分钟', apiRow(workday, '', '09:00', '11:59'), 179, 540],
    ['午休最后一分钟', apiRow(workday, '', '09:12', '12:59:59'), 168, 480],
    ['午休结束后一分钟', apiRow(workday, '', '09:12', '13:01'), 229, 540],
    ['整段打卡在午休内，工作时长字段有值', apiRow(workday, '', '12:10', '12:40', '0.50'), 0, 480],
    ['午休末卡后另有加班', apiRow(workday, '加班 19:00-21:00 [已通过]', '09:00', '12:05'), 300, 480,
      { workHours: '3.00', overtimeHours: '2.00' }],
    ['午休内结束的公出按有效分钟归类', apiRow(workday, '公出 10:00-12:05 [已通过]', '09:00', '12:05'), 180, 480,
      { workHours: '1.00', publicOutHours: '2.00' }],
    ['午休末卡后下午年假', apiRow(workday, '年假 13:00-18:00 [已通过]', '09:00', '12:05'), 480, 480],
    ['出差延续到下午', apiRow(workday, '出差 11:00-18:00 [已通过]', '09:00', '12:56'), 540, 540],
    ['打卡覆盖请假时段', apiRow(workday, '年假 13:00-15:00 [已通过]', '09:00', '18:00'), 540, 540,
      { workHours: '7.00', leaveHours: '2.00' }],
    ['请假与打卡部分重叠', apiRow(workday, '病假 16:00-18:00 [已通过]', '09:00', '17:00'), 540, 540,
      { workHours: '7.00', leaveHours: '2.00' }],
    ['同类请假只计重叠部分一次', apiRow(workday, '年假 09:00-12:00[已通过]，年假 11:00-13:00[已通过]'), 240, 540,
      { leaveHours: '4.00' }, '[年假 09:00-12:00 11:00-13:00]'],
    ['公出和出差分项去重', apiRow(workday, '公出 10:00-12:00[已通过]，出差 11:00-13:00[已通过]', '09:00', '18:00'), 540, 540,
      { workHours: '6.00', publicOutHours: '2.00', businessTripHours: '1.00' }],
    ['两段加班部分重叠', apiRow(workday, '加班 17:00-19:00[已通过]，加班 18:00-20:00[已通过]', '09:00', '18:00'), 660, 540,
      { workHours: '8.00', overtimeHours: '3.00' }],
    ['一条公出审批含多段', apiRow(workday, '公出 9:00 - 11:00, 14:00-17:00[已通过]'), 300, 540,
      { publicOutHours: '5.00' }, '[公出 09:00-11:00 14:00-17:00]'],
    ['多段出差按时间排序', apiRow(workday, '出差 14:00-18:26[已通过]，出差 08:30-09:30[已通过]', '09:00', '15:00'), 596, 540,
      { businessTripHours: '5.43' }, '08:30-18:26'],
    ['乱序公出与多段出差范围取最早开始和最晚结束', apiRow(workday, '公出 14:00-18:00[已通过]，出差 08:30-10:00[已通过]，出差 13:00-15:00[已通过]', '09:00', '16:00'), 570, 540,
      { workHours: '3.00', publicOutHours: '4.00', businessTripHours: '2.50' }, '08:30-18:00'],
    ['通过的年假只有标签时补足差额', apiRow(workday, '年假[已通过]', '09:00', '15:00'), 540, 540,
      { leaveHours: '3.00' }, '[年假]'],
    ['有时段年假与无时段调休混合仍补足标准工时', apiRow(workday, '年假 09:00-12:00[已通过]，调休[已通过]', '09:00', '15:00'), 540, 540,
      { workHours: '3.00', leaveHours: '6.00' }, '[调休]'],
    ['无效时段不能补全天假或抵扣出勤', apiRow(workday, '公出 18:00-17:00[已通过]，病假 25:00-26:00[已通过]', '09:00', '12:05'), 180, 480,
      { publicOutHours: '0.00', leaveHours: '0.00' }],
    ['审批中和已撤销时段均忽略', apiRow(workday, '年假 09:00-18:00[审批中]，加班 18:00-20:00[已撤销]'), 0, 540],
    ['缺卡使用系统小数工时', apiRow(workday, '补签[已通过]', '', '', '8.72'), 523, 540],
    ['缺卡时全天居家办公与系统总时长相同', apiRow(workday, '居家办公 09:00-18:00[已通过]', '', '', '9.00'), 540, 540,
      { workHours: '0.00', leaveHours: '9.00' }],
    ['缺卡时保留系统工时，已知加班只计一次', apiRow(workday, '加班 19:00-21:00[已通过]', '', '', '9.00'), 540, 540,
      { workHours: '7.00', overtimeHours: '2.00' }],
    ['缺首卡且公出在午休结束，系统时长包含午休', apiRow(workday, '公出 09:12-12:05[已通过]', '', '12:05', '2.88'), 168, 480],
    ['无效负工时按零计', apiRow(workday, '', '', '', '-0.33'), 0, 540],
    ['富余报告只显示时分', apiRow(workday, '', '09:00', '20:25'), 685, 540, {}, '净富余时长: +2h25m\n']
  ];
  for (const [name, row, worked, expected, parts = {}, reportText] of dayCases) {
    const result = await runApi([row]);
    const { summary, records } = result;
    assert.equal(records.length, 1, name);
    const record = records[0];
    assert.equal(record.workedMinutes, worked, name);
    assert.equal(record.dailyStandard * 60, expected, name);
    assert.equal(record.deficitMinutes, Math.max(0, expected - worked), name);
    assert.equal(record.surplusMinutes, Math.max(0, worked - expected), name);
    assert.equal(summary.totalActiveDays, worked > 0 ? 1 : 0, name);
    assert.equal(summary.netSurplusMinutes, worked - expected, name);
    const fields = ['workHours', 'publicOutHours', 'businessTripHours', 'leaveHours', 'overtimeHours'];
    const sum = fields.reduce((minutes, field) => minutes + Math.round(Number(summary[field]) * 60), 0);
    assert.equal(sum, worked, name);
    for (const field of fields) {
      assert.equal(Math.round(record[field] * 60), Math.round(Number(summary[field]) * 60), name + ' ' + field);
    }
    if (reportText) assert.ok(createAttendanceReport(result).includes(reportText), name);
    expectCase(name, summary, { grandTotalMinutes: worked, totalExpectedMinutes: expected, ...parts });
  }

  for (const status of ['已驳回', '已撤销', '审批中']) {
    const result = await runApi([apiRow(workday, `补签[${status}]；公出 09:00-11:00[已通过]`)]);
    assert.deepEqual([...result.records[0].tags], ['公出']);
    assert.ok(!createAttendanceReport(result).includes('[补签]'));
    console.log('PASS 补签' + status + '与公出审批相互独立');
  }

  for (const remark of ['补签2026-12-07 18:50[审批中]', '补签2026-12-07 18:50[已撤销]', '补签2026-12-07 18:50[已驳回]']) {
    const result = await runApi([apiRow(workday, remark, '', '', '9.20')]);
    assert.deepEqual([...result.records[0].tags], []);
    assert.ok(!createAttendanceReport(result).includes('18:50'));
    console.log('PASS 非通过补签不展示时刻: ' + remark);
  }

  {
    const d = currentMonthDate(7);
    const result = await runApi([apiRow(d, '补签2026-12-07 18:50[已通过]', at(d, '09:38'), '', '9.20', { approvalStatus: '通过' })]);
    const left = renderDetailDate(result.records[0], result.records[0].tags, '').replace(/\s+/g, ' ');
    if (!left.includes('detail-date-main') || left.includes('补签') || left.includes('18:50')) {
      throw new Error('补签日左侧只应保留日期与周几: ' + left);
    }
    const detailHtml = renderDetailRecord(result.records[0]);
    if (!detailHtml.includes('9.20h · 09:38-18:50') || !detailHtml.includes('detail-hours-main') || detailHtml.includes('detail-record-time') || detailHtml.includes('有效')) {
      throw new Error('补签日明细未在右侧展示首次卡至补签时刻: ' + detailHtml);
    }
    if (!detailHtml.includes('detail-tags') || !detailHtml.includes('tag tag-sign-fix">补签</span>') || detailHtml.indexOf('detail-tags') > detailHtml.indexOf('detail-hours-line')) {
      throw new Error('补签标签未归到右侧工时左边: ' + detailHtml);
    }
    console.log('PASS 补签标签在右侧工时左边，时间范围展示首卡至补签时刻 09:38-18:50');
  }

  {
    const row = {
      querySelectorAll: () => [
        '2026-12-07 星期一', '9.20', '2026-12-07 09:38:00', '', '通过', '补签2026-12-07 18:50[已通过]'
      ].map(text => ({ innerText: text }))
    };
    const domExtract = vm.runInNewContext(`(function(row) {
      const columnMap = { '考勤日期': 0, '工作时长': 1, '原始首卡时间': 2, '原始末卡时间': 3, '补签状态': 4, '备注': 5 };
      const WORK_TYPES = ['公出', '出差', '加班'];
      const document = { querySelectorAll: () => [row] };
      ${extractFunction('normalizeAttendanceColumnTitle')}
      ${extractFunction('parseMinuteCell')}
      ${extractFunction('parseClockTime')}
      ${extractFunction('getLeaveTypeFromSegment')}
      ${extractFunction('parseAttendanceRemark')}
      ${extractFunction('extractTableData')}
      return extractTableData(columnMap);
    })`);
    const records = domExtract(row);
    if (records.length !== 1 || !records[0].times.some(item => item.label === '补签' && item.text === '18:50')) {
      throw new Error('页面采集未保留补签时刻: ' + JSON.stringify(records));
    }
    console.log('PASS 页面采集补签时刻与接口一致');
  }

  const monthRows = [
    apiRow(currentMonthDate(16), '', '09:38', '18:35'),
    apiRow(currentMonthDate(22), '', '09:12', '12:05', '2.88'),
    apiRow(currentMonthDate(23), '', '09:41', '18:48'),
    apiRow(currentMonthDate(28), '', '09:24', '18:46'),
    apiRow(currentMonthDate(29), '', '09:31', '18:14', '8.72'),
    apiRow(fixtureToday, '公出 08:30-10:00[已通过]', '09:00', '18:00'),
    apiRow(currentMonthDate(31), ''),
    apiRow('2026-11-30', '')
  ];
  const month = await runApi(monthRows, { includeToday: false });
  assert.deepEqual(Array.from(month.records, record => record.surplusMinutes - record.deficitMinutes), [-17, 22, 7, -312, -3]);
  assert.equal(month.todayFirstCardInfo.text, '08:30:00');
  assert.ok(createAttendanceReport(month).includes('净富余时长: -5h3m\n'));
  expectCase('排除今天、未来和上月，五天明细与汇总对账', month.summary, {
    grandTotalMinutes: 2337, totalExpectedMinutes: 2640, totalActiveDays: 5,
    totalSurplusMinutes: 29, totalDeficitMinutes: 332, netSurplusMinutes: -303
  });
  const withToday = await runApi(monthRows);
  expectCase('包含今天时只增加当天出勤', withToday.summary, { totalActiveDays: 6, netSurplusMinutes: -273 });
  const rounding = await runApi([7, 8, 9].map(day => apiRow(currentMonthDate(day), '', '09:00', '18:01')));
  expectCase('三天各多一分钟，汇总后再转小时', rounding.summary, { grandTotalHours: '27.05', netSurplusMinutes: 3 });

  const holidayDays = [{ date: currentMonthDate(24), name: '测试节', isOffDay: true }];
  const eve = [apiRow(currentMonthDate(23), '', '09:00', '18:00')];
  const noEarlyLeave = await runApi(eve, { holidayDays, earlyLeaveHours: 0 });
  expectCase('节前提前设为零', noEarlyLeave.summary, { totalExpectedMinutes: 540, netSurplusMinutes: 0 });
  const shortDay = await runApi(eve, { holidayDays, standardHours: 6, earlyLeaveHours: 8 });
  expectCase('节前应出勤下限为零', shortDay.summary, { totalExpectedMinutes: 0 });
  const weekend = apiRow(currentMonthDate(5), '', '09:00', '18:00');
  const adjusted = await runApi([weekend], { holidayDays: [{ date: currentMonthDate(5), isOffDay: false }] });
  expectCase('周六调休补班', adjusted.summary, { totalExpectedMinutes: 540, netSurplusMinutes: 0 });

  // 缺勤文本的接口展示格式解析（只到分钟）
  {
    const parseMinuteCell = vm.runInNewContext(`(${extractFunction('parseMinuteCell')})`);
    const cases = [
      [{ text: '0 分钟', value: '0' }, 'minutes', 0],
      [{ text: '5小时12分钟', value: '312' }, 'minutes', 312],
      [{ text: '312 分钟' }, 'minutes', 312],
      [{ text: '312' }, 'minutes', 312],
      [{ text: '5:12' }, 'minutes', 312],
      [{ text: '5.2小时' }, 'minutes', 312],
      [{ value: '5.2', text: '5.2 小时' }, 'minutes', 312],
      [{ value: '5.2', text: '' }, 'hours', 312],
      [{ text: '5:12:59' }, 'minutes', 312],
      [{ text: '' }, 'minutes', null],
      [{ text: '异常' }, 'minutes', null]
    ];
    cases.forEach(([cell, unit, expected], index) => {
      const actual = parseMinuteCell(cell, unit);
      if (actual !== expected) {
        throw new Error(`缺勤格式 #${index + 1} 期望 ${expected}，实际 ${actual}: ` + JSON.stringify(cell));
      }
    });
    console.log('PASS 缺勤分钟解析兼容接口常见格式');
  }

  // ===== 系统工作时长、缺勤时长与插件逐日对账 =====

  // 12-29 同型：系统工时与插件有效出勤相同，系统缺勤与插件缺勤相同
  {
    const d = currentMonthDate(29);
    const cols = [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长(分钟)')];
    const r = await runApi([
      apiRow(d, '', at(d, '09:31'), at(d, '18:14'), '8.72', {
        fields: { AbsenceLengthX: cell('17 分钟') }
      })
    ], {}, cols);
    expectCase('12-29 系统工时与缺勤均能对账', r.records[0], {
      systemWorkHoursMinutes: 523, systemAbsenceMinutes: 17,
      workedMinutes: 523, deficitMinutes: 17,
      workHoursDifferenceMinutes: 0, absenceDifferenceMinutes: 0
    });
    if (r.debug === undefined && r.config.dataSource !== 'api') throw new Error('应为接口来源');
    const report = createAttendanceReport(r);
    if (!report.includes('每日明细:') || !report.includes('[数据核对]\n    工作时长：HRIS系统 8h43m / 插件 8h43m（一致）\n    缺勤时长：HRIS系统 17m / 插件 17m（一致）')) {
      throw new Error('12-29 复制报告缺少逐日对账明细: ' + report);
    }
    const html = renderDetailRecord(r.records[0]);
    if (html.includes('detail-reconcile') || html.includes('对账')) {
      throw new Error('12-29 每日明细不应再展示对账: ' + html);
    }
    if (!html.includes('detail-hours-main') || !html.includes('8.72h · 09:31-18:14') || html.includes('detail-record-time')) {
      throw new Error('12-29 普通打卡行未统一到右侧工时与时间范围: ' + html);
    }
    if (!html.includes('title="缺勤 17m"') || !html.includes('aria-label="缺勤 17m"')) {
      throw new Error('12-29 缺勤标签悬浮提示未恢复: ' + html);
    }
  }

  // 12-08 同型：WorkPeriod 3.50h 只是打卡段，插件有效出勤含已通过公出；系统缺勤 0 分钟
  {
    const d = currentMonthDate(10);
    const cols = [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长（分钟）')];
    const r = await runApi([
      apiRow(d, '公出 09:26-18:26 [已通过]', at(d, '09:26'), at(d, '12:56'), '3.50', {
        fields: { AbsenceLengthX: cell('0 分钟') }
      })
    ], {}, cols);
    expectCase('12-08 系统工时与含公出有效出勤分别保留', r.records[0], {
      systemWorkHoursMinutes: 210, workedMinutes: 540,
      systemAbsenceMinutes: 0, deficitMinutes: 0,
      workHoursDifferenceMinutes: -330, absenceDifferenceMinutes: 0
    });
    const report = createAttendanceReport(r);
    if (!report.includes('[数据核对]\n    工作时长：HRIS系统 3h30m / 插件 9h（差 -5h30m）\n    缺勤时长：HRIS系统 0m / 插件 0m（一致）')) {
      throw new Error('12-08 复制报告缺少逐日对账差额: ' + report);
    }
  }

  // 12-22 真实截图：系统工时 2.88h、系统缺勤 5小时12分钟；插件有效到 12:00 为 2h48m、缺勤 312 分钟
  {
    const d = currentMonthDate(22);
    const cols = [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长(分钟)')];
    const r = await runApi([
      apiRow(d, '', at(d, '09:12'), at(d, '12:05'), '2.88', {
        fields: { AbsenceLengthX: { value: '312', text: '5小时12分钟' } }
      })
    ], {}, cols);
    expectCase('12-22 系统缺勤与插件缺勤一致，系统工时含 5 分钟差额', r.records[0], {
      systemWorkHoursMinutes: 173, workedMinutes: 168,
      systemAbsenceMinutes: 312, deficitMinutes: 312,
      workHoursDifferenceMinutes: 5, absenceDifferenceMinutes: 0
    });
    if (r.records[0].systemAbsenceRawText !== '5小时12分钟' || r.records[0].systemWorkHoursRawText !== '2.88') {
      throw new Error('12-22 接口原始文本未保留: ' + JSON.stringify(r.records[0]));
    }
    const report = createAttendanceReport(r);
    if (!report.includes('[数据核对]\n    工作时长：HRIS系统 2h53m / 插件 2h48m（差 +5m）\n    缺勤时长：HRIS系统 5h12m / 插件 5h12m（一致）')) {
      throw new Error('12-22 复制报告缺少逐日对账明细: ' + report);
    }
    const detailLine = report.split('\n').find(line => line.startsWith(d));
    if (!detailLine || !detailLine.endsWith(' -5h12m') || detailLine.includes('-312m')) {
      throw new Error('12-22 缺勤在复制报告明细行未显示为 5h12m: ' + (detailLine || '缺少每日明细'));
    }
    const detailHtml = renderDetailRecord(r.records[0]);
    if (!detailHtml.includes('title="缺勤 5h12m"') || !detailHtml.includes('aria-label="缺勤 5h12m"') || !detailHtml.includes('>-5h12m</span>') || detailHtml.includes('title="缺勤 5小时12分钟"')) {
      throw new Error('12-22 缺勤在每日明细标签或悬停提示中未显示为 5h12m: ' + detailHtml);
    }
  }

  // 12-16 同型：系统工时 8.95h，系统缺勤 0 分钟；插件按有效出勤得缺勤 3 分钟
  {
    const d = currentMonthDate(16);
    const cols = [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长(分钟)')];
    const r = await runApi([
      apiRow(d, '', at(d, '09:38'), at(d, '18:35'), '8.95', {
        fields: { AbsenceLengthX: cell('0 分钟') }
      })
    ], {}, cols);
    expectCase('12-16 系统缺勤 0 与插件 3 分钟保留差额', r.records[0], {
      systemWorkHoursMinutes: 537, workedMinutes: 537,
      systemAbsenceMinutes: 0, deficitMinutes: 3,
      workHoursDifferenceMinutes: 0, absenceDifferenceMinutes: -3
    });
    const report = createAttendanceReport(r);
    if (!report.includes('[数据核对]\n    工作时长：HRIS系统 8h57m / 插件 8h57m（一致）\n    缺勤时长：HRIS系统 0m / 插件 3m（差 -3m）')) {
      throw new Error('12-16 复制报告缺少逐日对账明细: ' + report);
    }
    const html = renderDetailRecord(r.records[0]);
    if (html.includes('detail-reconcile') || html.includes('对账')) {
      throw new Error('12-16 每日明细不应再展示对账: ' + html);
    }
  }

  // 左侧固定日期与周几，右侧固定标签、工时与时间范围（含无打卡的审批日）
  {
    const record = {
      date: '2026-12-19', weekday: '星期六', dailyTotal: 9, standardHours: 9,
      SystemWorkHoursMinutes: 540, workedMinutes: 540, surplusMinutes: 0, deficitMinutes: 0,
      tags: ['年假'], times: [{ label: '年假', text: '09:00-18:00', start: 540, end: 1080 }],
      firstCard: '--', lastCard: '--', leaveTime: '09:00-18:00'
    };
    const html = renderDetailRecord(record);
    if (!html.includes('detail-hours-main') || !html.includes('09:00-18:00') || html.includes('detail-record-time')) {
      throw new Error('无打卡年假日明细缺少右侧审批时段: ' + html);
    }
    if (html.indexOf('09:00-18:00') < html.indexOf('detail-hours-main')) {
      throw new Error('年假时段仍留在左侧标签旁: ' + html);
    }
    const left = renderDetailDate(record, record.tags, '');
    if (!left.includes('2026-12-19') || left.includes('年假') || left.includes('09:00-18:00')) {
      throw new Error('年假左侧应只显示日期与周几: ' + left);
    }
    if (!html.includes('detail-tags') || !html.includes('年假</span>')) {
      throw new Error('单标签年假应展示在右侧工时左边: ' + html);
    }
  }
  {
    const record = {
      date: '2026-12-20', weekday: '星期日', dailyTotal: 9, standardHours: 9,
      SystemWorkHoursMinutes: 540, workedMinutes: 540, surplusMinutes: 0, deficitMinutes: 0,
      tags: ['公出'], times: [{ label: '公出', text: '09:00-12:00', start: 540, end: 720 }],
      firstCard: '09:00', lastCard: '18:00', publicOutTime: '09:00-12:00'
    };
    const html = renderDetailRecord(record);
    if (!html.includes('9.00h · 09:00-18:00') || html.includes('detail-record-time')) {
      throw new Error('公出日明细未统一到右侧时间范围: ' + html);
    }
    const left = renderDetailDate(record, record.tags, '');
    if (!left.includes('2026-12-20') || left.includes('公出') || left.includes('09:00-12:00')) {
      throw new Error('公出左侧应只显示日期与周几: ' + left);
    }
    if (!html.includes('detail-tags') || !html.includes('公出</span>')) {
      throw new Error('单标签公出应展示在右侧工时左边: ' + html);
    }
  }

  // 每日明细标签：左侧只保留日期与周几；右侧前两个常驻，其余折叠为 +N
  {
    function assertTagLayout(caseName, tags, expectedVisible, expectedCollapsed) {
      const record = {
        date: '2026-12-18', weekday: '星期五', dailyTotal: 9, standardHours: 9,
        SystemWorkHoursMinutes: 540, workedMinutes: 540, surplusMinutes: 0, deficitMinutes: 0,
        tags, times: [], firstCard: '09:00', lastCard: '18:00'
      };
      const html = renderDetailRecord(record);
      const left = renderDetailDate(record, record.tags, '');
      if (!left.includes('2026-12-18 星期五') || /class="tag\b/.test(left)) {
        throw new Error(caseName + '：左侧只应显示日期与周几，实际：' + left);
      }
      const visibleMatch = html.match(/<span class="detail-tags"[^>]*>((?:<span class="tag [^"]+">[^<]+<\/span>|<button\b[^>]*>[^<]+<\/button>)*)<\/span>/);
      const visibleBlock = (visibleMatch || [, ''])[1];
      const visibleTags = [...visibleBlock.matchAll(/class="tag ([^"]+)">([^<]+)</g)]
        .map(match => ({ cls: match[1], text: match[2] }));
      if (JSON.stringify(visibleTags.map(tag => tag.text)) !== JSON.stringify(expectedVisible)) {
        throw new Error(caseName + '：常驻标签不符，实际：' + JSON.stringify(visibleTags));
      }
      const collapsedMatch = html.match(/<span class="detail-collapsed-tags"[^>]*>((?:<span class="tag [^"]+">[^<]+<\/span>)*)<\/span>/);
      const collapsedBlock = collapsedMatch ? collapsedMatch[1] : '';
      const collapsedTags = [...collapsedBlock.matchAll(/class="tag ([^"]+)">([^<]+)</g)]
        .map(match => ({ cls: match[1], text: match[2] }));
      if (JSON.stringify(collapsedTags.map(tag => tag.text)) !== JSON.stringify(expectedCollapsed)) {
        throw new Error(caseName + '：折叠标签不符，实际：' + JSON.stringify(collapsedTags));
      }
      const countMatches = [...html.matchAll(/<button type="button" class="tag tag-count"([^>]*)>\+(\d+)<\/button>/g)];
      if (expectedCollapsed.length === 0) {
        if (countMatches.length > 0 || html.includes('detail-collapsed-tags') || html.includes('tag-count')) {
          throw new Error(caseName + '：没有折叠标签时不应输出 +N 或折叠面板');
        }
      } else {
        if (countMatches.length !== 1 || Number(countMatches[0][2]) !== expectedCollapsed.length) {
          throw new Error(caseName + '：+N 数量或按钮不符：' + html);
        }
        const attrs = countMatches[0][1];
        if (!attrs.includes('aria-expanded="false"') || !attrs.includes('aria-controls="detail-collapsed-tags-2026-12-18"') ||
            !attrs.includes('aria-label="被折叠的标签：' + expectedCollapsed.join('、') + '"')) {
          throw new Error(caseName + '：+N 缺少可访问属性：' + attrs);
        }
        if (/\btitle\s*=/.test(attrs)) {
          throw new Error(caseName + '：+N 不应使用浏览器原生 title 悬浮提示');
        }
      }
      const expectedClasses = { 公出: 'tag-public-out', 出差: 'tag-business-trip', 加班: 'tag-overtime', 补签: 'tag-sign-fix', 年假: 'tag-leave', 居家办公: 'tag-leave', 病假: 'tag-leave', 非独生子女护理假: 'tag-leave', 周末: 'tag-holiday' };
      for (const tag of [...visibleTags, ...collapsedTags]) {
        if (tag.cls !== expectedClasses[tag.text]) {
          throw new Error(caseName + '：' + tag.text + ' 分类色不符，实际：' + tag.cls);
        }
      }
      if (html.includes('其余 ') && !html.includes('aria-label="被折叠的标签：')) {
        throw new Error(caseName + '：折叠区域不应包含多余说明文字');
      }
      if (/其余\s*\d+\s*个标签/.test(html)) {
        throw new Error(caseName + '：折叠区域不应显示“其余 N 个标签”标题：' + html);
      }
      return { html, visibleBlock };
    }

    assertTagLayout('无标签', [], [], []);
    assertTagLayout('单标签', ['年假'], ['年假'], []);
    assertTagLayout('双标签', ['公出', '年假'], ['公出', '年假'], []);
    // 沿用 getDisplayTags 的既有顺序：公出、出差、加班、补签优先，其余保持来源顺序。
    const three = assertTagLayout('三标签', ['公出', '年假', '出差'], ['公出', '出差'], ['年假']);
    if (three.html.includes('+2')) throw new Error('三标签应折叠 1 个而非 +2');
    assertTagLayout('三标签含补签', ['公出', '年假', '补签'], ['公出', '年假'], ['补签']);
    assertTagLayout('六标签', ['公出', '年假', '出差', '加班', '补签', '居家办公'], ['公出', '出差'], ['加班', '年假', '居家办公', '补签']);
    assertTagLayout('标签去重', ['公出', '公出', '补签'], ['公出', '补签'], []);
    assertTagLayout('周末双标签', ['加班', '周末'], ['加班', '周末'], []);
    assertTagLayout('长标签在折叠组', ['非独生子女护理假', '公出', '补签'], ['公出', '非独生子女护理假'], ['补签']);
    assertTagLayout('节假日标签追加到末尾', ['年假', '居家办公'], ['年假', '居家办公'], []);

    const withSurplus = renderDetailRecord({
      date: '2026-12-18', weekday: '星期五', dailyTotal: 9, standardHours: 9,
      SystemWorkHoursMinutes: 540, workedMinutes: 585, surplusMinutes: 45, deficitMinutes: 0,
      tags: ['公出', '补签'], times: [{ label: '公出', text: '09:00-10:00', start: 540, end: 600 }],
      firstCard: '09:00', lastCard: '18:45', publicOutTime: '09:00-10:00'
    });
    if (!withSurplus.includes('title="富余 45分钟"') || !withSurplus.includes('aria-label="富余 45分钟"') || !withSurplus.includes('>+45m</span>')) {
      throw new Error('富余标签的 title 或 aria-label 丢失：' + withSurplus);
    }
    if (!withSurplus.includes('detail-hours-line') || withSurplus.indexOf('detail-tags') > withSurplus.indexOf('detail-hours-line')) {
      throw new Error('标签应位于右侧工时内容之前：' + withSurplus);
    }
    const withDeficit = renderDetailRecord({
      date: '2026-12-29', weekday: '星期二', dailyTotal: 8.72, standardHours: 9,
      SystemWorkHoursMinutes: 523, workedMinutes: 523, surplusMinutes: 0, deficitMinutes: 17,
      tags: ['公出'], times: [], firstCard: '09:31', lastCard: '18:14', publicOutTime: ''
    });
    if (!withDeficit.includes('title="缺勤 17m"') || !withDeficit.includes('aria-label="缺勤 17m"') || !withDeficit.includes('>-17m</span>')) {
      throw new Error('缺勤标签的 title 或 aria-label 丢失：' + withDeficit);
    }
    console.log('PASS 每日明细标签右侧展示：0/1/2/3/6 个标签、+N、分类色与可访问属性');
  }

  // 缺勤列存在且值为合法 0 时不能误判成缺失
  {
    const d = currentMonthDate(15);
    const cols = [column('WorkPeriod', '工作时长'), column('AbsenceLengthX', '缺勤时长')];
    const r = await runApi([
      apiRow(d, '', at(d, '09:18'), at(d, '18:31'), '9.22', {
        fields: { AbsenceLengthX: cell('0') }
      })
    ], {}, cols);
    expectCase('缺勤列合法 0 不视为缺失', r.records[0], {
      systemAbsenceMinutes: 0, deficitMinutes: 0, absenceDifferenceMinutes: 0
    });
    if (r.records[0].systemAbsenceRawText !== '0') {
      throw new Error('合法 0 的缺勤原文未保留: ' + r.records[0].systemAbsenceRawText);
    }
  }

  // 响应没有列元数据/没有缺勤列时明确标记未返回，不将 0 当作系统缺勤
  {
    const d = currentMonthDate(9);
    const r = await runApi([apiRow(d, '', at(d, '09:00'), at(d, '12:00'), '3.00')]);
    expectCase('缺勤列未返回时为 null 且报告标注未返回', r.records[0], {
      systemAbsenceMinutes: null, deficitMinutes: 300, absenceDifferenceMinutes: null
    });
    const report = createAttendanceReport(r);
    if (!report.includes('[数据核对]\n    工作时长：HRIS系统 3h / 插件 3h（一致）\n    缺勤时长：HRIS系统 未返回 / 插件 5h')) {
      throw new Error('缺勤列缺失未在逐日对账中标注: ' + report);
    }
    const html = renderDetailRecord(r.records[0]);
    if (html.includes('detail-reconcile') || html.includes('对账')) {
      throw new Error('缺勤列缺失时每日明细不应再展示对账: ' + html);
    }
  }

  // 接口列名为动态字段，不能写死猜测英文名；表头带全角括号/空格也要识别
  {
    const d = currentMonthDate(11);
    const cols = [column('WorkPeriod', '工作时长'), column('UnknownAbsenceColumn', ' 缺勤时长 （分钟） ')];
    const r = await runApi([
      apiRow(d, '', at(d, '09:00'), at(d, '18:00'), '8.90', {
        fields: { UnknownAbsenceColumn: cell('6分钟') }
      })
    ], {}, cols);
    expectCase('动态缺勤字段名和括号变体可解析', r.records[0], {
      systemAbsenceField: 'UnknownAbsenceColumn', systemAbsenceMinutes: 6,
      deficitMinutes: 0, absenceDifferenceMinutes: 6
    });
  }

  // 页面采集回退与接口同口径：读取缺勤时长(分钟)列
  {
    const row = {
      querySelectorAll: () => [
        '2026-12-16 星期三', '8.95', '2026-12-16 09:38:00', '2026-12-16 18:35:00', '', '0 分钟', ''
      ].map(text => ({ innerText: text }))
    };
    const domExtract = vm.runInNewContext(`(function(row) {
      const columnMap = { '考勤日期': 0, '工作时长': 1, '原始首卡时间': 2, '原始末卡时间': 3, '补签状态': 4, '缺勤时长(分钟)': 5, '备注': 6 };
      const WORK_TYPES = ['公出', '出差', '加班'];
      const document = { querySelectorAll: () => [row] };
      ${extractFunction('normalizeAttendanceColumnTitle')}
      ${extractFunction('parseMinuteCell')}
      ${extractFunction('parseClockTime')}
      ${extractFunction('getLeaveTypeFromSegment')}
      ${extractFunction('parseAttendanceRemark')}
      ${extractFunction('extractTableData')}
      return extractTableData(columnMap);
    })`);
    const records = domExtract(row);
    if (records.length !== 1 || records[0].systemAbsenceMinutes !== 0 || records[0].systemAbsenceRawText !== '0 分钟') {
      throw new Error('页面采集缺勤列错误: ' + JSON.stringify(records));
    }
    console.log('PASS 页面采集读取缺勤时长(分钟)');
  }

  const refreshSource = [
    extractFunction('getNumberInputValue'), extractFunction('getAttendanceRules'),
    extractFunction('parseClockMinutes'), extractFunction('computeEarliestLeaveTime'),
    'async ' + extractFunction('loadTodayFirstCard'),
    '(async () => { await loadTodayFirstCard(); return computeEarliestLeaveTime(result.firstCardInfo.text, result.todayStandardHours); })()'
  ].join('\n');
  currentRows = [apiRow(fixtureToday, '公出 14:00-18:00[已通过]，公出 08:30-09:30[已通过]', '09:00', '12:56')];
  for (const viaTab of [false, true]) {
    const refresh = {
      standardHoursInput: { value: '11' }, earlyLeaveHoursInput: { value: '1' },
      holidayDaysCache: [{ date: currentMonthDate(31), isOffDay: true, name: '测试节' }],
      todayFirstCardLoading: false, setTodayFirstCardState() {},
      executeAttendanceStatsInExtension: config => viaTab ? null : executeAttendanceStats(config),
      isAuthFailureResult: () => false,
      findITalentTabForLookup: async () => ({}),
      executeAttendanceStatsInTab: (tab, config) => executeAttendanceStats(config),
      applyTodayFirstCardResult(result) { refresh.result = result; }
    };
    const leaveTime = await vm.runInNewContext(refreshSource, refresh);
    assert.equal(refresh.result.firstCardInfo.text, '08:30:00');
    assert.equal(refresh.result.todayStandardHours, 10);
    assert.equal(leaveTime, '18:30');
    console.log('PASS 刷新首卡保留自定义工时与节假日设置', viaTab ? '页面' : '扩展');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
