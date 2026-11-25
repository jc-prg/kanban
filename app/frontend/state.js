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
const colVisible      = {}; // colId → number of cards currently shown
const colCollapsed    = new Set(); // colIds whose content is hidden
const colColorFilter  = {}; // colId → color string (active filter) or undefined
const colDupFilter      = new Set(); // colIds with duplicate filter active
const colPriorityFilter = {};        // colId → priority number (1–5)
const selectedCards     = new Map(); // cardId → colId (multi-select state)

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
function buildPatch(base, current) {
  const baseIds = base.columns.map(c => c.id);
  const currIds = current.columns.map(c => c.id);
  const patch = {};

  if (JSON.stringify(baseIds) !== JSON.stringify(currIds)) patch.columnOrder = currIds;

  if (JSON.stringify(current.settings ?? {}) !== JSON.stringify(base.settings ?? {}))
    patch.settings = current.settings ?? {};

  const updated = current.columns.filter(col => {
    const baseCol = base.columns.find(c => c.id === col.id);
    return !baseCol || JSON.stringify(baseCol) !== JSON.stringify(col);
  });
  if (updated.length) patch.updatedColumns = updated;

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
  col.cards.push(card);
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
function mergeStates(base, remote, local) {
  const merged = JSON.parse(JSON.stringify(remote));

  for (const lCol of local.columns) {
    if (!base.columns.find(c => c.id === lCol.id) && !merged.columns.find(c => c.id === lCol.id))
      merged.columns.push(JSON.parse(JSON.stringify(lCol)));
  }

  for (const bCol of base.columns) {
    if (!local.columns.find(c => c.id === bCol.id))
      merged.columns = merged.columns.filter(c => c.id !== bCol.id);
  }

  for (const lCol of local.columns) {
    const bCol = base.columns.find(c => c.id === lCol.id);
    if (!bCol) continue;
    const mCol = merged.columns.find(c => c.id === lCol.id);
    if (!mCol) continue;
    if (lCol.title !== bCol.title) mCol.title = lCol.title;
    if (lCol.color !== bCol.color) mCol.color = lCol.color;
  }

  for (const lCol of local.columns) {
    for (const lCard of lCol.cards) {
      if (!findCardInState(base, lCard.id) && !findCardInState(merged, lCard.id)) {
        const mCol = merged.columns.find(c => c.id === lCol.id);
        if (mCol) mCol.cards.push(JSON.parse(JSON.stringify(lCard)));
      }
    }
  }

  for (const bCol of base.columns) {
    for (const bCard of bCol.cards) {
      if (!findCardInState(local, bCard.id)) {
        for (const mCol of merged.columns) mCol.cards = mCol.cards.filter(c => c.id !== bCard.id);
      }
    }
  }

  for (const lCol of local.columns) {
    for (const lCard of lCol.cards) {
      const bCard = findCardInState(base, lCard.id);
      if (!bCard) continue;
      const mCard = findCardInState(merged, lCard.id);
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
