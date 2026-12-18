// ---- Today: Applications (CV-App) tile (TODAY_TILES.cvapp) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- CV-App ----

// Status label colours of the CV-App (frontend/src/css/app.css .status-*)
const _TODAY_CV_STATUS = {
  'Research':       { bg: '#E0F2F1', color: '#00695C' },
  'Vorbereitung':   { bg: '#E3F2FD', color: '#1565C0' },
  'Versendet':      { bg: '#FFF8E1', color: '#E65100' },
  'Kandidatenpool': { bg: '#E8EAF6', color: '#283593' },
  'Gespräch':       { bg: '#F3E5F5', color: '#6A1B9A' },
  'Angebot':        { bg: '#E8F5E9', color: '#2E7D32' },
  'Absage':         { bg: '#FFEBEE', color: '#C62828' },
  'Keine Antwort':  { bg: '#F5F5F5', color: '#757575' },
  'Zurückgezogen':  { bg: '#ECEFF1', color: '#546E7A' },
  'Abgebrochen':    { bg: '#EFEBE9', color: '#5D4037' },
};

/** [{ status, count }] of a list of applications, in the CV-App's status order (unknown ones last). Pure. */
function _todayCvStatusCounts(apps) {
  const order = Object.keys(_TODAY_CV_STATUS);
  const rank  = s => { const i = order.indexOf(s); return i < 0 ? order.length : i; };
  const counts = new Map();
  for (const a of apps || []) counts.set(a.status, (counts.get(a.status) || 0) + 1);
  return [...counts].sort(([a], [b]) => rank(a) - rank(b) || String(a).localeCompare(String(b)))
    .map(([status, count]) => ({ status, count }));
}

function _todayCvBadge(status, count) {
  const c = _TODAY_CV_STATUS[status] || { bg: 'var(--surface2)', color: 'var(--text)' };
  return `<span class="today-cv-badge" style="background:${c.bg};color:${c.color}">${escHtml(status)}${count != null ? ` <b>${count}</b>` : ''}</span>`;
}

/** Status counter on top of the Applications tile — a toggle that filters the list by that status. */
function _todayCvFilterChip(status, count, filter) {
  const c  = _TODAY_CV_STATUS[status] || { bg: 'var(--surface2)', color: 'var(--text)' };
  const on = filter === status;
  const cls = `today-cv-badge today-cv-filter${on ? ' today-cv-filter--on' : filter ? ' today-cv-filter--off' : ''}`;
  return `<button class="${cls}" data-cv-status="${escHtml(status)}" style="background:${c.bg};color:${c.color}" aria-pressed="${on}"
    title="${on ? 'Show all' : `Show only ${escHtml(status)}`}">${escHtml(status)} <b>${count}</b></button>`;
}

/** Status filter of the Applications tile ('' = all); per browser. */
function _todayCvFilter() {
  try { return localStorage.getItem('today-cvapp-status') || ''; } catch { return ''; }
}

function _todaySetCvFilter(status) {
  try { localStorage.setItem('today-cvapp-status', status); } catch { /* ignore */ }
  _todayLoadTile('cvapp');   // served from the per-load fetch memo
}

/** List mode of the Applications tile: 'active' (default) or 'recent'; per browser. */
function _todayCvMode() {
  try { return localStorage.getItem('today-cvapp-list') === 'recent' ? 'recent' : 'active'; } catch { return 'active'; }
}

function _todaySetCvMode(mode) {
  try { localStorage.setItem('today-cvapp-list', mode); } catch { /* ignore */ }
  _todayLoadTile('cvapp');   // served from the per-load fetch memo
}

/** Days since a date (local calendar days). */
function _todayDaysSince(date) {
  const d = new Date(date), t = new Date();
  return Math.round((Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
}

/** Send date of a "Versendet" application, coloured by age like in the CV-App (14 / 28 / 42 days). */
function _todayCvSentHtml(a) {
  if (a.status !== 'Versendet' || !a.appliedAt) return '';
  const days = _todayDaysSince(a.appliedAt);
  const cls  = days >= 42 ? ' today-cv-sent--alarm' : days >= 28 ? ' today-cv-sent--late' : days >= 14 ? ' today-cv-sent--warn' : '';
  const date = new Date(a.appliedAt).toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
  const ago  = days === 0 ? 'today' : `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return `<span class="today-cv-sent${cls}" title="Sent ${ago}">sent ${escHtml(date)}</span>`;
}

function _todayRenderCvApp(body, data, el) {
  _todaySetTileActions('cvapp');
  const mode = _todayCvMode();
  const all  = (mode === 'recent' ? data.recent : data.active) || [];
  // Header count = size of the current selection (Active: all active, even beyond the list cap)
  _todaySetCount(el, mode === 'recent' ? all.length : data.total);
  // Counters = statuses of the current selection (Active: server counts, the list may be capped)
  const statuses = mode === 'recent' ? _todayCvStatusCounts(all) : data.statuses;
  // A stored filter whose status is not in the selection shows everything
  const filter = statuses.some(s => s.status === _todayCvFilter()) ? _todayCvFilter() : '';
  const list = all.filter(a => !filter || a.status === filter);
  const chips = statuses.map(s => _todayCvFilterChip(s.status, s.count, filter)).join('');
  const fit = f => f == null ? '' : `<span class="today-fit" title="Fit ${f}/4">${'●'.repeat(Math.round(f))}${'○'.repeat(4 - Math.round(f))}</span>`;
  const items = list.map((a, i) => {
    const hasInfo = a.statusNote || a.progress;
    const title = escHtml(a.title || '(untitled)');
    return `<div class="today-app-row">
      <span class="today-row-main">
        ${a.url ? `<a class="today-app-line today-app-title today-app-link" href="${escHtml(a.url)}" target="_blank" rel="noopener noreferrer" title="${title}">${title}</a>` : `<span class="today-app-line today-app-title" title="${title}">${title}</span>`}
        ${a.company ? `<span class="today-app-line today-app-company" title="${escHtml(a.company)}">${escHtml(a.company)}</span>` : ''}
        <span class="today-row-meta today-app-meta">${_todayCvBadge(a.status)}${_todayCvSentHtml(a)}${fit(a.fitScore)}</span>
        ${hasInfo ? `<span class="today-app-info" data-info="${escHtml(String(a.id ?? i))}" hidden>
          ${a.statusNote ? `<span class="today-app-note">${escHtml(a.statusNote)}</span>` : ''}
          ${a.progress ? `<span class="today-app-progress">${renderMarkdown(a.progress)}</span>` : ''}
        </span>` : ''}
      </span>
      ${hasInfo ? `<button class="today-info-btn" data-info-btn="${escHtml(String(a.id ?? i))}" title="${escHtml(a.statusNote || 'Show the application status')}" aria-label="Show the application status" aria-expanded="false">i</button>` : ''}
    </div>`;
  }).join('');
  const empty = `<p class="dashboard-empty">${filter ? `No ${mode === 'recent' ? 'recently updated' : 'active'} applications with status ${escHtml(filter)}.`
    : mode === 'recent' ? 'No applications yet.' : 'No active applications.'}</p>`;
  body.innerHTML = (chips ? `<div class="today-statuses">${chips}</div>` : '')
    + `<div class="today-subhead">${mode === 'recent' ? 'Recently updated' : 'Active'}${filter ? ` · ${escHtml(filter)}` : ''}</div>${items || empty}`;
  body.querySelectorAll('[data-cv-status]').forEach(chip => chip.addEventListener('click', e => {
    e.stopPropagation();
    _todaySetCvFilter(chip.dataset.cvStatus === filter ? '' : chip.dataset.cvStatus);
  }));
  body.querySelectorAll('[data-info-btn]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    const info = [...body.querySelectorAll('[data-info]')].find(x => x.dataset.info === btn.dataset.infoBtn);
    info.hidden = !info.hidden;
    btn.classList.toggle('today-info-btn--open', !info.hidden);
    btn.setAttribute('aria-expanded', String(!info.hidden));
  }));
}

// ---- Tile ----

TODAY_TILES.cvapp = {
  title: 'Applications',
  desc: 'Active and recently updated applications from the CV-App',
  settings: true,
  load: () => _todayFetchJson('/api/today/widgets/cvapp'),
  render: _todayRenderCvApp,
  actions: () => {
    const url = _todayCfg?.widgets?.cvapp?.publicUrl;
    const recent = _todayCvMode() === 'recent';
    return [
      { label: 'Recent', title: recent ? 'Showing recently updated applications — click for active ones' : 'Show recently updated applications instead of the active ones',
        active: recent, run: () => _todaySetCvMode(recent ? 'active' : 'recent') },
      ...(url ? [{ icon: SVGICONS.openLink(12, 12), title: 'Open CV-App', run: () => window.open(url, '_blank', 'noopener,noreferrer') }] : []),
    ];
  },
};
