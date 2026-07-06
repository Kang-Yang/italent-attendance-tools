document.addEventListener('DOMContentLoaded', async () => {
  const subtitle = document.getElementById('changelogSubtitle');
  const content = document.getElementById('changelogContent');
  const api = window.ITALENT_ATTENDANCE_CHANGELOG;

  if (!content || !api) return;

  if (subtitle) {
    subtitle.textContent = `iTalent 出勤统计扩展版本记录 · 当前 v${api.getCurrentVersion()}`;
  }

  try {
    const entries = await api.loadEntries();
    api.renderEntries(content, entries, {
      headingTag: 'h2',
      sectionClass: 'changelog-entry',
      headingClass: 'changelog-version',
      listClass: 'changelog-items'
    });
  } catch (error) {
    content.textContent = '';
    const message = document.createElement('p');
    message.className = 'error-message';
    message.textContent = error.message || '更新日志读取失败';
    content.appendChild(message);
  }
});
