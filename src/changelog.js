/**
 * Shared changelog loader and renderer.
 * Source of truth: CHANGELOG.md
 */
(function initChangelog(global) {
  const CHANGELOG_PATH = 'CHANGELOG.md';
  let cachedEntries = null;

  function getExtensionUrl(path) {
    if (global.chrome && chrome.runtime && chrome.runtime.getURL) {
      return chrome.runtime.getURL(path);
    }
    return path;
  }

  async function loadMarkdown() {
    const response = await fetch(getExtensionUrl(CHANGELOG_PATH), { cache: 'no-cache' });
    if (!response.ok) {
      throw new Error(`更新日志读取失败: ${response.status}`);
    }
    return response.text();
  }

  function parseChangelog(markdown) {
    const entries = [];
    let current = null;

    markdown.split(/\r?\n/).forEach(line => {
      const heading = line.match(/^##\s+(.+?)\s*$/);
      if (heading) {
        const title = heading[1].trim();
        const versionMatch = title.match(/^v?([0-9]+(?:\.[0-9]+)*)(?:\s*\(([^)]+)\))?/);
        current = {
          version: versionMatch ? versionMatch[1] : title,
          date: versionMatch && versionMatch[2] ? versionMatch[2] : '',
          title,
          items: []
        };
        entries.push(current);
        return;
      }

      const item = line.match(/^\s*[-*]\s+(.+?)\s*$/);
      if (current && item) {
        current.items.push(item[1]);
      }
    });

    return entries;
  }

  async function loadEntries() {
    if (cachedEntries) return cachedEntries;
    const markdown = await loadMarkdown();
    cachedEntries = parseChangelog(markdown);
    return cachedEntries;
  }

  function getCurrentVersion() {
    if (global.chrome && chrome.runtime && chrome.runtime.getManifest) {
      return chrome.runtime.getManifest().version;
    }
    return '--';
  }

  function renderEntries(container, entries, options = {}) {
    const {
      emptyText = '暂无更新日志',
      headingTag = 'h2',
      sectionClass = 'changelog-entry',
      headingClass = 'changelog-version',
      listClass = 'changelog-items'
    } = options;

    container.textContent = '';

    if (!entries || entries.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = emptyText;
      container.appendChild(empty);
      return;
    }

    entries.forEach(entry => {
      const section = document.createElement('section');
      section.className = sectionClass;

      const heading = document.createElement(headingTag);
      heading.className = headingClass;
      heading.textContent = entry.date ? `v${entry.version} (${entry.date})` : entry.title;
      section.appendChild(heading);

      const list = document.createElement('ul');
      list.className = listClass;
      entry.items.forEach(text => {
        const listItem = document.createElement('li');
        listItem.textContent = text;
        list.appendChild(listItem);
      });
      section.appendChild(list);

      container.appendChild(section);
    });
  }

  global.ITALENT_ATTENDANCE_CHANGELOG = {
    loadEntries,
    parseChangelog,
    renderEntries,
    getCurrentVersion
  };
})(globalThis);
