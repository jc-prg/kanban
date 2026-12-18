// ---- Today: Quick access tile (TODAY_TILES.quickaccess) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Quick access ----
// Entries live in the Today config (`widgets.quickaccess`); fetched icons are stored on the server
// (features/today/backend/router.js, content-addressed → cached by the browser for good).

const _TODAY_QA_SIZES = ['s', 'm', 'l'];

/** Entries always shown and the ones behind "Show more"; `visible` 0 (or unset) = all. Pure. */
function _todayQaSplit(items, visible) {
  const list = Array.isArray(items) ? items : [];
  const n = Number(visible) > 0 ? Number(visible) : list.length;
  return { shown: list.slice(0, n), more: list.slice(n) };
}

function _todayQaHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return String(url || ''); }
}

/** Icon markup of an entry: stored image, emoji, or the first letter of the title. Pure. */
function _todayQaIconHtml(item) {
  const icon = item?.icon;
  if (icon?.type === 'image' && icon.file) return `<img class="today-qa-img${icon.invertDark ? ' today-qa-img--invert' : ''}" src="${BASE_PATH}/api/today/quickaccess/icon/${encodeURIComponent(icon.file)}" alt="" loading="lazy" draggable="false">`;
  if (icon?.type === 'emoji' && icon.value) return `<span class="today-qa-emoji">${escHtml(icon.value)}</span>`;
  return _todayQaLetterHtml(item);
}

function _todayQaLetterHtml(item) {
  const t = (item?.title || _todayQaHost(item?.url)).trim();
  return `<span class="today-qa-letter">${escHtml((Array.from(t)[0] || '?').toUpperCase())}</span>`;
}

/**
 * Icon in its wrapper: app icons stand alone (`--img`), emojis and the letter fallback sit in a
 * framed area (`--box`). Pure.
 */
function _todayQaIconBoxHtml(item) {
  const img = item?.icon?.type === 'image' && item.icon.file;
  return `<span class="today-qa-icon today-qa-icon--${img ? 'img' : 'box'}">${_todayQaIconHtml(item)}</span>`;
}

function _todayQaItemHtml(item) {
  const title = item.title || _todayQaHost(item.url);
  return `<a class="today-qa-item" href="${escHtml(safeLink(item.url) || '#')}" target="_blank" rel="noopener noreferrer" title="${escHtml(`${title} — ${item.url}`)}" data-qa="${escHtml(item.id)}">
      ${_todayQaIconBoxHtml(item)}
      <span class="today-qa-title">${escHtml(title)}</span></a>`;
}

/** Stored icon missing / broken → first letter (no inline onerror: CSP script-src-attr 'none'). */
function _todayQaImgFallback(root, items) {
  for (const img of root.querySelectorAll('img')) {
    img.addEventListener('error', () => {
      const item = items.find(i => i.id === img.closest('[data-qa]')?.dataset.qa);
      img.parentElement?.classList.replace('today-qa-icon--img', 'today-qa-icon--box');
      img.outerHTML = _todayQaLetterHtml(item);
    }, { once: true });
  }
}

/** "Show more" expanded; per browser. */
function _todayQaMore() {
  try { return localStorage.getItem('today-qa-more') === '1'; } catch { return false; }
}

function _todayRenderQuickAccess(body, data, el) {
  const { items, size, visible, showTitles } = _todayQaCfg({ widgets: { quickaccess: data } });
  _todaySetCount(el, items.length);
  if (!items.length) {
    body.innerHTML = `<div class="today-qa-empty"><p class="dashboard-empty">No links yet.</p>
      <button class="btn" type="button" data-qa-setup>Add links</button></div>`;
    body.querySelector('[data-qa-setup]').addEventListener('click', () => _todayOpenWidgetSettings('quickaccess'));
    return;
  }
  const { shown, more } = _todayQaSplit(items, visible);
  const open = _todayQaMore();
  body.innerHTML = `<div class="today-qa today-qa--${size}${showTitles ? '' : ' today-qa--notitles'}">${shown.map(_todayQaItemHtml).join('')}${
      more.length ? `<div class="today-qa-more"${open ? '' : ' hidden'}>${more.map(_todayQaItemHtml).join('')}</div>` : ''}</div>
    ${more.length ? `<button class="today-qa-toggle" type="button" aria-expanded="${open}">${open ? 'Show less' : `Show more … (${more.length})`}</button>` : ''}`;
  _todayQaImgFallback(body, items);
  body.querySelector('.today-qa-toggle')?.addEventListener('click', () => {
    try { localStorage.setItem('today-qa-more', open ? '0' : '1'); } catch { /* ignore */ }
    _todayRenderQuickAccess(body, data, el);
    _todayScheduleFit();
  });
}

/** Settings → Today with the widget's row expanded (from a tile action). */
function _todayOpenWidgetSettings(id) {
  _todayExpandWidget = id;
  if (typeof window.openSettingsDialog === 'function') window.openSettingsDialog('todaySection');
}

// ---- Tile ----

TODAY_TILES.quickaccess = {
  title: 'Quick access',
  desc: 'Direct links to web apps and pages — app icon or emoji',
  settings: true,
  load: () => Promise.resolve(_todayCfg?.widgets?.quickaccess || {}),
  render: _todayRenderQuickAccess,
  actions: () => [{ icon: SVGICONS.settings(12, 12), title: 'Edit entries', run: () => _todayOpenWidgetSettings('quickaccess') }],
};
