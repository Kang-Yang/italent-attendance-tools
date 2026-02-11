/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  iTalent 出勤时长统计脚本 v3.3（含公出 + 虚拟滚动 + 富余时间 + 节假日）
 *
 *  使用方法：
 *  1. 登录 iTalent 系统，进入「我的出勤」页面
 *  2. 选择要统计的月份（通过页面上的日期筛选器）
 *  3. 打开浏览器开发者工具（F12）
 *  4. 切换到 Console（控制台）标签
 *  5. 复制粘贴此脚本并按 Enter 执行
 *
 *  支持：
 *  - 分页模式（15条/页等）
 *  - 虚拟滚动模式（60条/页等大页面）
 *  - 打卡工时 + 公出工时统计
 *  - 富余时间计算（基于标准工时）
 *  - 节假日前提前下班规则（标准工时减少2小时）
 * ═══════════════════════════════════════════════════════════════════════════
 */

(async function iTalentAttendanceStats() {
  // ========== 配置 ==========
  const STANDARD_HOURS = 9;           // 标准工时（小时/天）
  const EARLY_LEAVE_HOURS = 2;        // 节假日前可提前下班小时数
  const HOLIDAY_EVE_STANDARD = STANDARD_HOURS - EARLY_LEAVE_HOURS; // 节前标准工时 = 7小时

  // ========== 2026年节假日前一天（可提前下班的日期） ==========
  // 数据来源: https://www.china-briefing.com/news/china-2026-public-holiday-schedule/
  const HOLIDAY_EVES_2026 = {
    '2025-12-31': '元旦前',      // 元旦假期 1月1-3日
    '2026-02-14': '春节前',      // 春节假期 2月15-23日（注：2月14日是调休上班日）
    '2026-04-03': '清明节前',    // 清明假期 4月4-6日
    '2026-04-30': '劳动节前',    // 劳动节假期 5月1-5日
    '2026-06-18': '端午节前',    // 端午假期 6月19-21日
    '2026-09-24': '中秋节前',    // 中秋假期 9月25-27日
    '2026-09-30': '国庆节前',    // 国庆假期 10月1-7日
  };

  // ========== 2025年节假日前一天 ==========
  const HOLIDAY_EVES_2025 = {
    '2024-12-31': '元旦前',
    '2025-01-27': '春节前',      // 春节假期 1月28日-2月4日
    '2025-04-03': '清明节前',    // 清明假期 4月4-6日
    '2025-04-30': '劳动节前',    // 劳动节假期 5月1-5日
    '2025-05-30': '端午节前',    // 端午假期 5月31日-6月2日
    '2025-10-05': '中秋节前',    // 中秋+国庆 10月1-8日（合并）
    '2025-09-30': '国庆节前',
  };

  // 合并所有年份
  const HOLIDAY_EVES = { ...HOLIDAY_EVES_2025, ...HOLIDAY_EVES_2026 };

  // 检查是否为节假日前一天
  function isHolidayEve(dateStr) {
    return HOLIDAY_EVES[dateStr] || null;
  }

  // 获取当天标准工时
  function getDailyStandardHours(dateStr) {
    return isHolidayEve(dateStr) ? HOLIDAY_EVE_STANDARD : STANDARD_HOURS;
  }

  console.log('🔄 开始统计出勤数据（含公出 + 富余时间 + 节假日规则）...\n');

  const delay = ms => new Promise(r => setTimeout(r, ms));

  // ========== 数据提取函数（打卡 + 公出） ==========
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
          firstCard: '--',
          lastCard: '--'
        };

        // 收集后续行数据
        let dataLines = [];
        for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
          const nextLine = lines[j].trim();
          if (nextLine.match(/^\d{4}-\d{2}-\d{2}\s+星期/)) break;
          dataLines.push(nextLine);
        }

        const fullText = dataLines.join(' ');

        // 提取打卡工时
        const hoursMatch = fullText.match(/(\d+\.\d{2})\s+(正常|异常)/);
        if (hoursMatch) {
          record.workHours = parseFloat(hoursMatch[1]);
        }

        // 提取打卡时间
        const cardMatch = fullText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/g);
        if (cardMatch && cardMatch.length >= 2) {
          record.firstCard = cardMatch[0];
          record.lastCard = cardMatch[1];
        }

        // 提取公出时长（支持多段公出）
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

        records.push(record);
      }
    }
    return records;
  }

  // ========== 分页控制函数 ==========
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

  // ========== 虚拟滚动控制函数 ==========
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

  // 判断使用哪种模式
  const useVirtualScroll = totalPages === 1 && totalRecords > 20 && fixedTable;

  console.log(`📊 检测到 ${totalRecords} 条记录，${totalPages} 页`);
  console.log(`📋 模式: ${useVirtualScroll ? '虚拟滚动' : '分页'}\n`);

  const allRecordsMap = new Map();

  if (useVirtualScroll) {
    // ========== 虚拟滚动模式 ==========
    console.log('🔄 使用虚拟滚动模式收集数据...');

    // 强力滚动到最顶部（增加迭代次数和力度）
    for (let i = 0; i < 80; i++) {
      simulateWheel(fixedTable, -800);
      await delay(20);
    }
    await delay(800);

    // 收集顶部数据
    extractVisibleData().forEach(r => allRecordsMap.set(r.date, r));
    console.log(`  ✓ 顶部数据: ${allRecordsMap.size} 条`);

    // 逐步向下滚动（减小步长，增加迭代次数）
    let prevSize = 0;
    let noChangeCount = 0;

    for (let scroll = 0; scroll < 150; scroll++) {
      simulateWheel(fixedTable, 80);
      await delay(60);

      extractVisibleData().forEach(r => {
        if (!allRecordsMap.has(r.date)) {
          allRecordsMap.set(r.date, r);
        }
      });

      if (allRecordsMap.size === prevSize) {
        noChangeCount++;
        if (noChangeCount > 15) break;
      } else {
        noChangeCount = 0;
        prevSize = allRecordsMap.size;
      }
    }

    // 最后再滚动一次到底部确保收集完整
    for (let i = 0; i < 30; i++) {
      simulateWheel(fixedTable, 500);
      await delay(30);
    }
    await delay(300);
    extractVisibleData().forEach(r => {
      if (!allRecordsMap.has(r.date)) allRecordsMap.set(r.date, r);
    });

    console.log(`  ✓ 滚动完成: ${allRecordsMap.size} 条`);

  } else {
    // ========== 分页模式（每页内部可能也是虚拟滚动表格） ==========
    console.log('🔄 使用分页模式收集数据...');

    // 页内滚动收集函数
    const scrollAndCollect = async (pageNum) => {
      if (fixedTable) {
        // 滚动到顶部
        for (let i = 0; i < 30; i++) {
          simulateWheel(fixedTable, -500);
          await delay(15);
        }
        await delay(300);
      }

      // 收集当前可见数据
      extractVisibleData().forEach(r => {
        if (!allRecordsMap.has(r.date)) allRecordsMap.set(r.date, r);
      });

      if (fixedTable) {
        // 滚动收集页内所有数据
        let prevSize = allRecordsMap.size;
        let noChangeCount = 0;
        for (let scroll = 0; scroll < 80; scroll++) {
          simulateWheel(fixedTable, 60);
          await delay(40);
          extractVisibleData().forEach(r => {
            if (!allRecordsMap.has(r.date)) allRecordsMap.set(r.date, r);
          });

          if (allRecordsMap.size === prevSize) {
            noChangeCount++;
            if (noChangeCount > 8) break;
          } else {
            noChangeCount = 0;
            prevSize = allRecordsMap.size;
          }
        }
      }

      console.log(`  ✓ 第 ${pageNum} 页完成，累计: ${allRecordsMap.size} 条`);
    };

    // 回到第一页
    clickFirstPage();
    await delay(1000);
    await scrollAndCollect(1);

    // 翻页收集剩余数据
    for (let page = 2; page <= totalPages; page++) {
      if (clickNextPage()) {
        await delay(1200);
        await scrollAndCollect(page);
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
  const grandTotal = totalWorkHours + totalPublicOutHours + totalBusinessTripHours;

  const workDays = uniqueRecords.filter(r => r.workHours > 0).length;
  const publicOutDays = uniqueRecords.filter(r => r.publicOutHours > 0).length;
  const businessTripDays = uniqueRecords.filter(r => r.businessTripHours > 0).length;
  const totalActiveDays = uniqueRecords.filter(r => r.workHours > 0 || r.publicOutHours > 0 || r.businessTripHours > 0).length;

  const avgHours = totalActiveDays > 0 ? grandTotal / totalActiveDays : 0;

  const dateRange = uniqueRecords.length > 0
    ? `${uniqueRecords[0].date} ~ ${uniqueRecords[uniqueRecords.length - 1].date}`
    : '无数据';

  // ========== 富余时间计算（含节假日规则） ==========
  let totalSurplus = 0;
  let totalDeficit = 0;
  let totalExpectedHours = 0;
  const dailyDetails = [];
  let holidayEveDays = [];

  uniqueRecords.forEach(r => {
    const dailyTotal = r.workHours + r.publicOutHours + r.businessTripHours;
    if (dailyTotal > 0) {
      const holidayEve = isHolidayEve(r.date);
      const dailyStandard = getDailyStandardHours(r.date);
      const diff = dailyTotal - dailyStandard;
      const surplus = diff >= 0 ? diff : 0;
      const deficit = diff < 0 ? Math.abs(diff) : 0;

      totalSurplus += surplus;
      totalDeficit += deficit;
      totalExpectedHours += dailyStandard;

      if (holidayEve) {
        holidayEveDays.push({ date: r.date, name: holidayEve });
      }

      dailyDetails.push({
        ...r,
        dailyTotal,
        dailyStandard,
        holidayEve,
        surplus,
        deficit
      });
    }
  });

  const netSurplus = totalSurplus - totalDeficit;

  // ========== 输出报告 ==========
  console.log('\n');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('      📊 出勤时长统计报告（含公出 + 富余时间 + 节假日）');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`  统计周期:       ${dateRange}`);
  console.log(`  总记录天数:     ${uniqueRecords.length} 天`);
  console.log('───────────────────────────────────────────────────────────────');
  console.log(`  🏢 打卡出勤:    ${workDays} 天    →   ${totalWorkHours.toFixed(2)} 小时`);
  console.log(`  🚗 公出:        ${publicOutDays} 天    →   ${totalPublicOutHours.toFixed(2)} 小时`);
  console.log(`  ✈️  出差:        ${businessTripDays} 天    →   ${totalBusinessTripHours.toFixed(2)} 小时`);
  console.log(`  📅 实际工作:    ${totalActiveDays} 天`);
  console.log('───────────────────────────────────────────────────────────────');
  console.log(`  📌 总工作时长:  ${grandTotal.toFixed(2)} 小时`);
  console.log(`  📌 日均时长:    ${avgHours.toFixed(2)} 小时`);
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`  ⏱️  富余时间统计`);
  console.log(`      标准工时: ${STANDARD_HOURS}小时/天，节假日前: ${HOLIDAY_EVE_STANDARD}小时/天`);
  console.log('───────────────────────────────────────────────────────────────');

  if (holidayEveDays.length > 0) {
    console.log(`  🎉 本期节假日前工作日（标准${HOLIDAY_EVE_STANDARD}小时）:`);
    holidayEveDays.forEach(h => {
      console.log(`      ${h.date} - ${h.name}`);
    });
    console.log('───────────────────────────────────────────────────────────────');
  }

  console.log(`  应工作时长:     ${totalExpectedHours.toFixed(2)} 小时`);
  console.log(`  实际工作时长:   ${grandTotal.toFixed(2)} 小时`);
  console.log('───────────────────────────────────────────────────────────────');
  console.log(`  📈 累计富余:    +${totalSurplus.toFixed(2)} 小时`);
  console.log(`  📉 累计欠缺:    -${totalDeficit.toFixed(2)} 小时`);
  console.log(`  ✨ 净富余:      ${netSurplus >= 0 ? '+' : ''}${netSurplus.toFixed(2)} 小时`);
  console.log('───────────────────────────────────────────────────────────────');
  console.log('  📋 每日明细:');

  dailyDetails.forEach(r => {
    let detail = `     ${r.date} ${r.weekday}: `;
    let typeTag = '';

    if (r.workHours > 0 && (r.publicOutHours > 0 || r.businessTripHours > 0)) {
      typeTag = '(混合)';
      detail += `${r.dailyTotal.toFixed(2)}h ${typeTag}`;
    } else if (r.workHours > 0) {
      const cardInfo = r.firstCard !== '--'
        ? `[${r.firstCard.split(' ')[1]}-${r.lastCard.split(' ')[1]}]`
        : '';
      detail += `${r.dailyTotal.toFixed(2)}h ${cardInfo}`;
    } else if (r.businessTripHours > 0) {
      typeTag = '(出差)';
      detail += `${r.dailyTotal.toFixed(2)}h ${typeTag}`;
    } else {
      typeTag = '(公出)';
      detail += `${r.dailyTotal.toFixed(2)}h ${typeTag}`;
    }

    // 节假日前标记
    if (r.holidayEve) {
      detail += ` 🎉${r.holidayEve}`;
    }

    // 富余/欠缺标记
    if (r.surplus > 0) {
      detail += ` → +${r.surplus.toFixed(2)}h`;
    } else if (r.deficit > 0) {
      detail += ` → -${r.deficit.toFixed(2)}h ⚠️`;
    }

    console.log(detail);
  });

  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  ⚙️ 统计完成！赞美万机神，知识即力量！');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // 返回数据对象（可用于进一步处理）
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
      totalActiveDays,
      workHours: totalWorkHours.toFixed(2),
      publicOutHours: totalPublicOutHours.toFixed(2),
      businessTripHours: totalBusinessTripHours.toFixed(2),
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

})();
