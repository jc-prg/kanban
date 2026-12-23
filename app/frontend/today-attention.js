// ---- Today: Needs attention tile (TODAY_TILES.attention) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Needs attention ----

// Entry mode of the header button (like the Today bar's widget-mode button, cycled in the same
// order — _TODAY_COLLAPSE_NEXT), per browser in `localStorage` `today-att-mode`: 'closed' / 'open'
// collapse / expand all entries once, 'one' keeps at most one entry open.
const _TODAY_ATT_MODES = {
  closed: { icon: () => SVGICONS.collapseAll(12, 12), title: 'All entries collapsed' },
  open:   { icon: () => SVGICONS.expandAll(12, 12),   title: 'All entries open' },
  one:    { icon: () => SVGICONS.accordion(12, 12),   title: 'One entry open at a time' },
};

function _todayAttMode() {
  let m = null;
  try { m = localStorage.getItem('today-att-mode'); } catch { /* ignore */ }
  return _TODAY_ATT_MODES[m] ? m : 'open';
}

function _todayAttOpenState() {
  try { return JSON.parse(localStorage.getItem('today-att-open') || '{}') || {}; } catch { return {}; }
}

function _todayAttStoreOpen(st) {
  try { localStorage.setItem('today-att-open', JSON.stringify(st)); } catch { /* ignore */ }
}

/** Apply the entry mode to the rendered entries (closed = all shut, open = all open, one = only the
 *  first open entry stays open) and remember the result. */
function _todayAttApplyMode(body, mode) {
  const list = [...body.querySelectorAll('details.today-att')];
  const keep = mode === 'one' ? list.find(d => d.open) : null;
  const st = _todayAttOpenState();
  for (const d of list) {
    const open = mode === 'open' || (mode === 'one' && d === keep);
    d.open = open;
    st[d.dataset.key] = open;
  }
  if (mode !== 'open') for (const k of Object.keys(st)) if (!list.some(d => d.dataset.key === k)) st[k] = false;
  _todayAttStoreOpen(st);
}

function _todayCycleAttMode() {
  const mode = _TODAY_COLLAPSE_NEXT[_todayAttMode()];
  try { localStorage.setItem('today-att-mode', mode); } catch { /* ignore */ }
  const el   = _todayTileEls.get('attention');
  const body = el?.querySelector('.today-tile-body');
  if (body) _todayAttApplyMode(body, mode);
  _todaySetTileActions('attention');
}

async function _todayLoadAttention() {
  const [cards, mail] = await Promise.all([
    _todayFetchJson(_todayCardsUrl()),
    _todayFetchJson(`/api/dashboard/mail${_todayLoadKind === 'manual' ? '?fresh=1' : ''}`).catch(() => []),
  ]);
  return { cards, mail };
}

function _todayRenderAttention(body, data, el) {
  const { cards, mail } = data;
  _mailAccountsMeta = Array.isArray(mail) ? mail : [];
  const unreadMail = [], flaggedMail = [], draftMail = [];
  let flaggedTotal = 0, draftsTotal = 0;
  for (const acc of _mailAccountsMeta) {
    for (const msg of acc.messages || []) {
      if (msg.unread) unreadMail.push({ acc, msg });
      // Linked cards for the mail context menu ("Open card")
      if (msg.cardRefs?.length) _mailCardRefs.set(`${acc.accountId}\0${msg.id}`, msg.cardRefs);
    }
    // Flagged mails of the account folder, however old (server: newest ≤ 50 per account)
    for (const msg of acc.flagged || []) {
      flaggedMail.push({ acc, msg });
      if (msg.cardRefs?.length) _mailCardRefs.set(`${acc.accountId}\0${msg.id}`, msg.cardRefs);
    }
    flaggedTotal += acc.flaggedTotal ?? (acc.flagged || []).length;
    // Drafts of the account's drafts folder (server: newest ≤ 15 per account)
    for (const msg of acc.drafts || []) draftMail.push({ acc, msg });
    draftsTotal += acc.draftsTotal ?? (acc.drafts || []).length;
  }
  const byDate = (a, b) => String(b.msg.date || '').localeCompare(String(a.msg.date || ''));
  unreadMail.sort(byDate);
  flaggedMail.sort(byDate);
  draftMail.sort(byDate);
  const accCount = list => new Set(list.map(m => m.acc.accountId)).size;
  const accNote  = list => accCount(list) > 1 ? ` <span class="today-muted">(${accCount(list)} accounts)</span>` : '';

  const rows = [];
  const attMode = _todayAttMode();
  const attOpen = _todayAttOpenState();
  let attOneOpen = false;   // 'one' mode: only the first stored open entry
  const row = (key, cls, icon, count, label, listHtml, more = '') => {
    if (!count) return;
    let open = attOpen[key] === true;
    if (attMode === 'one') { open = open && !attOneOpen; attOneOpen ||= open; }
    rows.push(`<details class="today-att ${cls}" data-key="${key}"${open ? ' open' : ''}>
      <summary><span class="today-att-icon">${icon}</span><span class="today-att-count">${count}</span><span class="today-att-label">${label}</span>${more}</summary>
      <div class="today-att-list">${listHtml}</div>
    </details>`);
  };
  const moreNote = (shown, total) => total > shown ? `<p class="today-muted today-more">+ ${total - shown} more</p>` : '';
  // Each mail / card row sits in a wrapper: on small screens it slides inside it to reveal swipe actions
  const sw = html => `<div class="today-swipe">${html}</div>`;
  const cardsHtml = list => list.slice(0, 15).map(it => sw(_todayKanbanCardHtml(it))).join('');
  const mailHtml = ({ acc, msg }) => {
    const subject = escHtml(msg.subject || '(no subject)');
    return sw(`<div class="today-mail-row dashboard-mail-item" data-account-id="${escHtml(acc.accountId)}" data-msg-id="${escHtml(msg.id)}"${msg.unread ? ' data-unread="1"' : ''}${msg.flagColor ? ` data-flag="${escHtml(msg.flagColor)}"` : ''}${acc.color ? ` style="--card-color:${escHtml(acc.color)}"` : ''}>
        <span class="today-row-main"><span class="today-row-title card-text">${_mailFlagHtml(msg.flagColor, 11)}${msg.unread ? `<strong>${subject}</strong>` : subject}</span>
        <span class="today-row-meta"><span>${escHtml(_mailDisplayName(msg.from))}</span><span class="today-row-date">${escHtml(msg.date ? _fmtRecentDate(msg.date) : '')}</span></span></span>
      </div>`);
  };
  const mailViewBtn = '<button class="today-link-btn" data-act="mailview">Open mail view →</button>';
  // Drafts: no swipe actions (they act on the account folder); a click continues the draft in the mail view
  const draftHtml = ({ acc, msg }) => `<div class="today-mail-row dashboard-mail-item today-draft-row" data-draft="1" data-account-id="${escHtml(acc.accountId)}" data-msg-id="${escHtml(msg.id)}" data-folder="${escHtml(acc.draftsFolder || '')}"${acc.color ? ` style="--card-color:${escHtml(acc.color)}"` : ''} title="Continue writing">
        <span class="today-row-main"><span class="today-row-title card-text">${escHtml(msg.subject || '(no subject)')}</span>
        <span class="today-row-meta"><span>${msg.to ? `To: ${escHtml(_mailDisplayName(msg.to))}` : '<span class="today-muted">no recipient</span>'}</span><span class="today-row-date">${escHtml(msg.date ? _fmtRecentDate(msg.date) : '')}</span></span></span>
      </div>`;
  row('mail', 'today-att--mail', SVGICONS.email(12, 12), unreadMail.length,
    `unread ${unreadMail.length === 1 ? 'mail' : 'mails'}${accNote(unreadMail)}`,
    unreadMail.slice(0, 8).map(mailHtml).join('') + moreNote(Math.min(8, unreadMail.length), unreadMail.length) + mailViewBtn);
  row('drafts', 'today-att--drafts', SVGICONS.edit(12, 12), draftsTotal,
    `draft ${draftsTotal === 1 ? 'mail' : 'mails'}${accNote(draftMail)}`,
    draftMail.slice(0, 8).map(draftHtml).join('') + moreNote(Math.min(8, draftMail.length), draftsTotal) + mailViewBtn);
  row('flagged', 'today-att--flagged', SVGICONS.flag(12, 12), flaggedTotal,
    `flagged ${flaggedTotal === 1 ? 'mail' : 'mails'}${accNote(flaggedMail)}`,
    flaggedMail.slice(0, 15).map(mailHtml).join('') + moreNote(Math.min(15, flaggedMail.length), flaggedTotal) + mailViewBtn);
  row('overdue', 'today-att--danger', '⚠', cards.counts.overdue, cards.counts.overdue === 1 ? 'overdue card' : 'overdue cards',
    cardsHtml(cards.overdue) + moreNote(Math.min(15, cards.overdue.length), cards.counts.overdue));
  row('due', 'today-att--warn', '●', cards.counts.dueToday, 'due today',
    cardsHtml(cards.dueToday) + moreNote(Math.min(15, cards.dueToday.length), cards.counts.dueToday));
  // Due soon: the next _TODAY_SOON_DAYS days after today
  const soonEnd = _todayAddDays(_todayToday(), _TODAY_SOON_DAYS);
  const dueSoon = (cards.dueWeek || []).filter(it => it.card.endDate <= soonEnd);
  row('soon', 'today-att--soon', '\u25d4', dueSoon.length, `due in the next ${_TODAY_SOON_DAYS === 1 ? 'day' : `${_TODAY_SOON_DAYS} days`}`,
    cardsHtml(dueSoon) + moreNote(Math.min(15, dueSoon.length), dueSoon.length));
  // Open cards of every TODO column ("TODO", "ToDo", "To Do" …) in all active boards
  const todoCount = cards.counts.todo || 0;
  row('todo', 'today-att--todo', '☐', todoCount, todoCount === 1 ? 'todo card' : 'todo cards',
    cardsHtml(cards.todo || []) + moreNote(Math.min(15, (cards.todo || []).length), todoCount));
  row('new', 'today-att--new', '✱', cards.counts.unread, cards.counts.unread === 1 ? 'new card' : 'new cards',
    cardsHtml(cards.unread) + moreNote(Math.min(15, cards.unread.length), cards.counts.unread));
  const mailErrors = _mailAccountsMeta.filter(a => a.error).map(a => `<div class="dashboard-source-error">⚠ ${escHtml(a.label || a.accountId)}: ${escHtml(a.error)}</div>`).join('');

  _todaySetCount(el, unreadMail.length + draftsTotal + flaggedTotal + cards.counts.overdue + cards.counts.dueToday + dueSoon.length + todoCount + cards.counts.unread);
  body.innerHTML = mailErrors + (rows.length ? rows.join('') : `<p class="today-all-clear">${ICONS.done} All clear</p>`);
  body.querySelectorAll('details.today-att').forEach(d => d.addEventListener('toggle', () => {
    const st = _todayAttOpenState();
    st[d.dataset.key] = d.open;
    // One at a time: opening an entry closes the others
    if (d.open && _todayAttMode() === 'one') {
      body.querySelectorAll('details.today-att[open]').forEach(o => {
        if (o !== d) { o.open = false; st[o.dataset.key] = false; }
      });
    }
    _todayAttStoreOpen(st);
  }));
  body.querySelectorAll('[data-act="mailview"]').forEach(b => b.addEventListener('click', () => _todayOpenMail()));
  _todaySwipeOpen = null;
  if (!body._todaySwipeWired) { body._todaySwipeWired = true; _todayWireSwipe(body); }
}

// ---- Tile ----

TODAY_TILES.attention = {
  title: 'Needs attention',
  desc: 'Unread, draft and flagged mail, overdue cards, cards due today or soon, todo cards, new cards',
  load: _todayLoadAttention,
  render: _todayRenderAttention,
  actions: () => {
    const mode = _todayAttMode();
    const m = _TODAY_ATT_MODES[mode];
    return [
      { icon: m.icon(), title: `${m.title} — click for: ${_TODAY_ATT_MODES[_TODAY_COLLAPSE_NEXT[mode]].title.toLowerCase()}`,
        run: _todayCycleAttMode },
      { icon: SVGICONS.email(12, 12), title: 'Mail view', run: () => _todayOpenMail() },
    ];
  },
};
