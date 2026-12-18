// ---- Today: Notes tile (TODAY_TILES.notes) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// Notes tile: always shown from the server's index at once (?quiet=1 — the server starts the WebDAV
// check in the background). On first / manual loads the tile then asks again WITH the check (the server
// waits ≤ 3 s for it) and renders a second time only if that changed something — the check used to
// hold the whole tile for up to 3 s.
const _TODAY_NOTES_URL = '/api/today/widgets/notes?quiet=1';
let _todayNotesCheck = 0;          // id of the latest background check
let _todayNotesNoCheck = false;    // set while the background result is rendered (no new check)

function _todayLoadNotes() {
  const quick = _todayFetchJson(_TODAY_NOTES_URL);
  if (_todayLoadKind !== 'quiet' && !_todayNotesNoCheck) {
    const n = ++_todayNotesCheck;
    const memo = _todayFetchMemo;
    fetch('/api/today/widgets/notes').then(r => (r.ok ? r.json() : null)).then(data => {
      // Only for the load cycle that asked (a newer load has its own check)
      if (!data || n !== _todayNotesCheck || memo !== _todayFetchMemo || !_todayTileEls.get('notes')?.isConnected) return;
      memo.set(_TODAY_NOTES_URL, Promise.resolve(data));
      _todayNotesNoCheck = true;
      try { _todayLoadTile('notes', { keepState: true, skipSame: true }); }   // def.load runs synchronously here
      finally { _todayNotesNoCheck = false; }
    }).catch(() => {});
  }
  return quick;
}

// ---- Notes ----

let _todayNotesQuery  = '';
let _todayNotesData   = null;
let _todayNotesSearch = false;   // filter field shown

function _todayNotesRerender(focus) {
  const el = _todayTileEls.get('notes');
  if (!el || !_todayNotesData) return;
  _todaySetTileActions('notes');
  _todayRenderNotes(el.querySelector('.today-tile-body'), _todayNotesData, el);
  if (focus) el.querySelector('.today-notes-filter')?.focus();
}

/** Show / hide the filter field; hiding clears the filter. */
function _todayToggleNotesSearch() {
  _todayNotesSearch = !_todayNotesSearch;
  if (!_todayNotesSearch) _todayNotesQuery = '';
  _todayNotesRerender(_todayNotesSearch);
}

/** Open or collapse every board and folder of the Notes tile (remembered unless a filter is active). */
/**
 * Open: one level per click — the closed boards / folders that are visible (all parents open) at the
 * shallowest depth; 1st click the boards, 2nd their folders, … Collapse: everything (so it starts over).
 */
function _todayNotesOpenAll(open) {
  const body = _todayTileEls.get('notes')?.querySelector('.today-tile-body');
  if (!body) return;
  const details = [...body.querySelectorAll('.today-ntree details')];
  if (open) {
    const depth = d => { let n = 0; for (let p = d.parentElement.closest('details'); p; p = p.parentElement.closest('details')) n++; return n; };
    const next = details.filter(d => !d.open && !d.parentElement.closest('details:not([open])'));
    const min = Math.min(...next.map(depth));
    for (const d of next) if (depth(d) === min) d.open = true;
  } else {
    for (const d of details) d.open = false;
  }
  if (!_todayNotesQuery.trim()) {
    try { localStorage.setItem('today-notes-open', JSON.stringify(details.filter(d => d.open).map(d => d.dataset.key).slice(-300))); } catch { /* ignore */ }
  }
}

function _todayNorm(s) {
  return String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/**
 * Note tree filtered by title: every word of `q` must occur (case / accent-insensitive). A folder
 * whose title matches keeps all its children; otherwise only matching descendants. Pure.
 */
function _todayFilterNoteTree(items, q) {
  const words = _todayNorm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const hit = t => { const n = _todayNorm(t); return words.every(w => n.includes(w)); };
  const walk = list => list.flatMap(it => {
    if (hit(it.title)) return [it];
    if (it.type !== 'folder') return [];
    const children = walk(it.children || []);
    return children.length ? [{ ...it, children }] : [];
  });
  return walk(items);
}

/** Open boards / folders of the Notes tile (`nb:<board>`, `nf:<board>/<id>`); per browser. */
function _todayNotesOpen() {
  try { return new Set(JSON.parse(localStorage.getItem('today-notes-open') || '[]')); } catch { return new Set(); }
}

function _todaySetNotesOpen(key, open) {
  const set = _todayNotesOpen();
  if (open) set.add(key); else set.delete(key);
  try { localStorage.setItem('today-notes-open', JSON.stringify([...set].slice(-300))); } catch { /* ignore */ }
}

function _todayRenderNotes(body, data, el) {
  _todayNotesData = data;
  _todaySetCount(el, data.total);
  const q    = _todayNotesQuery.trim();
  const open = _todayNotesOpen();
  const isOpen = key => (q || open.has(key) ? ' open' : '');
  const node = (board, it) => {
    const title = escHtml(it.title || '(untitled)');
    if (it.type === 'folder') {
      const key = `nf:${board}/${it.id}`;
      return `<details class="today-nfolder" data-key="${escHtml(key)}"${isOpen(key)}>
        <summary title="${title}">${SVGICONS.folder(12, 12)}<span class="today-nlabel">${title}</span></summary>
        <div class="today-nchildren">${(it.children || []).map(c => node(board, c)).join('') || '<span class="today-nempty">empty</span>'}</div>
      </details>`;
    }
    return `<a class="today-npage" data-board="${escHtml(board)}" data-page-id="${escHtml(it.id)}" href="${BASE_PATH}/board/${encodeURIComponent(board)}#note:${encodeURIComponent(it.id)}" title="${title} — ${escHtml(board)}">${SVGICONS.notePages(10, 10)}<span class="today-nlabel">${title}</span></a>`;
  };
  const boards = (data.boards || []).map(b => ({ ...b, items: _todayFilterNoteTree(b.items, q) })).filter(b => b.items.length);
  const tree = boards.map(b => {
    const key = `nb:${b.board}`;
    return `<details class="today-nboard" data-key="${escHtml(key)}"${isOpen(key)}>
      <summary><span class="today-nlabel">${escHtml(b.board)}</span>${b.webdav ? `<span class="today-ncloud" title="Notes synced with WebDAV" aria-label="WebDAV">${SVGICONS.wxCloud(14, 14)}</span>` : ''}<span class="today-ncount">${b.pages}</span></summary>
      <div class="today-nchildren">${b.items.map(it => node(b.board, it)).join('')}</div>
    </details>`;
  }).join('');
  const empty = q ? 'No matching pages.' : 'No note pages on the active boards.';
  body.innerHTML = `${data.total && _todayNotesSearch ? `<input class="today-notes-filter" type="search" placeholder="Filter pages…" aria-label="Filter note pages" value="${escHtml(_todayNotesQuery)}">` : ''}
    <div class="today-ntree">${tree || `<p class="dashboard-empty">${empty}</p>`}</div>`;

  if (!body.dataset.notesWired) {
    body.dataset.notesWired = '1';
    // Remember folders opened / closed by hand (not the ones a filter opens)
    body.addEventListener('toggle', e => {
      const d = e.target;
      if (d.tagName === 'DETAILS' && d.dataset.key?.startsWith('n') && !_todayNotesQuery.trim()) _todaySetNotesOpen(d.dataset.key, d.open);
    }, true);
    let t = null;
    body.addEventListener('input', e => {
      if (!e.target.classList.contains('today-notes-filter')) return;
      clearTimeout(t);
      t = setTimeout(() => {
        const input = body.querySelector('.today-notes-filter');
        const caret = input?.selectionStart ?? null;
        _todayNotesQuery = input?.value || '';
        _todayRenderNotes(body, _todayNotesData, el);
        const again = body.querySelector('.today-notes-filter');
        if (again) { again.focus(); if (caret != null) again.setSelectionRange(caret, caret); }
      }, 150);
    });
    body.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !e.target.classList.contains('today-notes-filter')) return;
      e.preventDefault();
      if (e.target.value) { e.target.value = ''; e.target.dispatchEvent(new Event('input', { bubbles: true })); }
      else _todayToggleNotesSearch();   // Escape on an empty field hides it
    });
  }
}

// ---- Tile ----

TODAY_TILES.notes = {
  title: 'Notes',
  desc: 'Browse the note pages of all active boards and open one directly',
  load: () => _todayLoadNotes(),
  render: _todayRenderNotes,
  actions: () => [
    { icon: SVGICONS.search(12, 12), title: _todayNotesSearch ? 'Hide the filter' : 'Filter pages', active: _todayNotesSearch,
      run: () => _todayToggleNotesSearch() },
    { icon: SVGICONS.expandAll(12, 12),   title: 'Open next level', run: () => _todayNotesOpenAll(true) },
    { icon: SVGICONS.collapseAll(12, 12), title: 'Collapse all', run: () => _todayNotesOpenAll(false) },
  ],
};
