// ---- Render helpers ----
function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${months[+m-1]} ${+d}`;
}

/** Card meta item for a location: just the pin, the location as its tooltip. */
function cardLocationMetaHtml(location) {
  const loc = String(location || '').trim();
  if (!loc) return '';
  const pin = typeof SVGICONS !== 'undefined' && SVGICONS.pin ? SVGICONS.pin(10, 10) : '';
  return `<span class="card-location" title="${escHtml(loc)}" aria-label="Location: ${escHtml(loc)}">${pin}</span>`;
}

// Task progress of a description: the task items marked renders as checkboxes (same source as the preview's
// click mapping in editor.js `_taskCheckPositions`), so task-like lines marked doesn't render (inside code blocks)
// aren't counted, and "*" / "+" / ordered task items are. Runs for every card on
// every render: descriptions without "[ ]" / "[x]" skip the lexer, results are cached per description text.
const _cbxCache = new Map();
const _CBX_CACHE_MAX = 500;

function countCheckboxes(desc) {
  if (!desc || !/\[[ xX]\]/.test(desc)) return null;
  if (_cbxCache.has(desc)) return _cbxCache.get(desc);
  let done = 0, total = 0;
  if (window.marked) {
    const walk = tokens => {
      for (const t of tokens || []) {
        if (t.type === 'list') {
          for (const item of t.items) {
            if (item.task) { total++; if (item.checked) done++; }
            walk(item.tokens);
          }
        } else if (t.tokens) walk(t.tokens);   // blockquotes
      }
    };
    // Same text marked.parse sees (Unicode spaces in task prefixes → ' ', hook in cards.js)
    walk(marked.lexer(typeof mdNormalizeTaskSpaces === 'function' ? mdNormalizeTaskSpaces(desc) : desc));
  } else {
    total = (desc.match(/^[ \t]*[-*+][ \t]+\[[ xX]\]/mg) || []).length;
    done  = (desc.match(/^[ \t]*[-*+][ \t]+\[[xX]\]/mg) || []).length;
  }
  const res = total ? { done, total } : null;
  if (_cbxCache.size >= _CBX_CACHE_MAX) _cbxCache.delete(_cbxCache.keys().next().value);
  _cbxCache.set(desc, res);
  return res;
}

function safeLink(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? url : '';
  } catch { return ''; }
}

function getLinkBadgeHtml(url, href) {
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  const a = (bg, inner) =>
    `<a class="card-link-badge" href="${escHtml(href)}" target="_blank" rel="noopener" title="${escHtml(url)}" style="background:${bg}">${inner}</a>`;
  const svg = (viewBox, path) =>
    `<svg viewBox="${viewBox}" width="11" height="11" xmlns="http://www.w3.org/2000/svg" fill="white">${path}</svg>`;

  if (host.includes('linkedin.com')) {
    return a('#0077b5', svg('0 0 16 16',
      `<path d="M0 1.146C0 .513.526 0 1.175 0h13.65C15.474 0 16 .513 16 1.146v13.708c0 .633-.526
       1.146-1.175 1.146H1.175C.526 16 0 15.487 0 14.854zm4.943 12.248V6.169H2.542v7.225zm-1.2-8.212c.837
       0 1.358-.554 1.358-1.248-.015-.709-.52-1.248-1.342-1.248S2.4 3.226 2.4 3.934c0 .694.521 1.248
       1.327 1.248zm4.908 8.212V9.359c0-.216.016-.432.08-.586.173-.431.568-.878 1.232-.878.869 0 1.216.662
       1.216 1.634v3.865h2.401V9.25c0-2.22-1.184-3.252-2.764-3.252-1.274 0-1.845.7-2.165
       1.193v.025h-.016l.016-.025V6.169h-2.4c.03.678 0 7.225 0 7.225z"/>`
    ));
  }

  if (host.includes('xing.com')) {
    return a('#026466', svg('0 0 24 24',
      `<path d="M18.188 0c-.517 0-.741.325-.927.66L9.559 14.317l4.919 9.023c.17.308.436.66.967.66h3.454
       c.211 0 .375-.078.463-.22.089-.151.089-.346-.009-.536l-4.879-8.916L22.139.756c.095-.191.097-.387
       .006-.535C22.056.078 21.894 0 21.686 0zM3.648 4.74c-.211 0-.385.074-.473.216-.09.149-.078.339.02
       .531l2.34 4.05L1.86 16.051c-.099.188-.093.381 0 .529.085.142.239.234.45.234h3.461c.518 0
       .766-.348.945-.667l3.734-6.609-2.378-4.155c-.172-.315-.434-.659-.962-.659z"/>`
    ));
  }

  if (host.includes('stepstone.')) {
    return a('#E31837', svg('0 0 16 16',
      `<rect x="0" y="8" width="10" height="7" rx="5"/>
       <rect x="7.5" y="4" width="7" height="4" rx="3"/>
       <rect x="2" y="2" width="4" height="3" rx="2"/>`
    ));
  }

  if (host.includes('miro.com')) {
    return a('#FFD02F', svg('127 55 203 203',
      `<path fill="#050038" d="M267.88,80.5h-22.26l18.54,32.58l-40.8-32.58H201.1l20.4,39.84L178.84,80.5h-22.26l22.26,50.7l-22.26,101.4h22.26l42.66-108.66L201.1,232.6h22.26l40.8-115.86L245.62,232.6h22.26l40.8-126.78L267.88,80.5z"/>`
    ));
  }

  // Other hosts: the site's app icon / favicon, looked up and cached by our server
  // (GET /api/link-icon/:host) — never loaded from the linked site itself, so it doesn't learn
  // who opens the board. No icon (404) → the ">" fallback (`_linkIconFailed`).
  const iconHost = (() => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } })();
  if (iconHost && !_linkIconMissing.has(iconHost)) {
    const src = appUrl('/api/link-icon/' + encodeURIComponent(iconHost));
    return `<a class="card-link-badge card-link-badge--favicon" data-icon-host="${escHtml(iconHost)}" href="${escHtml(href)}" target="_blank" rel="noopener" title="${escHtml(url)}">` +
      `<img src="${escHtml(src)}" alt="" loading="lazy" decoding="async"></a>`;
  }
  return `<a class="card-link-badge card-link-badge--fallback" href="${escHtml(href)}" target="_blank" rel="noopener" title="${escHtml(url)}">></a>`;
}

// Hosts whose icon failed to load — later renders show ">" at once instead of asking again.
const _linkIconMissing = new Set();
function _linkIconFailed(e) {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  const badge = img.closest?.('.card-link-badge--favicon');
  if (!badge) return;
  _linkIconMissing.add(badge.dataset.iconHost);
  badge.classList.replace('card-link-badge--favicon', 'card-link-badge--fallback');
  badge.textContent = '>';
}
// `error` doesn't bubble — capture phase catches every badge image (board + Today rows); no inline onerror (CSP)
if (typeof document !== 'undefined') document.addEventListener('error', _linkIconFailed, true);

// ---- Render ----
function _buildNoteLinkedSet() {
  const s = new Set();
  const ns = window._notesModule?.getNotesState() ?? (typeof notesState !== 'undefined' ? notesState : null);
  if (!ns) return s;
  (function collect(items) {
    for (const item of items) {
      if (item.type === 'folder') { collect(item.children || []); continue; }
      for (const id of (item.linkedCards || [])) s.add(id);
    }
  })(ns.items || ns.pages || []);
  return s;
}

/** Key of the linked-card set — the notes module's render hook skips render() while it is unchanged. */
let _renderedNoteLinkedKey = null;
function _noteLinkedKey(set = _buildNoteLinkedSet()) { return [...set].sort().join(','); }

// ---- Column reuse ----
// render() used to rebuild every column on every change (~190 ms for 32 columns / 940 shown cards,
// while a card move touches two). A built column element is reused while everything it was built
// from is the same: the column object and its card objects (the listeners close over them), its
// content (JSON — in-place edits) and the UI state it shows (_colUiKey). Columns with duplicate
// cards (their badge looks at other columns) and the Scheduled column are always rebuilt.
const _colCache = new Map();   // col.id → { el, col, cards, json, ui }

/** Everything besides the column's content that its element shows. */
function _colUiKey(col, ci, today, noteLinkedCards) {
  const ids = c => c.id;
  return JSON.stringify([
    col.color ? '' : ci % COL_COLORS.length,   // the position only sets the default colour
    today, cardsPerPage(), colVisible[col.id] || 0, [...(colLoadedGroups[col.id] || [])].sort(),
    colCollapsed.has(col.id), colColorFilter[col.id] || '', colDupFilter.has(col.id), colPriorityFilter[col.id] || 0,
    col.cards.filter(c => selectedCards.has(c.id)).map(ids),
    col.cards.filter(c => cardAttachMap.has(c.id)).map(c => [c.id, cardAttachMap.get(c.id)]),
    col.cards.filter(c => noteLinkedCards.has(c.id)).map(ids),
  ]);
}

/** Pure: whether the cached build of a column can be shown again. */
function _colReusable(hit, col, json, ui) {
  if (!hit || hit.col !== col || hit.json !== json || hit.ui !== ui || hit.cards.length !== col.cards.length) return false;
  for (let i = 0; i < col.cards.length; i++) if (hit.cards[i] !== col.cards[i]) return false;
  return true;
}

/** Drag & drop marks a reused element may still carry. */
function _colClearTransient(el) {
  el.classList.remove('drag-over', 'col-drop-left', 'col-drop-right', 'dragging-col');
  el.querySelectorAll('.dragging').forEach(e => e.classList.remove('dragging'));
  if (typeof _clearDropMarks === 'function') _clearDropMarks(el);
}

function render() {
  if (ROUTE !== 'board') return;   // Today edits a board in place without showing it
  const board = document.getElementById('board');
  // Preserve per-column (and board) scroll positions across the rebuild
  const _scrolls = typeof saveColScrolls === 'function' ? saveColScrolls() : {};
  const _boardScrollLeft = board.scrollLeft;
  const builtCols = [];
  const noteLinkedCards = _buildNoteLinkedSet();
  _renderedNoteLinkedKey = _noteLinkedKey(noteLinkedCards);
  const _today = new Date().toISOString().slice(0, 10);
  const _shownIds = new Set();

  const _scheduledColId = state.settings?.scheduledColumnId;

  state.columns.forEach((col, ci) => {
    // Hide scheduled column unless the user toggled it visible
    if (col.id === _scheduledColId && !_showScheduled) return;

    const color = col.color || COL_COLORS[ci % COL_COLORS.length];

    const isScheduledCol = col.id === _scheduledColId;

    const _reuse = !isScheduledCol && !col.cards.some(isDuplicateCard);
    const _json = _reuse ? JSON.stringify(col) : null;
    const _ui   = _reuse ? _colUiKey(col, ci, _today, noteLinkedCards) : null;
    _shownIds.add(col.id);
    const _hit = _colCache.get(col.id);
    if (_reuse && _colReusable(_hit, col, _json, _ui)) {
      _colClearTransient(_hit.el);
      builtCols.push(_hit.el);
      return;
    }

    const colEl = document.createElement('div');
    colEl.className = 'column panel' + (isScheduledCol ? ' column--scheduled' : '');
    colEl.dataset.colId = col.id;
    colEl.setAttribute('dragover', 'true');

    colEl.addEventListener('dragstart', e => {
      if (e.target.closest('.col-drag-handle')) onColDragStart(e, col.id);
    });
    colEl.addEventListener('dragend', () => { if (colDragState) onColDragEnd(); });
    colEl.addEventListener('dragover', e => {
      if (colDragState) {
        if (colDragState.colId === col.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const isLeft = e.clientX < colEl.getBoundingClientRect().left + colEl.offsetWidth / 2;
        colEl.classList.toggle('col-drop-left', isLeft);
        colEl.classList.toggle('col-drop-right', !isLeft);
      } else if (dragState) {
        onDragOver(e, col.id);
        colEl.classList.add('drag-over');
      }
    });
    colEl.addEventListener('dragleave', e => {
      if (!colEl.contains(e.relatedTarget)) {
        colEl.classList.remove('drag-over', 'col-drop-left', 'col-drop-right');
        _clearDropMarks(colEl);
      }
    });
    colEl.addEventListener('drop', e => {
      colEl.classList.remove('drag-over', 'col-drop-left', 'col-drop-right');
      if (colDragState) onColDrop(e, col.id);
      else onDrop(e, col.id);
    });

    colEl.innerHTML = `
      <div class="column-header panel-hdr" style="--col-color:${color}">
        ${isScheduledCol
          ? `<span class="col-sched-icon">${_svgSchedule()}</span>`
          : `<div class="col-drag-handle" draggable="true" title="Drag to reorder">${_svgDragHandle()}</div>`}
        <input class="column-title panel-hdr-title" value="${escHtml(isScheduledCol ? col.title.replace(/^⏰\s*/, '') : col.title)}" spellcheck="false"${isScheduledCol ? ' readonly' : ''} />
        ${isScheduledCol ? '' : `<button class="col-btn" title="Column options" style="margin-left:auto">${_svgMoreOptions()}</button>`}
        ${(colColorFilter[col.id] || colDupFilter.has(col.id) || colPriorityFilter[col.id]) ? `<span class="col-filter-icon" title="Filter active — click to clear">${SVGICONS.filter(15, 15)}</span>` : ''}
        <span class="column-count">${(() => { const filterColor = colColorFilter[col.id]; const filterDup = colDupFilter.has(col.id); const filterPriority = colPriorityFilter[col.id]; const total = col.cards.filter(c => !c.text.startsWith('#')).length; if (!filterColor && !filterDup && !filterPriority) return total; const filtered = col.cards.filter(c => !c.text.startsWith('#') && (!filterColor || c.color === filterColor) && (!filterDup || isDuplicateCard(c)) && (!filterPriority || c.priority === filterPriority)).length; return `${filtered}/${total}`; })()}</span>
      </div>
      <div class="cards"></div>
      <button class="add-card-btn">+ add card</button>
    `;

    colEl.querySelector('.col-drag-handle')?.addEventListener('touchstart', e => {
      e.preventDefault();
      const t = e.touches[0];
      touchPending = { el: colEl, sx: t.clientX, sy: t.clientY };
      clearTimeout(touchLongPressTimer);
      touchLongPressTimer = setTimeout(() => {
        if (!touchPending) return;
        const ghost = spawnGhost(colEl, touchPending.sx, touchPending.sy);
        colEl.classList.add('dragging-col');
        touchDrag = { type: 'col', colId: col.id, sourceEl: colEl, ghost };
        touchPending = null;
        touchLongPressTimer = null;
      }, 500);
    }, { passive: false });

    colEl.querySelector('.column-header').addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if (isScheduledCol) return; // scheduled column has no column menu
      showColContextMenu(e.clientX, e.clientY, col.id);
    });

    colEl.querySelector('.column-header').addEventListener('dblclick', e => {
      if (e.target.closest('.column-title, .col-btn, .col-drag-handle')) return;
      if (colCollapsed.has(col.id)) colCollapsed.delete(col.id);
      else colCollapsed.add(col.id);
      persistCollapseState();
      render();
    });

    let lastTap = 0;
    colEl.querySelector('.column-header').addEventListener('touchend', e => {
      if (e.target.closest('.column-title, .col-btn, .col-drag-handle')) return;
      const now = Date.now();
      if (now - lastTap < 300) {
        e.preventDefault();
        if (colCollapsed.has(col.id)) colCollapsed.delete(col.id);
        else colCollapsed.add(col.id);
        persistCollapseState();
        render();
      }
      lastTap = now;
    });

    const titleInput = colEl.querySelector('.column-title');
    if (!isScheduledCol) {
      titleInput.addEventListener('change', () => updateColumnTitle(col.id, titleInput.value));
      titleInput.addEventListener('blur',   () => updateColumnTitle(col.id, titleInput.value));
    }

    const colMenuBtn = colEl.querySelector('.col-btn');
    if (colMenuBtn) {
      colMenuBtn.addEventListener('mousedown', e => e.stopPropagation());
      colMenuBtn.addEventListener('click', e => {
        e.stopPropagation();
        const rect = colMenuBtn.getBoundingClientRect();
        showColContextMenu(rect.left, rect.bottom + 4, col.id);
      });
    }

    colEl.querySelector('.add-card-btn').addEventListener('click', () => {
      if (isScheduledCol && typeof openScheduleDialog === 'function') openScheduleDialog(null, null);
      else openModal(col.id);
    });

    const cardsEl = colEl.querySelector('.cards');
    const filterColor    = colColorFilter[col.id];
    const filterDup      = colDupFilter.has(col.id);
    const filterPriority = colPriorityFilter[col.id];
    const filteredCards = col.cards.filter(c => cardMatchesColumnFilter(col.id, c));
    let orderedCards = filteredCards;
    let firstRecurId = null;
    if (isScheduledCol && typeof sortScheduledCards === 'function') {
      const { oneTime, recurring } = sortScheduledCards(filteredCards);
      orderedCards = [...oneTime, ...recurring];
      if (recurring.length) firstRecurId = recurring[0].id;
    }
    // Separator groups (not in the date-sorted Scheduled column): cards of collapsed groups are
    // left out before paging, so they don't use up the page.
    const groups = isScheduledCol ? null : cardGroupInfo(orderedCards);
    const shownCards = groups?.hidden.size ? orderedCards.filter(c => !groups.hidden.has(c.id)) : orderedCards;
    const isInbox  = col.title.toLowerCase().startsWith('inbox');
    const limit    = isInbox ? shownCards.length : (colVisible[col.id] || cardsPerPage());
    // Beyond the loaded cards every separator is still shown — collapsed in the view (`pagedOut`,
    // nothing saved) unless its group was loaded by a click (colLoadedGroups); "load more" sits
    // right after the last loaded card.
    const { visible, pagedOut, remaining, firstBeyondId } = pageCardsWithGroups(shownCards, limit, !!groups, colLoadedGroups[col.id]);
    colPagedOut[col.id] = pagedOut;
    let loadMoreAnchor = null;

    if (filterColor || filterDup || filterPriority) {
      colEl.querySelector('.col-filter-icon').addEventListener('click', e => {
        e.stopPropagation();
        delete colColorFilter[col.id];
        delete colPriorityFilter[col.id];
        colDupFilter.delete(col.id);
        render();
      });
    }

    visible.forEach(card => {
      const isLabel = card.text.startsWith('#');
      const displayText = isLabel ? card.text.slice(1).trimStart() : card.text;
      const isGroupHead = isLabel && !!groups;
      const isGroupCollapsed = isGroupHead && (!!card.collapsed || pagedOut.has(card.id));
      // Collapsed group hiding overdue cards: red frame + pill with the count; else unread ones:
      // the same in the unread colour (overdue wins — one indicator only)
      const groupOverdue = isGroupCollapsed ? groups.overdue.get(card.id) || 0 : 0;
      const groupUnread  = isGroupCollapsed && !groupOverdue ? groups.unread.get(card.id) || 0 : 0;

      const cardEl = document.createElement('div');
      const today0 = new Date().toISOString().slice(0, 10);
      const warnD0 = new Date(); warnD0.setDate(warnD0.getDate() + 2);
      const warnDate0 = warnD0.toISOString().slice(0, 10);
      const isOverdue = isCardOverdue(card, today0);
      const isWarning = !card.done && !isOverdue && card.endDate && card.endDate >= today0 && card.endDate <= warnDate0;
      cardEl.className = 'card' + (card.done ? ' card--done' : '') + (isLabel ? ' card--label' : '') + (isGroupHead ? ' card--group' : '') + (isGroupCollapsed ? ' card--collapsed' : '') + (groupOverdue ? ' card--group-overdue' : '') + (groupUnread ? ' card--group-unread' : '') + (isOverdue ? ' card--overdue' : '') + (card.unread === true ? ' card--unread' : '') + (selectedCards.has(card.id) ? ' card--selected' : '');
      cardEl.dataset.cardId = card.id;
      cardEl.draggable = true;
      cardEl.style.setProperty('--card-color', card.color || color);

      const metaParts = [];
      if (!isLabel) {
        if (card.description) {
          metaParts.push(`<span class="card-desc" title="${escHtml(card.description)}">${SVGICONS.description()}</span>`);
        }
        const cbx = countCheckboxes(card.description);
        if (cbx) {
          metaParts.push(`<span class="card-task-badge" title="${cbx.done} of ${cbx.total} tasks done">${SVGICONS.checkedBox(10, 10)}<span class="task-count">${cbx.done}/${cbx.total}</span></span>`);
        }
        if (cardAttachMap.has(card.id)) {
          const attachCount = cardAttachMap.get(card.id);
          const countHtml = attachCount ? `<span class="attach-count">${attachCount}</span>` : '';
          metaParts.push(`<span class="card-attach-badge" title="${attachCount ? attachCount + ' attachment' + (attachCount > 1 ? 's' : '') : 'Has attachments'}">${SVGICONS.attachment(10, 10)}${countHtml}</span>`);
        }
        if (noteLinkedCards.has(card.id)) {
          metaParts.push(`<span class="card-note-badge" title="Linked in notes">${SVGICONS.noteDoc(9, 11)}</span>`);
        }
        if (card.mailRef) {
          metaParts.push(`<span class="card-mail-badge" title="${escHtml('Linked mail: ' + (card.mailRef.subject || '(no subject)'))}">${SVGICONS.email(11, 11)}</span>`);
        }
        if (card.calEvent) {
          metaParts.push(`<span class="card-cal-badge" title="Linked calendar event">${SVGICONS.date(10, 10)}</span>`);
        }
        if (card.location) metaParts.push(cardLocationMetaHtml(card.location));
        if (card.priority) {
          const pc = PRIORITY_COLORS[card.priority];
          metaParts.push(`<span class="priority-badge" style="background:${pc}22;color:${pc}">${PRIORITY_LABELS[card.priority]}</span>`);
        }
        if (card.startDate || card.endDate) {
          const cls = isOverdue ? 'card-date card-date--overdue' : isWarning ? 'card-date card-date--warning' : 'card-date';
          if (card.startDate && card.endDate)
            metaParts.push(`<span class="${cls}">${fmtDate(card.startDate)} → ${fmtDate(card.endDate)}</span>`);
          else if (card.startDate)
            metaParts.push(`<span class="${cls}">${fmtDate(card.startDate)} →</span>`);
          else
            metaParts.push(`<span class="${cls}">→ ${fmtDate(card.endDate)}</span>`);
        }
        if (card.done) {
          metaParts.push(`<span class="card-done-mark">${ICONS.done} done</span>`);
        }
        if (isScheduledCol && (card.scheduledFor || card.recurrence) && typeof getScheduledBadgeHtml === 'function') {
          metaParts.push(getScheduledBadgeHtml(card));
        }
        if (isDuplicateCard(card)) {
          const origText = card.duplicate ? card.text : copyOriginalText(card.text);
          let origCol = null, origCard = null;
          for (const c of state.columns) {
            const found = c.cards.find(c2 => c2.id !== card.id && c2.text === origText && !isDuplicateCard(c2));
            if (found) { origCol = c; origCard = found; break; }
          }
          const datePart = origCard?.created ? ` (${origCard.created.slice(8,10)}.${origCard.created.slice(5,7)}.${origCard.created.slice(2,4)})` : '';
          const tip = origCol ? `Also in: &quot;${escHtml(origCol.title)}&quot;${datePart}` : 'Duplicate card';
          metaParts.push(`<span class="card-duplicate-badge" title="${tip}">duplicate</span>`);
        }
      }

      const metaHtml = metaParts.length ? `<div class="card-meta">${metaParts.join('')}</div>` : '';
      const safeLinkHref = card.link ? safeLink(card.link) : '';
      const linkBadgeHtml = safeLinkHref ? getLinkBadgeHtml(card.link, safeLinkHref) : '';

      const groupCount = isGroupHead ? groups.counts.get(card.id) || 0 : 0;
      const groupToggleHtml = isGroupHead
        ? `<span class="card-group-chev" aria-hidden="true">${SVGICONS.chevronDown(10, 10)}</span>` : '';
      const groupCountHtml = (isGroupCollapsed
        ? ` <span class="card-group-count" title="${groupCount} card${groupCount === 1 ? '' : 's'} in this group">(${groupCount})</span>` : '')
        + (groupOverdue
        ? `<span class="card-group-pill card-group-overdue" title="${groupOverdue} overdue card${groupOverdue === 1 ? '' : 's'}" aria-label="${groupOverdue} overdue">${SVGICONS.date(10, 10)}${groupOverdue}</span>` : '')
        + (groupUnread
        ? `<span class="card-group-pill card-group-unread" title="${groupUnread} unread card${groupUnread === 1 ? '' : 's'}" aria-label="${groupUnread} unread">${SVGICONS.email(10, 10)}${groupUnread}</span>` : '');
      if (isGroupHead) {
        cardEl.title = `${isGroupCollapsed ? 'Expand' : 'Collapse'} group (${groupCount} card${groupCount === 1 ? '' : 's'})`;
        cardEl.setAttribute('aria-expanded', String(!isGroupCollapsed));
      }
      cardEl.innerHTML = isLabel ? `
        <div class="card-body">
          <div class="card-label-text">${groupToggleHtml}${escHtml(displayText)}${groupCountHtml}</div>
          ${metaHtml}
        </div>
      ` : `
        ${linkBadgeHtml}
        <div class="card-body">
          <div class="card-text">${escHtml(card.text)}</div>
          ${metaHtml}
        </div>
      `;

      if (safeLinkHref && !isLabel) {
        const badge = cardEl.querySelector('.card-link-badge');
        badge.addEventListener('mousedown', e => e.stopPropagation());
        // Opening the link (left or middle click) marks the card as read.
        // Re-render deferred so the anchor stays in the DOM while the browser follows it.
        const onLinkOpen = e => {
          e.stopPropagation();
          if (e.type === 'auxclick' && e.button !== 1) return;
          if (!card.unread) return;
          markRead(card);
          setTimeout(() => { render(); schedulesSave(); }, 0);
        };
        badge.addEventListener('click', onLinkOpen);
        badge.addEventListener('auxclick', onLinkOpen);
      }

      cardEl.addEventListener('click', e => {
        if (e.target.closest('.card-link-badge')) return;
        if (lastInputWasTouch) return;
        if (e.shiftKey) {
          e.stopPropagation();
          if (selectedCards.has(card.id)) {
            selectedCards.delete(card.id);
            cardEl.classList.remove('card--selected');
          } else {
            selectedCards.set(card.id, col.id);
            cardEl.classList.add('card--selected');
          }
          return;
        }
        if (selectedCards.size > 0) {
          clearSelection();
          return;
        }
        if (isGroupHead) { toggleCardGroup(col.id, card.id); return; }
        if (isScheduledCol && typeof openScheduleDialog === 'function') openScheduleDialog(col.id, card.id);
        else openEditModal(col.id, card);
      });

      cardEl.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        if (lastInputWasTouch) return;
        if (selectedCards.size >= 2 && selectedCards.has(card.id)) {
          showMultiSelectContextMenu(e.clientX, e.clientY);
        } else {
          clearSelection();
          showContextMenu(e.clientX, e.clientY, col.id, card);
        }
      });

      cardEl.addEventListener('dragstart', e => { e.stopPropagation(); onDragStart(e, col.id, card.id); });
      cardEl.addEventListener('dragend', onDragEnd);
      cardEl.addEventListener('touchstart', e => {
        if (e.target.closest('a')) return;
        const t = e.touches[0];
        touchPending = { colId: col.id, cardId: card.id, el: cardEl, sx: t.clientX, sy: t.clientY };
        clearTimeout(touchLongPressTimer);
        touchLongPressTimer = setTimeout(() => {
          if (!touchPending) return;
          const _tColId = touchPending.colId, _tCardId = touchPending.cardId;
          const _selColIds = new Set(selectedCards.values());
          const _isMultiTouch = selectedCards.size >= 2 && selectedCards.has(_tCardId) && _selColIds.size === 1 && [..._selColIds][0] === _tColId;
          const _multiIds = _isMultiTouch ? [...selectedCards.keys()] : null;
          const ghost = _isMultiTouch
            ? spawnMultiGhost(touchPending.el, _multiIds.length, touchPending.sx, touchPending.sy)
            : spawnGhost(touchPending.el, touchPending.sx, touchPending.sy);
          if (_multiIds) {
            for (const id of _multiIds) {
              const el = document.querySelector(`[data-card-id="${id}"]`);
              if (el) el.classList.add('dragging');
            }
          } else {
            touchPending.el.classList.add('dragging');
          }
          touchDrag = { type: 'card', colId: _tColId, cardId: _tCardId, sourceEl: touchPending.el, ghost, multiIds: _multiIds };
          touchPending = null;
          touchLongPressTimer = null;
        }, 500);
      }, { passive: true });

      cardEl.addEventListener('touchend', e => {
        if (touchDrag) return;
        if (e.target.closest('a')) return;
        if (!touchPending) return;
        clearTimeout(touchLongPressTimer);
        touchLongPressTimer = null;
        touchPending = null;
        e.preventDefault();

        const t = e.changedTouches[0];
        if (cardTapState && cardTapState.cardId === card.id) {
          // Second tap — double-tap: show context menu
          clearTimeout(cardTapState.timer);
          cardTapState = null;
          showContextMenu(t.clientX, t.clientY, col.id, card);
        } else {
          // First tap — wait to confirm it's not a double-tap
          clearTimeout(cardTapState?.timer);
          cardTapState = {
            cardId: card.id,
            timer: setTimeout(() => {
              cardTapState = null;
              if (isGroupHead) toggleCardGroup(col.id, card.id);
              else if (isScheduledCol && typeof openScheduleDialog === 'function') openScheduleDialog(col.id, card.id);
              else openEditModal(col.id, card);
            }, 280),
          };
        }
      }, { passive: false });

      if (isScheduledCol) {
        // Sorted by date, manual reordering disabled: no drop indicators
        if (card.id === firstRecurId) {
          const div = document.createElement('div');
          div.className = 'sched-recur-divider';
          div.textContent = 'Recurring tasks';
          cardsEl.appendChild(div);
        }
      } else {
        const ind = document.createElement('div');
        ind.className = 'drop-indicator';
        cardsEl.appendChild(ind);
      }
      // "load more" goes before the drop line of the first card beyond the loaded ones
      if (card.id === firstBeyondId) loadMoreAnchor = cardsEl.lastChild?.classList?.contains('drop-indicator') ? cardsEl.lastChild : cardEl;
      cardsEl.appendChild(cardEl);
    });

    if (!isScheduledCol) {
      const lastInd = document.createElement('div');
      lastInd.className = 'drop-indicator';
      cardsEl.appendChild(lastInd);
    }

    if (isScheduledCol && typeof appendRecurringTaskCards === 'function') {
      appendRecurringTaskCards(cardsEl);
    }

    if (remaining > 0) {
      const loadMoreBtn = document.createElement('button');
      loadMoreBtn.className = 'load-more-btn';
      loadMoreBtn.textContent = `+ load ${Math.min(cardsPerPage(), remaining)} more  (${remaining} remaining)`;
      loadMoreBtn.addEventListener('click', () => {
        colVisible[col.id] = limit + cardsPerPage();
        render();
      });
      if (loadMoreAnchor) cardsEl.insertBefore(loadMoreBtn, loadMoreAnchor);
      else cardsEl.appendChild(loadMoreBtn);
    }

    if (colCollapsed.has(col.id)) colEl.classList.add('column--collapsed');

    if (_reuse) _colCache.set(col.id, { el: colEl, col, cards: [...col.cards], json: _json, ui: _ui });
    else _colCache.delete(col.id);
    builtCols.push(colEl);
  });
  for (const id of [..._colCache.keys()]) if (!_shownIds.has(id)) _colCache.delete(id);

  // Wrap consecutive collapsed columns in a vertical stack
  const wanted = [];
  let bci = 0;
  while (bci < builtCols.length) {
    const el = builtCols[bci];
    if (el.classList.contains('column--collapsed')) {
      const group = document.createElement('div');
      group.className = 'collapsed-group';
      while (bci < builtCols.length && builtCols[bci].classList.contains('column--collapsed')) {
        group.appendChild(builtCols[bci++]);
      }
      wanted.push(group);
    } else {
      wanted.push(el);
      bci++;
    }
  }

  const addColBtn = document.createElement('button');
  addColBtn.className = 'add-column-btn';
  addColBtn.textContent = '+ add column';
  addColBtn.addEventListener('click', addColumn);
  wanted.push(addColBtn);
  // Into the board with as few DOM changes as possible: reused columns that are already in place
  // stay attached (moving them would make the browser restyle and lay out the whole board again)
  const keep = new Set(wanted);
  for (const node of [...board.childNodes]) if (!keep.has(node)) node.remove();   // replaced first, so the rest stays put
  let ref = board.firstChild;
  for (const node of wanted) {
    if (node === ref) { ref = ref.nextSibling; continue; }
    board.insertBefore(node, ref);
  }
  const lastGroup = addColBtn.previousElementSibling;
  if (lastGroup && lastGroup.classList.contains('collapsed-group')) {
    lastGroup.appendChild(addColBtn);
    // If the group overflows vertically the button won't be visible without
    // scrolling — move it to the right of the group instead.
    if (lastGroup.scrollHeight > lastGroup.clientHeight) {
      board.appendChild(addColBtn);
    }
  }

  board.scrollLeft = _boardScrollLeft;
  if (typeof restoreColScrolls === 'function') restoreColScrolls(_scrolls);
}

/**
 * Column count badges of a board (Today Boards tile): inbox / todo /
 * doing aggregates and tracked columns; the tooltip names the column(s) behind each count.
 * `numbersOnly` (Today) drops the labels — the tooltip names the column.
 */
function boardBadgesHtml(columnBadges = [], { numbersOnly = false } = {}) {
  const label = text => (numbersOnly ? '' : `${text} `);
  const tip = b => {
    const cols = b.type === 'tracked' ? [b.title] : (b.columns || []);
    return cols.length ? ` title="${escHtml(cols.join(', '))}"` : '';
  };
  return columnBadges.filter(b => b.count > 0).map(b => {
    if (b.type === 'inbox')      return `<span class="board-card-count board-card-count-inbox"${tip(b)}>${label('inbox')}${b.count}</span>`;
    if (b.type === 'todo')       return `<span class="board-card-count board-card-count-todo"${tip(b)}>${label('todo')}${b.count}</span>`;
    if (b.type === 'inprogress') return `<span class="board-card-count board-card-count-inprogress"${tip(b)}>${label('doing')}${b.count}</span>`;
    const style = b.color ? `background:${b.color}22;color:${b.color}` : '';
    return `<span class="board-card-count board-card-count-tracked" style="${style}"${tip(b)}>${label(escHtml(b.title))}${b.count}</span>`;
  }).join('');
}
