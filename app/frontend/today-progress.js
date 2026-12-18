// ---- Today: Achievements tile (TODAY_TILES.progress) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Progress ----

let _todayAchOffset  = 0;      // days back from today (0 = today)
let _todayAchHasPast = false;  // the API reports activity before the shown day

function _todaySetAchOffset(offset) {
  _todayAchOffset = Math.min(0, offset);
  _todayLoadTile('progress');
}

/** Label of the shown day: Today / Yesterday / weekday + date. */
function _todayAchLabel(offset) {
  if (offset === 0)  return 'Today';
  if (offset === -1) return 'Yesterday';
  const d = new Date(`${_todayAddDays(_todayToday(), offset)}T12:00:00`);
  return d.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: '2-digit',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

function _todayRenderProgress(body, data, el) {
  const { done = 0, moved = 0, created = 0, inboxCreated = 0,
          createdCards = [], inboxCreatedCards = [], movedCards = [], doneCards = [] } = data || {};
  _todayAchHasPast = !!data?.hasPast;
  _todaySetTileActions('progress');
  // The shown day goes into the header next to the title (where other tiles show their count)
  const dayEl = el.querySelector('.today-tile-count');
  dayEl.textContent = _todayAchLabel(_todayAchOffset);
  dayEl.title = _todayAddDays(_todayToday(), _todayAchOffset);
  // Tooltip: the cards behind a number
  const tip = cards => (cards.length ? ` title="${escHtml(cardsTooltip(cards))}"` : '');
  const stat = (v, label, color, cards) => `<div class="today-stat" style="--stat-color:${color}"${tip(cards)}><span class="today-stat-value">${v}</span><span class="today-stat-label">${label}</span></div>`;
  body.innerHTML = `<div class="today-stats">
    ${stat(inboxCreated, 'to inbox', '#f97316', inboxCreatedCards)}
    ${stat(created - inboxCreated, 'created', '#f97316', createdCards)}
    ${stat(moved, 'moved', '#eab308', movedCards)}
    ${stat(done, 'done', '#10b981', doneCards)}
  </div>`;
}

// ---- Tile ----

TODAY_TILES.progress = {
  title: 'Achievements',
  desc: 'Cards added to inboxes, created, moved and done today — or on an earlier day',
  load: () => _todayFetchJson(`/api/achievements/today?date=${_todayAddDays(_todayToday(), _todayAchOffset)}`),
  render: _todayRenderProgress,
  // Day navigation: ‹ earlier, › later (up to today), back to today
  actions: () => [
    ...(_todayAchOffset < 0 ? [{ icon: SVGICONS.sync(12, 12), title: 'Jump to today', run: () => _todaySetAchOffset(0) }] : []),
    { label: '‹', title: 'Previous day', disabled: !_todayAchHasPast, run: () => _todaySetAchOffset(_todayAchOffset - 1) },
    { label: '›', title: 'Next day', disabled: _todayAchOffset >= 0, run: () => _todaySetAchOffset(_todayAchOffset + 1) },
    { icon: SVGICONS.stats(13, 13), title: 'Statistics (achievement history)', run: () => openAchievementHistory() },
  ],
};
