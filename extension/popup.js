/**
 * iTalent 出勤统计 - Popup Script
 * 弹出窗口交互逻辑
 */

// DOM 元素
const startBtn = document.getElementById('startBtn');
const statusText = document.getElementById('statusText');
const resultCard = document.getElementById('resultCard');
const settingsCard = document.getElementById('settingsCard');
const standardHoursInput = document.getElementById('standardHours');
const earlyLeaveHoursInput = document.getElementById('earlyLeaveHours');
const includeTodayCheckbox = document.getElementById('includeToday');
const copyBtn = document.getElementById('copyBtn');
const startBtnContent = startBtn.innerHTML;

// 结果显示元素
const totalHoursEl = document.getElementById('totalHours');
const workDaysEl = document.getElementById('workDays');
const expectedHoursEl = document.getElementById('expectedHours');
const netSurplusEl = document.getElementById('netSurplus');
const detailListEl = document.getElementById('detailList');

// 存储统计结果
let lastResult = null;

// 初始化：加载保存的设置
document.addEventListener('DOMContentLoaded', async () => {
  try {
    const saved = await chrome.storage.local.get(['standardHours', 'earlyLeaveHours', 'includeToday']);
    if (saved.standardHours !== undefined) standardHoursInput.value = saved.standardHours;
    if (saved.earlyLeaveHours !== undefined) earlyLeaveHoursInput.value = saved.earlyLeaveHours;
    includeTodayCheckbox.checked = saved.includeToday === true;
  } catch (e) {
    console.log('加载设置失败:', e);
  }
});

[standardHoursInput, earlyLeaveHoursInput].forEach(input => {
  input.addEventListener('input', saveSettings);
});
includeTodayCheckbox.addEventListener('change', saveSettings);

// 保存设置
async function saveSettings() {
  try {
    await chrome.storage.local.set({
      standardHours: getNumberInputValue(standardHoursInput, 9),
      earlyLeaveHours: getNumberInputValue(earlyLeaveHoursInput, 2),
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

// 隐藏状态
function hideStatus() {
  statusText.classList.add('hidden');
}

// 开始统计
startBtn.addEventListener('click', async () => {
  // 保存设置
  await saveSettings();

  // 获取配置
  const config = {
    standardHours: getNumberInputValue(standardHoursInput, 9),
    earlyLeaveHours: getNumberInputValue(earlyLeaveHoursInput, 2),
    includeToday: includeTodayCheckbox.checked
  };

  // 更新按钮状态
  startBtn.disabled = true;
  startBtn.innerHTML = '<span class="loading"></span>正在统计...';
  hideStatus();
  resultCard.classList.remove('show');

  try {
    // 获取当前标签页
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // 检查是否在 iTalent 页面
    if (!tab.url || !isAllowedITalentUrl(tab.url)) {
      showStatus('请先打开 iTalent 出勤页面', 'error');
      return;
    }

    // 注入并执行脚本
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: executeAttendanceStats,
      args: [config]
    });

    if (results && results[0] && results[0].result) {
      const result = results[0].result;

      // 检查是否有缺失列错误
      if (result.error === 'MISSING_COLUMNS') {
        const missingCols = result.missing.join('、');
        showStatus(`请在 iTalent 表格中显示以下列：${missingCols}`, 'error');
      } else {
        lastResult = result;
        displayResult(lastResult);
        showStatus('统计完成', 'success');
      }
    } else {
      showStatus('统计失败，请确保在出勤页面', 'error');
    }

  } catch (error) {
    console.error('统计错误:', error);
    showStatus(`错误: ${error.message}`, 'error');
  } finally {
    // 恢复按钮状态
    startBtn.disabled = false;
    startBtn.innerHTML = startBtnContent;
  }
});

// 小时转换为 "Xh Ym" 格式
function formatHoursToHM(hours) {
  const absHours = Math.abs(hours);
  const h = Math.floor(absHours);
  const m = Math.round((absHours - h) * 60);
  if (h > 0 && m > 0) {
    return `${h}h${m}m`;
  } else if (h > 0) {
    return `${h}h`;
  } else {
    return `${m}m`;
  }
}

// 显示结果
function displayResult(result) {
  const { summary, records } = result;

  // 更新统计数字
  totalHoursEl.textContent = `${summary.grandTotalHours}h`;
  workDaysEl.textContent = `${summary.totalActiveDays}天`;
  expectedHoursEl.textContent = `${summary.expectedHours}h`;

  const netSurplus = parseFloat(summary.netSurplus);
  const sign = netSurplus >= 0 ? '+' : '-';
  const hmFormat = formatHoursToHM(netSurplus);
  netSurplusEl.textContent = `${sign}${hmFormat}`;
  netSurplusEl.className = `stat-value ${netSurplus >= 0 ? 'positive' : 'negative'}`;

  // 更新净富余卡片样式
  const surplusCard = document.getElementById('surplusCard');
  surplusCard.className = `stat-card ${netSurplus >= 0 ? 'positive' : 'negative'}`;

  // 标签类型映射
  function getTagClass(tag) {
    const tagMap = {
      '公出': 'tag-public-out',
      '补签': 'tag-sign-fix',
      '出差': 'tag-business-trip',
      '加班': 'tag-overtime',
      '年假': 'tag-leave',
      '事假': 'tag-leave',
      '病假': 'tag-leave',
      '调休': 'tag-leave',
      '婚假': 'tag-leave',
      '产假': 'tag-leave',
      '陪产假': 'tag-leave',
      '丧假': 'tag-leave',
      '哺乳假': 'tag-leave',
      '工伤假': 'tag-leave',
      '请假': 'tag-leave'
    };
    return tagMap[tag] || 'tag-holiday';
  }

  // 更新明细列表
  detailListEl.innerHTML = '';
  records.forEach(r => {
    const item = document.createElement('div');
    item.className = 'detail-item';

    let hoursInfo = `${r.dailyTotal.toFixed(2)}h`;

    // 节假日前标签
    let tagsHtml = '';
    if (r.holidayEve) {
      tagsHtml += `<span class="tag tag-holiday">${r.holidayEve}</span>`;
    }

    // 出勤类型标签
    if (r.tags && r.tags.length > 0) {
      r.tags.forEach(tag => {
        tagsHtml += `<span class="tag ${getTagClass(tag)}">${tag}</span>`;
      });
    }

    let surplusInfo = '';
    if (r.surplus > 0) {
      surplusInfo = `<span class="tag tag-positive">+${r.surplus.toFixed(2)}</span>`;
    } else if (r.deficit > 0) {
      surplusInfo = `<span class="tag tag-negative">-${r.deficit.toFixed(2)}</span>`;
    }

    item.innerHTML = `
      <span class="detail-date">${r.date} ${r.weekday}${tagsHtml}</span>
      <span class="detail-hours">${hoursInfo}${surplusInfo}</span>
    `;

    detailListEl.appendChild(item);
  });

  // 显示结果卡片
  resultCard.classList.add('show');
}

// 复制报告
copyBtn.addEventListener('click', () => {
  if (!lastResult) return;

  const { summary, records, config } = lastResult;

  let report = `出勤统计报告
=====================================
统计周期: ${summary.dateRange}
出勤天数: ${summary.totalActiveDays} 天

打卡出勤: ${summary.workDays} 天 / ${summary.workHours} 小时
公出:     ${summary.publicOutDays} 天 / ${summary.publicOutHours} 小时
出差:     ${summary.businessTripDays} 天 / ${summary.businessTripHours} 小时
总工时:   ${summary.grandTotalHours} 小时

标准工时: ${config.standardHoursPerDay} 小时/天
统计今天: ${config.includeToday ? '是' : '否'}
应工时:   ${summary.expectedHours} 小时
净富余:   ${parseFloat(summary.netSurplus) >= 0 ? '+' : ''}${summary.netSurplus} 小时
=====================================
每日明细:
`;

  records.forEach(r => {
    let line = `${r.date} ${r.weekday}: ${r.dailyTotal.toFixed(2)}h`;
    if (r.holidayEve) line += ` [${r.holidayEve}]`;
    if (r.surplus > 0) line += ` +${r.surplus.toFixed(2)}`;
    else if (r.deficit > 0) line += ` -${r.deficit.toFixed(2)}`;
    report += line + '\n';
  });

  navigator.clipboard.writeText(report).then(() => {
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
    </svg>已复制`;
    setTimeout(() => {
      copyBtn.innerHTML = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/>
      </svg>复制报告`;
    }, 2000);
  });
});

// ========== 注入到页面执行的统计函数 ==========
async function executeAttendanceStats(config) {
  const STANDARD_HOURS = config.standardHours || 9;
  const EARLY_LEAVE_HOURS = config.earlyLeaveHours || 2;
  const INCLUDE_TODAY = config.includeToday === true;
  const HOLIDAY_EVE_STANDARD = STANDARD_HOURS - EARLY_LEAVE_HOURS;

  const HOLIDAY_EVES = {
    '2024-12-31': '元旦前', '2025-01-27': '春节前', '2025-04-03': '清明节前',
    '2025-04-30': '劳动节前', '2025-05-30': '端午节前', '2025-09-30': '国庆节前',
    '2025-10-05': '中秋节前', '2025-12-31': '元旦前', '2026-02-14': '春节前',
    '2026-04-03': '清明节前', '2026-04-30': '劳动节前', '2026-06-18': '端午节前',
    '2026-09-24': '中秋节前', '2026-09-30': '国庆节前',
  };

  function isHolidayEve(dateStr) { return HOLIDAY_EVES[dateStr] || null; }
  function getDailyStandardHours(dateStr) { return isHolidayEve(dateStr) ? HOLIDAY_EVE_STANDARD : STANDARD_HOURS; }
  function getTodayDateString() {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const delay = ms => new Promise(r => setTimeout(r, ms));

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
      const workHoursCell = getColValue('工作时长');
      const workHoursMatch = workHoursCell.match(/(\d+\.?\d*)/);
      const workHours = workHoursMatch ? parseFloat(workHoursMatch[1]) : 0;

      // 提取首卡末卡时间
      const firstCard = getColValue('原始首卡时间') || '--';
      const lastCard = getColValue('原始末卡时间') || '--';

      // 提取补签状态
      const signStatus = getColValue('补签状态');
      const hasSignFix = signStatus === '通过';

      // 提取备注
      const remark = getColValue('备注');

      // 解析出勤类型标签
      const tags = [];

      // 公出
      let publicOutHours = 0;
      let publicOutTime = null;
      const publicOutMatch = remark.match(/公出\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
      if (publicOutMatch) {
        let poTimes = [];
        publicOutMatch.forEach(po => {
          const tm = po.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
          if (tm) {
            const [sh, sm] = tm[1].split(':').map(Number);
            const [eh, em] = tm[2].split(':').map(Number);
            publicOutHours += (eh * 60 + em - sh * 60 - sm) / 60;
            poTimes.push(`${tm[1]}-${tm[2]}`);
          }
        });
        publicOutTime = poTimes.join(', ');
        tags.push('公出');
      }

      // 出差时长
      let businessTripHours = 0;
      let businessTripTime = null;
      const businessTripMatch = remark.match(/出差\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
      if (businessTripMatch) {
        let btTimes = [];
        businessTripMatch.forEach(bt => {
          const tm = bt.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
          if (tm) {
            const [sh, sm] = tm[1].split(':').map(Number);
            const [eh, em] = tm[2].split(':').map(Number);
            businessTripHours += (eh * 60 + em - sh * 60 - sm) / 60;
            btTimes.push(`${tm[1]}-${tm[2]}`);
          }
        });
        businessTripTime = btTimes.join(', ');
        tags.push('出差');
      }

      // 补签（从补签状态列或备注中识别）
      if (hasSignFix || /补签.*\[已通过\]/.test(remark)) {
        tags.push('补签');
      }

      // 出差标签（无时间段的出差，仅当上面未匹配到带时间段的出差时）
      if (businessTripHours === 0 && /出差.*\[已通过\]/.test(remark)) {
        tags.push('出差');
      }

      // 请假（各种假期类型）
      const leaveMatch = remark.match(/(年假|事假|病假|调休|婚假|产假|陪产假|丧假|哺乳假|工伤假|请假).*\[已通过\]/);
      if (leaveMatch) {
        tags.push(leaveMatch[1]);
      }

      // 加班
      if (/加班.*\[已通过\]/.test(remark)) {
        tags.push('加班');
      }

      records.push({
        date,
        weekday,
        workHours,
        publicOutHours,
        publicOutTime,
        businessTripHours,
        businessTripTime,
        firstCard,
        lastCard,
        tags
      });
    });

    return records;
  }

  // 根据日期计算星期
  function getWeekday(dateStr) {
    const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const d = new Date(dateStr);
    return days[d.getDay()];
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
        let record = { date: dateMatch[1], weekday: dateMatch[2], workHours: 0, publicOutHours: 0, publicOutTime: null, businessTripHours: 0, businessTripTime: null, firstCard: '--', lastCard: '--', tags: [] };

        let dataLines = [];
        for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
          const nextLine = lines[j].trim();
          if (nextLine.match(/^\d{4}-\d{2}-\d{2}\s+星期/)) break;
          dataLines.push(nextLine);
        }

        const fullText = dataLines.join(' ');
        const hoursMatch = fullText.match(/(\d+\.\d{2})\s+(正常|异常)/);
        if (hoursMatch) record.workHours = parseFloat(hoursMatch[1]);

        const cardMatch = fullText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/g);
        if (cardMatch && cardMatch.length >= 2) { record.firstCard = cardMatch[0]; record.lastCard = cardMatch[1]; }

        const publicOutMatch = fullText.match(/公出\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
        if (publicOutMatch) {
          let totalPO = 0, poTimes = [];
          publicOutMatch.forEach(po => {
            const tm = po.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
            if (tm) {
              const [sh, sm] = tm[1].split(':').map(Number);
              const [eh, em] = tm[2].split(':').map(Number);
              totalPO += (eh * 60 + em - sh * 60 - sm) / 60;
              poTimes.push(`${tm[1]}-${tm[2]}`);
            }
          });
          record.publicOutHours = totalPO;
          record.publicOutTime = poTimes.join(', ');
          record.tags.push('公出');
        }

        // 出差时长
        const businessTripMatch = fullText.match(/出差\s*(\d{2}:\d{2})-(\d{2}:\d{2})\s*\[已通过\]/g);
        if (businessTripMatch) {
          let totalBT = 0, btTimes = [];
          businessTripMatch.forEach(bt => {
            const tm = bt.match(/(\d{2}:\d{2})-(\d{2}:\d{2})/);
            if (tm) {
              const [sh, sm] = tm[1].split(':').map(Number);
              const [eh, em] = tm[2].split(':').map(Number);
              totalBT += (eh * 60 + em - sh * 60 - sm) / 60;
              btTimes.push(`${tm[1]}-${tm[2]}`);
            }
          });
          record.businessTripHours = totalBT;
          record.businessTripTime = btTimes.join(', ');
          record.tags.push('出差');
        }

        // 补签
        if (/补签.*\[已通过\]/.test(fullText) || /通过/.test(fullText)) {
          record.tags.push('补签');
        }

        // 出差标签（无时间段的出差，仅当上面未匹配到带时间段的出差时）
        if (record.businessTripHours === 0 && /出差.*\[已通过\]/.test(fullText)) {
          record.tags.push('出差');
        }

        // 请假
        const leaveMatch = fullText.match(/(年假|事假|病假|调休|婚假|产假|陪产假|丧假|哺乳假|工伤假|请假).*\[已通过\]/);
        if (leaveMatch) {
          record.tags.push(leaveMatch[1]);
        }

        // 加班
        if (/加班.*\[已通过\]/.test(fullText)) {
          record.tags.push('加班');
        }

        records.push(record);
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

  const totalRecords = getTotalRecords();
  const totalPages = getTotalPages();
  const fixedTable = getFixedDataTable();
  const useVirtualScroll = totalPages === 1 && totalRecords > 20 && fixedTable;

  const allRecordsMap = new Map();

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

  const todayDate = getTodayDateString();
  const uniqueRecords = Array.from(allRecordsMap.values())
    .filter(r => INCLUDE_TODAY || r.date !== todayDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  const totalWorkHours = uniqueRecords.reduce((s, r) => s + r.workHours, 0);
  const totalPublicOutHours = uniqueRecords.reduce((s, r) => s + r.publicOutHours, 0);
  const totalBusinessTripHours = uniqueRecords.reduce((s, r) => s + (r.businessTripHours || 0), 0);
  const grandTotal = totalWorkHours + totalPublicOutHours + totalBusinessTripHours;
  const workDays = uniqueRecords.filter(r => r.workHours > 0).length;
  const publicOutDays = uniqueRecords.filter(r => r.publicOutHours > 0).length;
  const businessTripDays = uniqueRecords.filter(r => (r.businessTripHours || 0) > 0).length;
  const totalActiveDays = uniqueRecords.filter(r => r.workHours > 0 || r.publicOutHours > 0 || (r.businessTripHours || 0) > 0).length;
  const avgHours = totalActiveDays > 0 ? grandTotal / totalActiveDays : 0;
  const dateRange = uniqueRecords.length > 0 ? `${uniqueRecords[0].date} ~ ${uniqueRecords[uniqueRecords.length - 1].date}` : '无数据';

  let totalSurplus = 0, totalDeficit = 0, totalExpectedHours = 0;
  const dailyDetails = [];
  let holidayEveDays = [];

  uniqueRecords.forEach(r => {
    const dailyTotal = r.workHours + r.publicOutHours + (r.businessTripHours || 0);
    if (dailyTotal > 0) {
      const holidayEve = isHolidayEve(r.date);
      const dailyStandard = getDailyStandardHours(r.date);
      const diff = dailyTotal - dailyStandard;
      const surplus = diff >= 0 ? diff : 0;
      const deficit = diff < 0 ? Math.abs(diff) : 0;
      totalSurplus += surplus; totalDeficit += deficit; totalExpectedHours += dailyStandard;
      if (holidayEve) holidayEveDays.push({ date: r.date, name: holidayEve });
      dailyDetails.push({ ...r, dailyTotal, dailyStandard, holidayEve, surplus, deficit });
    }
  });

  const netSurplus = totalSurplus - totalDeficit;

  return {
    config: {
      standardHoursPerDay: STANDARD_HOURS,
      holidayEveStandardHours: HOLIDAY_EVE_STANDARD,
      earlyLeaveHours: EARLY_LEAVE_HOURS,
      includeToday: INCLUDE_TODAY
    },
    summary: {
      dateRange, totalRecords: uniqueRecords.length, workDays, publicOutDays, businessTripDays, totalActiveDays,
      workHours: totalWorkHours.toFixed(2), publicOutHours: totalPublicOutHours.toFixed(2),
      businessTripHours: totalBusinessTripHours.toFixed(2),
      grandTotalHours: grandTotal.toFixed(2), avgHoursPerDay: avgHours.toFixed(2),
      expectedHours: totalExpectedHours.toFixed(2), totalSurplus: totalSurplus.toFixed(2),
      totalDeficit: totalDeficit.toFixed(2), netSurplus: netSurplus.toFixed(2), holidayEveDays
    },
    records: dailyDetails
  };
}
