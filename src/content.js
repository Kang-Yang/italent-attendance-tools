/**
 * iTalent 出勤统计 - Content Script
 * 注入到 iTalent 页面执行的核心统计逻辑
 */

(async function iTalentAttendanceStats(config) {
  // ========== 配置 ==========
  const STANDARD_HOURS = config.standardHours || 9;
  const EARLY_LEAVE_HOURS = config.earlyLeaveHours || 2;
  const HOLIDAY_EVE_STANDARD = STANDARD_HOURS - EARLY_LEAVE_HOURS;

  function roundHours(value) {
    return Math.round(value * 100) / 100;
  }

  // ========== 节假日数据 ==========
  const HOLIDAY_EVES = {
    // 2025年
    '2024-12-31': '元旦前',
    '2025-01-27': '春节前',
    '2025-04-03': '清明节前',
    '2025-04-30': '劳动节前',
    '2025-05-30': '端午节前',
    '2025-09-30': '国庆节前',
    '2025-10-05': '中秋节前',
    // 2026年
    '2025-12-31': '元旦前',
    '2026-02-14': '春节前',
    '2026-04-03': '清明节前',
    '2026-04-30': '劳动节前',
    '2026-06-18': '端午节前',
    '2026-09-24': '中秋节前',
    '2026-09-30': '国庆节前',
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

  function isHolidayEve(dateStr) {
    return HOLIDAY_EVES[dateStr] || null;
  }

  function getStatutoryHoliday(dateStr) {
    return STATUTORY_HOLIDAYS[dateStr] || null;
  }

  function isAdjustedWorkday(dateStr) {
    return ADJUSTED_WORKDAYS.has(dateStr);
  }

  function getWeekdayIndex(dateStr) {
    return new Date(`${dateStr}T00:00:00`).getDay();
  }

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

  function getDailyStandardHours(dateStr) {
    if (getRestDayLabel(dateStr)) return 0;
    return isHolidayEve(dateStr) ? HOLIDAY_EVE_STANDARD : STANDARD_HOURS;
  }

  function calculateApprovedLeave(remark) {
    let hours = 0;
    const types = new Set();
    const times = new Map();
    const segments = [];
    const pattern = /(?:^|[,，;；\]])([^\[]*)\[已通过\]/g;
    let match;

    while ((match = pattern.exec(remark)) !== null) {
      const segment = match[1] || '';
      const type = getLeaveTypeFromSegment(segment);
      if (!type) continue;

      types.add(type);
      const timeMatches = Array.from(segment.matchAll(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g));
      timeMatches.forEach(timeMatch => {
        const [sh, sm] = timeMatch[1].split(':').map(Number);
        const [eh, em] = timeMatch[2].split(':').map(Number);
        const duration = (eh * 60 + em - sh * 60 - sm) / 60;
        if (duration <= 0) return;
        hours += duration;
        if (!times.has(type)) times.set(type, []);
        times.get(type).push(`${timeMatch[1]}-${timeMatch[2]}`);
      });
      segments.push({
        type,
        times: timeMatches.map(timeMatch => `${timeMatch[1]}-${timeMatch[2]}`)
      });
    }

    return {
      hours,
      time: Array.from(times.values()).flat().join(', ') || null,
      types: Array.from(types),
      segments
    };
  }

  function getLeaveTypeFromSegment(segment) {
    const knownType = LEAVE_TYPES.find(type => segment.includes(type));
    if (knownType) return knownType;
    const genericTypes = segment.match(/[\u4e00-\u9fff]{1,12}假/g);
    return genericTypes ? genericTypes[genericTypes.length - 1] : null;
  }

  const delay = ms => new Promise(r => setTimeout(r, ms));

  // ========== 数据提取函数 ==========
  function extractVisibleData() {
    const text = document.body.innerText;
    const lines = text.split('\n');
    let records = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const dateMatch = line.match(/^(\d{4}-\d{2}-\d{2})\s+(星期[一二三四五六日])$/);

      if (dateMatch) {
        let record = {
          date: dateMatch[1],
          weekday: dateMatch[2],
          workHours: 0,
          publicOutHours: 0,
          publicOutTime: null,
          businessTripHours: 0,
          businessTripTime: null,
          leaveHours: 0,
          leaveTime: null,
          overtimeHours: 0,
          overtimeTime: null,
          times: [],
          remarks: [],
          firstCard: '--',
          lastCard: '--',
          tags: []
        };

        let dataLines = [];
        for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
          const nextLine = lines[j].trim();
          if (nextLine.match(/^\d{4}-\d{2}-\d{2}\s+星期/)) break;
          dataLines.push(nextLine);
        }

        const fullText = dataLines.join(' ');

        const hoursMatch = fullText.match(/(\d+\.\d{2})\s+(正常|异常)/);
        if (hoursMatch) {
          record.workHours = parseFloat(hoursMatch[1]);
        }

        const cardMatch = fullText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/g);
        if (cardMatch && cardMatch.length >= 2) {
          record.firstCard = cardMatch[0];
          record.lastCard = cardMatch[1];
        }

        const publicOutMatch = fullText.match(/公出\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
        if (publicOutMatch) {
          let totalPO = 0;
          let poTimes = [];
          publicOutMatch.forEach(po => {
            const timeMatch = po.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
            if (timeMatch) {
              const [sh, sm] = timeMatch[1].split(':').map(Number);
              const [eh, em] = timeMatch[2].split(':').map(Number);
              const hours = (eh * 60 + em - sh * 60 - sm) / 60;
              totalPO += hours;
              poTimes.push(`${timeMatch[1]}-${timeMatch[2]}`);
            }
          });
          record.publicOutHours = totalPO;
          record.publicOutTime = poTimes.join(', ');
        }

        // 提取出差时长（支持多段出差）
        const businessTripMatch = fullText.match(/出差\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
        if (businessTripMatch) {
          let totalBT = 0;
          let btTimes = [];
          businessTripMatch.forEach(bt => {
            const timeMatch = bt.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
            if (timeMatch) {
              const [sh, sm] = timeMatch[1].split(':').map(Number);
              const [eh, em] = timeMatch[2].split(':').map(Number);
              const hours = (eh * 60 + em - sh * 60 - sm) / 60;
              totalBT += hours;
              btTimes.push(`${timeMatch[1]}-${timeMatch[2]}`);
            }
          });
          record.businessTripHours = totalBT;
          record.businessTripTime = btTimes.join(', ');
        }

        const leave = calculateApprovedLeave(fullText);
        record.leaveHours = leave.hours;
        record.leaveTime = leave.time;
        const overtimeMatch = fullText.match(/加班\s*(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\s*\[已通过\]/g) || [];
        let overtimeHours = 0;
        const overtimeTimes = overtimeMatch.map(item => {
          const timeMatch = item.match(/(\d{1,2}:\d{2})-(\d{1,2}:\d{2})/);
          const [sh, sm] = timeMatch[1].split(':').map(Number);
          const [eh, em] = timeMatch[2].split(':').map(Number);
          overtimeHours += (eh * 60 + em - sh * 60 - sm) / 60;
          return `${timeMatch[1]}-${timeMatch[2]}`;
        });
        record.overtimeHours = overtimeHours;
        record.overtimeTime = overtimeTimes.join(', ') || null;
        record.tags = Array.from(new Set([
          ...(record.publicOutTime ? ['公出'] : []),
          ...(record.businessTripTime ? ['出差'] : []),
          ...(overtimeTimes.length > 0 ? ['加班'] : []),
          ...(leave.types || [])
        ]));
        record.times = [
          ...(record.publicOutTime || '').split(',').map(text => text.trim()).filter(Boolean)
            .map(text => ({ label: '公出', text })),
          ...(record.businessTripTime || '').split(',').map(text => text.trim()).filter(Boolean)
            .map(text => ({ label: '出差', text })),
          ...leave.segments.flatMap(segment =>
            segment.times.map(text => ({ label: segment.type, text }))
          ),
          ...overtimeTimes.map(text => ({ label: '加班', text }))
        ];
        record.remarks = record.tags.map(type => ({
          type,
          times: record.times.filter(item => item.label === type).map(item => item.text)
        }));

        records.push(record);
      }
    }
    return records;
  }

  // ========== 分页控制 ==========
  function clickFirstPage() {
    const btn = document.querySelector('a[data-index="1"]');
    if (btn) { btn.click(); return true; }
    return false;
  }

  function clickNextPage() {
    const btn = document.querySelector('a.paging__btn__next:not(.disabled)');
    if (btn) { btn.click(); return true; }
    return false;
  }

  function getTotalPages() {
    const m = document.body.innerText.match(/共(\d+)页/);
    return m ? parseInt(m[1]) : 1;
  }

  function getTotalRecords() {
    const m = document.body.innerText.match(/共(\d+)条/);
    return m ? parseInt(m[1]) : 0;
  }

  // ========== 虚拟滚动控制 ==========
  function getFixedDataTable() {
    return document.querySelector('.fixedDataTableLayout_main, .public_fixedDataTable_main');
  }

  function simulateWheel(element, deltaY) {
    element.dispatchEvent(new WheelEvent('wheel', {
      deltaY: deltaY,
      deltaMode: 0,
      bubbles: true,
      cancelable: true
    }));
  }

  // ========== 主逻辑 ==========
  const totalRecords = getTotalRecords();
  const totalPages = getTotalPages();
  const fixedTable = getFixedDataTable();

  const useVirtualScroll = totalPages === 1 && totalRecords > 20 && fixedTable;

  const allRecordsMap = new Map();

  if (useVirtualScroll) {
    // 虚拟滚动模式
    for (let i = 0; i < 50; i++) {
      simulateWheel(fixedTable, -500);
      await delay(30);
    }
    await delay(500);

    extractVisibleData().forEach(r => allRecordsMap.set(r.date, r));

    let prevSize = 0;
    let noChangeCount = 0;

    for (let scroll = 0; scroll < 100; scroll++) {
      simulateWheel(fixedTable, 100);
      await delay(80);

      extractVisibleData().forEach(r => {
        if (!allRecordsMap.has(r.date)) {
          allRecordsMap.set(r.date, r);
        }
      });

      if (allRecordsMap.size === prevSize) {
        noChangeCount++;
        if (noChangeCount > 10) break;
      } else {
        noChangeCount = 0;
        prevSize = allRecordsMap.size;
      }
    }

  } else {
    // 分页模式
    clickFirstPage();
    await delay(800);

    extractVisibleData().forEach(r => allRecordsMap.set(r.date, r));

    for (let page = 2; page <= totalPages; page++) {
      if (clickNextPage()) {
        await delay(1000);
        extractVisibleData().forEach(r => {
          if (!allRecordsMap.has(r.date)) {
            allRecordsMap.set(r.date, r);
          }
        });
      }
    }
  }

  // ========== 数据整理 ==========
  const uniqueRecords = Array.from(allRecordsMap.values())
    .sort((a, b) => a.date.localeCompare(b.date));

  // ========== 统计计算 ==========
  const totalWorkHours = uniqueRecords.reduce((s, r) => s + r.workHours, 0);
  const totalPublicOutHours = uniqueRecords.reduce((s, r) => s + r.publicOutHours, 0);
  const totalBusinessTripHours = uniqueRecords.reduce((s, r) => s + r.businessTripHours, 0);

  const workDays = uniqueRecords.filter(r => r.workHours > 0).length;
  const publicOutDays = uniqueRecords.filter(r => r.publicOutHours > 0).length;
  const businessTripDays = uniqueRecords.filter(r => r.businessTripHours > 0).length;
  const leaveDays = uniqueRecords.filter(r => r.leaveHours > 0 || (r.tags || []).length > 0).length;

  const dateRange = uniqueRecords.length > 0
    ? `${uniqueRecords[0].date} ~ ${uniqueRecords[uniqueRecords.length - 1].date}`
    : '无数据';

  // ========== 富余时间计算 ==========
  let totalSurplus = 0;
  let totalDeficit = 0;
  let totalExpectedHours = 0;
  let totalLeaveHours = 0;
  const dailyDetails = [];
  let holidayEveDays = [];

  uniqueRecords.forEach(r => {
    const restDayLabel = getRestDayLabel(r.date);
    const holidayEve = restDayLabel ? null : isHolidayEve(r.date);
    const dailyStandard = roundHours(getDailyStandardHours(r.date));
    const nonLeaveTotal = roundHours(r.workHours + r.publicOutHours + r.businessTripHours);
    const hasLeave = (r.tags || []).length > 0;
    const leaveHours = roundHours(r.leaveHours > 0 ? r.leaveHours : (hasLeave ? Math.max(dailyStandard - nonLeaveTotal, 0) : 0));
    const dailyTotal = roundHours(nonLeaveTotal + leaveHours);
    if (dailyTotal > 0) {
      const diff = roundHours(dailyTotal - dailyStandard);
      const surplus = diff >= 0 ? diff : 0;
      const deficit = diff < 0 ? Math.abs(diff) : 0;

      totalSurplus += surplus;
      totalDeficit += deficit;
      totalExpectedHours += dailyStandard;
      totalLeaveHours += leaveHours;

      if (holidayEve) {
        holidayEveDays.push({ date: r.date, name: holidayEve });
      }

      dailyDetails.push({
        ...r,
        leaveHours,
        dailyTotal,
        dailyStandard,
        holidayEve,
        restDayLabel,
        surplus,
        deficit
      });
    }
  });

  dailyDetails.sort((a, b) => b.date.localeCompare(a.date));

  const grandTotal = totalWorkHours + totalPublicOutHours + totalBusinessTripHours + totalLeaveHours;
  const totalActiveDays = dailyDetails.length;
  const avgHours = totalActiveDays > 0 ? grandTotal / totalActiveDays : 0;
  const netSurplus = totalSurplus - totalDeficit;

  // ========== 返回结果 ==========
  return {
    config: {
      standardHoursPerDay: STANDARD_HOURS,
      holidayEveStandardHours: HOLIDAY_EVE_STANDARD,
      earlyLeaveHours: EARLY_LEAVE_HOURS
    },
    summary: {
      dateRange,
      totalRecords: uniqueRecords.length,
      workDays,
      publicOutDays,
      businessTripDays,
      leaveDays,
      totalActiveDays,
      workHours: totalWorkHours.toFixed(2),
      publicOutHours: totalPublicOutHours.toFixed(2),
      businessTripHours: totalBusinessTripHours.toFixed(2),
      leaveHours: totalLeaveHours.toFixed(2),
      grandTotalHours: grandTotal.toFixed(2),
      avgHoursPerDay: avgHours.toFixed(2),
      expectedHours: totalExpectedHours.toFixed(2),
      totalSurplus: totalSurplus.toFixed(2),
      totalDeficit: totalDeficit.toFixed(2),
      netSurplus: netSurplus.toFixed(2),
      holidayEveDays: holidayEveDays
    },
    records: dailyDetails
  };

})(INJECTED_CONFIG);
