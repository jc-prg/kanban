/**
 * Size a submenu to the available viewport height: opens downward if it fits,
 * otherwise in the direction with more room, capped so it scrolls instead of overflowing.
 */
function _fitSubmenu(trigger, edge = 4) {
  const sub = trigger.querySelector(':scope > .ctx-submenu');
  if (!sub) return;
  // Measure natural height while hidden (submenus are display:none until hover)
  sub.style.maxHeight = 'none';
  sub.style.visibility = 'hidden';
  sub.style.display = 'block';
  const natural = sub.offsetHeight;
  sub.style.display = '';
  sub.style.visibility = '';

  const r = trigger.getBoundingClientRect();
  const below = window.innerHeight - edge - (r.top - 4); // matches .ctx-submenu top: -4px
  const above = r.bottom + 4 - edge;                     // matches .ctx-submenu-up bottom: -4px
  const up = natural > below && above > below;
  trigger.classList.toggle('ctx-submenu-up', up);
  sub.style.maxHeight = Math.max(0, Math.min(natural, up ? above : below)) + 'px';
}

// ---- Generic context menu ----

/**
 * Show a lightweight dynamic context menu at the click location.
 * items: [{ label, action } | { separator: true }]
 */
function openContextMenu(e, items) {
  _closeAllContextMenus();
  let menu = document.getElementById('_genericCtxMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = '_genericCtxMenu';
    menu.className = 'context-menu';
    document.body.appendChild(menu);
  }
  menu.innerHTML = items.map((item, i) => {
    if (item.separator) return `<div class="ctx-separator" data-idx="${i}"></div>`;
    // Non-clickable first line (e.g. the address a menu acts on)
    if (item.header != null) return `<div class="ctx-header" data-idx="${i}">${escHtml(item.header)}</div>`;
    if (item.children) {
      const childHtml = item.children.map((c, ci) =>
        `<button class="ctx-item" data-pidx="${i}" data-cidx="${ci}">${c.labelHtml || escHtml(c.label)}</button>`
      ).join('');
      return `<div class="ctx-item ctx-submenu-trigger${item.action ? ' ctx-submenu-actionable' : ''}" data-idx="${i}">` +
        `${item.labelHtml || escHtml(item.label)}<span class="ctx-arrow">\u203a</span>` +
        `<div class="ctx-submenu">${childHtml}</div></div>`;
    }
    return `<button class="ctx-item${item.danger ? ' ctx-danger' : ''}" data-idx="${i}">${item.labelHtml || escHtml(item.label)}</button>`;
  }).join('');

  menu.querySelectorAll('.ctx-item[data-idx]').forEach(el => {
    const item = items[+el.dataset.idx];
    if (!item || item.separator || item.children) return;
    el.addEventListener('click', ev => {
      ev.stopPropagation();
      menu.style.display = 'none';
      item.action();
    });
  });
  // Submenu triggers with an action: click outside the submenu fires the action
  menu.querySelectorAll('.ctx-submenu-actionable[data-idx]').forEach(el => {
    const item = items[+el.dataset.idx];
    el.addEventListener('click', ev => {
      if (ev.target.closest('.ctx-submenu')) return;
      ev.stopPropagation();
      menu.style.display = 'none';
      item.action();
    });
  });
  // Child items inside submenus
  menu.querySelectorAll('[data-pidx]').forEach(el => {
    const child = items[+el.dataset.pidx]?.children?.[+el.dataset.cidx];
    if (!child) return;
    el.addEventListener('click', ev => {
      ev.stopPropagation();
      menu.style.display = 'none';
      child.action();
    });
  });

  menu.style.display = 'block';
  const x = e.clientX, y = e.clientY;
  const mw = menu.offsetWidth || 160;
  const mh = menu.offsetHeight || 40;
  const edge = 4;
  menu.style.left = Math.max(edge, Math.min(x, window.innerWidth  - mw - edge)) + 'px';
  menu.style.top  = Math.max(edge, Math.min(y, window.innerHeight - mh - edge)) + 'px';

  // Flip submenus to the left if there isn't enough room on the right
  const menuRight = menu.getBoundingClientRect().right;
  const subWidth  = 185 + edge; // matches .ctx-submenu min-width
  menu.querySelectorAll('.ctx-submenu-trigger').forEach(trigger => {
    trigger.classList.toggle('ctx-submenu-left', menuRight + subWidth > window.innerWidth);
    _fitSubmenu(trigger, edge);
  });

  const close = ev => {
    if (!menu.contains(ev.target)) {
      menu.style.display = 'none';
      document.removeEventListener('click', close, true);
    }
  };
  setTimeout(() => document.addEventListener('click', close, true), 0);
  e.stopPropagation();
}

// ---- Card context menu ----
let ctxColId = null;
let ctxCard  = null;
let _dashCtxBoard = null; // non-null when menu triggered from the dashboard

function showContextMenu(x, y, colId, card) {
  _closeAllContextMenus();
  ctxColId = colId;
  ctxCard  = card;
  // Expose for scheduled.js (loaded later)
  window._ctxColId = colId;
  window._ctxCard  = card;
  _dashCtxBoard = null;

  // Restore items that showDashboardContextMenu may have hidden
  document.getElementById('ctxOpen').style.display = 'none';
  document.getElementById('ctxDuplicate').style.display = '';
  document.querySelector('#contextMenu .ctx-submenu-trigger').style.display = '';

  document.getElementById('ctxDoneLabel').textContent = `  ${card.done ? 'Mark as undone' : 'Mark as done'}`;
  document.getElementById('ctxReadLabel').textContent = `  ${card.unread ? 'Mark as read' : 'Mark as unread'}`;
  // Scheduled column: reduced menu (edit, edit schedule, duplicate, move to, delete)
  const isScheduledCol = colId === state.settings?.scheduledColumnId;
  const hideInSched = isScheduledCol ? 'none' : '';
  document.getElementById('ctxInfo').style.display = (!isScheduledCol && dateEditMode) ? '' : 'none';
  document.getElementById('ctxCopyLink').style.display = (!isScheduledCol && card.link) ? '' : 'none';
  document.getElementById('ctxColorRow').style.display = 'none';
  document.getElementById('ctxPriorityRow').style.display = 'none';
  document.getElementById('ctxDone').style.display     = hideInSched;
  document.getElementById('ctxRead').style.display     = hideInSched;
  document.getElementById('ctxColor').style.display    = hideInSched;
  document.getElementById('ctxPriority').style.display = hideInSched;

  // Scheduling menu items
  document.getElementById('ctxSchedule').style.display      = !isScheduledCol ? '' : 'none';
  document.getElementById('ctxEditSchedule').style.display  = isScheduledCol  ? '' : 'none';
  document.getElementById('ctxRemoveSchedule').style.display = 'none';

  // Separator ("#…") heading a group: only Collapse / Expand, Edit, Duplicate, Delete
  const isGroupHead = !isScheduledCol && isSeparatorCard(card);
  document.getElementById('ctxToggleGroup').style.display = isGroupHead ? '' : 'none';
  if (isGroupHead) {
    document.getElementById('ctxToggleGroupLabel').textContent = `  ${isGroupShownCollapsed(colId, card) ? 'Expand group' : 'Collapse group'}`;
    for (const id of ['ctxInfo', 'ctxCopyLink', 'ctxDone', 'ctxRead', 'ctxColor', 'ctxPriority', 'ctxSchedule', 'ctxEditSchedule', 'ctxRemoveSchedule'])
      document.getElementById(id).style.display = 'none';
    document.querySelector('#contextMenu .ctx-submenu-trigger').style.display = 'none';
  }

  const submenu = document.getElementById('ctxMoveSubmenu');
  submenu.innerHTML = state.columns
    .filter(c => c.id !== colId)
    .map(c => `<button class="ctx-item" data-col-id="${escHtml(c.id)}">${escHtml(c.title)}</button>`)
    .join('');
  submenu.querySelectorAll('.ctx-item').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      moveCardToColumn(ctxColId, ctxCard.id, btn.dataset.colId);
      hideContextMenu();
    });
  });

  const menu = document.getElementById('contextMenu');
  menu.style.display = 'block';
  const mw = menu.offsetWidth || 140;
  const mh = menu.offsetHeight || 100;
  const edge = 4;
  const menuLeft = Math.max(edge, Math.min(x, window.innerWidth  - mw - edge));
  const menuTop  = Math.max(edge, Math.min(y, window.innerHeight - mh - edge));
  menu.style.left = menuLeft + 'px';
  menu.style.top  = menuTop  + 'px';

  const trigger = document.querySelector('#contextMenu .ctx-submenu-trigger');
  trigger.classList.toggle('ctx-submenu-left', menuLeft + mw + 160 > window.innerWidth - edge);
  _fitSubmenu(trigger, edge);
}

function hideContextMenu() {
  document.getElementById('contextMenu').style.display = 'none';
  document.getElementById('ctxColorRow').style.display = 'none';
  document.getElementById('ctxPriorityRow').style.display = 'none';
  _dashCtxBoard = null;
  ctxColId = null;
  ctxCard  = null;
  window._ctxColId = null;
  window._ctxCard  = null;
}

function showDashboardContextMenu(x, y, board, card) {
  _closeAllContextMenus();
  _dashCtxBoard = board;
  ctxColId = null;
  ctxCard  = card;

  document.getElementById('ctxOpen').style.display = '';
  document.getElementById('ctxDoneLabel').textContent = `  ${card.done ? 'Mark as undone' : 'Mark as done'}`;
  document.getElementById('ctxReadLabel').textContent = `  ${card.unread ? 'Mark as read' : 'Mark as unread'}`;
  document.getElementById('ctxInfo').style.display = 'none';
  document.getElementById('ctxCopyLink').style.display = card.link ? '' : 'none';
  document.getElementById('ctxColorRow').style.display = 'none';
  document.getElementById('ctxPriorityRow').style.display = 'none';
  document.getElementById('ctxDuplicate').style.display = 'none';
  document.getElementById('ctxToggleGroup').style.display = 'none';
  // Reset items the scheduled-column menu may have changed
  for (const id of ['ctxDone', 'ctxRead', 'ctxColor', 'ctxPriority']) document.getElementById(id).style.display = '';
  for (const id of ['ctxSchedule', 'ctxEditSchedule', 'ctxRemoveSchedule']) document.getElementById(id).style.display = 'none';

  // Populate Move to submenu asynchronously
  const submenu = document.getElementById('ctxMoveSubmenu');
  const trigger = document.querySelector('#contextMenu .ctx-submenu-trigger');
  submenu.innerHTML = '';
  trigger.style.display = 'none';

  fetch(`/api/${encodeURIComponent(board)}/board`)
    .then(r => r.json())
    .then(data => {
      let currentColId = null;
      for (const col of data.columns) {
        if (col.cards.some(c => c.id === card.id)) { currentColId = col.id; break; }
      }
      const cols = data.columns.filter(c => c.id !== currentColId);
      if (!cols.length) return;
      submenu.innerHTML = cols
        .map(c => `<button class="ctx-item" data-col-id="${escHtml(c.id)}">${escHtml(c.title)}</button>`)
        .join('');
      submenu.querySelectorAll('.ctx-item').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          const b = _dashCtxBoard, cd = ctxCard;
          hideContextMenu();
          if (b && cd && currentColId) {
            _dashMoveCard(b, cd.id, currentColId, btn.dataset.colId).then(() => _reloadCardsPanel());
          }
        });
      });
      trigger.style.display = '';
      const menu = document.getElementById('contextMenu');
      trigger.classList.toggle('ctx-submenu-left', parseFloat(menu.style.left) + (menu.offsetWidth || 140) + 160 > window.innerWidth - 4);
      _fitSubmenu(trigger);
    })
    .catch(() => { /* leave Move to hidden */ });

  const menu = document.getElementById('contextMenu');
  menu.style.display = 'block';
  const mw = menu.offsetWidth || 140;
  const mh = menu.offsetHeight || 100;
  const edge = 4;
  menu.style.left = Math.max(edge, Math.min(x, window.innerWidth  - mw - edge)) + 'px';
  menu.style.top  = Math.max(edge, Math.min(y, window.innerHeight - mh - edge)) + 'px';
}

document.getElementById('ctxOpen').addEventListener('click', () => {
  const board = _dashCtxBoard, card = ctxCard;
  hideContextMenu();
  if (board && card) _openCardDetail(board, card);
});

document.getElementById('ctxInfo').addEventListener('click', async () => {
  const card = ctxCard;
  hideContextMenu();
  if (card) openCardInfo(card);
});

document.getElementById('ctxToggleGroup').addEventListener('click', () => {
  const colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (colId && card) toggleCardGroup(colId, card.id);
});

document.getElementById('ctxEdit').addEventListener('click', () => {
  const board = _dashCtxBoard, colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (board && card) {
    _todayEditCard(board, card.id);   // Today: dialog in place, no board page
  } else if (colId && card) {
    openEditModal(colId, card);
  }
});

document.getElementById('ctxDone').addEventListener('click', () => {
  const board = _dashCtxBoard, colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (!card) return;
  const newDone = !card.done;
  if (board) {
    _dashPatchCard(board, card.id, c => {
      c.done = newDone;
      if (newDone) c.doneAt = new Date().toISOString(); else delete c.doneAt;
    }).then(() => _reloadCardsPanel());
  } else if (colId) {
    updateCardFull(colId, card.id, { ...card, done: newDone, doneAt: newDone ? new Date().toISOString() : null });
  }
});

// Read state is not an edit: toggle without bumping lastModified
document.getElementById('ctxRead').addEventListener('click', () => {
  const board = _dashCtxBoard, colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (!card) return;
  const newUnread = !card.unread;
  if (board) {
    _dashPatchCard(board, card.id, c => { c.unread = newUnread; }).then(() => _reloadCardsPanel());
  } else if (colId) {
    const live = state.columns.find(c => c.id === colId)?.cards.find(c => c.id === card.id);
    if (!live) return;
    live.unread = newUnread;
    render();
    schedulesSave();
  }
});

document.getElementById('ctxDuplicate').addEventListener('click', () => {
  const colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (!colId || !card) return;
  const col = state.columns.find(c => c.id === colId);
  if (!col) return;
  const idx = col.cards.findIndex(c => c.id === card.id);
  // "Title (copy)" — a separator's copy stays a separator ("# Title (copy)"), expanded
  const copy = { ...JSON.parse(JSON.stringify(card)), id: uid(), text: copyCardText(card.text), lastModified: new Date().toISOString() };
  delete copy.unread;
  delete copy.collapsed;
  // A separator copy goes below the group (directly after it, it would take over the group's cards)
  col.cards.splice(isSeparatorCard(card) ? separatorGroupEnd(col.cards, idx) : idx + 1, 0, copy);
  render();
  schedulesSave();
});

document.getElementById('ctxCopyLink').addEventListener('click', () => {
  const link = ctxCard?.link;
  hideContextMenu();
  if (link) navigator.clipboard.writeText(link);
});

document.getElementById('ctxColor').addEventListener('click', e => {
  e.stopPropagation();
  const row = document.getElementById('ctxColorRow');
  if (row.style.display !== 'none') { row.style.display = 'none'; return; }
  document.getElementById('ctxPriorityRow').style.display = 'none';
  const card = ctxCard;
  row.innerHTML = COLORS.map(c =>
    `<div class="color-swatch ctx-color-swatch${card?.color === c ? ' selected' : ''}"
          style="background:${c}" data-color="${c}"></div>`
  ).join('');
  row.querySelectorAll('.ctx-color-swatch').forEach(s => {
    s.addEventListener('click', ev => {
      ev.stopPropagation();
      const board = _dashCtxBoard, cardId = ctxCard?.id, color = s.dataset.color;
      if (board && cardId) {
        hideContextMenu();
        _dashPatchCard(board, cardId, c => { c.color = color; c.lastModified = new Date().toISOString(); })
          .then(() => _reloadCardsPanel());
      } else {
        const col = state.columns.find(c => c.id === ctxColId);
        const target = col?.cards.find(c => c.id === ctxCard?.id);
        if (target) { target.color = color; target.lastModified = new Date().toISOString(); render(); schedulesSave(); }
        hideContextMenu();
      }
    });
  });
  row.style.display = 'flex';
});

document.getElementById('ctxPriority').addEventListener('click', e => {
  e.stopPropagation();
  const row = document.getElementById('ctxPriorityRow');
  if (row.style.display !== 'none') { row.style.display = 'none'; return; }
  document.getElementById('ctxColorRow').style.display = 'none';
  const card = ctxCard;
  row.innerHTML = PRIORITY_LABELS.map((label, i) => {
    const color = PRIORITY_COLORS[i];
    const selected = (card?.priority ?? 0) === i;
    const style = color ? `background:${color};border-color:${color};color:#fff` : '';
    return `<button class="priority-btn${selected ? ' selected' : ''}" data-priority="${i}"
      style="${selected && color ? style : color ? `color:${color};border-color:${color}` : ''}">${escHtml(label)}</button>`;
  }).join('');
  row.querySelectorAll('.priority-btn').forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const board = _dashCtxBoard, cardId = ctxCard?.id, p = parseInt(btn.dataset.priority, 10);
      if (board && cardId) {
        hideContextMenu();
        _dashPatchCard(board, cardId, c => {
          if (p === 0) delete c.priority; else c.priority = p;
          c.lastModified = new Date().toISOString();
        }).then(() => _reloadCardsPanel());
      } else {
        const col = state.columns.find(c => c.id === ctxColId);
        const target = col?.cards.find(c => c.id === ctxCard?.id);
        if (target) {
          if (p === 0) delete target.priority; else target.priority = p;
          target.lastModified = new Date().toISOString();
          render();
          schedulesSave();
        }
        hideContextMenu();
      }
    });
  });
  row.style.display = 'flex';
});

document.getElementById('ctxDelete').addEventListener('click', async () => {
  const board = _dashCtxBoard, colId = ctxColId, card = ctxCard;
  hideContextMenu();
  if (!card) return;
  if (board) {
    if (await showConfirm(`Delete card "${card.text}"?`, { okLabel: 'Delete', danger: true })) {
      await _dashDeleteCard(board, card.id);
      _reloadCardsPanel();
    }
  } else if (colId && await showConfirm(`Delete card "${card.text}"?`, { okLabel: 'Delete', danger: true })) {
    deleteCard(colId, card.id);
  }
});

// ---- Multi-select ----

function clearSelection() {
  if (selectedCards.size === 0) return;
  selectedCards.clear();
  document.querySelectorAll('.card--selected').forEach(el => el.classList.remove('card--selected'));
}

function showMultiSelectContextMenu(x, y) {
  const count = selectedCards.size;
  const now = new Date().toISOString();
  const snapshot = [...selectedCards.entries()]; // freeze selection at menu-open time

  function applyBulk(fn) {
    for (const [cardId, colId] of snapshot) {
      const col = state.columns.find(c => c.id === colId);
      const card = col?.cards.find(c => c.id === cardId);
      if (card) fn(card, col);
    }
    selectedCards.clear();
    render();
    schedulesSave();
  }

  const colorChildren = COLORS.map(c => ({
    labelHtml: `<span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${c};margin-right:6px;flex-shrink:0;vertical-align:middle"></span>`,
    action: () => applyBulk(card => { card.color = c; card.lastModified = now; }),
  }));

  const priorityChildren = PRIORITY_LABELS.map((label, i) => {
    const color = PRIORITY_COLORS[i];
    const dot = color
      ? `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${color};margin-right:6px;flex-shrink:0;vertical-align:middle"></span>`
      : `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--border);margin-right:6px;flex-shrink:0;vertical-align:middle"></span>`;
    return {
      labelHtml: `${dot}${escHtml(label)}`,
      action: () => applyBulk(card => {
        if (i === 0) delete card.priority; else card.priority = i;
        card.lastModified = now;
      }),
    };
  });

  const moveToChildren = state.columns.map(targetCol => ({
    label: targetCol.title,
    action: () => {
      const toMove = snapshot.filter(([, fromColId]) => fromColId !== targetCol.id);
      for (const [cardId, fromColId] of toMove) {
        const fromCol = state.columns.find(c => c.id === fromColId);
        const toCol   = state.columns.find(c => c.id === targetCol.id);
        if (!fromCol || !toCol) continue;
        const card = fromCol.cards.find(c => c.id === cardId);
        if (!card) continue;
        recordMove(card, fromCol.title, toCol.title);
        applyColumnActions(card, toCol);
        card.lastModified = now;
        fromCol.cards = fromCol.cards.filter(c => c.id !== cardId);
        toCol.cards.unshift(card);
      }
      selectedCards.clear();
      render();
      schedulesSave();
    },
  }));

  const items = [
    {
      labelHtml: `<span class="ctx-icon">${ICONS.done}</span>  Mark as done`,
      action: () => applyBulk(card => { card.done = true; card.doneAt = now; card.lastModified = now; }),
    },
    {
      labelHtml: `<span class="ctx-icon">${SVGICONS.email()}</span>  Mark as read`,
      action: () => applyBulk(card => markRead(card)),
    },
    {
      labelHtml: `<span class="ctx-icon">${SVGICONS.email()}</span>  Mark as unread`,
      action: () => applyBulk(card => { card.unread = true; }),
    },
    {
      labelHtml: `<span class="ctx-icon">${SVGICONS.color()}</span>  Change color`,
      children: colorChildren,
    },
    {
      labelHtml: `<span class="ctx-icon">${SVGICONS.priority()}</span>  Set priority`,
      children: priorityChildren,
    },
    ...(moveToChildren.length ? [{
      labelHtml: `<span class="ctx-icon">${SVGICONS.moveTo()}</span>  Move to`,
      children: moveToChildren,
    }] : []),
    { separator: true },
    {
      labelHtml: `<span class="ctx-icon">${SVGICONS.delete()}</span>  Delete`,
      danger: true,
      action: async () => {
        if (!await showConfirm(`Delete ${count} selected card(s)?`, { okLabel: 'Delete', danger: true })) return;
        for (const [cardId, colId] of snapshot) {
          const col = state.columns.find(c => c.id === colId);
          if (col) col.cards = col.cards.filter(c => c.id !== cardId);
        }
        selectedCards.clear();
        render();
        schedulesSave();
      },
    },
  ];

  openContextMenu({ clientX: x, clientY: y, stopPropagation: () => {} }, items);
}

// ---- Column context menu ----
let ctxHeaderColId = null;

function showColContextMenu(x, y, colId) {
  _closeAllContextMenus();
  ctxHeaderColId = colId;

  const collapsed = colCollapsed.has(colId);
  const toggleIcon = document.getElementById('colCtxToggleContent').querySelector('[data-icon]');
  const toggleKey = collapsed ? 'expand' : 'collapse';
  setIcon(toggleIcon, toggleKey);
  document.getElementById('colCtxToggleLabel').textContent = `  ${collapsed ? 'Show content' : 'Hide content'}`;

  const isScheduledCol = colId === state.settings?.scheduledColumnId;
  const hideWhenCollapsed = display => ['colCtxSettings','colCtxFilterBy','colCtxDeleteCards','colCtxPrint'].forEach(id =>
    document.getElementById(id).style.display = display);
  document.querySelector('#colContextMenu .ctx-submenu-trigger').style.display = collapsed ? 'none' : '';
  hideWhenCollapsed(collapsed ? 'none' : '');
  if (isScheduledCol) {
    ['colCtxDelete','colCtxPrint','colCtxDeleteCards'].forEach(id => {
      document.getElementById(id).style.display = 'none';
    });
  }

  const col = state.columns.find(c => c.id === colId);
  const hasDuplicates = col?.cards.some(isDuplicateCard);
  document.getElementById('colCtxDeleteDuplicates').style.display = hasDuplicates ? '' : 'none';

  const dupFilterBtn = document.getElementById('colCtxFilterDuplicates');
  dupFilterBtn.style.display = hasDuplicates ? '' : 'none';
  if (hasDuplicates) {
    const isActive = colDupFilter.has(colId);
    dupFilterBtn.querySelector('[data-icon]').nextSibling.textContent = isActive ? '  ✓ Duplicates' : '  Duplicates';
  }

  document.getElementById('colCtxMoveLabel').textContent =
    columnFilterActive(colId) ? '  Move filtered to' : '  Move all to';
  const submenu = document.getElementById('colCtxMoveSubmenu');
  submenu.innerHTML = state.columns
    .filter(c => c.id !== colId)
    .map(c => `<button class="ctx-item" data-col-id="${escHtml(c.id)}">${escHtml(c.title)}</button>`)
    .join('');
  submenu.querySelectorAll('.ctx-item').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      moveAllCards(ctxHeaderColId, btn.dataset.colId);
      hideColContextMenu();
    });
  });

  const menu = document.getElementById('colContextMenu');
  menu.style.display = 'block';
  const mw = menu.offsetWidth || 160;
  const mh = menu.offsetHeight || 80;
  const edge = 4;
  const menuLeft = Math.max(edge, Math.min(x, window.innerWidth  - mw - edge));
  const menuTop  = Math.max(edge, Math.min(y, window.innerHeight - mh - edge));
  menu.style.left = menuLeft + 'px';
  menu.style.top  = menuTop  + 'px';

  document.querySelectorAll('#colContextMenu > .ctx-submenu-trigger').forEach(trigger => {
    trigger.classList.toggle('ctx-submenu-left', menuLeft + mw + 160 > window.innerWidth - edge);
    _fitSubmenu(trigger, edge);
  });
}

function hideColContextMenu() {
  document.getElementById('colContextMenu').style.display = 'none';
  document.getElementById('colCtxColorRow').style.display = 'none';
  document.getElementById('colCtxActionsRow').style.display = 'none';
  document.getElementById('colCtxDeleteColorRow').style.display = 'none';
  document.getElementById('colCtxFilterColorRow').style.display = 'none';
  document.getElementById('colCtxFilterPriorityRow').style.display = 'none';
  ctxHeaderColId = null;
}

function _closeAllContextMenus() {
  hideContextMenu();
  hideColContextMenu();
  const g = document.getElementById('_genericCtxMenu');
  if (g) g.style.display = 'none';
  const m = document.getElementById('mailContextMenu');
  if (m) m.style.display = 'none';
}

function moveAllCards(fromColId, toColId) {
  const fromCol = state.columns.find(c => c.id === fromColId);
  const toCol   = state.columns.find(c => c.id === toColId);
  if (!fromCol || !toCol) return;
  // With a column filter only the matching cards move — all of them, loaded or not
  // (paging / collapsed groups only affect the view). Separators stay where they are.
  const filtered = columnFilterActive(fromColId);
  const moving = filtered
    ? fromCol.cards.filter(c => !isSeparatorCard(c) && cardMatchesColumnFilter(fromColId, c))
    : fromCol.cards;
  if (!moving.length) return;
  const _now = new Date().toISOString();
  moving.forEach(c => {
    recordMove(c, fromCol.title, toCol.title);
    c.lastModified = _now;
  });
  toCol.cards.push(...moving);
  if (filtered) {
    const ids = new Set(moving.map(c => c.id));
    fromCol.cards = fromCol.cards.filter(c => !ids.has(c.id));
    // The filtered cards are gone — show the column unfiltered again.
    delete colColorFilter[fromColId];
    delete colPriorityFilter[fromColId];
    colDupFilter.delete(fromColId);
  } else {
    fromCol.cards = [];
  }
  render();
  schedulesSave();
}

document.getElementById('colCtxColor').addEventListener('click', e => {
  e.stopPropagation();
  const row = document.getElementById('colCtxColorRow');
  const visible = row.style.display !== 'none';
  if (visible) { row.style.display = 'none'; return; }
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  row.innerHTML = COLORS.map(c =>
    `<div class="color-swatch ctx-color-swatch${col?.color === c ? ' selected' : ''}"
          style="background:${c}" data-color="${c}"></div>`
  ).join('');
  row.querySelectorAll('.ctx-color-swatch').forEach(s => {
    s.addEventListener('click', ev => {
      ev.stopPropagation();
      const target = state.columns.find(c => c.id === ctxHeaderColId);
      if (target) { target.color = s.dataset.color; render(); schedulesSave(); }
      hideColContextMenu();
    });
  });
  row.style.display = 'flex';
});

const COL_ACTIONS = [
  { id: 'markDone',     label: 'Mark as done' },
  { id: 'markUndone',   label: 'Mark as undone' },
  { id: 'setStartDate', label: 'Set start date → today' },
  { id: 'setEndDate',   label: 'Set end date → today' },
];

document.getElementById('colCtxActions').addEventListener('click', e => {
  e.stopPropagation();
  const row = document.getElementById('colCtxActionsRow');
  if (row.style.display !== 'none') { row.style.display = 'none'; return; }

  const colId = ctxHeaderColId; // capture before any click handler can null it
  const col = state.columns.find(c => c.id === colId);
  const active = col?.actions || [];

  row.innerHTML = COL_ACTIONS.map(a =>
    `<label class="ctx-action-item${active.includes(a.id) ? ' active' : ''}">
      <input type="checkbox" data-action="${escHtml(a.id)}"${active.includes(a.id) ? ' checked' : ''}>
      <span>${escHtml(a.label)}</span>
    </label>`
  ).join('');

  // prevent label clicks from bubbling to document and closing the menu
  row.onclick = e => e.stopPropagation();

  row.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      const col = state.columns.find(c => c.id === colId);
      if (!col) return;
      col.actions = col.actions || [];
      const action = cb.dataset.action;
      if (cb.checked) {
        const opposite = action === 'markDone' ? 'markUndone' : action === 'markUndone' ? 'markDone' : null;
        if (opposite) {
          col.actions = col.actions.filter(a => a !== opposite);
          const oppCb = row.querySelector(`[data-action="${opposite}"]`);
          if (oppCb) { oppCb.checked = false; oppCb.closest('.ctx-action-item').classList.remove('active'); }
        }
        if (!col.actions.includes(action)) col.actions.push(action);
        cb.closest('.ctx-action-item').classList.add('active');
      } else {
        col.actions = col.actions.filter(a => a !== action);
        cb.closest('.ctx-action-item').classList.remove('active');
      }
      if (!col.actions.length) delete col.actions;
      schedulesSave();
    });
  });

  row.style.display = 'flex';
});

document.getElementById('colCtxToggleContent').addEventListener('click', () => {
  const colId = ctxHeaderColId;
  hideColContextMenu();
  if (colCollapsed.has(colId)) colCollapsed.delete(colId);
  else colCollapsed.add(colId);
  persistCollapseState();
  render();
});

document.getElementById('colCtxFilterByColor').addEventListener('click', e => {
  e.stopPropagation();
  const colorRow = document.getElementById('colCtxFilterColorRow');
  if (colorRow.style.display !== 'none') { colorRow.style.display = 'none'; return; }
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  if (!col) return;
  const activeFilter = colColorFilter[col.id];
  const colColors = [...new Set(col.cards.map(c => c.color).filter(Boolean))];
  let html = colColors.map(c =>
    `<div class="color-swatch ctx-color-swatch${activeFilter === c ? ' selected' : ''}"
          style="background:${escHtml(c)}" data-color="${escHtml(c)}"
          title="${col.cards.filter(card => card.color === c).length} card(s)"></div>`
  ).join('');
  if (activeFilter) html += `<button class="ctx-item" id="colCtxFilterClear" style="font-size:0.72rem;padding:4px 6px;width:auto">clear</button>`;
  colorRow.innerHTML = html;
  colorRow.querySelectorAll('.ctx-color-swatch').forEach(s => {
    s.addEventListener('click', ev => {
      ev.stopPropagation();
      const colId = ctxHeaderColId;
      hideColContextMenu();
      colColorFilter[colId] = s.dataset.color;
      render();
    });
  });
  const clearBtn = colorRow.querySelector('#colCtxFilterClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      const colId = ctxHeaderColId;
      hideColContextMenu();
      delete colColorFilter[colId];
      render();
    });
  }
  colorRow.style.display = 'flex';
});

document.getElementById('colCtxFilterDuplicates').addEventListener('click', () => {
  const colId = ctxHeaderColId;
  hideColContextMenu();
  if (colDupFilter.has(colId)) colDupFilter.delete(colId);
  else colDupFilter.add(colId);
  render();
});

document.getElementById('colCtxFilterByPriority').addEventListener('click', e => {
  e.stopPropagation();
  const priorityRow = document.getElementById('colCtxFilterPriorityRow');
  if (priorityRow.style.display !== 'none') { priorityRow.style.display = 'none'; return; }
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  if (!col) return;
  const active = colPriorityFilter[col.id];
  let html = [1, 2, 3, 4, 5].map(p =>
    `<div class="ctx-priority-swatch${active === p ? ' selected' : ''}"
          style="background:${PRIORITY_COLORS[p]}" data-priority="${p}"
          title="${col.cards.filter(c => c.priority === p).length} card(s)">${PRIORITY_LABELS[p]}</div>`
  ).join('');
  if (active) html += `<button class="ctx-item" id="colCtxFilterPriorityClear" style="font-size:0.72rem;padding:4px 6px;width:auto">clear</button>`;
  priorityRow.innerHTML = html;
  priorityRow.querySelectorAll('.ctx-priority-swatch').forEach(s => {
    s.addEventListener('click', ev => {
      ev.stopPropagation();
      const colId = ctxHeaderColId;
      hideColContextMenu();
      colPriorityFilter[colId] = Number(s.dataset.priority);
      render();
    });
  });
  const clearBtn = priorityRow.querySelector('#colCtxFilterPriorityClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      const colId = ctxHeaderColId;
      hideColContextMenu();
      delete colPriorityFilter[colId];
      render();
    });
  }
  priorityRow.style.display = 'flex';
});

document.getElementById('colCtxDeleteDuplicates').addEventListener('click', async e => {
  e.stopPropagation();
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  const count = col?.cards.filter(c => c.duplicate).length || 0;
  hideColContextMenu();
  if (!col || !count) return;
  if (await showConfirm(`Delete ${count} duplicate card(s) from "${col.title}"?`, { okLabel: 'Delete', danger: true })) {
    col.cards = col.cards.filter(c => !c.duplicate);
    render();
    schedulesSave();
  }
});

document.getElementById('colCtxDeleteAll').addEventListener('click', async e => {
  e.stopPropagation();
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  hideColContextMenu();
  if (col && col.cards.length > 0 &&
      await showConfirm(`Delete all ${col.cards.length} card(s) from "${col.title}"?`, { okLabel: 'Delete', danger: true })) {
    col.cards = [];
    render();
    schedulesSave();
  }
});

document.getElementById('colCtxDeleteByColor').addEventListener('click', e => {
  e.stopPropagation();
  const colorRow = document.getElementById('colCtxDeleteColorRow');
  if (colorRow.style.display !== 'none') { colorRow.style.display = 'none'; return; }
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  if (!col) return;
  const colColors = [...new Set(col.cards.map(c => c.color).filter(Boolean))];
  if (!colColors.length) return;
  colorRow.innerHTML = colColors.map(c =>
    `<div class="color-swatch ctx-color-swatch" style="background:${escHtml(c)}" data-color="${escHtml(c)}"
          title="${col.cards.filter(card => card.color === c).length} card(s)"></div>`
  ).join('');
  colorRow.querySelectorAll('.ctx-color-swatch').forEach(s => {
    s.addEventListener('click', async ev => {
      ev.stopPropagation();
      const color = s.dataset.color;
      const colRef = state.columns.find(c => c.id === ctxHeaderColId);
      const count = colRef?.cards.filter(c => c.color === color).length || 0;
      hideColContextMenu();
      if (colRef && count > 0 &&
          await showConfirm(`Delete ${count} card(s) with this color from "${colRef.title}"?`, { okLabel: 'Delete', danger: true })) {
        colRef.cards = colRef.cards.filter(c => c.color !== color);
        render();
        schedulesSave();
      }
    });
  });
  colorRow.style.display = 'flex';
});

document.getElementById('colCtxDeleteByDate').addEventListener('click', e => {
  e.stopPropagation();
  const dateRow = document.getElementById('colCtxDeleteDateRow');
  if (dateRow.style.display !== 'none') { dateRow.style.display = 'none'; return; }
  const col = state.columns.find(c => c.id === ctxHeaderColId);
  if (!col) return;
  dateRow.innerHTML = [1, 2, 3, 4, 5, 6].map(m =>
    `<div class="ctx-month-swatch" data-months="${m}" title="Delete cards created more than ${m} month${m > 1 ? 's' : ''} ago">${m}mo</div>`
  ).join('');
  dateRow.querySelectorAll('.ctx-month-swatch').forEach(s => {
    s.addEventListener('click', async ev => {
      ev.stopPropagation();
      const months = parseInt(s.dataset.months, 10);
      const colRef = state.columns.find(c => c.id === ctxHeaderColId);
      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - months);
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      const includeNoDate = months === 6;
      const count = colRef?.cards.filter(c => (c.created && c.created < cutoffStr) || (includeNoDate && !c.created)).length || 0;
      hideColContextMenu();
      if (!colRef || count === 0) {
        await showConfirm(`No cards older than ${months} month${months > 1 ? 's' : ''} in "${colRef?.title}".`, { okLabel: 'OK' });
        return;
      }
      const confirmMsg = includeNoDate
        ? `Delete ${count} card(s) created more than ${months} months ago (including cards without a creation date) from "${colRef.title}"?`
        : `Delete ${count} card(s) created more than ${months} month${months > 1 ? 's' : ''} ago from "${colRef.title}"?`;
      if (await showConfirm(confirmMsg, { okLabel: 'Delete', danger: true })) {
        colRef.cards = colRef.cards.filter(c => {
          if (!c.created) return !includeNoDate;
          return c.created >= cutoffStr;
        });
        render();
        schedulesSave();
      }
    });
  });
  dateRow.style.display = 'flex';
});

document.getElementById('colCtxDelete').addEventListener('click', async () => {
  const colId = ctxHeaderColId;
  const col   = state.columns.find(c => c.id === colId);
  hideColContextMenu();
  if (!col) return;
  const msg = col.cards.length
    ? `Delete column "${col.title}" and its ${col.cards.length} card(s)?`
    : `Delete column "${col.title}"?`;
  if (await showConfirm(msg, { okLabel: 'Delete', danger: true })) deleteColumn(colId);
});

document.getElementById('colCtxPrint').addEventListener('click', () => {
  const colId = ctxHeaderColId;
  hideColContextMenu();
  printColumn(colId);
});

document.addEventListener('click', () => { hideContextMenu(); hideColContextMenu(); clearSelection(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { hideContextMenu(); hideColContextMenu(); closeCardInfo(); clearSelection(); }
});

// ---- Header menu ----
(function () {
  const btn      = document.getElementById('headerMenuBtn');
  const dropdown = document.getElementById('headerDropdown');

  function openMenu()  { dropdown.classList.add('open');    btn.classList.add('open'); }
  function closeMenu() { dropdown.classList.remove('open'); btn.classList.remove('open'); }
  function toggleMenu(e) { e.stopPropagation(); dropdown.classList.contains('open') ? closeMenu() : openMenu(); }
  window.hideMenu = closeMenu;

  btn.addEventListener('click', toggleMenu);
  document.addEventListener('click', closeMenu);
  // Capture phase: other menu buttons (board switcher, panel / calendar menus) stop propagation —
  // clicking one of them must still close this menu first
  document.addEventListener('click', e => { if (!btn.contains(e.target) && !dropdown.contains(e.target)) closeMenu(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

  document.getElementById('menuWebhook').addEventListener('click', async () => {
    closeMenu();
    const btn = document.getElementById('menuWebhook');
    const label = btn.querySelector('.header-dd-label');
    const origText = label.textContent;
    btn.disabled      = true;
    label.textContent = 'Sending…';
    let msg;
    try {
      const r    = await fetch(`/api/${BOARD_NAME}/webhook/trigger`, { method: 'POST' });
      const data = await r.json();
      msg = data.ok
        ? `✓ Webhook sent successfully (HTTP ${data.status}).`
        : `✗ Webhook failed:\n${data.error || 'Unknown error'}`;
    } catch (err) {
      msg = `✗ Request error:\n${err.message}`;
    }
    btn.disabled      = false;
    label.textContent = origText;
    await showMessage(msg);
  });

  document.getElementById('menuFindCard').addEventListener('click', () => { closeMenu(); openSearch(); });
  document.getElementById('menuAnalytics').addEventListener('click', () => { closeMenu(); if (ROUTE === 'board') openAnalytics(); else openAchievementHistory(); });
  document.getElementById('menuLogout').addEventListener('click', async () => {
    closeMenu();
    await fetch('/api/auth/logout', { method: 'POST' });
    const pwd = document.getElementById('loginPassword');
    pwd.value = '';
    document.getElementById('loginError').style.display = 'none';
    hideDialogsForLogin();
    document.getElementById('loginBackdrop').style.display = 'flex';
    setTimeout(() => pwd.focus(), 50);
  });
})();
