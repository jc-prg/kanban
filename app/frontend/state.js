// Public URL prefix when the app is served from a subdirectory (e.g. "/folder");
// injected by the server as <meta name="base-path">. "" when served at the root.
const BASE_PATH  = document.querySelector?.('meta[name="base-path"]')?.getAttribute('content') || '';
// Prefix an app-absolute path ("/board/x") with BASE_PATH for links and navigation.
const appUrl     = p => BASE_PATH + p;

// editor.js is an ES module: it runs after the classic scripts (deferred), possibly after afterAuth has
// started — with cached assets and a fast server afterAuth can reach the notes module (which creates its
// editor at once) first. Startup code that needs editor.js globals (createMarkdownEditor …) awaits this;
// resolved by editor.js, or after 10 s so a failed editor load never blocks the page.
let _editorReadyResolve;
const editorReady = new Promise(resolve => {
  _editorReadyResolve = resolve;
  setTimeout(resolve, 10_000);
});
globalThis._editorLoaded = () => _editorReadyResolve();
// Current path relative to BASE_PATH ("/focus", "/board/x", "/").
const APP_PATH   = (() => {
  const p = window.location.pathname;
  return BASE_PATH && (p === BASE_PATH || p.startsWith(BASE_PATH + '/')) ? (p.slice(BASE_PATH.length) || '/') : p;
})();

// Test instance (server: TEST_INSTANCE=1 → <meta name="test-instance">): every page title starts
// with "[TEST] ", also after the frontend sets document.title (board, card, note, Today)
(() => {
  const title = document.querySelector?.('title');
  if (!title || !document.querySelector('meta[name="test-instance"]')) return;
  const mark = () => { if (!document.title.startsWith('[TEST] ')) document.title = `[TEST] ${document.title}`; };
  mark();
  new MutationObserver(mark).observe(title, { childList: true, characterData: true, subtree: true });
})();

// Board URLs are /board/<name>; special views (/today, /inbox) are top-level.
const _pathSegs  = APP_PATH.split('/').filter(Boolean);
const _isBoard   = _pathSegs[0] === 'board' && _pathSegs.length > 1;
// Page type: 'board' | 'today' (the server redirects /, /focus and /inbox to /today).
const ROUTE      = _isBoard ? 'board' : 'today';
// Board context. Fixed on board pages; on Today it is switched to the board of the
// card / note being edited in place (setBoardContext) — nothing is rendered then.
let BOARD_NAME   = _isBoard ? _pathSegs[1] : null;
let API_BASE     = _isBoard ? `/api/${BOARD_NAME}` : null;
let API          = _isBoard ? `${API_BASE}/board`  : null;

// Intercept fetch: handle 401 session expiry and detect connection loss.
(function () {
  const _fetch = window.fetch;
  let _offline = false;

  function setOffline(val) {
    if (_offline === val) return;
    _offline = val;
    document.getElementById('connectionBanner').style.display = val ? 'flex' : 'none';
  }

  // 502/503/504 are returned by a reverse proxy when the backend is down.
  const isGatewayError = r => r.status === 502 || r.status === 503 || r.status === 504;

  // Poll every 5 s while offline to detect restoration.
  setInterval(async () => {
    if (!_offline) return;
    try {
      const r = await _fetch(appUrl('/api/auth/verify'));
      if (!isGatewayError(r)) setOffline(false);
    } catch {}
  }, 5000);

  window.fetch = async (url, opts = {}) => {
    const isApi = typeof url === 'string' && url.startsWith('/api/');
    try {
      // All app requests use app-absolute "/api/…" paths; prefix them here
      // so callers don't need to know about BASE_PATH.
      const r = await _fetch(isApi ? appUrl(url) : url, opts);
      if (isApi) {
        if (isGatewayError(r)) setOffline(true);
        else setOffline(false);
      }
      if (r.status === 401 && isApi && !url.startsWith('/api/auth')) {
        if (typeof handleSessionExpired === 'function') handleSessionExpired();
      }
      if (r.status === 403 && isApi && !url.startsWith('/api/auth')) {
        r.clone().json().then(data => {
          if (data?.error === '2FA_REQUIRED' && typeof show2FAForm === 'function') show2FAForm(data.autoSend);
        }).catch(() => {});
      }
      return r;
    } catch (e) {
      if (isApi) setOffline(true);
      throw e;
    }
  };
})();

// ---- Custom confirm dialog ----
function showConfirm(msg, { okLabel = 'Confirm', cancelLabel = 'Cancel', altLabel = null, danger = false } = {}) {
  return new Promise(resolve => {
    document.getElementById('dialogMsg').textContent = msg;
    const okBtn = document.getElementById('dialogOkBtn');
    okBtn.textContent = okLabel;
    okBtn.className = danger ? 'btn btn-confirm-danger' : 'btn btn-accent';
    const cancelBtn = document.getElementById('dialogCancelBtn');
    cancelBtn.textContent = cancelLabel;
    const altBtn = document.getElementById('dialogAltBtn');
    altBtn.textContent = altLabel || '';
    altBtn.style.display = altLabel ? '' : 'none';
    // Three buttons don't fit the default 360px dialog
    const box = okBtn.closest?.('.dialog');
    box?.classList.toggle('dialog--wide', !!altLabel);
    const backdrop = document.getElementById('dialogBackdrop');
    backdrop.style.display = 'flex';

    const finish = result => {
      backdrop.style.display = 'none';
      cancelBtn.textContent = 'Cancel';
      altBtn.style.display = 'none';
      box?.classList.remove('dialog--wide');
      resolve(result);
    };

    okBtn.onclick = () => finish(true);
    altBtn.onclick = () => finish(null);
    cancelBtn.onclick = () => finish(false);

    const onKey = e => {
      if (e.key === 'Enter')  { document.removeEventListener('keydown', onKey); finish(true); }
      if (e.key === 'Escape') { document.removeEventListener('keydown', onKey); finish(false); }
    };
    document.addEventListener('keydown', onKey);
  });
}

// ---- Message dialog (info-only, no cancel) ----
function showMessage(msg) {
  return new Promise(resolve => {
    document.getElementById('dialogMsg').textContent = msg;
    const okBtn = document.getElementById('dialogOkBtn');
    okBtn.textContent = 'OK';
    okBtn.className   = 'btn btn-accent';
    const cancelBtn = document.getElementById('dialogCancelBtn');
    cancelBtn.style.display = 'none';
    document.getElementById('dialogAltBtn').style.display = 'none';
    const backdrop = document.getElementById('dialogBackdrop');
    backdrop.style.display = 'flex';

    const finish = () => {
      backdrop.style.display  = 'none';
      cancelBtn.style.display = '';
      resolve();
    };
    okBtn.onclick = finish;
    const onKey = e => {
      if (e.key === 'Enter' || e.key === 'Escape') { document.removeEventListener('keydown', onKey); finish(); }
    };
    document.addEventListener('keydown', onKey);
  });
}

// ---- Progress dialog (info + Cancel only) ----
/** Show `msg` with a single Cancel button. Returns { cancelled: Promise<void>, close() }. */
function showProgress(msg, { cancelLabel = 'Cancel' } = {}) {
  document.getElementById('dialogMsg').textContent = msg;
  const okBtn     = document.getElementById('dialogOkBtn');
  const cancelBtn = document.getElementById('dialogCancelBtn');
  okBtn.style.display = 'none';
  document.getElementById('dialogAltBtn').style.display = 'none';
  cancelBtn.textContent = cancelLabel;
  const backdrop = document.getElementById('dialogBackdrop');
  backdrop.style.display = 'flex';

  let onCancel;
  const cancelled = new Promise(resolve => { onCancel = resolve; });
  const onKey = e => { if (e.key === 'Escape') finish(true); };
  let done = false;
  function finish(byUser) {
    if (done) return;
    done = true;
    document.removeEventListener('keydown', onKey);
    backdrop.style.display = 'none';
    okBtn.style.display    = '';
    cancelBtn.textContent  = 'Cancel';
    cancelBtn.onclick      = null;
    if (byUser) onCancel();
  }
  cancelBtn.onclick = () => finish(true);
  document.addEventListener('keydown', onKey);
  return { cancelled, close: () => finish(false) };
}

// ---- Constants ----
const COLORS         = ['#7c6af7','#f59e0b','#10b981','#ec4899','#3b82f6','#f97316','#14b8a6','#ef4444'];
const COLORS_NEUTRAL = ['#6b7280'];
const COL_COLORS     = ['#7c6af7','#f59e0b','#10b981','#ec4899','#3b82f6','#f97316','#14b8a6','#06b6d4'];
const PRIORITY_COLORS = ['', '#ef4444', '#f97316', '#f59e0b', '#10b981', '#6b7280'];
const PRIORITY_LABELS = ['—', 'P1', 'P2', 'P3', 'P4', 'P5'];

const CARDS_PER_PAGE = 30;
const CARDS_PER_PAGE_STEPS = [30, 50, 100, 200, 500];
// Cards shown per column at first and per "load more" (board setting cardsPerPage)
function cardsPerPage() {
  const n = state?.settings?.cardsPerPage;
  return CARDS_PER_PAGE_STEPS.includes(n) ? n : CARDS_PER_PAGE;
}
const colVisible      = {}; // colId → number of cards currently shown
const colLoadedGroups = {}; // colId → Set of separator ids beyond the loaded cards whose group was opened
const colPagedOut     = {}; // colId → Set of separator ids shown collapsed only because they lie beyond the loaded cards (set by render)
const colCollapsed    = new Set(); // colIds whose content is hidden
const colColorFilter  = {}; // colId → color string (active filter) or undefined
const colDupFilter      = new Set(); // colIds with duplicate filter active
const colPriorityFilter = {};        // colId → priority number (1–5)
const selectedCards     = new Map(); // cardId → colId (multi-select state)

// Column filters (colour / duplicates / priority) — shared by render and "Move filtered to".
function columnFilterActive(colId) {
  return !!(colColorFilter[colId] || colDupFilter.has(colId) || colPriorityFilter[colId]);
}
function cardMatchesColumnFilter(colId, card) {
  const color = colColorFilter[colId], prio = colPriorityFilter[colId];
  return (!color || card.color === color)
    && (!colDupFilter.has(colId) || isDuplicateCard(card))
    && (!prio || card.priority === prio);
}

// ---- State ----
let state        = { columns: [] };
let baseState    = null; // snapshot from last server load — the merge ancestor
let templates    = [];
let saveTimer       = null;
let boardEtag       = null;
let _boardSaving    = false;
let _boardSavePending = false;

// ---- Data load ----
async function load() {
  if (!API) return;
  const r = await fetch(API);
  if (r.status === 404) {
    if (ROUTE !== 'board') throw new Error(`Board "${BOARD_NAME}" does not exist.`);
    await showMessage(`Board "${BOARD_NAME}" does not exist.`);
    window.location.href = appUrl('/today');
    return;
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
  boardEtag = r.headers.get('ETag');
  state = await r.json();
  for (const col of (state.columns || []))
    for (const card of (col.cards || []))
      for (const k of Object.keys(card)) { if (card[k] == null) delete card[k]; }
  baseState = JSON.parse(JSON.stringify(state)); // snapshot before migration

  // Migrate legacy root-level fields into settings node
  ['description', 'inboxWithDate', 'persistCollapse', 'collapsedColumnIds'].forEach(key => {
    if (state[key] !== undefined) {
      if (!state.settings) state.settings = {};
      if (state.settings[key] === undefined) state.settings[key] = state[key];
      delete state[key];
    }
  });

  colCollapsed.clear();
  if (state.settings?.persistCollapse && state.settings?.collapsedColumnIds?.length)
    state.settings.collapsedColumnIds.forEach(id => colCollapsed.add(id));
  autoCollapseLeadingInboxes();
  render();
}

function autoCollapseLeadingInboxes() {
  let count = 0;
  for (const col of state.columns) {
    if (/^inbox\b/i.test(col.title)) count++;
    else break;
  }
  if (count > 1) {
    for (let i = 0; i < count; i++) colCollapsed.add(state.columns[i].id);
  }
}

// ---- Save ----
const COLUMN_PATCH_MIN_CARDS = 20;   // smaller columns are always sent whole

/**
 * Smallest PATCH form of a changed column (pure): `{ full: col }` (→ updatedColumns) or
 * `{ patch: { …column fields, cardOrder?, upserts? } }` (→ columnPatches, features/boards/backend/board-router.js#applyColumnPatches):
 * `cardOrder` only when the order / set of cards changed, `upserts` = cards new to the column or changed.
 * Moving one card out of a 1300-card column used to send the whole column (~430 KB).
 */
function columnPatchOf(baseCol, col) {
  if (!baseCol || col.cards.length < COLUMN_PATCH_MIN_CARDS) return { full: col };
  const baseCards = new Map(baseCol.cards.map(c => [c.id, c]));
  const upserts = col.cards.filter(c => {
    const b = baseCards.get(c.id);
    return !b || JSON.stringify(b) !== JSON.stringify(c);
  });
  if (upserts.length * 2 >= col.cards.length) return { full: col };
  const sameOrder = col.cards.length === baseCol.cards.length && col.cards.every((c, i) => c.id === baseCol.cards[i].id);
  const { cards, ...props } = col;
  return { patch: { ...props, ...(sameOrder ? {} : { cardOrder: cards.map(c => c.id) }), ...(upserts.length ? { upserts } : {}) } };
}

/** PATCH body parts for changed columns: { updatedColumns?, columnPatches? } (columns given as [base, current] pairs). */
function columnsPatch(pairs) {
  const out = {};
  for (const [baseCol, col] of pairs) {
    const p = columnPatchOf(baseCol, col);
    if (p.full) (out.updatedColumns ||= []).push(p.full);
    else (out.columnPatches ||= []).push(p.patch);
  }
  return out;
}

function buildPatch(base, current) {
  const baseIds = base.columns.map(c => c.id);
  const currIds = current.columns.map(c => c.id);
  const patch = {};

  if (JSON.stringify(baseIds) !== JSON.stringify(currIds)) patch.columnOrder = currIds;

  if (JSON.stringify(current.settings ?? {}) !== JSON.stringify(base.settings ?? {}))
    patch.settings = current.settings ?? {};

  const baseById = new Map(base.columns.map(c => [c.id, c]));
  const changed = current.columns
    .map(col => [baseById.get(col.id), col])
    .filter(([baseCol, col]) => !baseCol || JSON.stringify(baseCol) !== JSON.stringify(col));
  Object.assign(patch, columnsPatch(changed));

  const removed = baseIds.filter(id => !currIds.includes(id));
  if (removed.length) patch.removedColumnIds = removed;

  return patch;
}

function persistCollapseState() {
  if (!state.settings?.persistCollapse) return;
  const inboxIds = new Set(state.columns.filter(c => /^inbox\b/i.test(c.title)).map(c => c.id));
  (state.settings ??= {}).collapsedColumnIds = [...colCollapsed].filter(id => !inboxIds.has(id));
  schedulesSave();
}

function schedulesSave() {
  if (!API) return;
  if (_boardSaving) { _boardSavePending = true; return; }
  clearTimeout(saveTimer);
  showSaving();
  saveTimer = setTimeout(_runBoardSave, 600);
}

async function _runBoardSave() {
  saveTimer = null;
  _boardSaving = true;
  try {
    let r;
    const headers = { 'Content-Type': 'application/json' };
    if (boardEtag) headers['If-Match'] = boardEtag;
    let sentState;
    if (baseState) {
      const patch = buildPatch(baseState, state);
      if (!Object.keys(patch).length) { showSaved(); return; }
      sentState = JSON.parse(JSON.stringify(state));
      r = await fetch(API, { method: 'PATCH', headers, body: JSON.stringify(patch) });
    } else {
      sentState = JSON.parse(JSON.stringify(state));
      r = await fetch(API, { method: 'PUT', headers, body: JSON.stringify(state) });
    }
    if (r.status === 409) {
      const localSnapshot = JSON.parse(JSON.stringify(state));
      const baseSnapshot  = JSON.parse(JSON.stringify(baseState));
      await load();
      state = mergeStates(baseSnapshot, state, localSnapshot);
      render();
      schedulesSave();
      return;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const newEtag = r.headers.get('ETag');
    if (newEtag) boardEtag = newEtag;
    baseState = sentState;
    showSaved();
  } catch (e) {
    showSaveError();
  } finally {
    _boardSaving = false;
    if (_boardSavePending) { _boardSavePending = false; schedulesSave(); }
  }
}

/** Run a pending board save now and wait until no save is in flight (Today: before switching boards / leaving). */
async function flushBoardSave() {
  if (saveTimer) { clearTimeout(saveTimer); await _runBoardSave(); }
  while (_boardSaving || saveTimer) {
    if (saveTimer && !_boardSaving) { clearTimeout(saveTimer); await _runBoardSave(); continue; }
    await new Promise(r => setTimeout(r, 50));
  }
}

/** Switch the board context (Today in-place editing): API globals, attachment API, empty state. */
function setBoardContext(name) {
  BOARD_NAME = name || null;
  API_BASE   = name ? `/api/${encodeURIComponent(name)}` : null;
  API        = name ? `${API_BASE}/board` : null;
  if (typeof CARD_ATTACH_API !== 'undefined') CARD_ATTACH_API = API_BASE ? `${API_BASE}/cards/attachments` : null;
  state      = { columns: [] };
  baseState  = null;
  boardEtag  = null;
  colCollapsed.clear();
}

function showSaving() {
  const el = document.getElementById('saveIndicator');
  el.textContent = 'saving…';
  el.className = 'save-indicator show saving';
}

function showSaved() {
  const el = document.getElementById('saveIndicator');
  el.textContent = `${ICONS.done} saved`;
  el.className = 'save-indicator show saved';
  setTimeout(() => el.classList.remove('show'), 2000);
}

function showSaveError() {
  const el = document.getElementById('saveIndicator');
  el.textContent = `${ICONS.error} error`;
  el.className = 'save-indicator show save-error';
}

// ---- ID generator ----
const uid    = () => 'id-'  + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const tplUid = () => 'tpl-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');

// ---- Templates ----
async function loadTemplates() {
  try {
    const r = await fetch('/api/templates');
    if (r.ok) { const d = await r.json(); templates = Array.isArray(d.items) ? d.items : []; }
  } catch { /* non-critical */ }
}

async function saveTemplates(items) {
  templates = items;
  try {
    await fetch('/api/templates', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    });
  } catch { /* non-critical */ }
}

// ---- State mutations ----
function addColumn() {
  const idx = state.columns.length;
  state.columns.push({ id: uid(), title: 'NEW COLUMN', cards: [], color: COL_COLORS[idx % COL_COLORS.length] });
  render();
  schedulesSave();
  setTimeout(() => {
    const titles = document.querySelectorAll('.column-title');
    const last = titles[titles.length - 1];
    if (last) { last.focus(); last.select?.(); }
  }, 50);
}

function deleteColumn(colId) {
  if (state.settings?.scheduledColumnId === colId) delete state.settings.scheduledColumnId;
  state.columns = state.columns.filter(c => c.id !== colId);
  render();
  schedulesSave();
}

function updateColumnTitle(colId, title) {
  const col = state.columns.find(c => c.id === colId);
  if (col) { col.title = title.toUpperCase(); schedulesSave(); }
}

function addCard(colId, data) {
  const col = state.columns.find(c => c.id === colId);
  if (!col) return null;
  const card = { id: uid(), created: new Date().toISOString().slice(0, 10), ...data, lastModified: new Date().toISOString() };
  col.cards.unshift(card);   // new cards go on top — never into a separator's group
  render();
  schedulesSave();
  return card;
}

// Unread = arrived without user action (API import, recurring, scheduler).
// Set false rather than deleting: mergeStates() only propagates keys present locally.
function markRead(card) { if (card?.unread) card.unread = false; }

function recordMove(card, fromColTitle, toColTitle) {
  markRead(card);
  if (!card.moves) card.moves = [];
  card.moves.push({ at: new Date().toISOString(), from: fromColTitle, to: toColTitle, board: BOARD_NAME });
}

function updateCardFull(colId, cardId, data) {
  const col = state.columns.find(c => c.id === colId);
  if (!col) return;
  const card = col.cards.find(c => c.id === cardId);
  if (card) {
    Object.assign(card, data);
    for (const k of Object.keys(card)) { if (card[k] == null) delete card[k]; }
    card.lastModified = new Date().toISOString();
    render(); schedulesSave();
  }
}

function deleteCard(colId, cardId) {
  const col = state.columns.find(c => c.id === colId);
  if (col) { col.cards = col.cards.filter(c => c.id !== cardId); render(); schedulesSave(); }
}

function applyColumnActions(card, col) {
  if (!col.actions?.length) return;
  const today = new Date().toISOString().slice(0, 10);
  for (const action of col.actions) {
    if (action === 'markDone')   { card.done = true;  card.doneAt = new Date().toISOString(); }
    if (action === 'markUndone') { card.done = false; delete card.doneAt; }
    if (action === 'setStartDate') card.startDate = today;
    if (action === 'setEndDate')   card.endDate   = today;
  }
}

// ---- Card copies ("Duplicate") ----
// Copies get " (copy)" at the end of the text; older copies started with "(copy) " — both count.
const COPY_SUFFIX = ' (copy)';
const COPY_PREFIX_OLD = '(copy) ';
function copyCardText(text) { return text + COPY_SUFFIX; }
// Text of the original a copy was made from, or null when `text` is no copy
function copyOriginalText(text) {
  if (typeof text !== 'string') return null;
  if (text.endsWith(COPY_SUFFIX) && text.length > COPY_SUFFIX.length) return text.slice(0, -COPY_SUFFIX.length);
  if (text.startsWith(COPY_PREFIX_OLD)) return text.slice(COPY_PREFIX_OLD.length);
  return null;
}
function isCopyText(text) { return copyOriginalText(text) !== null; }
// Card shown with the "duplicate" label (import duplicates and copies)
function isDuplicateCard(card) { return !!card?.duplicate || isCopyText(card?.text); }

// ---- Separator cards as group headers ----
// A card whose text starts with "#" is a separator; it heads every card below it up to the
// next separator. `collapsed: true` on the separator hides that group (false once expanded —
// mergeStates only propagates keys present locally).
function isSeparatorCard(card) { return typeof card?.text === 'string' && card.text.startsWith('#'); }

// Index after the last card of the group headed by cards[idx]
function separatorGroupEnd(cards, idx) {
  let end = idx + 1;
  while (end < cards.length && !isSeparatorCard(cards[end])) end++;
  return end;
}

// Same rule as the card's red frame (render.js): not done, end date before today (YYYY-MM-DD)
function isCardOverdue(card, today) { return !card.done && !!card.endDate && card.endDate < today; }

// { hidden: Set of ids inside collapsed groups, counts: Map separatorId → cards in its group,
//   overdue / unread: Map separatorId → overdue / unread cards in its group (only groups with some) }
function cardGroupInfo(cards, today = new Date().toISOString().slice(0, 10)) {
  const hidden = new Set();
  const counts = new Map();
  const overdue = new Map();
  const unread = new Map();
  for (let i = 0; i < cards.length; i++) {
    if (!isSeparatorCard(cards[i])) continue;
    const end = separatorGroupEnd(cards, i);
    counts.set(cards[i].id, end - i - 1);
    let n = 0, u = 0;
    for (let j = i + 1; j < end; j++) {
      if (cards[i].collapsed) hidden.add(cards[j].id);
      if (isCardOverdue(cards[j], today)) n++;
      if (cards[j].unread === true) u++;
    }
    if (n) overdue.set(cards[i].id, n);
    if (u) unread.set(cards[i].id, u);
  }
  return { hidden, counts, overdue, unread };
}

// Array index in `cards` for a drop before the visible card at visibleIds[domIdx] (visibleIds =
// the card elements shown in the column, in order). Past the last visible card: after it, and
// after its hidden group when it is a collapsed separator. Ids no longer in `cards` (the dragged
// cards) are skipped; without any reference the DOM index is used.
function dropIndexForCards(cards, visibleIds, domIdx, collapsedIds) {
  for (let j = domIdx; j < visibleIds.length; j++) {
    const i = cards.findIndex(c => c.id === visibleIds[j]);
    if (i >= 0) return i;
  }
  for (let j = Math.min(domIdx, visibleIds.length) - 1; j >= 0; j--) {
    const i = cards.findIndex(c => c.id === visibleIds[j]);
    if (i < 0) continue;
    const collapsed = collapsedIds ? collapsedIds.has(cards[i].id) : cards[i].collapsed;
    return isSeparatorCard(cards[i]) && collapsed ? separatorGroupEnd(cards, i) : i + 1;
  }
  return Math.min(domIdx, cards.length);
}

// Paging with separator groups. `cards` = the column's shown cards (collapsed groups already left
// out). The first `limit` are loaded; beyond them every separator is still listed — in `pagedOut`
// (shown collapsed, nothing saved) unless its id is in `loadedGroups`, then with its cards.
// `remaining` = cards not shown, `firstBeyondId` = first listed card past the limit.
function pageCardsWithGroups(cards, limit, grouped, loadedGroups) {
  const pagedOut = new Set();
  if (!grouped || cards.length <= limit) {
    return { visible: cards.slice(0, limit), pagedOut, remaining: Math.max(0, cards.length - limit), firstBeyondId: null };
  }
  const visible = cards.slice(0, limit);
  let remaining = 0, inLoaded = false, firstBeyondId = null;
  for (let i = limit; i < cards.length; i++) {
    const c = cards[i];
    if (isSeparatorCard(c)) {
      inLoaded = !!loadedGroups?.has(c.id);
      if (!inLoaded) pagedOut.add(c.id);
    } else if (!inLoaded) { remaining++; continue; }
    visible.push(c);
    firstBeyondId ??= c.id;
  }
  return { visible, pagedOut, remaining, firstBeyondId };
}

// Group shown collapsed: saved as collapsed, or beyond the loaded cards and not opened
function isGroupShownCollapsed(colId, card) {
  return !!card?.collapsed || !!colPagedOut[colId]?.has(card?.id);
}

function toggleCardGroup(colId, cardId) {
  const col = state.columns.find(c => c.id === colId);
  const card = col?.cards.find(c => c.id === cardId);
  if (!card || !isSeparatorCard(card)) return;
  const pagedOut = !!colPagedOut[colId]?.has(cardId);
  if (pagedOut && !card.collapsed) {
    // Only collapsed because it lies beyond the loaded cards: load its group, nothing to save
    (colLoadedGroups[colId] ??= new Set()).add(cardId);
    render();
    return;
  }
  const collapse = !isGroupShownCollapsed(colId, card);
  card.collapsed = collapse;
  card.lastModified = new Date().toISOString();
  if (collapse) colLoadedGroups[colId]?.delete(cardId);
  else if (pagedOut) (colLoadedGroups[colId] ??= new Set()).add(cardId);
  render();
  schedulesSave();
}

// Moves the cards `ids` (a group, in their order) from one column to another, inserted before
// the card `beforeId` (null = at the end). Returns false when nothing moved.
function moveCardGroup(fromColId, ids, toColId, beforeId) {
  const fromCol = state.columns.find(c => c.id === fromColId);
  const toCol   = state.columns.find(c => c.id === toColId);
  if (!fromCol || !toCol || ids.includes(beforeId)) return false;
  const idSet = new Set(ids);
  const group = fromCol.cards.filter(c => idSet.has(c.id));
  if (!group.length) return false;
  fromCol.cards = fromCol.cards.filter(c => !idSet.has(c.id));
  let at = beforeId == null ? toCol.cards.length : toCol.cards.findIndex(c => c.id === beforeId);
  if (at < 0) at = toCol.cards.length;
  if (fromColId !== toColId) {
    const now = new Date().toISOString();
    for (const card of group) {
      recordMove(card, fromCol.title, toCol.title);
      applyColumnActions(card, toCol);
      card.lastModified = now;
    }
  }
  toCol.cards.splice(at, 0, ...group);
  return true;
}

function moveCardToColumn(fromColId, cardId, toColId) {
  const fromCol = state.columns.find(c => c.id === fromColId);
  const toCol   = state.columns.find(c => c.id === toColId);
  if (!fromCol || !toCol) return;
  const card = fromCol.cards.find(c => c.id === cardId);
  if (!card) return;
  recordMove(card, fromCol.title, toCol.title);
  applyColumnActions(card, toCol);
  card.lastModified = new Date().toISOString();
  fromCol.cards = fromCol.cards.filter(c => c.id !== cardId);
  toCol.cards.unshift(card);
  render();
  schedulesSave();
}

function updateCardText(colId, cardId, text) {
  const col = state.columns.find(c => c.id === colId);
  if (!col) return;
  const card = col.cards.find(c => c.id === cardId);
  if (card) { card.text = text; card.lastModified = new Date().toISOString(); schedulesSave(); }
}

// ---- Merge helpers ----
function findCardInState(s, cardId) {
  for (const col of s.columns) {
    const card = col.cards.find(c => c.id === cardId);
    if (card) return card;
  }
  return null;
}

// 3-way merge: remote wins for structure, local wins for card-field edits.
// Cards are looked up through id maps (first occurrence wins, like findCardInState) — the linear
// searches per card made this quadratic: ~70 ms on a 1400-card board.
function _cardIndex(st) {
  const idx = new Map();
  for (const col of st.columns) for (const card of col.cards) if (!idx.has(card.id)) idx.set(card.id, card);
  return idx;
}

function mergeStates(base, remote, local) {
  const merged = JSON.parse(JSON.stringify(remote));
  const baseCols  = new Map(base.columns.map(c => [c.id, c]));
  const localCols = new Set(local.columns.map(c => c.id));

  for (const lCol of local.columns) {
    if (!baseCols.has(lCol.id) && !merged.columns.find(c => c.id === lCol.id))
      merged.columns.push(JSON.parse(JSON.stringify(lCol)));
  }

  for (const bCol of base.columns) {
    if (!localCols.has(bCol.id))
      merged.columns = merged.columns.filter(c => c.id !== bCol.id);
  }

  const mergedCols = new Map(merged.columns.map(c => [c.id, c]));
  for (const lCol of local.columns) {
    const bCol = baseCols.get(lCol.id);
    if (!bCol) continue;
    const mCol = mergedCols.get(lCol.id);
    if (!mCol) continue;
    if (lCol.title !== bCol.title) mCol.title = lCol.title;
    if (lCol.color !== bCol.color) mCol.color = lCol.color;
  }

  const baseIdx   = _cardIndex(base);
  const localIdx  = _cardIndex(local);
  const mergedIdx = _cardIndex(merged);

  for (const lCol of local.columns) {
    for (const lCard of lCol.cards) {
      if (!baseIdx.has(lCard.id) && !mergedIdx.has(lCard.id)) {
        const mCol = mergedCols.get(lCol.id);
        if (mCol) {
          const copy = JSON.parse(JSON.stringify(lCard));
          mCol.cards.push(copy);
          mergedIdx.set(copy.id, copy);
        }
      }
    }
  }

  const deleted = new Set();
  for (const id of baseIdx.keys()) if (!localIdx.has(id)) deleted.add(id);
  if (deleted.size) {
    for (const mCol of merged.columns) mCol.cards = mCol.cards.filter(c => !deleted.has(c.id));
    for (const id of deleted) mergedIdx.delete(id);
  }

  for (const lCol of local.columns) {
    for (const lCard of lCol.cards) {
      const bCard = baseIdx.get(lCard.id);
      if (!bCard) continue;
      const mCard = mergedIdx.get(lCard.id);
      if (!mCard) continue;
      for (const key of Object.keys(lCard)) {
        if (key === 'id') continue;
        if (JSON.stringify(lCard[key]) !== JSON.stringify(bCard[key])) {
          if (JSON.stringify(mCard[key]) !== JSON.stringify(bCard[key])) {
            // Both sides changed this field — newer lastModified wins
            if ((lCard.lastModified || '') >= (mCard.lastModified || '')) mCard[key] = lCard[key];
          } else {
            mCard[key] = lCard[key];
          }
        }
      }
    }
  }

  return merged;
}
