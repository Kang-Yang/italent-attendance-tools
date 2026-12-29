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
let currentRows = [];

// 测试数据不能落在「今天」，否则会被 includeToday: false 过滤掉
function currentMonthDate(day) {
  const now = new Date();
  const today = now.getDate();
  const safeDay = day === today ? (day === 1 ? 2 : 1) : day;
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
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

  // 真实钟表不足 9h（8h57m，差 3 分钟），富余记 0、净富余为负，缺勤仍按系统口径 8.95-9=-0.05 → -5m
  await runCase(
    '打卡不足时富余归零且缺勤保持系统口径',
    [createDateRow(
      testDate,
      '',
      `${testDate} 09:38:00`,
      `${testDate} 18:35:00`
    )],
    result => {
      const record = result.records.find(row => row.date === testDate);
      if (!record || record.surplusMinutes !== 0 || record.deficitMinutes !== 5 || record.clockDeficitMinutes !== 3 || record.deficit !== 0.05) {
        throw new Error(`不足工时明细错误: ${JSON.stringify(record)}`);
      }
      if (result.summary.netSurplusMinutes !== -3) {
        throw new Error(`负净富余分钟错误: ${JSON.stringify(result.summary)}`);
      }
      const line = createAttendanceReport(result)
        .split('\n')
        .find(item => item.startsWith(testDate));
      if (!line || !line.includes('-5m')) {
        throw new Error(`缺勤未按系统口径显示: ${line || '缺少每日明细'}`);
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
  const runApi = async rows => {
    currentRows = rows;
    const result = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true });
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

  // 4) 午休档末卡 09:12-12:05（截图行）：8h 标准，系统口径缺勤 312 分钟
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '', at(d, '09:12'), at(d, '12:05'), '2.88')]);
    expectCase('午休档 09:12-12:05', r.records[0], {
      dailyTotal: 2.88, dailyStandard: 8, surplusMinutes: 0, deficitMinutes: 312, deficit: 5.12
    });
    if (r.summary.totalDeficitMinutes !== 312) throw new Error('汇总缺勤分钟应为 312: ' + r.summary.totalDeficitMinutes);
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
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    // 找本月第一个周六
    let sat = 1;
    while (new Date(year, now.getMonth(), sat).getDay() !== 6) sat++;
    const d = `${year}-${month}-${String(sat).padStart(2, '0')}`;
    currentRows = [apiRow(d, '', at(d, '09:00'), at(d, '15:00'), '6.00')];
    const r = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true });
    expectCase('休息日加班 09:00-15:00', r.records[0], {
      dailyTotal: 6, dailyStandard: 0, surplusMinutes: 360, deficitMinutes: 0
    });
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

  // 20) 公出覆盖末卡：打卡 09:26-12:56，公出 09:26-18:26（已通过）→ 并集 09:26-18:26 = 9.00h，按 9h 档，无富余无缺勤
  {
    const d = currentMonthDate(10);
    const r = await runApi([apiRow(d, '公出 09:26-18:26 [已通过]', at(d, '09:26'), at(d, '12:56'), '0')]);
    expectCase('公出覆盖末卡 09:26-18:26', r.records[0], {
      dailyStandard: 9, dailyTotal: 9, surplusMinutes: 0, deficitMinutes: 0
    });
  }

  // 21) 未来日期不参与统计（不会把未到的日子当旷工）
  {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const nextMonth = new Date(year, now.getMonth() + 1, 1);
    const future = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-15`;
    currentRows = [apiRow(future, '', '', '', '0')];
    const r = await executeAttendanceStats({ autoCurrentMonth: true, includeToday: true });
    if (r.records.length !== 0 || r.summary.totalDeficitMinutes !== 0) {
      throw new Error('未来日期不应参与统计: ' + JSON.stringify(r.summary));
    }
    console.log('PASS 未来日期不参与统计');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
