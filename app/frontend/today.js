'use strict';

// ---- Today page (/today) ----
// One page for "what matters today": a configurable grid of tiles (agenda, needs attention,
// widgets). Layouts are stored per breakpoint (≤ 4 columns, tile height relative to the column);
// a breakpoint without its own layout is derived from the next larger one (_todayResolveLayout).
// Details open in the shared detail panel / calendar view / mail view (dashboard.js, calview.js,
// mailview.js), so this file only renders summaries.

const TODAY_BPS = [
  { key: 'xl', min: 1600, cols: 3, label: 'Extra large (≥ 1600 px)' },
  { key: 'lg', min: 1200, cols: 2, label: 'Large (≥ 1200 px)' },
  { key: 'md', min: 768,  cols: 2, label: 'Medium (≥ 768 px)' },
  { key: 'sm', min: 0,    cols: 1, label: 'Small (< 768 px)' },
];
// `available` = fit content, at most the space the other tiles leave in the column (one per column)
const TODAY_SIZES      = ['1/1', '2/3', '1/2', '1/3', 'container', 'available'];
const _TODAY_SIZE_FRAC = { '1/1': 1, '2/3': 2 / 3, '1/2': 1 / 2, '1/3': 1 / 3 };
const _TODAY_SIZE_CLS  = { '1/1': 'f1', '2/3': 'f23', '1/2': 'f12', '1/3': 'f13', container: 'auto', available: 'fill' };
const _TODAY_SIZE_LABEL = { container: 'fit content', available: 'available space' };
const _TODAY_MIN_COL_W = 320;
const _TODAY_GAP       = 16;
const _TODAY_SOON_DAYS = 2;   // "Needs attention": cards due within this many days after today

// ---- Layout engine (pure; unit-tested) ----

/** Breakpoint key for a viewport width. */
function _todayBpFor(width) {
  return (TODAY_BPS.find(b => width >= b.min) || TODAY_BPS[TODAY_BPS.length - 1]).key;
}

/** Relative height of a tile for balancing; `container` counts as 1/3. */
function _todaySizeWeight(size) {
  return _TODAY_SIZE_FRAC[size] ?? 1 / 3;
}

/**
 * Only one `available` tile per column: `keepId` (if given) wins, else the first in order;
 * the others become `container`. `tiles` must be sorted by column + order. Mutates and returns it.
 */
function _todayOneAvailable(tiles, keepId) {
  const keep = new Map();
  if (keepId) for (const t of tiles) if (t.id === keepId && t.size === 'available') keep.set(t.col, t.id);
  for (const t of tiles) {
    if (t.size !== 'available') continue;
    if (!keep.has(t.col)) keep.set(t.col, t.id);
    if (keep.get(t.col) !== t.id) t.size = 'container';
  }
  return tiles;
}

/** Drop unknown / duplicate tiles, clamp columns, sort by column + order and renumber orders. */
function _todayNormalise(layout, known) {
  const columns = (layout?.columns?.length ? layout.columns : [{ width: 1 }]).slice(0, 4).map(c => ({ width: Math.min(3, Math.max(1, c.width | 0 || 1)) }));
  const seen  = new Set();
  const tiles = [];
  for (const t of layout?.tiles || []) {
    if (!known.includes(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    tiles.push({
      id: t.id,
      col: Math.min(columns.length - 1, Math.max(0, t.col | 0)),
      order: t.order ?? tiles.length,
      size: TODAY_SIZES.includes(t.size) ? t.size : 'container',
    });
  }
  tiles.sort((a, b) => a.col - b.col || a.order - b.order);
  const next = columns.map(() => 0);
  for (const t of tiles) t.order = next[t.col]++;
  return { columns, tiles: _todayOneAvailable(tiles) };
}

/**
 * Fold a layout onto `n` columns: columns ≥ n are dropped and their tiles (in column, then order
 * sequence) go to the remaining column with the smallest summed height. On one column, tall
 * fractions (≥ 1/2) become `container` so phones don't get several full-screen scroll boxes.
 */
function _todayFold(layout, n) {
  let { columns, tiles } = layout;
  if (columns.length > n) {
    columns = columns.slice(0, n);
    const keep  = tiles.filter(t => t.col < n);
    const moved = tiles.filter(t => t.col >= n);
    const load  = columns.map(() => 0);
    const next  = columns.map(() => 0);
    for (const t of keep) { load[t.col] += _todaySizeWeight(t.size); next[t.col] = Math.max(next[t.col], t.order + 1); }
    tiles = [...keep];
    for (const t of moved) {
      let c = 0;
      for (let i = 1; i < n; i++) if (load[i] < load[c] - 1e-9) c = i;
      load[c] += _todaySizeWeight(t.size);
      tiles.push({ ...t, col: c, order: next[c]++ });
    }
    tiles.sort((a, b) => a.col - b.col || a.order - b.order);
    tiles = _todayOneAvailable(tiles.map(t => ({ ...t })));
  }
  if (columns.length === 1) {
    tiles = tiles.map(t => (_TODAY_SIZE_FRAC[t.size] ?? 0) >= 0.5 ? { ...t, size: 'container' } : t);
  }
  return { columns, tiles };
}

/**
 * Layout to show for breakpoint `bp`: its own layout, else one derived from the next larger
 * breakpoint that has one (else the next smaller, else all tiles stacked). `width` (optional)
 * limits the column count of a derived layout to what fits at _TODAY_MIN_COL_W.
 * Returns { columns, tiles, derived, from }.
 */
function _todayResolveLayout(layouts, bp, known, width) {
  const idx = Math.max(0, TODAY_BPS.findIndex(b => b.key === bp));
  const own = layouts?.[bp];
  if (own) return { ..._todayNormalise(own, known), derived: false, from: bp };

  let from = null;
  for (let i = idx - 1; i >= 0 && !from; i--) if (layouts?.[TODAY_BPS[i].key]) from = TODAY_BPS[i].key;
  for (let i = idx + 1; i < TODAY_BPS.length && !from; i++) if (layouts?.[TODAY_BPS[i].key]) from = TODAY_BPS[i].key;
  const src = from
    ? _todayNormalise(layouts[from], known)
    : { columns: [{ width: 1 }], tiles: known.map((id, i) => ({ id, col: 0, order: i, size: 'container' })) };

  let n = TODAY_BPS[idx].cols;
  if (width) n = Math.min(n, Math.max(1, Math.floor(width / _TODAY_MIN_COL_W)));
  return { ..._todayFold(src, Math.max(1, Math.min(n, src.columns.length))), derived: true, from };
}

// ---- State ----

let _todayCfg      = null;    // GET /api/today/config
let _todayExpandWidget = null; // widget row to expand when Settings → Today opens (tile action)
let _todayBp       = null;    // breakpoint of the shown layout
let _todayLayout   = null;    // resolved layout on screen
let _todayEdit     = null;    // { bp, draft, dirty } while editing
let _todayFetchMemo = new Map();   // url → promise, one load cycle
let _todayTimer    = null;
let _todayStale    = false;   // a refresh was skipped while the tab was hidden
const _todayTileEls = new Map();   // tile id → <section>
const _todayCardMap = new Map();   // "board\0cardId" → { board, card }

function _todayFetchJson(url) {
  if (!_todayFetchMemo.has(url)) {
    _todayFetchMemo.set(url, fetch(url).then(async r => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
      return data;
    }));
  }
  return _todayFetchMemo.get(url);
}

function _todayToday() { return _todayLocalDay(new Date()); }

// Kind of the running Today load: 'quiet' (auto-refresh), 'manual' (refresh button, settings) or
// 'first'. Quiet loads let the server answer from what it has (notes: no wait for the WebDAV check);
// manual ones skip the server's mail overview cache.
let _todayLoadKind = 'first';

function _todayCardsUrl() { return `/api/today/widgets/cards?date=${_todayToday()}`; }

function _todayFmtTime(iso) {
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

// Board names never contain '/' (a NUL separator would not survive an HTML attribute)
function _todayCardKey(board, id) { return `${board}/${id}`; }

/** Full-screen mode of the calendar / mail view on phones (today.css .views-fs); per browser. */
function _todayViewFs() {
  try { return localStorage.getItem('view-fullscreen') === '1'; } catch { return false; }
}

function _todaySetViewFs(on) {
  try { localStorage.setItem('view-fullscreen', on ? '1' : '0'); } catch { /* ignore */ }
  document.documentElement.classList.toggle('views-fs', on);
  document.querySelectorAll('[data-view-fs]').forEach(b => {
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Exit full screen' : 'Full screen';
  });
}

/** Short status message in the header (settings.js#flashIndicator is not global). */
function _todayFlash(text) {
  const el = document.getElementById('dashboardFetchedAt');
  clearTimeout(_fetchedAtTimer);
  el.innerHTML = text;
  el.classList.add('show');
  _fetchedAtTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

function _todayRegisterCard(item) {
  _todayCardMap.set(_todayCardKey(item.board, item.card.id), { board: item.board, card: item.card });
}

/** Compact card row (agenda due list, attention lists). */
/**
 * Compact card like the "Last edited" entries of the Boards tile (dashboard.js#_recentItemHtml):
 * one title line, then card icon · board · column · due date (red overdue / orange soon),
 * plus a circle to mark it as done.
 */
function _todayKanbanCardHtml(item) {
  _todayRegisterCard(item);
  const { board, column, card } = item;
  const today    = _todayToday();
  const warnDate = _todayAddDays(today, _TODAY_SOON_DAYS);
  const isOverdue = card.endDate && card.endDate < today && !card.done;
  const isWarning = !isOverdue && card.endDate && card.endDate >= today && card.endDate <= warnDate && !card.done;
  const dateCls = 'card-date' + (isOverdue ? ' card-date--overdue' : isWarning ? ' card-date--warning' : '');
  const date  = card.endDate ? `<span class="${dateCls}">${escHtml(fmtDate(card.endDate))}</span>` : '';
  // Link badge as on the board cards (card.css positions it in the top-right corner)
  const href  = card.link ? safeLink(card.link) : '';
  const link  = href ? getLinkBadgeHtml(card.link, href) : '';
  const color = card.color ? ` style="--card-color:${escHtml(card.color)}"` : '';
  // Done cards (search results) show the filled circle; it is not a button then
  const check = card.done
    ? `<span class="today-check today-check--done" title="Done" aria-label="Done">${ICONS.done}</span>`
    : '<button class="today-check" data-act="done" title="Mark as done" aria-label="Mark as done"></button>';
  return `<div class="card dashboard-recent-item today-kcard${link ? ' today-kcard--link' : ''}${card.unread ? ' card--unread' : ''}${card.done ? ' today-kcard--done' : ''}" data-card-key="${escHtml(_todayCardKey(board, card.id))}"${color}>
    ${check}
    <div class="card-body">
      <div class="card-text" title="${escHtml(card.text || '')}">${escHtml(card.text || '')}</div>
      <div class="card-meta"><span class="dashboard-recent-icon">${SVGICONS.card(14, 10)}</span><span class="dashboard-recent-context">${escHtml(board)} · ${escHtml(column)}</span>${date}${link}</div>
    </div>
  </div>`;
}

// ---- Tile registry ----
// { title, desc, settings? (block [data-wset=<id>] in Settings → Today), load() → data, render(body, data),
//   actions?() → [{ icon, title, run }], scales? (content scales to the tile height instead of scrolling:
//   an "available" tile takes the column's remaining space, its content never makes the column overflow) }
// One file per tile (today-<id>.js, loaded after today.js in index.html order — that order is the tiles' order)
// registers it: `TODAY_TILES.<id> = { … }`. A new tile = an optional backend provider (features/today/backend/router.js)
// + a today-<id>.js file + its <script> in index.html (+ the loaders in tests/setup/boardDom.js, tests/unit/today.test.js).

const TODAY_TILES = {};   // filled by the widget files (today-agenda.js … today-route.js, index.html order)

/** Tiles that can be shown: all registered ones except those deactivated in Settings → Today. */
function _todayKnownTiles(cfg = _todayCfg) {
  const off = cfg?.disabled || [];
  return Object.keys(TODAY_TILES).filter(id => !off.includes(id));
}

/**
 * Stored layouts with tile `id` added where it is missing (end of the last column, fit content) —
 * a widget activated again in the settings shows up even if it was removed from a layout. Pure.
 */
function _todayLayoutsWith(layouts, id) {
  const out = {};
  for (const [bp, l] of Object.entries(layouts || {})) {
    if (!l || l.tiles.some(t => t.id === id)) { out[bp] = l; continue; }
    const col = l.columns.length - 1;
    const order = l.tiles.filter(t => t.col === col).reduce((m, t) => Math.max(m, (t.order ?? 0) + 1), 0);
    out[bp] = { ...l, tiles: [...l.tiles, { id, col, order, size: 'container' }] };
  }
  return out;
}

// ---- Init ----

let _todayInited = false;   // initToday ran: a second call is a re-login (afterAuth after an expired session)

async function initToday() {
  // Re-login: everything is wired already (running it again doubled every listener and showed the page — #today
  // display: flex — beside an open calendar / mail view). Only bring the page in line with an open view and
  // reload what the expired session could not load.
  if (_todayInited) { _todayAfterRelogin(); return; }
  _todayInited = true;
  document.title = 'jc://today/';
  document.body.classList.add('route-today');   /* lighter page background in dark mode (today.css) */
  document.querySelector('.board-area').style.display = 'none';
  document.getElementById('saveIndicator').style.display = 'none';
  document.getElementById('dashboardFetchedAt').style.display = '';
  document.querySelector('.header-menu').style.marginLeft = 'auto';
  ['menuWebhook'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
  document.getElementById('today').style.display = 'flex';
  document.getElementById('boardSwitchWrap').style.display = '';
  document.getElementById('dashboardRefreshBtn').style.display = '';
  document.getElementById('dashboardRefreshBtn').title = 'Refresh';

  // Calendar / mail are views of their own: the open view's icon is replaced by the dashboard icon
  // (_syncViewHeader in dashboard.js), which returns to Today here
  const calBtn = document.getElementById('dashboardCalBtn');
  calBtn.style.display = '';
  calBtn.onclick = () => _todayOpenCal();
  const mailBtn = document.getElementById('dashboardMailBtn');
  mailBtn.style.display = '';
  mailBtn.onclick = () => _todayOpenMail();
  document.getElementById('todayBtn').addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;   // new tab / window: keep the link
    e.preventDefault();
    if (_cvIsOpen()) closeCalView();
    else closeMailView();
  });
  document.getElementById('dashboardRefreshBtn').addEventListener('click', _todayRefreshAll);
  // Phones: full-screen calendar / mail view (header icon), kept per browser
  _todaySetViewFs(_todayViewFs());
  document.querySelectorAll('[data-view-fs]').forEach(b => b.addEventListener('click', () => _todaySetViewFs(!_todayViewFs())));
  // Edit button: last action of the Today bar (_todayRenderBar); the menu item covers phones and a hidden bar
  const menuEdit = document.getElementById('menuTodayEdit');
  menuEdit.style.display = '';
  menuEdit.addEventListener('click', () => {
    document.getElementById('headerDropdown').classList.remove('open');
    document.getElementById('headerMenuBtn').classList.remove('open');
    _todayToggleEdit();
  });

  _todayWireDelegation();

  const [cfg] = await Promise.all([
    fetch('/api/today/config').then(r => r.ok ? r.json() : null).catch(() => null),
    _initOverlayHost(),
  ]);
  _todayCfg = cfg || { showBar: true, refreshMinutes: 1, widgets: {}, layouts: {} };
  _todaySchedule();
  // Leaving (or into the back-forward cache): stop the timers; pageshow from that cache starts them again
  window.addEventListener('pagehide', () => { clearInterval(_todayTimer); clearInterval(_todayMailTimer); _todayTimer = _todayMailTimer = null; });
  window.addEventListener('pageshow', e => { if (e.persisted) _todaySchedule(); });
  // A hidden tab skips its refreshes; catch up as soon as it is visible again
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && _todayStale && !_todayEdit) loadToday({ quiet: true });
    if (!document.hidden) { _todayTickNow(); _todayStartNowTicker(); }   // timers of hidden tabs are throttled
  });
  _todayStartNowTicker();

  let resizeT = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => { if (!_todayEdit) _todayRelayout(); else _todayEditResize(); }, 120);
  });
  // The grid's height changes with the Today bar / edit bar (wrapping, weather loaded later)
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => _todayMeasure()).observe(document.getElementById('todayGrid'));
  // Content height changes decide whether a column overflows (_todayFitColumns)
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver(_todayScheduleFit);
    mo.observe(document.getElementById('todayGrid'), { childList: true, subtree: true });
    mo.observe(document.getElementById('today'), { attributes: true, attributeFilter: ['class'] });
  }
  document.getElementById('todayGrid').addEventListener('toggle', _todayScheduleFit, true);   // <details>

  // ?cal= / ?mail= (reload, deep link): the view first — it covers Today — then the bar and the tiles behind it
  await _overlayViewsFromUrl();
  _todayRenderBar();
  _todayRelayout({ load: false });   // grid only: loadToday below loads every tile once
  // /today?edit=1 (Settings → Today → "Edit layout"): start in edit mode
  const url = new URL(window.location.href);
  if (url.searchParams.get('edit') === '1') {
    url.searchParams.delete('edit');
    history.replaceState(history.state, '', url);
    _todayStartEdit();
  }
  // /today?inbox[&board=<b>] (old /inbox URL, quick-add bookmark): open the add-to-inbox modal
  if (url.searchParams.has('inbox')) {
    const preselect = url.searchParams.get('board');
    url.searchParams.delete('inbox');
    url.searchParams.delete('board');
    history.replaceState(history.state, '', url);
    openInboxModal(preselect, null, () => _todayRefresh('cards'));
  }
  await loadToday();
  // The first new-mail check (baseline) once the layout is known — _todaySchedule above ran before it
  if (_todayMailTimer) _todayMailCheck();
  if (/^#map=/.test(location.hash) && typeof handleMapHash === 'function') handleMapHash();   // link from the MCP tools / chat
  if (typeof _rtStartPushPoll === 'function') _rtStartPushPoll();   // MCP show_in_map: loaded without a link
}

/** After a re-login: an open calendar / mail view keeps covering Today (_syncOverlayHost) and reloads its data;
 *  the tiles behind it reload too (quietly — the view is in front, or Today is). In the background: the login
 *  flow (afterLoginRestore — dialogs hidden for the login come back) must not wait for slow tiles. */
function _todayAfterRelogin() {
  const jobs = [loadToday({ quiet: true })];
  // only with a view open: without one _syncOverlayHost would start a second loadToday ("back on Today")
  if (_mvIsOpen() || _cvIsOpen()) _syncOverlayHost();
  if (_mvIsOpen()) jobs.push(_mvRefresh());
  if (_cvIsOpen()) jobs.push(_cvLoad({ fresh: true }));
  for (const p of jobs) Promise.resolve(p).catch(() => { /* the tiles / views show their own errors */ });
}

async function _todayOpenCal(mode) {
  await _initOverlayHost();
  openCalView(mode);
}

async function _todayOpenMail(accountId) {
  await _initOverlayHost();
  openMailView(accountId);
}

// prefill: see openCalEventModal (e.g. { title, description, onSaved } from a sticky)
async function _todayNewEvent(prefill) {
  await _initOverlayHost();
  const acc = (_calAccountsMeta || []).find(a => (a.type || 'caldav') !== 'ical-url');
  if (!acc) { showMessage('No writable (CalDAV) calendar is configured.'); return; }
  openCalEventModal(acc.accountId, null, acc, undefined, prefill);
}

/** Continue a saved draft (Needs attention): the mail view on the drafts folder, the draft in the compose form. */
async function _todayOpenDraft(accountId, uid, folder) {
  await _initOverlayHost();
  openMailView(accountId, folder || undefined);
  // The mail view loads its accounts asynchronously
  for (let i = 0; i < 40 && !(_mvAccounts || []).length; i++) await new Promise(r => setTimeout(r, 100));
  if (_mvIsOpen()) _mvResumeDraft(accountId, uid, folder);
}

async function _todayCompose(prefill = null) {
  // Already open (e.g. an address in the reader): just the form, no new history entry / list reload
  if (typeof _mvIsOpen === 'function' && _mvIsOpen() && (_mvAccounts || []).length) { _mvOpenCompose('new', prefill); return; }
  await _todayOpenMail();
  // The mail view loads its accounts asynchronously
  for (let i = 0; i < 40 && !(_mvAccounts || []).length; i++) await new Promise(r => setTimeout(r, 100));
  if ((_mvAccounts || []).length) _mvOpenCompose('new', prefill);
}

/** Refresh interval in minutes from the Today config (default 1, 0 = off). */
function _todayRefreshMinutes(cfg) {
  const m = cfg?.refreshMinutes;
  return Number.isInteger(m) && m >= 0 && m <= 60 ? m : 1;
}

// ---- New-mail check ----
// Every _TODAY_MAIL_CHECK_MS a tiny request (`/api/dashboard/mail-check`: one IMAP STATUS per
// account, ~40 ms) returns a signature per account folder (and the open mail view's folder). Only when
// one moved are Needs attention and / or the mail view reloaded, so new mail shows within seconds
// while the full refresh stays at its (slower) interval. Started by _todayMailWatch — on Today with the
// auto-refresh (off together with it), on a board page for the mail view; the first check runs at once
// (baseline), another one whenever the page becomes visible again (tab / Home-Screen app resumed).
const _TODAY_MAIL_CHECK_MS = 5_000;
let _todayMailTimer = null;
let _todayMailSigs  = null;   // last signatures; null = no baseline yet
let _todayMailBusy  = false;

/** Compare fresh signatures with the last ones → { accounts, view } (changed; failed checks (null) never count). */
function _todayMailChanged(prev, next) {
  const moved = k => next[k] != null && prev[k] != null && next[k] !== prev[k];
  const accounts = Object.keys(next).some(k => k !== 'view' && moved(k));
  return { accounts, view: moved('view') };
}

async function _todayMailCheck() {
  if (_todayMailBusy || document.hidden || _todayEdit) return;
  const viewOpen  = typeof _mvIsOpen === 'function' && _mvIsOpen() && !!_mvAccountId;
  const attention = ROUTE === 'today' && _todayActiveTileIds().includes('attention');   // board page: the mail view only
  if (!viewOpen && !attention) { _todayMailSigs = null; return; }
  _todayMailBusy = true;
  try {
    const q = viewOpen ? `?view=${encodeURIComponent(_mvAccountId)}&folder=${encodeURIComponent(_mvFolder)}` : '';
    const res = await fetch(`/api/dashboard/mail-check${q}`);
    if (!res.ok) return;
    const next = await res.json();
    const key  = viewOpen ? `${_mvAccountId}\n${_mvFolder}` : '';
    const prev = _todayMailSigs;
    // Merge: a failed check keeps the old signature; another folder in the view starts a new baseline
    _todayMailSigs = { key, ...Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v ?? prev?.[k] ?? null])) };
    if (!prev) return;
    if (prev.key !== key) delete prev.view;
    const ch = _todayMailChanged(prev, next);
    if (!ch.accounts && !ch.view) return;
    if (attention) _todayRefresh('mail');
    if (viewOpen && _mvIsOpen()) {
      if (ch.view && !_mvQuery) _mvRefresh();
      else _mvAccounts.forEach(a => _mvLoadFolders(a.accountId));   // unread counts of the folder trees
    }
  } catch { /* offline / server busy: next tick */ }
  finally { _todayMailBusy = false; }
}

/** Start (or restart) the new-mail check: the interval, a check right away (baseline) and — wired once — a
 *  check as soon as the page is visible again. `on` false stops it. */
let _todayMailWired = false;
function _todayMailWatch(on = true) {
  clearInterval(_todayMailTimer);
  _todayMailTimer = null;
  if (!on) { _todayMailSigs = null; return; }
  // a restart keeps the last signatures as the baseline (mail that arrived meanwhile still counts as new)
  _todayMailTimer = setInterval(_todayMailCheck, _TODAY_MAIL_CHECK_MS);
  _todayMailCheck();
  if (_todayMailWired) return;
  _todayMailWired = true;
  // Visible again (tab, Home-Screen app resumed): check at once instead of waiting for the next tick; the
  // signatures from before stay the baseline, so mail that arrived meanwhile counts as new
  const resume = () => { if (_todayMailTimer && !document.hidden) _todayMailCheck(); };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('pageshow', e => {
    if (e.persisted && ROUTE !== 'today' && !_todayMailTimer) _todayMailWatch();   // board page from the back-forward cache
    else resume();
  });
}

function _todaySchedule() {
  clearInterval(_todayTimer);
  _todayTimer = null;
  const min = _todayRefreshMinutes(_todayCfg);
  _todayMailWatch(!!min);
  if (!min) return;
  _todayTimer = setInterval(() => {
    if (document.hidden) { _todayStale = true; return; }
    if (!_todayEdit) loadToday({ quiet: true });
  }, min * 60_000);
}

// ---- Layout application ----

/**
 * Window width that picks the breakpoint: minus the docked chat column (chat widget → window.cvChatDock,
 * body.cv-chat-docked; it fires `resize` when docking / its width changes).
 */
function _todayWindowWidth() {
  const b = document.body;
  const dock = b?.classList.contains('cv-chat-docked') && !b.classList.contains('cv-chat-host-hidden')
    ? (window.cvChatDock?.width || 0) : 0;
  return window.innerWidth - dock;
}

function _todayViewportWidth() {
  if (_todayEdit?.preview) return _TODAY_PREVIEW_W[_todayEdit.bp];
  return document.getElementById('today').clientWidth || window.innerWidth;
}

/** Re-resolve the layout for the current viewport and apply it if it changed. */
/** Apply the layout of the current breakpoint; `load`: tiles that just became visible fetch their data. */
function _todayRelayout({ load = true } = {}) {
  const width  = _todayViewportWidth();
  const bp     = _todayBpFor(_todayWindowWidth());
  const layout = _todayResolveLayout(_todayCfg?.layouts, bp, _todayKnownTiles(), width);
  const changed = bp !== _todayBp || JSON.stringify(layout) !== JSON.stringify(_todayLayout);
  _todayBp = bp;
  _todayLayout = layout;
  if (changed) {
    _todayApplyCollapsed();
    const before = new Set([...document.querySelectorAll('#todayGrid .today-tile')].map(el => el.dataset.tile));
    _todayApplyLayout(layout);
    // Tiles that just became visible need data
    if (load) for (const id of _todayActiveTileIds()) if (!before.has(id) && _todayTileEls.get(id)?.dataset.loaded !== '1') _todayLoadTile(id);
  }
  _todayMeasure();
}

function _todayTileEl(id) {
  let el = _todayTileEls.get(id);
  if (el) return el;
  const def = TODAY_TILES[id];
  el = document.createElement('section');
  el.className = `today-tile panel${def.scales ? ' today-tile--scales' : ''}`;
  el.dataset.tile = id;
  el.innerHTML = `<div class="today-tile-header panel-hdr">
      <span class="today-tile-title panel-hdr-title">${escHtml(def.title)}</span><span class="today-tile-count"></span>
      <span class="today-tile-actions"></span>
      <button class="today-tile-btn today-tile-expand" title="Open widget" aria-label="Open widget">${SVGICONS.chevronDown(14, 14)}</button>
      <span class="today-tile-edit">
        <span class="today-tile-handle" title="Drag to move">${SVGICONS.dragHandle(12, 12)}</span>
        <select class="today-tile-size" title="Height relative to the column">${TODAY_SIZES.map(s => `<option value="${s}">${_TODAY_SIZE_LABEL[s] || s}</option>`).join('')}</select>
        <button class="today-tile-hide" title="Hide tile">${SVGICONS.close(10, 10)}</button>
      </span>
    </div>
    <div class="today-tile-body"><p class="dashboard-loading">Loading…</p></div>`;
  // Double-click on the header (not on its buttons / edit controls) collapses / expands the tile
  const header = el.querySelector('.today-tile-header');
  header.title = 'Double-click to hide / show the content';
  // Small screens (where the widget-mode button lives): a single tap toggles instead
  const toggle = e => {
    if (_todayEdit || el.classList.contains('today-tile--fs') || e.target.closest('button, select, a, input, .today-tile-handle')) return;
    if ((e.type === 'click') !== _todaySmall()) return;
    _todaySetCollapsed(id, !el.classList.contains('today-tile--collapsed'));
  };
  header.addEventListener('dblclick', toggle);
  header.addEventListener('click', toggle);
  // Collapsed: the header shows only this icon instead of the tile actions
  el.querySelector('.today-tile-expand').addEventListener('click', e => { e.stopPropagation(); _todaySetCollapsed(id, false); });
  el.classList.toggle('today-tile--collapsed', _todayCollapsed().has(id));
  _todayTileEls.set(id, el);
  return el;
}

/**
 * Tiles collapsed to their header (double-click / tap) — per breakpoint in the Today config
 * (`collapsed: { xl?, lg?, md?, sm? }`), so every device of a size opens in the same state.
 * The older per-browser list is the fallback for a size that was never saved.
 */
function _todayCollapsed(bp = _todayBpFor(_todayWindowWidth())) {
  const saved = _todayCfg?.collapsed?.[bp];
  if (Array.isArray(saved)) return new Set(saved);
  try { return new Set(JSON.parse(localStorage.getItem('today-collapsed') || '[]')); } catch { return new Set(); }
}

/** Show the collapsed state of the current size (after a size change or a config reload). */
function _todayApplyCollapsed() {
  const set = _todayCollapsed();
  for (const [tid, el] of _todayTileEls) {
    const was = el.classList.contains('today-tile--collapsed');
    el.classList.toggle('today-tile--collapsed', set.has(tid));
    if (was && !set.has(tid)) _todayReloadIfStale(tid);
  }
  _todayScheduleFit();
}

// Collapsed tiles skip the automatic refresh (loadToday quiet); opening one whose content is older
// than the refresh interval reloads it right away.
const _todayTileLoadedAt = new Map();   // tile id → time of the last successful load

/** Stale (pure): auto-refresh on (`minutes` > 0) and the last load at least that long ago. */
function _todayTileStale(loadedAt, minutes, now) {
  return minutes > 0 && now - (loadedAt || 0) >= minutes * 60_000;
}

function _todayReloadIfStale(id) {
  const el = _todayTileEls.get(id);
  if (el?.dataset.loaded !== '1' || !_todayActiveTileIds().includes(id)) return;
  if (_todayTileStale(_todayTileLoadedAt.get(id), _todayRefreshMinutes(_todayCfg), Date.now()))
    _todayLoadTile(id, { keepState: true });
}

// Saves run one after another (debounced); a config reload doesn't overwrite a change still being saved
let _todayCollapseTimer = null, _todayCollapseSave = Promise.resolve(), _todayCollapsePending = 0;
const _todayCollapseBps = new Set();   // sizes changed since the last save

function _todaySetCollapsed(id, collapsed) {
  const set = _todayCollapsed();
  if (collapsed) set.add(id); else set.delete(id);
  // "One at a time" (small screens): opening a tile collapses the other shown tiles
  if (!collapsed && _todaySmall() && _todayCollapseMode() === 'one')
    for (const other of _todayShownTileIds()) if (other !== id) set.add(other);
  _todayStoreCollapsed(set);
  window.getSelection?.()?.removeAllRanges();   // a double-click selects the title text
}

function _todayStoreCollapsed(set) {
  const bp = _todayBpFor(_todayWindowWidth());
  const tiles = [...set];
  _todayCfg = { ...(_todayCfg || {}), collapsed: { ...(_todayCfg?.collapsed || {}), [bp]: tiles } };
  _todayApplyCollapsed();
  if (_todayCollapseTimer) clearTimeout(_todayCollapseTimer);   // replaced: still one save pending
  else _todayCollapsePending++;
  _todayCollapseBps.add(bp);
  _todayCollapseTimer = setTimeout(() => {
    _todayCollapseTimer = null;
    const changes = [..._todayCollapseBps].map(b => ({ bp: b, tiles: _todayCfg.collapsed[b] }));
    _todayCollapseBps.clear();
    _todayCollapseSave = _todayCollapseSave.then(async () => {
      for (const body of changes) {
        try {
          const res = await fetch('/api/today/collapsed', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
        } catch (err) {
          console.warn('Could not save the collapsed widgets:', err.message);
        }
      }
    }).finally(() => { _todayCollapsePending--; });
  }, 400);
}

/** Collapsed state saved on other devices: taken over on every Today reload (unless a change is being saved). */
async function _todaySyncCollapsed() {
  let cfg;
  try { cfg = await fetch('/api/today/config').then(r => r.ok ? r.json() : null); } catch { return; }
  if (!cfg || _todayCollapsePending || _todayEdit) return;
  if (JSON.stringify(cfg.collapsed || {}) === JSON.stringify(_todayCfg?.collapsed || {})) return;
  _todayCfg = { ...(_todayCfg || {}), collapsed: cfg.collapsed || {} };
  _todayApplyCollapsed();
}

/** Small screens: the widget-mode button is shown and tile headers toggle on a single tap. */
const _TODAY_SMALL_MQ = '(max-width: 767px)';
function _todaySmall() { return !!window.matchMedia?.(_TODAY_SMALL_MQ).matches; }

/** Tile ids in the grid, in visual order (columns, then tiles). */
function _todayShownTileIds() {
  return [...document.querySelectorAll('#todayGrid .today-col > .today-tile, #todayGrid .today-more-tiles:not([hidden]) > .today-tile')].map(el => el.dataset.tile);
}

/** Widget mode of the Today bar's button (small screens), per browser:
 *  'closed' = all collapsed, 'open' = all open (one-shot — tiles can still be toggled one by one),
 *  'one' = only one tile open at a time. */
const _TODAY_COLLAPSE_MODES = {
  closed: { icon: () => SVGICONS.collapseAll(14, 14), title: 'All widgets collapsed' },
  open:   { icon: () => SVGICONS.expandAll(14, 14),   title: 'All widgets open' },
  one:    { icon: () => SVGICONS.accordion(14, 14),   title: 'One widget open at a time' },
};
const _TODAY_COLLAPSE_NEXT = { closed: 'open', open: 'one', one: 'closed' };

function _todayCollapseMode() {
  let m = null;
  try { m = localStorage.getItem('today-collapse-mode'); } catch { /* ignore */ }
  return _TODAY_COLLAPSE_MODES[m] ? m : 'open';
}

/** Collapsed set after switching to `mode` (pure): closed = all, open = none, one = everything but the
 *  first tile (in `ids` order) that was open — all stay collapsed when none was. */
function _todayCollapsedForMode(mode, ids, collapsed) {
  if (mode === 'closed') return new Set(ids);
  if (mode === 'open')   return new Set();
  const keep = ids.find(id => !collapsed.has(id));
  return new Set(ids.filter(id => id !== keep));
}

function _todayCycleCollapseMode() {
  const mode = _TODAY_COLLAPSE_NEXT[_todayCollapseMode()];
  try { localStorage.setItem('today-collapse-mode', mode); } catch { /* ignore */ }
  const ids  = _todayShownTileIds();
  const prev = _todayCollapsed();
  const next = _todayCollapsedForMode(mode, ids, prev);
  for (const id of prev) if (!ids.includes(id)) next.add(id);   // tiles not shown keep their state
  _todayStoreCollapsed(next);
  _todaySyncCollapseBtn();
}

function _todaySyncCollapseBtn() {
  const btn = document.querySelector('#todayBar [data-bar="collapse"]');
  if (!btn) return;
  const mode = _todayCollapseMode();
  const m = _TODAY_COLLAPSE_MODES[mode];
  btn.innerHTML = m.icon();
  btn.title = `${m.title} — tap for: ${_TODAY_COLLAPSE_MODES[_TODAY_COLLAPSE_NEXT[mode]].title.toLowerCase()}`;
  btn.setAttribute('aria-label', btn.title);
}

function _todaySetTileActions(id) {
  const el  = _todayTileEls.get(id);
  const box = el?.querySelector('.today-tile-actions');
  if (!box) return;
  box.innerHTML = '';
  for (const a of TODAY_TILES[id].actions?.() || []) {
    const b = document.createElement('button');
    b.className = `today-tile-btn${a.label ? ' today-tile-btn--text' : ''}${a.active ? ' today-tile-btn--on' : ''}`;
    b.title = a.title;
    b.setAttribute('aria-label', a.title);
    if ('active' in a) b.setAttribute('aria-pressed', String(!!a.active));
    if (a.disabled) b.disabled = true;
    b.innerHTML = a.icon || escHtml(a.label);
    b.addEventListener('click', e => { e.stopPropagation(); a.run(); });
    box.appendChild(b);
  }
}

function _todayApplyLayout(layout) {
  const grid = document.getElementById('todayGrid');
  grid.style.gridTemplateColumns = layout.columns.map(c => `minmax(0, ${c.width}fr)`).join(' ');
  grid.dataset.cols = String(layout.columns.length);
  const cols = layout.columns.map((_, i) => {
    const col = document.createElement('div');
    col.className = 'today-col';
    col.dataset.col = String(i);
    return col;
  });
  for (const t of layout.tiles) {
    const el = _todayTileEl(t.id);
    for (const cls of Object.values(_TODAY_SIZE_CLS)) el.classList.remove(`today-tile--${cls}`);
    el.classList.add(`today-tile--${_TODAY_SIZE_CLS[t.size]}`);
    el.dataset.size = t.size;
    el.querySelector('.today-tile-size').value = t.size;
    cols[t.col].appendChild(el);
  }
  grid.replaceChildren(...cols);
  _todayRenderMore(layout);
}

// ---- More widgets (small screens) ----
// Below the last widget: "More … (N)" expands the widgets that this size's layout leaves out but
// another stored layout places — shown inline, the layout itself stays unchanged.

let _todayMoreIds = [];   // widgets in the "More" section (open or not)

/** Widgets placed in a stored layout of another size but not shown here, in registry order. Pure. */
function _todayMoreTiles(layouts, bp, shownIds, known) {
  const shown = new Set(shownIds), more = new Set();
  for (const [k, l] of Object.entries(layouts || {})) {
    if (k === bp || !Array.isArray(l?.tiles)) continue;
    for (const t of l.tiles) if (known.includes(t.id) && !shown.has(t.id)) more.add(t.id);
  }
  return known.filter(id => more.has(id));
}

function _todayMoreOpen() {
  try { return localStorage.getItem('today-more-open') === '1'; } catch { return false; }
}

/** Widgets of the open "More" section — loaded and refreshed like the layout's own. */
function _todayMoreVisible() {
  return _todayMoreOpen() ? _todayMoreIds : [];
}

/** Tile ids to load / refresh: the layout's (or the edit draft's) plus the open "More" widgets. */
function _todayActiveTileIds() {
  if (_todayEdit) return (_todayEdit.draft || _todayLayout)?.tiles.map(t => t.id) || [];
  return [...(_todayLayout?.tiles.map(t => t.id) || []), ..._todayMoreVisible()];
}

function _todayRenderMore(layout) {
  const grid = document.getElementById('todayGrid');
  grid.querySelector('.today-more')?.remove();
  _todayMoreIds = !_todayEdit && _todayBp === 'sm'
    ? _todayMoreTiles(_todayCfg?.layouts, 'sm', layout.tiles.map(t => t.id), _todayKnownTiles()) : [];
  const lastCol = grid.querySelector('.today-col:last-child');
  if (!_todayMoreIds.length || !lastCol) return;
  const open = _todayMoreOpen();
  const wrap = document.createElement('div');
  wrap.className = 'today-more';
  wrap.innerHTML = `<button class="today-qa-toggle today-more-toggle" type="button" aria-expanded="${open}">${open ? 'Less' : `More … (${_todayMoreIds.length})`}</button>
    <div class="today-more-tiles"${open ? '' : ' hidden'}></div>`;
  const box = wrap.querySelector('.today-more-tiles');
  for (const id of _todayMoreIds) {
    const el = _todayTileEl(id);
    for (const cls of Object.values(_TODAY_SIZE_CLS)) el.classList.remove(`today-tile--${cls}`);
    el.classList.add(`today-tile--${_TODAY_SIZE_CLS.container}`);
    el.dataset.size = 'container';
    box.appendChild(el);
  }
  wrap.querySelector('.today-more-toggle').addEventListener('click', () => {
    try { localStorage.setItem('today-more-open', open ? '0' : '1'); } catch { /* ignore */ }
    _todayRenderMore(_todayLayout);
    if (!open) for (const id of _todayMoreIds) if (_todayTileEls.get(id)?.dataset.loaded !== '1') _todayLoadTile(id);
    _todayScheduleFit();
  });
  lastCol.appendChild(wrap);
}

/** Column height for the fractional tile sizes. */
function _todayMeasure() {
  const root = document.getElementById('today');
  const grid = document.getElementById('todayGrid');
  const bp = _todayEdit?.bp || _todayBpFor(_todayWindowWidth());   // edit preview: the previewed size
  const single = ((_todayEdit?.draft || _todayLayout)?.columns.length || 1) === 1 && bp === 'sm';
  root.classList.toggle('today--scroll', single);
  const header = document.querySelector('header')?.getBoundingClientRect().bottom || 0;
  const h = single
    ? Math.max(320, window.innerHeight - header - 32)
    : grid.clientHeight;
  root.style.setProperty('--today-col-h', `${Math.max(200, h)}px`);
  _todayFitColumns();
}

const _TODAY_FRAC = { f1: 1, f23: 2 / 3, f12: 1 / 2, f13: 1 / 3 };
const _TODAY_FILL_MIN = 120;   // min-height of an "available" tile (.today-tile--fill in today.css)

/**
 * Height a column's tiles need: fixed sizes as set (n × column height minus their share of the
 * gaps), collapsed tiles their header, "fit content" tiles header + full content, "available"
 * tiles only what they can shrink to (header + content, at most their min-height) — their
 * content scrolls inside the tile, it never makes the column overflow.
 * Pure apart from reading the given measurements.
 */
function _todayColumnNeed(tiles, colH, gap) {
  let total = 0;
  for (const t of tiles) {
    const f = _TODAY_FRAC[_TODAY_SIZE_CLS[t.size]];
    if (t.collapsed)  total += t.headerH;
    else if (f)       total += colH * f - gap * (1 - f);
    else if (t.size === 'available') total += Math.min(t.headerH + t.contentH, _TODAY_FILL_MIN, colH);
    else              total += t.headerH + t.contentH;
  }
  return total + gap * Math.max(0, tiles.length - 1);
}

/**
 * A column whose tiles need more than its height scrolls anyway: there its "available" tile shows
 * all content (`today-col--over`), and on multi-column layouts the headers become a sticky stack
 * (`today-col--stack`, see today.css). Off while editing — the editor measures the tile boxes.
 */
function _todayFitColumns() {
  const root = document.getElementById('today');
  if (!root) return;
  const colH    = parseFloat(root.style.getPropertyValue('--today-col-h')) || 0;
  const gap     = parseFloat(getComputedStyle(root).getPropertyValue('--today-gap')) || 0;
  const single  = root.classList.contains('today--scroll');
  let headerMax = 0;
  for (const col of document.querySelectorAll('#todayGrid .today-col')) {
    const els = [...col.querySelectorAll(':scope > .today-tile')];
    const tiles = els.map(el => {
      const headerH = el.querySelector('.today-tile-header')?.offsetHeight || 0;
      headerMax = Math.max(headerMax, headerH);
      return {
        size: el.dataset.size, headerH,
        collapsed: el.classList.contains('today-tile--collapsed'),
        // Scaling content (Stickies) fits any fixed height — but "fit content" still takes its full height
        contentH: el.classList.contains('today-tile--scales') && !el.classList.contains('today-tile--auto')
          ? 0 : el.querySelector('.today-tile-body')?.scrollHeight || 0,
      };
    });
    const over = !_todayEdit && els.length > 0 && colH > 0 && _todayColumnNeed(tiles, colH, gap) > colH + 1;
    col.classList.toggle('today-col--over', over);
    col.classList.toggle('today-col--stack', over && !single);
    col.style.setProperty('--today-stack-n', String(els.length));
    els.forEach((el, i) => el.style.setProperty('--today-stack-i', String(i)));
  }
  // Stacked headers share one fixed height (headers never wrap, so stacked and free ones match)
  if (headerMax) root.style.setProperty('--today-hdr-h', `${headerMax}px`);
}

/** Re-fit after content changes (tile renders, opened <details>, edit mode on / off); once per frame. */
let _todayFitRaf = 0;
function _todayScheduleFit() {
  if (_todayFitRaf) return;
  _todayFitRaf = requestAnimationFrame(() => { _todayFitRaf = 0; _todayFitColumns(); });
}

// ---- Loading ----

// While the Search tile is searching (today-search.js#_tsBusy) nothing else reloads: full loads and
// partial refreshes are collected here and run once when the search is done (_todayRunDeferred).
let _todayDeferred = null;   // { load: false | { quiet }, kinds: Set }
let _todayLoadedOnce = false;

function _todaySearchBusy() {
  return typeof _tsBusy === 'function' && _tsBusy();
}

function _todayDefer(fn) {
  _todayDeferred ||= { load: false, kinds: new Set() };
  fn(_todayDeferred);
}

/** Run what was held back during a search: one full load (covers everything) or the partial refreshes. */
function _todayRunDeferred() {
  if (!_todayDeferred || _todaySearchBusy()) return;
  const d = _todayDeferred;
  _todayDeferred = null;
  if (d.load) loadToday(d.load);
  else for (const kind of d.kinds) _todayRefresh(kind);
}

async function loadToday({ quiet = false } = {}) {
  if (_todaySearchBusy()) {
    // A non-quiet request (refresh button, settings) wins over a quiet one
    _todayDefer(d => { d.load = { quiet: quiet && (d.load ? d.load.quiet : true) }; });
    if (!quiet) _todayFlash('Refresh after the search');
    return;
  }
  _todayFetchMemo = new Map();
  _todayLoadKind = quiet ? 'quiet' : _todayLoadedOnce ? 'manual' : 'first';
  if (!quiet && _todayLoadedOnce) _todayWeatherCache = null;   // manual refresh / settings change: fresh weather (the first load reuses the bar's)
  _todayStale = false;
  const fetchedAt = document.getElementById('dashboardFetchedAt');
  clearTimeout(_fetchedAtTimer);
  fetchedAt.classList.add('show');
  fetchedAt.textContent = 'Loading…';
  _todayRenderBar();
  let ids = _todayActiveTileIds();
  if (_todayLoadedOnce) _todaySyncCollapsed();
  _todayLoadedOnce = true;
  // Automatic refresh: collapsed tiles (already loaded) wait until they are opened again
  if (quiet) ids = ids.filter(id => {
    const el = _todayTileEls.get(id);
    return !(el?.dataset.loaded === '1' && el.classList.contains('today-tile--collapsed'));
  });
  const results = await Promise.all(ids.map(id => _todayLoadTile(id, { keepState: quiet, skipSame: quiet })));
  fetchedAt.textContent = (results.includes(false) ? 'Partial load — ' : 'Refreshed at ') +
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  _fetchedAtTimer = setTimeout(() => fetchedAt.classList.remove('show'), 10000);
}

/**
 * UI state of a tile body that a re-render would reset: scroll position, open <details>
 * (by data-key / class + index) and expanded (i) infos. `_todayRestoreState` reapplies it.
 */
function _todayDetailsKeys(body) {
  const seen = new Map();
  return [...body.querySelectorAll('details')].map(d => {
    const base = d.dataset.key || d.className;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return [`${base}#${n}`, d];
  });
}

function _todaySaveState(body) {
  return {
    scroll: body.scrollTop,
    details: new Map(_todayDetailsKeys(body).map(([k, d]) => [k, d.open])),
    infos: [...body.querySelectorAll('[data-info]:not([hidden])')].map(i => i.dataset.info),
    // An input being typed in (Notes filter) keeps focus and caret
    focus: body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT'
      ? { cls: document.activeElement.className, caret: document.activeElement.selectionStart } : null,
  };
}

function _todayRestoreState(body, st) {
  for (const [k, d] of _todayDetailsKeys(body)) if (st.details.has(k)) d.open = st.details.get(k);
  for (const key of st.infos) {
    const info = [...body.querySelectorAll('[data-info]')].find(i => i.dataset.info === key);
    const btn  = [...body.querySelectorAll('[data-info-btn]')].find(b => b.dataset.infoBtn === key);
    if (!info || !btn) continue;
    info.hidden = false;
    btn.classList.add('today-info-btn--open');
    btn.setAttribute('aria-expanded', 'true');
  }
  body.scrollTop = st.scroll;
  const input = st.focus && [...body.querySelectorAll('input')].find(i => i.className === st.focus.cls);
  if (input) { input.focus(); if (st.focus.caret != null) input.setSelectionRange(st.focus.caret, st.focus.caret); }
}

// Quiet auto-refreshes (loadToday({ quiet }) → skipSame) skip re-rendering a tile whose data, day and widget settings are the same as
// at its last render (most minutes nothing changed — the rebuild cost DOM work, hover and focus).
// The tile body's element count is kept too: an optimistic change of the DOM since then (a row
// removed by an action, a mode toggle re-rendering the body) differs and renders again.
// Tiles with `alwaysRender` (side effects in render, e.g. the Stickies rhythm) are never skipped.
const _todayRendered = new Map();   // tile id → { key, nodes }

function _todayRenderKey(data) {
  try { return `${_todayToday()}\n${JSON.stringify(_todayCfg?.widgets || {})}\n${JSON.stringify(data)}`; } catch { return null; }
}

/** Pure: whether a quiet refresh can keep the shown tile (same key, DOM untouched since). */
function _todaySameRender(prev, key, nodes) {
  return !!prev && key != null && prev.key === key && prev.nodes === nodes;
}

/**
 * Load and render one tile. `keepState`: keep scroll / open sections (re-renders); `skipSame`:
 * only the quiet auto-refresh — keep the tile when nothing changed (UI toggles that call this to
 * re-render with the same data must not pass it).
 */
async function _todayLoadTile(id, { keepState = false, skipSame = false } = {}) {
  const def = TODAY_TILES[id];
  const el  = _todayTileEl(id);
  const body = el.querySelector('.today-tile-body');
  _todaySetTileActions(id);
  try {
    const data = await def.load();
    const key = def.alwaysRender ? null : _todayRenderKey(data);
    if (skipSame && el.dataset.loaded === '1' && _todaySameRender(_todayRendered.get(id), key, body.getElementsByTagName('*').length)) {
      _todayTileLoadedAt.set(id, Date.now());
      return true;
    }
    const st = keepState && el.dataset.loaded === '1' ? _todaySaveState(body) : null;
    def.render(body, data, el);
    body.querySelectorAll('[data-hscroll]').forEach(_todayHScroll);
    if (st) _todayRestoreState(body, st);
    el.dataset.loaded = '1';
    _todayTileLoadedAt.set(id, Date.now());
    if (key != null) _todayRendered.set(id, { key, nodes: body.getElementsByTagName('*').length });
    else _todayRendered.delete(id);
    return true;
  } catch (err) {
    _todayRendered.delete(id);
    // A failed background refresh keeps what is shown
    if (keepState && el.dataset.loaded === '1') return false;
    el.querySelector('.today-tile-count').textContent = '';
    body.innerHTML = err.status === 400
      ? `<p class="dashboard-empty">${escHtml(err.message)}. <a href="#" class="today-setup-link">Set up</a></p>`
      : `<p class="dashboard-empty">Failed to load${err.message ? `: ${escHtml(err.message)}` : ''}.</p>`;
    return false;
  }
}

/**
 * Horizontal overflow without a scrollbar: wrap `scroller` and show ‹ / › buttons only while
 * there is content to that side.
 */
function _todayHScroll(scroller) {
  if (scroller.parentElement?.classList.contains('today-hscroll')) return;
  const wrap = document.createElement('div');
  wrap.className = 'today-hscroll';
  const btn = (dir, label) => {
    const b = document.createElement('button');
    b.className = `today-hscroll-btn today-hscroll-btn--${dir}`;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.textContent = dir === 'left' ? '\u2039' : '\u203a';
    b.addEventListener('click', e => {
      e.stopPropagation();
      scroller.scrollBy({ left: (dir === 'left' ? -1 : 1) * Math.max(80, scroller.clientWidth * 0.8), behavior: 'smooth' });
    });
    return b;
  };
  const left = btn('left', 'Scroll left'), right = btn('right', 'Scroll right');
  scroller.replaceWith(wrap);
  wrap.append(left, scroller, right);
  const update = () => {
    const max = scroller.scrollWidth - scroller.clientWidth;
    left.hidden  = scroller.scrollLeft <= 1;
    right.hidden = scroller.scrollLeft >= max - 1;
  };
  scroller.addEventListener('scroll', update, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(scroller);
  update();
}

function _todaySetCount(el, n) {
  el.querySelector('.today-tile-count').textContent = n ? String(n) : '';
}

// ---- Today bar ----

function _todayMarkEditBtn(on) {
  const b = document.getElementById('todayEditBtn');
  if (!b) return;
  b.classList.toggle('today-bar-btn--on', on);
  b.setAttribute('aria-pressed', String(on));
}

function _todayRefreshAll() {
  loadToday();
  if (_cvIsOpen()) _cvLoad();
  if (_mvIsOpen()) _mvReload();
}

/** Refresh lives in the Today bar (phones: in its first line, see today.css) and in the calendar / mail
 *  view header — the app header button only while the bar is hidden and no view is open. */
function _todaySyncRefreshBtn() {
  const inView = _cvIsOpen() || _mvIsOpen();
  const btn = document.getElementById('dashboardRefreshBtn');
  btn.classList.toggle('in-today-bar', _todayCfg?.showBar !== false && !inView);
  btn.classList.toggle('in-view-bar', inView);
}

function _todayToggleEdit() {
  return _todayEdit ? _todayEndEdit(false) : _todayStartEdit();
}

// Short bar date: abbreviated weekday + DD.MM.YYYY
function _todayShortDate(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.toLocaleDateString([], { weekday: 'short' })}, ${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

// Phones keep date, widget mode and Refresh in one line: the long date falls back to the short one when it doesn't fit
function _todayFitBarDate() {
  const el = document.querySelector('#todayBar .today-bar-date strong');
  if (!el) return;
  el.textContent = el.dataset.long;
  if (el.scrollWidth > el.clientWidth) el.textContent = el.dataset.short;
}

async function _todayRenderBar() {
  const bar = document.getElementById('todayBar');
  const show = _todayCfg?.showBar !== false;
  bar.style.display = show ? '' : 'none';
  _todaySyncRefreshBtn();
  if (!show) return;
  const now = new Date();
  const dateStr = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  bar.innerHTML = `<div class="today-bar-date"><strong data-long="${escHtml(dateStr)}" data-short="${escHtml(_todayShortDate(now))}">${escHtml(dateStr)}</strong><span class="today-bar-week">CW ${_todayIsoWeek(now)}</span></div>
    <div class="today-bar-weather" id="todayBarWeather"></div>
    <button class="btn today-bar-refresh-sm today-bar-collapse" data-bar="collapse"></button>
    <button class="btn today-bar-refresh-sm" data-bar="refresh" title="Refresh" aria-label="Refresh">${SVGICONS.sync(14, 14)}</button>
    <div class="today-bar-actions">
      <button class="btn" data-bar="inbox" title="Add a card to an inbox">${SVGICONS.create(12, 12)}<span>Card</span></button>
      <button class="btn" data-bar="event" title="New calendar event">${SVGICONS.date(12, 12)}<span>Event</span></button>
      <button class="btn" data-bar="mail" title="Write a mail">${SVGICONS.email(12, 12)}<span>Mail</span></button>
      <button class="btn today-bar-refresh" data-bar="refresh" title="Refresh" aria-label="Refresh">${SVGICONS.sync(12, 12)}</button>
      <button class="btn today-bar-edit${_todayEdit ? ' today-bar-btn--on' : ''}" id="todayEditBtn" data-bar="edit" title="Edit layout" aria-label="Edit layout" aria-pressed="${!!_todayEdit}">${SVGICONS.edit(12, 12)}</button>
    </div>`;
  bar.querySelector('[data-bar="inbox"]').addEventListener('click', () => openInboxModal(null, null, () => loadToday()));
  bar.querySelector('[data-bar="event"]').addEventListener('click', () => _todayNewEvent());
  bar.querySelector('[data-bar="mail"]').addEventListener('click', () => _todayCompose());
  bar.querySelectorAll('[data-bar="refresh"]').forEach(b => b.addEventListener('click', _todayRefreshAll));   // actions (≥ 768 px) / first line (phones)
  bar.querySelector('[data-bar="edit"]').addEventListener('click', _todayToggleEdit);
  bar.querySelector('[data-bar="collapse"]').addEventListener('click', _todayCycleCollapseMode);
  _todaySyncCollapseBtn();
  _todayFitBarDate();
  if (!bar._todayDateRO && typeof ResizeObserver === 'function') {
    bar._todayDateRO = new ResizeObserver(() => _todayFitBarDate());
    bar._todayDateRO.observe(bar);
  }
  const w = _todayCfg?.widgets?.weather;
  if (!w || w.lat == null) return;
  try {
    const data = await _todayWeather();
    const el = document.getElementById('todayBarWeather');
    if (!el) return;
    const kind = _todayWeatherKind(data.current.code, data.current.isDay);
    const rain = _todayNextRain(data.hours);
    const t = v => v == null ? '–' : `${Math.round(v)}°`;
    // Icon + temperature only; the rest is in the tooltip and the weather tile
    el.innerHTML = `<span class="today-wx-icon">${SVGICONS[kind.icon](20, 20)}</span><strong>${t(data.current.temp)}</strong>`;
    el.title = [data.label, kind.label, `${t(data.today?.min)} / ${t(data.today?.max)}`,
      rain ? `rain ${rain.precip} % from ${rain.time.slice(11, 16)}` : ''].filter(Boolean).join(' · ');
  } catch { /* weather is optional in the bar */ }
}

// ---- Swipe actions on small screens (Needs attention, Boards → Last edited) ----
// Like the mail view's message list (mailview.js — same CSS, _mvSwipeSnap, _MV_SWIPE_BTN):
// mails: right → Mark as read + Flag (orange) / Clear flag, left → Move (folder) + Delete; cards: right → Edit, left → Move (column) + Delete.

/** Swipeable rows: mails and cards of Needs attention, cards of the Boards tile's "Last edited". */
const _TODAY_SWIPE_ROW = ':is(.today-mail-row, .today-kcard, .dashboard-recent-item)';

const _TODAY_SWIPE_MQ = '(max-width: 767px), (max-height: 500px)';
let _todaySwipeOpen = null;   // { row, offset } of the row that is swiped open

function _todaySwipeLayers(row) {
  const wrap = row.parentElement;
  let start = wrap.querySelector(':scope > .mv-swipe-actions--start');
  let end   = wrap.querySelector(':scope > .mv-swipe-actions--end');
  if (!end) {
    const mail = row.classList.contains('today-mail-row');
    const btn = (act, icon, label, cls) =>
      `<button type="button" class="mv-swipe-btn mv-swipe-btn--${cls}" data-today-swipe="${act}" title="${label}" aria-label="${label}">${icon}</button>`;
    wrap.insertAdjacentHTML('afterbegin',
      // Mails: Mark as read (unread ones — the flagged list may hold read mails) + Flag / Clear flag
      `<div class="mv-swipe-actions mv-swipe-actions--start">${!mail ? btn('edit', SVGICONS.edit(20, 20), 'Edit', 'read')
        : (row.dataset.unread ? btn('read', SVGICONS.markRead(20, 20), 'Mark as read', 'read') : '')
          + (row.dataset.flag ? btn('unflag', SVGICONS.flag(20, 20), 'Clear flag', 'flag') : btn('flag', SVGICONS.flag(20, 20), 'Flag', 'flag'))}</div>`
      + `<div class="mv-swipe-actions mv-swipe-actions--end">${btn('move', SVGICONS.moveTo(20, 20), mail ? 'Move to folder' : 'Move to column', 'move')}`
      + `${btn('delete', SVGICONS.delete(20, 20), 'Delete', 'delete')}</div>`);
    start = wrap.querySelector(':scope > .mv-swipe-actions--start');
    end   = wrap.querySelector(':scope > .mv-swipe-actions--end');
  }
  return { start, end, startW: start.children.length * _MV_SWIPE_BTN, endW: end.children.length * _MV_SWIPE_BTN };
}

function _todaySwipeSet(row, offset, animate) {
  const { start, end } = _todaySwipeLayers(row);
  for (const el of [row, start, end]) el.classList.toggle('mv-swipe-anim', !!animate);
  row.style.transform = offset ? `translateX(${offset}px)` : '';
  start.style.width = `${Math.max(0, offset)}px`;
  end.style.width   = `${Math.max(0, -offset)}px`;
}

function _todaySwipeClose(animate = true) {
  if (!_todaySwipeOpen) return;
  const { row } = _todaySwipeOpen;
  _todaySwipeOpen = null;
  if (!row.isConnected) return;
  _todaySwipeSet(row, 0, animate);
  setTimeout(() => {
    if (_todaySwipeOpen?.row !== row) row.parentElement?.querySelectorAll(':scope > .mv-swipe-actions').forEach(el => el.remove());
  }, animate ? 220 : 0);
}

/** { board, cardId, text } of a swiped card row (Needs attention: _todayCardMap, Last edited: data attributes). */
function _todaySwipeCard(row) {
  const entry = _todayCardMap.get(row.dataset.cardKey);
  if (entry) return { board: entry.board, cardId: entry.card.id, text: entry.card.text };
  if (row.dataset.board && row.dataset.cardId)
    return { board: row.dataset.board, cardId: row.dataset.cardId, text: row.querySelector('.card-text')?.textContent || '' };
  return null;
}

async function _todaySwipeAction(act, row) {
  _todaySwipeClose(false);
  if (row.classList.contains('today-mail-row')) {
    const { accountId, msgId } = row.dataset;
    if (act === 'read') _mailToggleRead(accountId, msgId, true);
    else if (act === 'unflag') _mailFlag(accountId, msgId, null);
    else if (act === 'flag') _mailFlag(accountId, msgId, _MV_SWIPE_FLAG);
    else if (act === 'delete') _mailDelete(accountId, msgId);
    else if (act === 'move') {
      const folder = await _todayPickMailFolder(accountId);
      if (folder) _mailMove(accountId, msgId, folder);
    }
    return;
  }
  const target = _todaySwipeCard(row);
  if (!target) return;
  const { board, cardId } = target;
  if (act === 'edit') { _todayEditCard(board, cardId); return; }
  try {
    if (act === 'delete') {
      if (!await showConfirm(`Delete card "${target.text}"?`, { okLabel: 'Delete', danger: true })) return;
      await _dashDeleteCard(board, cardId);
      _todayFlash('Card deleted');
    } else if (act === 'move') {
      const data = await fetch(`/api/${encodeURIComponent(board)}/board`).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
      const from = data.columns.find(c => c.cards.some(x => x.id === cardId));
      if (!from) throw new Error('card not found');
      const to = await _todayPick('Move to column', data.columns.filter(c => c !== from)
        .map(c => ({ value: c.id, label: c.title, icon: `<span class="today-pick-dot" style="--card-color:${escHtml(c.color || 'var(--text-muted)')}"></span>` })));
      if (!to) return;
      await _dashMoveCard(board, cardId, from.id, to);
      _todayFlash(`Moved to ${escHtml(data.columns.find(c => c.id === to)?.title || '')}`);
    }
  } catch (err) {
    showMessage(`Could not ${act === 'delete' ? 'delete' : 'move'} the card: ${err.message}`);
  }
  _todayRefresh('cards');
  if (row.classList.contains('dashboard-recent-item')) _todayLoadTile('boards');   // counts + Last edited
}

/** Folder of the account to move a mail to: recent folders first, then all (indented by depth). */
async function _todayPickMailFolder(accountId) {
  let folders;
  try {
    const res = await fetch(`/api/dashboard/mail/${encodeURIComponent(accountId)}/folders`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    folders = ((await res.json()).folders || []).filter(f => !f.noselect);
  } catch (err) {
    showMessage(`Could not load the mail folders: ${err.message}`);
    return null;
  }
  const current = _mailAccountsMeta.find(a => a.accountId === accountId)?.folder || 'INBOX';
  folders = folders.filter(f => f.path !== current).sort((a, b) => a.path.localeCompare(b.path));
  const icon = SVGICONS.folder(12, 12);
  const item = f => ({ value: f.path, label: f.name || f.path, icon,
    depth: f.delimiter ? f.path.split(f.delimiter).length - 1 : 0 });
  const recents = _getRecentFolders(accountId).map(p => folders.find(f => f.path === p)).filter(Boolean);
  return _todayPick('Move to folder', [
    ...recents.map(f => ({ ...item(f), depth: 0 })),
    ...(recents.length ? [{ separator: true }] : []),
    ...folders.map(item),
  ], { filter: folders.length > 8 });
}

/** Small modal list (mail view picker look); resolves with the chosen value or null. */
function _todayPick(title, items, { filter = false } = {}) {
  document.querySelector('.today-picker')?._todayDone?.(null);
  const box = document.createElement('div');
  box.className = 'mv-picker today-picker';
  box.innerHTML = `<div class="mv-picker-box" role="dialog" aria-modal="true">
      <div class="mv-picker-title">${escHtml(title)}</div>
      ${filter ? '<input type="search" class="modal-input mv-picker-filter" placeholder="Filter…" autocomplete="off" spellcheck="false">' : ''}
      <div class="mv-picker-list">${items.map(it => it.separator ? '<div class="ctx-separator"></div>'
        : `<button class="mv-picker-item" data-pick="${escHtml(it.value)}" style="--mv-depth:${it.depth || 0}">${it.icon || ''}<span>${escHtml(it.label)}</span></button>`).join('')
        || '<p class="today-muted">Nothing to choose from.</p>'}</div>
      <div class="mv-picker-foot"><button class="btn" data-pick-cancel="1">Cancel</button></div>
    </div>`;
  document.body.appendChild(box);
  return new Promise(resolve => {
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
    const done = v => { box.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    box._todayDone = done;
    document.addEventListener('keydown', onKey, true);
    box.addEventListener('click', e => {
      if (e.target === box || e.target.closest('[data-pick-cancel]')) { done(null); return; }
      const it = e.target.closest('[data-pick]');
      if (it) done(it.dataset.pick);
    });
    box.querySelector('.mv-picker-filter')?.addEventListener('input', e => {
      const q = e.target.value.trim().toLowerCase();
      box.querySelectorAll('.mv-picker-item').forEach(el => { el.hidden = !!q && !el.textContent.toLowerCase().includes(q); });
      box.querySelectorAll('.ctx-separator').forEach(el => { el.hidden = !!q; });
    });
  });
}

/** Touch swipe on the rows of Needs attention / Last edited (small screens only, not while editing the layout). */
function _todayWireSwipe(body) {
  let g = null;   // gesture: { row, x0, y0, base, mode: 'pending' | 'swipe', startW, endW, offset, closedOther }
  let suppressClick = 0;
  body.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || _todayEdit || !matchMedia(_TODAY_SWIPE_MQ).matches) return;
    if (e.target.closest('.mv-swipe-actions, .today-check, .card-link-badge')) return;
    const row = e.target.closest(`.today-swipe > ${_TODAY_SWIPE_ROW}`);
    if (!row) return;
    const closedOther = !!_todaySwipeOpen && _todaySwipeOpen.row !== row;
    if (closedOther) _todaySwipeClose();
    g = { row, x0: e.clientX, y0: e.clientY, base: _todaySwipeOpen?.row === row ? _todaySwipeOpen.offset : 0, mode: 'pending', offset: 0, closedOther };
  });
  body.addEventListener('pointermove', e => {
    if (!g || e.pointerType !== 'touch') return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (g.mode === 'pending') {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }   // vertical: let the page scroll
      if (Math.abs(dx) < 10) return;
      g.mode = 'swipe';
      Object.assign(g, _todaySwipeLayers(g.row));
    }
    const raw = g.base + dx;
    const max = raw > 0 ? g.startW : g.endW;
    const over = Math.abs(raw) - max;
    g.offset = over > 0 ? Math.sign(raw) * (max + over / 4) : raw;   // rubber band beyond the actions
    _todaySwipeSet(g.row, g.offset, false);
  });
  const end = e => {
    if (!g || e.pointerType !== 'touch') return;
    const done = g;
    g = null;
    if (done.mode !== 'swipe') {
      if (_todaySwipeOpen?.row === done.row) { suppressClick = Date.now(); _todaySwipeClose(); }
      else if (done.closedOther) suppressClick = Date.now();
      return;
    }
    suppressClick = Date.now();
    const target = e.type === 'pointercancel' ? 0 : _mvSwipeSnap(done.offset, done.startW, done.endW);
    _todaySwipeOpen = { row: done.row, offset: target };
    if (target) _todaySwipeSet(done.row, target, true);
    else _todaySwipeClose();
  };
  body.addEventListener('pointerup', end);
  body.addEventListener('pointercancel', end);
  // Capture: a swipe or the closing tap must not also open the card / mail
  body.addEventListener('click', e => {
    const btn = e.target.closest('[data-today-swipe]');
    if (btn) {
      e.stopPropagation();
      _todaySwipeAction(btn.dataset.todaySwipe, btn.closest('.today-swipe').querySelector(`:scope > ${_TODAY_SWIPE_ROW}`));
      return;
    }
    if (Date.now() - suppressClick < 400) { e.stopPropagation(); e.preventDefault(); return; }
    if (_todaySwipeOpen) { e.stopPropagation(); e.preventDefault(); _todaySwipeClose(); }   // Last edited rows are links
  }, true);
  window.addEventListener('scroll', () => { if (_todaySwipeOpen && !g) _todaySwipeClose(); }, { passive: true, capture: true });
}

// ---- Event delegation (cards, events, mails in all tiles) ----

function _todayWireDelegation() {
  const grid = document.getElementById('todayGrid');

  const cardAt = target => {
    const el = target.closest('[data-card-key]');
    return el ? { el, entry: _todayCardMap.get(el.dataset.cardKey) } : null;
  };

  grid.addEventListener('click', e => {
    if (_todayEdit) return;
    if (e.target.closest('.today-setup-link')) { e.preventDefault(); openSettingsDialog('todaySection'); return; }
    // Note page (Notes tile, search): plain click opens the detail panel (Edit there = note dialog);
    // modifier / middle click keeps the board link
    const npage = e.target.closest('.today-npage[data-page-id]');
    if (npage) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      _openNoteDetail(npage.dataset.board, npage.dataset.pageId);
      return;
    }
    const check = e.target.closest('[data-act="done"]');
    if (check) { e.stopPropagation(); const c = cardAt(check); if (c?.entry) _todayMarkDone(c.el, c.entry); return; }
    const c = cardAt(e.target);
    if (c?.entry && e.target.closest('.card-link-badge')) { _dashMarkRead(c.entry.board, c.entry.card); c.el.classList.remove('card--unread'); return; }
    if (c?.entry) { _openCardDetail(c.entry.board, c.entry.card); return; }   // viewing keeps it unread
    // Boards tile → Last edited: a card opens the detail panel (modifier / middle click: its board)
    const recent = e.target.closest('a.dashboard-recent-item[data-card-id]');
    if (recent) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      _openLinkedCard(recent.dataset.board, recent.dataset.cardId);
      return;
    }
    if (e.target.closest('.today-ev-meet')) return;   // meeting link opens itself in a new tab
    if (e.target.closest('[data-route-to]')) return;  // route button: today-route.js (document listener)
    const ev = e.target.closest('.today-ev[data-uid]');
    if (ev) { _openEventDetail(ev.dataset.accountId, ev.dataset.uid, ev.dataset.webUrl || ''); return; }
    const draft = e.target.closest('.today-mail-row[data-draft][data-msg-id]');
    if (draft) { _todayOpenDraft(draft.dataset.accountId, draft.dataset.msgId, draft.dataset.folder); return; }
    const mail = e.target.closest('.today-mail-row[data-msg-id]');
    if (mail) _openMailDetail(mail.dataset.accountId, mail.dataset.msgId, mail.dataset.folder || undefined);
  });

  grid.addEventListener('contextmenu', e => {
    if (_todayEdit) return;
    const c = cardAt(e.target);
    const ev = !c && e.target.closest('.today-ev[data-uid]');
    const mail = !c && !ev && e.target.closest('.today-mail-row[data-msg-id]');
    const board = !c && !ev && !mail && e.target.closest('.today-board[data-board]');
    if (board) { e.preventDefault(); e.stopPropagation(); _todayBoardMenu(e, board.dataset.board); return; }
    if (!c?.entry && !ev && !mail) return;
    // Search hits from other folders: the mail context menu acts on the account folder only
    if (mail && mail.dataset.folder) return;
    e.preventDefault();
    e.stopPropagation();
    if (c?.entry) showDashboardContextMenu(e.clientX, e.clientY, c.entry.board, c.entry.card);
    else if (ev) _showCalEventContextMenu(e, ev.dataset.accountId, ev.dataset.uid, ev.dataset.webUrl || '');
    else _showMailContextMenu(e.clientX, e.clientY, mail.dataset.accountId, mail.dataset.msgId, mail.dataset.unread === '1', mail.dataset.flag || null);
  });

  // Tile edit controls (size / hide); drag is pointer-based
  grid.addEventListener('change', e => {
    const sel = e.target.closest('.today-tile-size');
    if (!sel || !_todayEdit) return;
    _todayEditUpdate(sel.closest('.today-tile').dataset.tile, { size: sel.value });
  });
  grid.addEventListener('click', e => {
    const hide = e.target.closest('.today-tile-hide');
    if (!hide || !_todayEdit) return;
    const id = hide.closest('.today-tile').dataset.tile;
    _todayEdit.draft.tiles = _todayEdit.draft.tiles.filter(t => t.id !== id);
    _todayEditCommit();
  });
  grid.addEventListener('pointerdown', _todayDragStart);
}

async function _todayMarkDone(rowEl, { board, card }) {
  const doneCls = rowEl.classList.contains('card') ? 'card--done' : 'today-card-row--done';
  rowEl.classList.add(doneCls);
  try {
    await _dashPatchCard(board, card.id, c => { c.done = true; c.doneAt = new Date().toISOString(); c.unread = false; });
    _todayFlash(`${ICONS.done} done`);
  } catch {
    rowEl.classList.remove(doneCls);
    showMessage('Could not mark the card as done.');
    return;
  }
  setTimeout(() => _todayRefresh('cards'), 350);
}

/**
 * Reload the tiles that show cards or mail after an action elsewhere (card / mail context menu,
 * detail panel — dashboard.js / menus.js call this after changes).
 * Only the changed data is fetched again; the calendar stays cached for this load cycle.
 */
function _todayRefresh(kind) {
  if (_todaySearchBusy()) { _todayDefer(d => d.kinds.add(kind || 'cards')); return; }
  const urls  = kind === 'mail'     ? [/^\/api\/dashboard\/mail$/]
              : kind === 'calendar' ? [/^\/api\/dashboard\/calendar/]
              : [/^\/api\/today\/widgets\/cards/, /^\/api\/achievements\//];
  const tiles = kind === 'mail' ? ['attention'] : kind === 'calendar' ? ['agenda'] : ['agenda', 'attention', 'progress'];
  for (const url of [..._todayFetchMemo.keys()]) if (urls.some(re => re.test(url))) _todayFetchMemo.delete(url);
  for (const id of tiles) if (_todayActiveTileIds().includes(id)) _todayLoadTile(id);
}

// ---- In-place editing (card / note dialogs without loading the board page) ----
// The board context of state.js / cards.js (setBoardContext) and one lazily created
// notes module are pointed at the edited item's board; the board is never rendered.

/** Promise chain: one context switch at a time (fast double clicks). */
let _todayEditQueue = Promise.resolve();
function _todayEditSerial(fn) {
  const run = _todayEditQueue.then(fn, fn);
  _todayEditQueue = run.catch(() => {});
  return run;
}

/** Wait for pending card / note saves, then switch the board context (loads the board JSON). */
async function _todaySwitchBoard(board) {
  await flushBoardSave();
  await window._notesModule?.flushNotesSave();
  if (BOARD_NAME === board && state.columns.length) {
    // Same board: refresh to pick up changes made elsewhere since the last edit
    await load();
    return;
  }
  setBoardContext(board);
  await load();
}

function _todayBoardUrl(board, hash) {
  return appUrl(`/board/${encodeURIComponent(board)}#${hash}`);
}

/** Open the card edit dialog on Today. */
// fullscreen (Edit from the detail panel): open the dialog in the panel's mode; omitted = the dialog's own last mode
function _todayEditCard(board, cardId, { fullscreen } = {}) {
  return _todayEditSerial(async () => {
    try { await _todaySwitchBoard(board); }
    catch (e) { showMessage(e.message || 'Failed to load the board.'); return; }
    const col  = state.columns.find(c => c.cards.some(k => k.id === cardId));
    const card = col?.cards.find(k => k.id === cardId);
    if (!card) { showMessage('This card no longer exists.'); _todayRefresh('cards'); return; }
    openEditModal(col.id, card);
    if (fullscreen !== undefined && fullscreen !== _cardFullscreen) toggleCardFullscreen();
    const goBtn = document.getElementById('modalGoBoardBtn');
    goBtn.href = _todayBoardUrl(board, `card:${cardId}`);
    goBtn.style.display = '';
    goBtn.onclick = async e => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;   // new tab: leave the dialog open
      e.preventDefault();
      const href = goBtn.href;
      await tryCloseModal();
      if (document.getElementById('modal').style.display !== 'none') return;   // close cancelled
      await flushBoardSave();
      window.location.href = href;
    };
    // Linked note pages of the card: load that board's notes in the background
    _todayNotesFor(board).then(() => {
      if (modalMode === 'edit' && editCardId === cardId) renderCardLinkedPages(cardId);
    }).catch(() => {});
  });
}

/** Called by closeModal() after an in-place card edit: save, then refresh the card tiles. */
async function _todayAfterCardEdit() {
  await flushBoardSave();
  _todayRefresh('cards');
}

/** Notes module pointed at `board`, its notes loaded (created on first use). */
async function _todayNotesFor(board) {
  const nm = window._notesModule;
  if (nm && nm.getBoardName() === board && nm.getNotesState().items.length) return nm;
  let webdavEnabled = false;
  try {
    const r = await fetch(`/api/${encodeURIComponent(board)}/webdav-config`);
    if (r.ok) webdavEnabled = !!(await r.json()).enabled;
  } catch { /* notes still load from CouchDB */ }
  if (!nm) {
    await editorReady;
    window._notesModule = _createNotesModule({
      apiBase:   `/api/${encodeURIComponent(board)}`,
      boardName: board,
      webdavEnabled,
      headless:  true,
      onClose:   () => _todayAfterNoteEdit(),
      goToBoard: pageId => { window.location.href = _todayBoardUrl(window._notesModule.getBoardName(), `note:${pageId}`); },
      // Linked card in the note dialog: in place as well (with Go to board)
      hooks:     { openEditModal: (colId, card) => _todayEditCard(window._notesModule.getBoardName(), card.id) },
    });
  } else {
    await nm.flushNotesSave();
    nm.setBoard({ apiBase: `/api/${encodeURIComponent(board)}`, boardName: board, webdavEnabled });
  }
  await window._notesModule.loadNotes();
  return window._notesModule;
}

/** Open the note page dialog on Today. */
function _todayEditNote(board, pageId, { fullscreen } = {}) {
  return _todayEditSerial(async () => {
    let nm;
    try {
      // Board state too: linked-card titles, "Create card" and auto-save settings come from it
      await _todaySwitchBoard(board);
      nm = await _todayNotesFor(board);
    } catch (e) { showMessage(e.message || 'Failed to load the notes.'); return; }
    if (!nm.findNotePage(pageId, nm.getNotesState().items)) { showMessage('This note page no longer exists.'); _todayReloadNotes(); return; }
    await nm.openNoteModal(pageId);
    if (fullscreen !== undefined) nm.setNoteFullscreen?.(fullscreen);
  });
}

/** New note page on `board`, in place (a sticky turned into a page); prefill as notes.js addNotePage. */
function _todayNewNote(board, prefill) {
  return _todayEditSerial(async () => {
    let nm;
    try {
      await _todaySwitchBoard(board);
      nm = await _todayNotesFor(board);
    } catch (e) { showMessage(e.message || 'Failed to load the notes.'); return; }
    await nm.addNotePage(null, prefill);
  });
}

let _todayNoteCloseT = null;
function _todayAfterNoteEdit() {
  // The save button awaits the save before closing; debounced saves (tree ops) get a moment
  clearTimeout(_todayNoteCloseT);
  _todayNoteCloseT = setTimeout(async () => {
    await window._notesModule?.flushNotesSave();
    await flushBoardSave();
    _todayReloadNotes();
    _todayRefresh('cards');
  }, 100);
}

function _todayReloadNotes() {
  for (const url of [..._todayFetchMemo.keys()]) if (/^\/api\/today\/widgets\/notes/.test(url)) _todayFetchMemo.delete(url);
  if ((_todayEdit?.draft || _todayLayout)?.tiles.some(t => t.id === 'notes')) _todayLoadTile('notes');
}

/**
 * Remove a mail from the Needs attention lists right away; count follows. `list`: only from that
 * list ('mail' = unread — marked read, 'flagged' — unflagged), else from all (moved or deleted).
 */
function _todayDropMail(accountId, msgId, list = null) {
  const scope = list ? `details.today-att[data-key="${list}"] ` : '';
  document.querySelectorAll(`${scope}.today-mail-row[data-account-id="${CSS.escape(accountId)}"][data-msg-id="${CSS.escape(msgId)}"]`).forEach(row => {
    const att = row.closest('details.today-att');
    (row.closest('.today-swipe') || row).remove();
    const count = att?.querySelector('.today-att-count');
    if (count) {
      const n = Math.max(0, (parseInt(count.textContent, 10) || 1) - 1);
      count.textContent = String(n);
      if (!n) att.remove();
    }
  });
}

// ---- Layout editing ----

/** Edit state of one breakpoint, started from the layout currently resolved for it. */
function _todayEditState(bp, layout) {
  return { bp, draft: JSON.parse(JSON.stringify({ columns: layout.columns, tiles: layout.tiles })),
           derived: layout.derived, from: layout.from, dirty: false };
}

/**
 * Edit mode spans screen sizes: each breakpoint has its own draft (`_todayEdit.drafts`). When the
 * window crosses a breakpoint, the current draft is parked and the new size's layout is edited;
 * Save writes every changed size.
 */
function _todayStartEdit() {
  _todayEdit = { ..._todayEditState(_todayBp, _todayLayout), drafts: {} };
  document.getElementById('today').classList.add('today--editing');
  _todayMarkEditBtn(true);
  _todayRenderEditBar();
  _todayApplyLayout(_todayEdit.draft);
  _todayMeasure();
}

/** Window resized while editing: switch to the layout of the new screen size. */
function _todayEditResize() {
  if (!_todayEdit) return;
  const bp = _todayBpFor(_todayWindowWidth());
  // On an extra-large screen a smaller size picked in the edit badge stays selected
  if (bp === _todayEdit.bp || (bp === 'xl' && _todayEdit.preview)) { _todayMeasure(); return; }
  _todayEditSwitch(bp);
}

// Width a smaller screen size is previewed at on an extra-large screen (edit badge drop-down)
const _TODAY_PREVIEW_W = { lg: 1400, md: 980, sm: 390 };

/**
 * Edit the layout of breakpoint `bp`. On an extra-large screen a smaller `bp` is previewed: the
 * grid is narrowed to that size's width (`_TODAY_PREVIEW_W`) and the layout resolved for it.
 */
function _todayEditSwitch(bp) {
  const { drafts, ...cur } = _todayEdit;
  drafts[cur.bp] = cur;
  const preview = _todayBpFor(_todayWindowWidth()) === 'xl' && bp !== 'xl';
  _todaySyncPreview(preview ? _TODAY_PREVIEW_W[bp] : 0);
  const layout = _todayResolveLayout(_todayCfg?.layouts, bp, _todayKnownTiles(), _todayViewportWidth());
  _todayBp = bp;
  _todayLayout = layout;
  _todayEdit = { ...(drafts[bp] || _todayEditState(bp, layout)), drafts, preview };
  delete drafts[bp];
  const shown = new Set([...document.querySelectorAll('#todayGrid .today-tile')].map(el => el.dataset.tile));
  _todayApplyLayout(_todayEdit.draft);
  for (const t of _todayEdit.draft.tiles) if (!shown.has(t.id) && _todayTileEls.get(t.id)?.dataset.loaded !== '1') _todayLoadTile(t.id);
  _todayRenderEditBar();
  _todayMeasure();
}

function _todaySyncPreview(width) {
  const root = document.getElementById('today');
  root.classList.toggle('today--preview', !!width);
  if (width) root.style.setProperty('--today-preview-w', `${width}px`);
  else root.style.removeProperty('--today-preview-w');
}

/** Layouts to store: the saved ones plus every changed draft (and the current one when `withCurrent`). */
function _todayEditLayouts(withCurrent) {
  const out = { ...(_todayCfg.layouts || {}) };
  const plain = d => ({ columns: d.columns, tiles: d.tiles.map(({ id, col, order, size }) => ({ id, col, order, size })) });
  for (const st of Object.values(_todayEdit.drafts)) if (st.dirty) out[st.bp] = plain(st.draft);
  if (withCurrent) out[_todayEdit.bp] = plain(_todayEdit.draft);
  return out;
}

function _todayEndEdit(saved) {
  _todayEdit = null;
  _todaySyncPreview(0);
  document.getElementById('today').classList.remove('today--editing');
  _todayMarkEditBtn(false);
  document.getElementById('todayEditBar').style.display = 'none';
  _todayLayout = null;   // force re-applying the stored (saved: new) layout over the draft
  _todayRelayout();
}

function _todayEditCommit(keepId) {
  const d = _todayEdit.draft;
  // Renumber orders per column
  d.tiles.sort((a, b) => a.col - b.col || a.order - b.order);
  const next = d.columns.map(() => 0);
  for (const t of d.tiles) t.order = next[t.col]++;
  _todayOneAvailable(d.tiles, keepId);
  _todayEdit.dirty = true;
  const shown = new Set([...document.querySelectorAll('#todayGrid .today-tile')].map(el => el.dataset.tile));
  _todayApplyLayout(d);
  for (const t of d.tiles) if (!shown.has(t.id) && _todayTileEls.get(t.id)?.dataset.loaded !== '1') _todayLoadTile(t.id);
  _todayRenderEditBar();
  _todayMeasure();
}

function _todayEditUpdate(id, patch) {
  const t = _todayEdit.draft.tiles.find(x => x.id === id);
  if (!t) return;
  Object.assign(t, patch);
  _todayEditCommit(patch.size === 'available' ? id : undefined);
}

function _todayRenderEditBar() {
  const bar = document.getElementById('todayEditBar');
  const { bp, draft, derived, dirty, from } = _todayEdit;
  const bpDef = TODAY_BPS.find(b => b.key === bp);
  const hasOwn = !!_todayCfg?.layouts?.[bp];
  const hidden = _todayEditHidden();
  const otherDirty = Object.values(_todayEdit.drafts).filter(st => st.dirty).map(st => st.bp);
  bar.style.display = '';
  const status = derived && !dirty ? `derived${from ? ` from ${escHtml(from)}` : ''}` : 'custom';
  // Extra-large screens can preview and edit every size; smaller ones edit their own (resize to switch)
  const badge = _todayBpFor(_todayWindowWidth()) === 'xl'
    ? `<select class="today-edit-badge today-edit-bp" title="Screen size to edit — smaller sizes are previewed at their width">${TODAY_BPS.map(b =>
        `<option value="${b.key}"${b.key === bp ? ' selected' : ''}>${escHtml(b.label)}${_todayEdit.drafts[b.key]?.dirty ? ' · changed' : ''}</option>`).join('')}</select>
       <span class="today-edit-status">${status}</span>`
    : `<span class="today-edit-badge" title="The layout applies to this screen size — resize the window to edit another one">${escHtml(bpDef.label)} · ${status}</span>`;
  bar.innerHTML = `${badge}
    ${otherDirty.length ? `<span class="today-edit-pending" title="Changed layouts of other screen sizes, saved together with this one">also changed: ${otherDirty.map(escHtml).join(', ')}</span>` : ''}
    <span class="today-edit-cols">${draft.columns.map((c, i) => `<span class="today-edit-col">Col ${i + 1}
      <select data-col-width="${i}" title="Relative column width">${[1, 2, 3].map(w => `<option value="${w}"${c.width === w ? ' selected' : ''}>${w}×</option>`).join('')}</select>
      ${draft.columns.length > 1 ? `<button class="today-edit-x" data-col-remove="${i}" title="Remove column (its tiles move to the neighbour)">${SVGICONS.close(8, 8)}</button>` : ''}</span>`).join('')}
      ${draft.columns.length < 4 ? '<button class="btn" data-edit="add-col">+ Column</button>' : ''}</span>
    <button class="btn" data-edit="add-tile"${hidden.length ? '' : ' disabled'} title="${hidden.length
      ? 'Add an active widget that is not on this layout (removed before) — also at the end of each column'
      : 'All active widgets are on this layout (inactive ones: Settings → Dashboard → Widgets)'}">+ Widget${hidden.length ? ` (${hidden.length})` : ''}</button>
    <span style="flex:1"></span>
    ${hasOwn ? '<button class="btn" data-edit="reset" title="Remove the custom layout of this screen size and derive it from a larger one">Reset to derived</button>' : ''}
    <button class="btn" data-edit="cancel">Cancel</button>
    <button class="btn btn-accent" data-edit="save"${dirty || derived || otherDirty.length ? '' : ' disabled'}>Save</button>`;

  bar.querySelectorAll('[data-col-width]').forEach(sel => sel.addEventListener('change', () => {
    draft.columns[+sel.dataset.colWidth].width = +sel.value;
    _todayEditCommit();
  }));
  bar.querySelectorAll('[data-col-remove]').forEach(btn => btn.addEventListener('click', () => {
    const i = +btn.dataset.colRemove;
    const target = i > 0 ? i - 1 : 0;
    const base = draft.tiles.filter(t => t.col === target && t.col !== i).length;
    let k = 0;
    for (const t of draft.tiles) {
      if (t.col === i) { t.col = target; t.order = base + 100 + k++; }
      else if (t.col > i) t.col--;
    }
    draft.columns.splice(i, 1);
    _todayEditCommit();
  }));
  bar.querySelector('[data-edit="add-col"]')?.addEventListener('click', () => {
    draft.columns.push({ width: 1 });
    _todayEditCommit();
  });
  bar.querySelector('[data-edit="add-tile"]').addEventListener('click', e => _todayEditAddMenu(e, draft.columns.length - 1));
  bar.querySelector('.today-edit-bp')?.addEventListener('change', e => _todayEditSwitch(e.target.value));
  bar.querySelector('[data-edit="cancel"]').addEventListener('click', () => _todayEndEdit(false));
  bar.querySelector('[data-edit="reset"]')?.addEventListener('click', async () => {
    const layouts = _todayEditLayouts(false);   // other sizes' changes are kept
    delete layouts[bp];
    if (await _todaySaveLayouts(layouts)) _todayEndEdit(true);
  });
  bar.querySelector('[data-edit="save"]').addEventListener('click', async () => {
    // The current size is saved when changed or still derived (as before); other sizes when changed
    if (await _todaySaveLayouts(_todayEditLayouts(dirty || derived))) _todayEndEdit(true);
  });
  _todayEditAddSlots();
}

/** Active widgets (not deactivated in the settings) missing from the layout being edited. */
function _todayEditHidden() {
  return _todayKnownTiles().filter(id => !_todayEdit.draft.tiles.some(t => t.id === id));
}

/** Menu of the missing widgets; the chosen one goes to the end of column `col`. */
function _todayEditAddMenu(e, col) {
  e.stopPropagation();
  openContextMenu(e, _todayEditHidden().map(id => ({
    label: TODAY_TILES[id].title,
    action: () => {
      _todayEdit.draft.tiles.push({ id, col, order: 999, size: 'container' });
      _todayEditCommit();
    },
  })));
}

/** Edit mode: "+ Add widget" at the end of every column while widgets are missing from the layout. */
function _todayEditAddSlots() {
  document.querySelectorAll('#todayGrid .today-col-add').forEach(b => b.remove());
  if (!_todayEdit) return;
  const n = _todayEditHidden().length;
  if (!n) return;
  for (const col of document.querySelectorAll('#todayGrid .today-col')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'today-col-add';
    b.title = `Add one of ${n} widget${n > 1 ? 's' : ''} not on this layout to this column`;
    b.innerHTML = `${SVGICONS.create(12, 12)}<span>Add widget</span>`;
    b.addEventListener('click', e => _todayEditAddMenu(e, +col.dataset.col));
    col.appendChild(b);
  }
}

async function _todaySaveLayouts(layouts) {
  try {
    const res = await fetch('/api/today/config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layouts }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    _todayCfg = data.config;
    _todayFlash(`${ICONS.done} saved`);
    return true;
  } catch (err) {
    showMessage(`Could not save the layout: ${err.message}`);
    return false;
  }
}

// Pointer drag of a tile by its handle: drop position = column under the pointer + tile midpoints
let _todayDrag = null;

function _todayDragStart(e) {
  const handle = e.target.closest('.today-tile-handle');
  if (!handle || !_todayEdit || e.button > 0) return;
  e.preventDefault();
  const tile = handle.closest('.today-tile');
  tile.classList.add('today-tile--dragging');
  const ind = document.createElement('div');
  ind.className = 'today-drop-indicator';
  _todayDrag = { id: tile.dataset.tile, tile, ind, target: null };
  document.addEventListener('pointermove', _todayDragMove);
  document.addEventListener('pointerup', _todayDragEnd, { once: true });
  document.addEventListener('pointercancel', _todayDragEnd, { once: true });
}

function _todayDragMove(e) {
  if (!_todayDrag) return;
  const cols = [...document.querySelectorAll('#todayGrid .today-col')];
  let col = document.elementFromPoint(e.clientX, e.clientY)?.closest('.today-col');
  if (!col) {
    // Between columns / below the tiles: nearest column horizontally
    col = cols.reduce((best, c) => {
      const r = c.getBoundingClientRect();
      const d = e.clientX < r.left ? r.left - e.clientX : e.clientX > r.right ? e.clientX - r.right : 0;
      return !best || d < best.d ? { c, d } : best;
    }, null)?.c;
  }
  if (!col) return;
  const tiles = [...col.querySelectorAll('.today-tile')].filter(t => t !== _todayDrag.tile);
  let index = tiles.length;
  for (let i = 0; i < tiles.length; i++) {
    const r = tiles[i].getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) { index = i; break; }
  }
  _todayDrag.target = { col: +col.dataset.col, index };
  const addBtn = col.querySelector('.today-col-add');   // end of the column = above "+ Add widget"
  if (index < tiles.length) tiles[index].before(_todayDrag.ind);
  else if (addBtn) addBtn.before(_todayDrag.ind);
  else col.appendChild(_todayDrag.ind);
}

function _todayDragEnd() {
  document.removeEventListener('pointermove', _todayDragMove);
  if (!_todayDrag) return;
  const { id, tile, ind, target } = _todayDrag;
  _todayDrag = null;
  tile.classList.remove('today-tile--dragging');
  ind.remove();
  if (!target || !_todayEdit) return;
  const d = _todayEdit.draft;
  const moving = d.tiles.find(t => t.id === id);
  if (!moving) return;
  const others = d.tiles.filter(t => t.col === target.col && t.id !== id).sort((a, b) => a.order - b.order);
  others.splice(target.index, 0, moving);
  moving.col = target.col;
  others.forEach((t, i) => { t.order = i; });
  _todayEditCommit(id);   // a dragged "available" tile keeps its size, another one in the column falls back
}

// ---- Settings (Settings → Today) ----

async function loadTodaySettings() {
  const sec = document.getElementById('todaySection');
  if (!sec) return;
  let cfg;
  try { cfg = await fetch('/api/today/config').then(r => r.json()); } catch { return; }
  const w  = cfg.widgets?.weather || {};
  const cv = cfg.widgets?.cvapp   || {};
  document.getElementById('todayShowBar').checked = cfg.showBar !== false;
  document.querySelector('.today-wrow[data-widget="bar"]')?.classList.toggle('today-wrow--off', cfg.showBar === false);
  document.getElementById('todayRefresh').value = String(_todayRefreshMinutes(cfg));
  document.getElementById('todayAgendaDays').value = String(_todayAgendaRange(cfg));
  document.getElementById('todayStickiesRhythm').value = String(cfg.widgets?.stickies?.rhythm || 0);
  _todayRenderWidgetRows(cfg);
  document.getElementById('todayWeatherLabel').textContent = w.lat != null ? `${w.label || ''} (${(+w.lat).toFixed(2)}, ${(+w.lon).toFixed(2)})` : 'not set';
  const home = cfg.widgets?.map?.home;
  document.getElementById('todayMapHomeLabel').textContent = home ? home.label : 'not set';
  document.getElementById('todayMapHomeClearBtn').hidden = !home;
  document.getElementById('todayCvApiUrl').value    = cv.apiUrl || '';
  document.getElementById('todayCvPublicUrl').value = cv.publicUrl || '';
  const keyEl = document.getElementById('todayCvApiKey');
  keyEl.value = '';
  keyEl.placeholder = cv.hasApiKey ? '•••••• (stored — leave empty to keep)' : 'API key';
  sec.dataset.cfg = JSON.stringify(cfg);
  const qa = _todayQaCfg(cfg);
  document.getElementById('todayQaVisible').value = String(qa.visible);
  document.getElementById('todayQaSize').value    = qa.size;
  document.getElementById('todayQaTitles').checked = qa.showTitles;
  _todayQaRenderList(cfg);
}

/**
 * A widget counts as shown when it is not deactivated and at least one stored layout places it
 * (a widget added later, e.g. Notes, is missing from layouts saved before). Pure.
 */
function _todayWidgetShown(cfg, id) {
  if ((cfg?.disabled || []).includes(id)) return false;
  const layouts = Object.values(cfg?.layouts || {}).filter(Boolean);
  return !layouts.length || layouts.some(l => (l.tiles || []).some(t => t.id === id));
}

/** Settings → Today → Widgets: one row per registered tile (toggle + collapsed settings block). */
function _todayRenderWidgetRows(cfg) {
  const list = document.getElementById('todayWidgetList');
  if (!list) return;
  if (!list.dataset.built) {
    list.dataset.built = '1';
    for (const [id, def] of Object.entries(TODAY_TILES)) {
      const row = document.createElement('div');
      row.className = 'today-wrow';
      row.dataset.widget = id;
      row.innerHTML = `<div class="today-wrow-head">
          ${def.settings
            ? `<button class="today-wrow-expand" aria-expanded="false" title="Settings"><span class="today-wrow-caret" aria-hidden="true">▸</span><span class="today-wrow-title">${escHtml(def.title)}</span></button>`
            : `<span class="today-wrow-expand today-wrow-expand--none"><span class="today-wrow-title">${escHtml(def.title)}</span></span>`}
          <label class="settings-toggle" title="Show this widget on the Today page">
            <input type="checkbox" data-widget-toggle="${id}" aria-label="${escHtml(def.title)} widget">
            <span class="settings-toggle-track"></span>
          </label>
        </div>
        ${def.desc ? `<p class="settings-item-desc today-wrow-desc">${escHtml(def.desc)}</p>` : ''}
        <div class="today-wrow-body" hidden></div>`;
      const block = def.settings && document.querySelector(`#todayWidgetSettings [data-wset="${id}"]`);
      if (block) row.querySelector('.today-wrow-body').appendChild(block);
      row.querySelector('button.today-wrow-expand')?.addEventListener('click', e => {
        const btn = e.currentTarget;
        const body = row.querySelector('.today-wrow-body');
        body.hidden = !body.hidden;
        btn.setAttribute('aria-expanded', String(!body.hidden));
        row.classList.toggle('today-wrow--open', !body.hidden);
      });
      list.appendChild(row);
    }
  }
  for (const input of list.querySelectorAll('[data-widget-toggle]')) {
    const on = _todayWidgetShown(cfg, input.dataset.widgetToggle);
    input.checked = on;
    input.closest('.today-wrow').classList.toggle('today-wrow--off', !on);
  }
  if (_todayExpandWidget) {
    const row = list.querySelector(`.today-wrow[data-widget="${_todayExpandWidget}"]`);
    _todayExpandWidget = null;
    if (row && !row.classList.contains('today-wrow--open')) row.querySelector('button.today-wrow-expand')?.click();
    requestAnimationFrame(() => row?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }
}

function _todaySettingsCfg() {
  try { return JSON.parse(document.getElementById('todaySection').dataset.cfg || '{}'); } catch { return {}; }
}

async function _todaySaveSettings(body, okMsg = 'saved') {
  const res = await fetch('/api/today/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  document.getElementById('todaySection').dataset.cfg = JSON.stringify(data.config);
  if (APP_PATH === '/today') { _todayCfg = data.config; _todaySchedule(); _todayRelayout(); loadToday(); }
  _todayFlash(`${ICONS.done} ${okMsg}`);
  return data.config;
}

function initTodaySettings() {
  const sec = document.getElementById('todaySection');
  if (!sec || sec.dataset.wired) return;
  sec.dataset.wired = '1';
  const result = document.getElementById('todaySettingsResult');
  const report = (msg, ok) => { result.textContent = msg; result.style.display = ''; result.className = `settings-webdav-result settings-webdav-result--${ok ? 'ok' : 'err'}`; };

  document.getElementById('todayShowBar').addEventListener('change', async e => {
    e.target.closest('.today-wrow')?.classList.toggle('today-wrow--off', !e.target.checked);
    try { await _todaySaveSettings({ showBar: e.target.checked }); } catch (err) { report(err.message, false); }
  });
  document.getElementById('todayRefresh').addEventListener('change', async e => {
    try { await _todaySaveSettings({ refreshMinutes: Number(e.target.value) }); } catch (err) { report(err.message, false); }
  });
  document.getElementById('todayAgendaDays').addEventListener('change', async e => {
    const cfg = _todaySettingsCfg();
    try { await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), agenda: { days: Number(e.target.value) } } }); } catch (err) { report(err.message, false); }
  });
  document.getElementById('todayStickiesRhythm').addEventListener('change', async e => {
    const cfg = _todaySettingsCfg();
    const stickies = { ...(cfg.widgets?.stickies || {}), rhythm: Number(e.target.value) };   // keeps the category filter
    try { await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), stickies } }); } catch (err) { report(err.message, false); }
  });
  // Stickies ⇄ Markdown file (today-stickies.js)
  document.getElementById('todayStickiesExport').addEventListener('click', async () => {
    try { report(`Exported ${await _stkExportMd()}.`, true); } catch (err) { report(`Export failed: ${err.message}`, false); }
  });
  const stkFile = document.getElementById('todayStickiesImportFile');
  document.getElementById('todayStickiesImport').addEventListener('click', () => stkFile.click());
  stkFile.addEventListener('change', async () => {
    const file = stkFile.files[0];
    stkFile.value = '';
    if (!file) return;
    try {
      const r = await _stkImportMd(file);
      const n = (v, one, many) => `${v} ${v === 1 ? one : many}`;
      report(`Imported ${file.name}: ${n(r.added, 'sticky', 'stickies')} added, ${r.updated} updated${r.categoriesAdded ? `, ${n(r.categoriesAdded, 'new category', 'new categories')}` : ''}.`, true);
    } catch (err) { report(`Import failed: ${err.message}`, false); }
  });
  document.getElementById('todayWidgetList').addEventListener('change', async e => {
    const input = e.target.closest('[data-widget-toggle]');
    if (!input) return;
    const id  = input.dataset.widgetToggle;
    const cfg = _todaySettingsCfg();
    const off = (cfg.disabled || []).filter(x => x !== id);
    if (!input.checked) off.push(id);
    const body = { disabled: off };
    if (input.checked) body.layouts = _todayLayoutsWith(cfg.layouts, id);
    try {
      const saved = await _todaySaveSettings(body, `${TODAY_TILES[id].title} ${input.checked ? 'shown' : 'hidden'}`);
      _todayRenderWidgetRows(saved);
    } catch (err) { input.checked = !input.checked; report(err.message, false); }
  });

  const results = document.getElementById('todayWeatherResults');
  const search = async () => {
    const q = document.getElementById('todayWeatherQuery').value.trim();
    if (q.length < 2) return;
    results.innerHTML = '<p class="settings-item-desc">Searching…</p>';
    try {
      const r = await fetch(`/api/today/geocode?q=${encodeURIComponent(q)}`);
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      results.innerHTML = data.results.length
        ? data.results.map((p, i) => `<button class="btn today-geo-result" data-i="${i}">${escHtml(p.name)}${p.admin1 ? `, ${escHtml(p.admin1)}` : ''}${p.country ? ` (${escHtml(p.country)})` : ''}</button>`).join('')
        : '<p class="settings-item-desc">No places found.</p>';
      results.querySelectorAll('.today-geo-result').forEach(btn => btn.addEventListener('click', async () => {
        const p = data.results[+btn.dataset.i];
        const cfg = _todaySettingsCfg();
        try {
          await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), weather: { ...(cfg.widgets?.weather?.days ? { days: cfg.widgets.weather.days } : {}), lat: p.lat, lon: p.lon, label: p.name } } });
          results.innerHTML = '';
          loadTodaySettings();
        } catch (err) { report(err.message, false); }
      }));
    } catch (err) { results.innerHTML = `<p class="settings-item-desc">${escHtml(err.message)}</p>`; }
  };
  document.getElementById('todayWeatherSearchBtn').addEventListener('click', search);
  document.getElementById('todayWeatherQuery').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });

  // Map widget: home address (Nominatim — street level, unlike the weather place search)
  const homeResults = document.getElementById('todayMapHomeResults');
  const saveHome = async home => {
    const cfg = _todaySettingsCfg();
    const map = { ...(cfg.widgets?.map || {}) };
    if (home) map.home = home; else delete map.home;
    await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), map } }, home ? 'Home address saved' : 'Home address removed');
    _rtHomeCfg = home || null;   // board pages: the route panel's copy (today-route.js)
    _rtSyncRouteBtns();          // event-location buttons: route ⇄ place icon
    homeResults.innerHTML = '';
    loadTodaySettings();
  };
  const searchHome = async () => {
    const q = document.getElementById('todayMapHomeQuery').value.trim();
    if (q.length < 2) return;
    homeResults.innerHTML = '<p class="settings-item-desc">Searching…</p>';
    try {
      const r = await fetch(`/api/today/route/geocode?q=${encodeURIComponent(q)}&limit=5`);
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      homeResults.innerHTML = data.results.length
        ? data.results.map((p, i) => `<button class="btn today-geo-result" data-i="${i}">${escHtml(p.label)}</button>`).join('')
        : '<p class="settings-item-desc">No address found.</p>';
      homeResults.querySelectorAll('.today-geo-result').forEach(btn => btn.addEventListener('click', async () => {
        const p = data.results[+btn.dataset.i];
        try { await saveHome({ label: p.label, lat: p.lat, lon: p.lon }); document.getElementById('todayMapHomeQuery').value = ''; }
        catch (err) { report(err.message, false); }
      }));
    } catch (err) { homeResults.innerHTML = `<p class="settings-item-desc">${escHtml(err.message)}</p>`; }
  };
  document.getElementById('todayMapHomeSearchBtn').addEventListener('click', searchHome);
  document.getElementById('todayMapHomeQuery').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); searchHome(); } });
  document.getElementById('todayMapHomeClearBtn').addEventListener('click', async () => {
    try { await saveHome(null); } catch (err) { report(err.message, false); }
  });

  document.getElementById('todayCvSaveBtn').addEventListener('click', async () => {
    const cfg = _todaySettingsCfg();
    const cvapp = {
      apiUrl:    document.getElementById('todayCvApiUrl').value.trim(),
      publicUrl: document.getElementById('todayCvPublicUrl').value.trim(),
    };
    const key = document.getElementById('todayCvApiKey').value.trim();
    if (key) cvapp.apiKey = key;
    try {
      await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), cvapp } });
      report('Saved.', true);
      loadTodaySettings();
    } catch (err) { report(err.message, false); }
  });

  _todayQaWire(report);

  document.getElementById('todayEditLayoutBtn').addEventListener('click', () => {
    if (APP_PATH !== '/today') { window.location.href = appUrl('/today?edit=1'); return; }
    document.getElementById('settingsBackdrop')?.style.setProperty('display', 'none');
    if (!_todayEdit) _todayStartEdit();
  });

  document.getElementById('todayResetLayoutsBtn').addEventListener('click', async () => {
    if (!(await showConfirm('Reset the dashboard layouts of all screen sizes to the default?', { okLabel: 'Reset' }))) return;
    try {
      const res = await fetch('/api/today/config/reset-layouts', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (APP_PATH === '/today') { _todayCfg = data.config; _todayRelayout(); loadToday(); }
      report('Layouts reset.', true);
    } catch (err) { report(err.message, false); }
  });
}

// ---- Settings → Today → Quick access ----

let _todayQaEdit    = null;   // open form: { idx (-1 = new), icon, iconFor (URL the fetched icon belongs to) }
let _todayQaDragIdx = null;

/** Stored Quick access settings with defaults (8 always shown, medium icons, titles shown). Pure. */
function _todayQaCfg(cfg) {
  const qa = cfg?.widgets?.quickaccess || {};
  return {
    visible: Number.isInteger(qa.visible) ? qa.visible : 8,
    size:    _TODAY_QA_SIZES.includes(qa.size) ? qa.size : 'm',
    showTitles: qa.showTitles !== false,
    items:   Array.isArray(qa.items) ? qa.items : [],
  };
}

async function _todayQaSave(patch, msg) {
  const cfg = _todaySettingsCfg();
  const quickaccess = { ..._todayQaCfg(cfg), ...patch };
  const saved = await _todaySaveSettings({ widgets: { ...(cfg.widgets || {}), quickaccess } }, msg);
  _todayQaRenderList(saved);
  return saved;
}

function _todayQaRenderList(cfg) {
  const list = document.getElementById('todayQaList');
  if (!list) return;
  const { items } = _todayQaCfg(cfg);
  list.innerHTML = items.length
    ? items.map((it, i) => `
      <div class="calendar-account-row cs-source-row today-qa-row" draggable="true" data-qa-idx="${i}" data-qa="${escHtml(it.id)}">
        <span class="cs-drag-handle" title="Drag to reorder">${_svgDragHandle()}</span>
        <span class="today-qa-preview today-qa-preview--sm">${_todayQaIconBoxHtml(it)}</span>
        <div class="calendar-account-info">
          <strong>${escHtml(it.title || _todayQaHost(it.url))}</strong>
          <span class="settings-item-desc">${escHtml(it.url)}</span>
        </div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" type="button" data-qa-edit="${i}" title="Edit">${SVGICONS.edit(14, 14)}</button>
          <button class="btn btn--icon" type="button" data-qa-del="${i}" title="Delete">${_svgDelete()}</button>
        </div>
      </div>`).join('')
    : '<p class="settings-item-desc" style="margin:4px 0 8px">No links yet.</p>';
  _todayQaImgFallback(list, items);
}

/** Move entry `from` before / onto position `to`. Pure. */
function _todayQaMove(items, from, to) {
  const out = items.slice();
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  return out;
}

function _todayQaMsg(text, ok = false) {
  const el = document.getElementById('todayQaMsg');
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('today-qa-msg--err', !!text && !ok);
}

function _todayQaIconType() {
  return document.querySelector('input[name="todayQaIconType"]:checked')?.value === 'emoji' ? 'emoji' : 'image';
}

/** Form preview: emoji / fetched image / first letter, and the matching controls. */
function _todayQaSyncForm() {
  const type  = _todayQaIconType();
  const form  = document.getElementById('todayQaForm');
  form.querySelector('.today-qa-form-image').hidden = type !== 'image';
  form.querySelector('.today-qa-form-emoji').hidden = type !== 'emoji';
  const emoji = document.getElementById('todayQaEmoji').value.trim();
  const item  = {
    url: document.getElementById('todayQaUrl').value.trim(),
    title: document.getElementById('todayQaTitle').value.trim(),
    icon: type === 'emoji' ? (emoji ? { type: 'emoji', value: emoji } : null) : _todayQaImageIcon(),
  };
  const prev = document.getElementById('todayQaPreview');
  prev.className = `today-qa-preview today-qa--${document.getElementById('todayQaSize').value || 'm'}`;
  prev.innerHTML = _todayQaIconBoxHtml(item);
  _todayQaImgFallback(prev, [item]);
}

/** Image icon of the open form (fetched / uploaded file + the invert checkbox), or null. */
function _todayQaImageIcon() {
  const file = _todayQaEdit?.icon?.file;
  if (!file) return null;
  return document.getElementById('todayQaInvert').checked ? { type: 'image', file, invertDark: true } : { type: 'image', file };
}

function _todayQaOpenForm(idx) {
  const items = _todayQaCfg(_todaySettingsCfg()).items;
  const it = idx >= 0 ? items[idx] : null;
  _todayQaEdit = { idx, icon: it?.icon?.type === 'image' ? it.icon : null, iconFor: it?.url || '' };
  document.getElementById('todayQaUrl').value   = it?.url || '';
  document.getElementById('todayQaTitle').value = it?.title || '';
  document.getElementById('todayQaEmoji').value = it?.icon?.type === 'emoji' ? it.icon.value : '';
  document.getElementById('todayQaInvert').checked = !!it?.icon?.invertDark;
  for (const r of document.querySelectorAll('input[name="todayQaIconType"]')) r.checked = r.value === (it?.icon?.type === 'emoji' ? 'emoji' : 'image');
  document.getElementById('todayQaSaveBtn').textContent = it ? 'Save link' : 'Add link';
  _todayQaMsg('');
  const form = document.getElementById('todayQaForm');
  form.hidden = false;
  document.getElementById('todayQaAddBtn').hidden = true;
  _todayQaSyncForm();
  document.getElementById('todayQaUrl').focus();
}

function _todayQaCloseForm() {
  _todayQaEdit = null;
  _todayQaToggleEmoji(false);
  document.getElementById('todayQaForm').hidden = true;
  document.getElementById('todayQaAddBtn').hidden = false;
}

/** POST the URL / file to the icon endpoint; stores `{ type: 'image', file }` in the form state. */
async function _todayQaLoadIcon(request, iconFor) {
  const res  = await fetch(request.url, request.init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  if (_todayQaEdit) _todayQaEdit = { ..._todayQaEdit, icon: { type: 'image', file: data.file }, iconFor };
  _todayQaSyncForm();
  return data.file;
}

function _todayQaFetchIcon(url) {
  return _todayQaLoadIcon({ url: '/api/today/quickaccess/icon',
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) } }, url);
}

function _todayQaToggleEmoji(show) {
  const pop = document.getElementById('todayQaEmojiPop');
  const btn = document.getElementById('todayQaEmojiBtn');
  if (!pop || typeof _mvRenderEmojiPop !== 'function') return;
  show ??= pop.hidden;
  if (show) _mvRenderEmojiPop(pop);
  pop.hidden = !show;
  btn.setAttribute('aria-expanded', String(show));
}

function _todayQaWire(report) {
  const sizeEl = document.getElementById('todayQaSize');
  document.getElementById('todayQaVisible').addEventListener('change', async e => {
    const n = Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0)));
    e.target.value = String(n);
    try { await _todayQaSave({ visible: n }); } catch (err) { report(err.message, false); }
  });
  sizeEl.addEventListener('change', async () => {
    if (_todayQaEdit) _todayQaSyncForm();
    try { await _todayQaSave({ size: sizeEl.value }); } catch (err) { report(err.message, false); }
  });
  document.getElementById('todayQaTitles').addEventListener('change', async e => {
    try { await _todayQaSave({ showTitles: e.target.checked }); } catch (err) { report(err.message, false); }
  });

  // Entry list: edit / delete / drag to reorder
  const list = document.getElementById('todayQaList');
  list.addEventListener('click', async e => {
    const edit = e.target.closest('[data-qa-edit]');
    if (edit) { _todayQaOpenForm(Number(edit.dataset.qaEdit)); return; }
    const del = e.target.closest('[data-qa-del]');
    if (!del) return;
    const items = _todayQaCfg(_todaySettingsCfg()).items;
    const it = items[Number(del.dataset.qaDel)];
    if (!it || !(await showConfirm(`Remove "${it.title || _todayQaHost(it.url)}" from Quick access?`, { okLabel: 'Remove' }))) return;
    if (_todayQaEdit && _todayQaEdit.idx === Number(del.dataset.qaDel)) _todayQaCloseForm();
    try { await _todayQaSave({ items: items.filter(x => x !== it) }, 'Link removed'); } catch (err) { report(err.message, false); }
  });
  list.addEventListener('dragstart', e => {
    const row = e.target.closest('.today-qa-row');
    if (!row) return;
    _todayQaDragIdx = Number(row.dataset.qaIdx);
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => row.classList.add('cs-row-dragging'), 0);
  });
  list.addEventListener('dragend', () => {
    _todayQaDragIdx = null;
    list.querySelectorAll('.today-qa-row').forEach(r => r.classList.remove('cs-row-dragging', 'cs-row-drag-over'));
  });
  list.addEventListener('dragover', e => {
    const row = e.target.closest('.today-qa-row');
    if (!row || _todayQaDragIdx === null || Number(row.dataset.qaIdx) === _todayQaDragIdx) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    list.querySelectorAll('.today-qa-row').forEach(r => r.classList.toggle('cs-row-drag-over', r === row));
  });
  list.addEventListener('drop', async e => {
    const row = e.target.closest('.today-qa-row');
    if (!row || _todayQaDragIdx === null) return;
    e.preventDefault();
    const to = Number(row.dataset.qaIdx);
    if (to === _todayQaDragIdx) return;
    const items = _todayQaMove(_todayQaCfg(_todaySettingsCfg()).items, _todayQaDragIdx, to);
    _todayQaDragIdx = null;
    if (_todayQaEdit) _todayQaCloseForm();   // indices changed
    try { await _todayQaSave({ items }, 'Order saved'); } catch (err) { report(err.message, false); }
  });

  // Add / edit form
  const form = document.getElementById('todayQaForm');
  document.getElementById('todayQaAddBtn').addEventListener('click', () => _todayQaOpenForm(-1));
  document.getElementById('todayQaCancelBtn').addEventListener('click', _todayQaCloseForm);
  form.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();   // keep the settings dialog open
    if (!document.getElementById('todayQaEmojiPop').hidden) _todayQaToggleEmoji(false); else _todayQaCloseForm();
  });
  form.addEventListener('input', e => { if (e.target.id !== 'todayQaUrl') _todayQaSyncForm(); });
  form.addEventListener('change', e => { if (e.target.name === 'todayQaIconType') _todayQaSyncForm(); });
  document.getElementById('todayQaUrl').addEventListener('change', e => {
    const url = e.target.value.trim();
    const title = document.getElementById('todayQaTitle');
    if (!title.value.trim() && safeLink(url)) title.placeholder = _todayQaHost(url);
  });

  const fetchBtn = document.getElementById('todayQaFetchBtn');
  fetchBtn.addEventListener('click', async () => {
    const url = document.getElementById('todayQaUrl').value.trim();
    if (!safeLink(url)) { _todayQaMsg('Enter an http(s) URL first.'); return; }
    fetchBtn.disabled = true;
    _todayQaMsg('Looking for the best icon…', true);
    try { await _todayQaFetchIcon(url); _todayQaMsg(''); }
    catch (err) { _todayQaMsg(`${err.message} — upload an image or choose an emoji.`); }
    finally { fetchBtn.disabled = false; }
  });
  const fileEl = document.getElementById('todayQaFile');
  document.getElementById('todayQaUploadBtn').addEventListener('click', () => fileEl.click());
  fileEl.addEventListener('change', async () => {
    const file = fileEl.files?.[0];
    fileEl.value = '';
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      // iconFor null: an uploaded image stays when the URL changes
      await _todayQaLoadIcon({ url: '/api/today/quickaccess/icon/upload', init: { method: 'POST', body: fd } }, null);
      _todayQaMsg('');
    } catch (err) { _todayQaMsg(err.message); }
  });

  // Emoji picker (the mail compose picker's categories and recent list)
  const pop = document.getElementById('todayQaEmojiPop');
  document.getElementById('todayQaEmojiBtn').addEventListener('click', () => _todayQaToggleEmoji());
  pop.addEventListener('click', e => {
    const tab = e.target.closest('[data-mv-emoji-tab]');
    if (tab) { _mvEmojiTab = tab.dataset.mvEmojiTab; _mvRenderEmojiPop(pop); return; }
    const em = e.target.closest('[data-mv-emoji]');
    if (!em) return;
    document.getElementById('todayQaEmoji').value = em.dataset.mvEmoji;
    _mvEmojiRemember(em.dataset.mvEmoji);
    _todayQaToggleEmoji(false);
    _todayQaSyncForm();
  });
  // Outside click closes. composedPath(), not e.target.closest(): a category tab re-renders the picker
  // before this runs, so the clicked button is already detached and has no ancestors any more
  const emojiWrap = pop.closest('.mv-emoji-wrap');
  document.addEventListener('click', e => {
    if (!pop.hidden && !e.composedPath().includes(emojiWrap)) _todayQaToggleEmoji(false);
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!_todayQaEdit) return;
    const url   = document.getElementById('todayQaUrl').value.trim();
    const title = document.getElementById('todayQaTitle').value.trim();
    if (!safeLink(url)) { _todayQaMsg('Enter an http(s) URL.'); return; }
    let icon;
    if (_todayQaIconType() === 'emoji') {
      const value = document.getElementById('todayQaEmoji').value.trim();
      if (!value) { _todayQaMsg('Choose an emoji.'); return; }
      icon = { type: 'emoji', value };
    } else {
      // No icon yet, or one fetched for a different URL → fetch it now
      if (!_todayQaEdit.icon || (_todayQaEdit.iconFor !== null && _todayQaEdit.iconFor !== url)) {
        _todayQaMsg('Looking for the best icon…', true);
        try { await _todayQaFetchIcon(url); }
        catch (err) { _todayQaMsg(`${err.message} — upload an image or choose an emoji.`); return; }
      }
      icon = _todayQaImageIcon();
    }
    const items = _todayQaCfg(_todaySettingsCfg()).items.slice();
    const { idx } = _todayQaEdit;
    const entry = { id: idx >= 0 && items[idx] ? items[idx].id : `qa-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, url, icon };
    if (title) entry.title = title;
    if (idx >= 0 && items[idx]) items[idx] = entry; else items.push(entry);
    try {
      await _todayQaSave({ items }, idx >= 0 ? 'Link saved' : 'Link added');
      _todayQaCloseForm();
    } catch (err) { _todayQaMsg(err.message); }
  });
}
