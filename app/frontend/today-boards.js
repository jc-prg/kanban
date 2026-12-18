// ---- Today: Boards tile (TODAY_TILES.boards) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Boards ----

let _todayNewBoardOpen  = false;
let _todayNewBoardDraft = '';   // typed name, kept across tile refreshes

/** Archived boards listed with the active ones (folder action of the Boards tile); per browser. */
function _todayShowArchived() {
  try { return localStorage.getItem('today-boards-archived') === '1'; } catch { return false; }
}

function _todayToggleArchived() {
  try { localStorage.setItem('today-boards-archived', _todayShowArchived() ? '0' : '1'); } catch { /* ignore */ }
  _todayLoadTile('boards', { keepState: true });
}

function _todayToggleNewBoard() {
  _todayNewBoardOpen = !_todayNewBoardOpen;
  _todayNewBoardDraft = '';
  const el = _todayTileEls.get('boards');
  if (!el) return;
  _todaySetTileActions('boards');
  _todayRenderNewBoard(el.querySelector('.today-tile-body'), true);
}

/** Inline "new board" form on top of the Boards tile (shown via the + action). */
function _todayRenderNewBoard(body, focus = false) {
  body.querySelector('.today-newboard')?.remove();
  if (!_todayNewBoardOpen) return;
  const form = document.createElement('form');
  form.className = 'today-newboard';
  form.innerHTML = `<div class="today-newboard-row">
      <input class="today-newboard-input" type="text" placeholder="my-board" maxlength="64" spellcheck="false" autocomplete="off" aria-label="New board name">
      <button class="btn btn-accent" type="submit">Create</button>
    </div>
    <p class="today-newboard-error" hidden></p>`;
  const input = form.querySelector('input');
  const errEl = form.querySelector('.today-newboard-error');
  input.value = _todayNewBoardDraft;
  input.addEventListener('input', () => { _todayNewBoardDraft = input.value; });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    errEl.hidden = true;
    const err = await createBoardAndOpen(input.value);
    if (err) { errEl.textContent = err; errEl.hidden = false; input.focus(); }
  });
  input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); _todayToggleNewBoard(); } });
  body.prepend(form);
  if (focus) input.focus();
}

function _todayRenderBoards(body, [boards, recent], el) {
  const active   = (boards || []).filter(b => !b.archived);
  const archived = (boards || []).filter(b => b.archived);
  _todaySetCount(el, active.length);
  const chip = b => {
    const badges = boardBadgesHtml(b.columnBadges, { numbersOnly: true });
    return `<a class="today-board${b.archived ? ' today-board--archived' : ''}"${b.archived ? ' data-archived="1"' : ''} data-board="${escHtml(b.name)}" href="${BASE_PATH}/board/${encodeURIComponent(b.name)}">
      <span class="today-board-head"><span class="today-board-icon">${SVGICONS.kanban(14, 14)}</span><span class="today-board-name board-card-name" title="${escHtml(b.description || b.name)}">${escHtml(b.name)}</span></span>
      ${badges ? `<span class="today-board-counts">${badges}</span>` : ''}</a>`;
  };
  // Archived boards (folder action) follow the active ones in the same grid, dimmed
  const shown = _todayShowArchived() ? [...active, ...archived] : active;
  const chips = shown.map(chip).join('');
  body.innerHTML = `<div class="today-boards">${chips || '<p class="dashboard-empty">No boards yet.</p>'}</div>
    ${recent?.length ? `<details class="today-recent"><summary>Last edited</summary>${recent.map(it =>
      it.type === 'note' ? _recentItemHtml(it) : `<div class="today-swipe">${_recentItemHtml(it)}</div>`).join('')}</details>` : ''}`;   // cards swipe like Needs attention
  _todayRenderNewBoard(body);
  _todaySwipeOpen = null;
  if (!body._todaySwipeWired) { body._todaySwipeWired = true; _todayWireSwipe(body); }

  // Equal-width board cards: as many per row as fit with name and all counts on one line (≥ 2).
  // Widest card measured off-screen (archived ones too, so toggling them keeps the card width).
  const measure = document.createElement('div');
  measure.className = 'today-boards today-boards--measure';
  measure.innerHTML = [...active, ...archived].map(chip).join('');
  body.appendChild(measure);
  const widest = () => Math.max(0, ...[...measure.children].map(c => c.getBoundingClientRect().width));
  body._todayBoardNeed = Math.ceil(widest());
  measure.classList.add('today-boards--measure-icons');   // again with the board icon before the names
  body._todayBoardNeedIcon = widest();   // unrounded: compared with the actual card width
  body._todayBoardCount = shown.length;
  measure.remove();
  _todayFitBoards(body);
  if (!body._todayBoardRO && typeof ResizeObserver === 'function') {
    body._todayBoardRO = new ResizeObserver(() => _todayFitBoards(body));
    body._todayBoardRO.observe(body);
  }
}

/**
 * Context menu of a board card: Open, Add card › (one entry per column — columns fetched when the
 * menu opens), Add note page (root), Settings (the board page with its board settings, #settings).
 */
async function _todayBoardMenu(e, board) {
  const pos = { clientX: e.clientX, clientY: e.clientY, stopPropagation() {} };
  const url = `${BASE_PATH}/board/${encodeURIComponent(board)}`;
  let columns = [];
  try {
    const r = await fetch(`/api/${encodeURIComponent(board)}/board`);
    if (r.ok) columns = ((await r.json()).columns || []).filter(col => col.title);
  } catch { /* menu without columns */ }
  openContextMenu(pos, [
    { label: 'Open', action: () => { window.location.href = url; } },
    columns.length
      ? { label: 'Add card', children: columns.map(col => ({ label: col.title, action: () => openInboxModal(board, null, () => _todayRefresh('cards'), col.title) })) }
      : { label: 'Add card', action: () => openInboxModal(board, null, () => _todayRefresh('cards')) },
    { label: 'Add note page', action: () => _todayNewNote(board, null) },
    { separator: true },
    { label: 'Settings', action: () => { window.location.href = `${url}#settings`; } },
  ]);
}

/** Board cards per row: as many as fit at `need` px each, at least 2, at most the number of boards. Pure. */
function _todayBoardCols(width, need, gap, count) {
  const fit = need > 0 ? Math.floor((width + gap) / (need + gap)) : 2;
  return Math.max(2, Math.min(fit, Math.max(2, count)));
}

function _todayFitBoards(body) {
  const grid = body.querySelector('.today-boards');
  if (!grid || !body._todayBoardNeed) return;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
  const n = _todayBoardCols(grid.clientWidth, body._todayBoardNeed, gap, body._todayBoardCount);
  body.style.setProperty('--today-board-cols', String(n));
  // Two per row is the minimum: when even that is too narrow, tighten paddings so the counts still fit
  const cardW = (grid.clientWidth - gap * (n - 1)) / n;
  body.classList.toggle('today-boards-compact', cardW < body._todayBoardNeed);
  // Board icon before the name only when the widest card still fits with it
  body.classList.toggle('today-boards--icons', cardW >= body._todayBoardNeedIcon);
}

// ---- Tile ----

TODAY_TILES.boards = {
  title: 'Boards',
  desc: 'Boards with open counts and the last edited cards',
  load: () => Promise.all([
    _todayFetchJson('/api/boards'),
    _todayFetchJson('/api/dashboard/recent?limit=8').catch(() => []),
  ]),
  render: _todayRenderBoards,
  actions: () => [
    { icon: SVGICONS.folder(12, 12), title: _todayShowArchived() ? 'Hide archived boards' : 'Show archived boards', active: _todayShowArchived(),
      run: () => _todayToggleArchived() },
    { icon: SVGICONS.create(12, 12), title: _todayNewBoardOpen ? 'Cancel new board' : 'New board', active: _todayNewBoardOpen,
      run: () => _todayToggleNewBoard() },
  ],
};
