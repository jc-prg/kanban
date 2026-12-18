// ---- Today: Agenda (+ now line) tile (TODAY_TILES.agenda) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Agenda model (pure; unit-tested) ----

function _todayLocalDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function _todayAddDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return _todayLocalDay(new Date(y, m - 1, d + n));
}

/** Local midnight of a YYYY-MM-DD day. */
function _todayDayStart(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * Sort events and cards into one day: all-day row (all-day events, timed events continuing from
 * an earlier day, cards starting today), timed events by start, and due cards. `nowIndex` = index
 * in `timed` before which the now line goes (-1 when `now` is not on this day).
 */
function _todayAgendaDay(events, cards, day, now) {
  const start = _todayDayStart(day), end = _todayDayStart(_todayAddDays(day, 1));
  const allDay = [], timed = [];
  for (const ev of events) {
    if (!ev.start) continue;
    if (ev.allDay) {
      const s = ev.start.slice(0, 10);
      const e = ev.end ? ev.end.slice(0, 10) : _todayAddDays(s, 1);   // DTEND exclusive
      if (s <= day && day < (e > s ? e : _todayAddDays(s, 1))) allDay.push({ kind: 'event', ev });
      continue;
    }
    const s = new Date(ev.start);
    const e = ev.end && new Date(ev.end) > s ? new Date(ev.end) : s;   // zero-length = a point in time
    const instant = +e === +s;
    if (!(s < end && (instant ? s >= start : e > start))) continue;
    if (s < start) allDay.push({ kind: 'event', ev, continues: true });
    else timed.push({ kind: 'event', ev, past: instant ? s < now : e <= now });
  }
  timed.sort((a, b) => new Date(a.ev.start) - new Date(b.ev.start) || (a.ev.title || '').localeCompare(b.ev.title || ''));
  for (const c of cards.starts || []) allDay.push({ kind: 'card', ...c, why: 'starts' });
  const due = (cards.due || []).map(c => ({ kind: 'card', ...c, why: 'due' }));
  let nowIndex = -1;
  if (now >= start && now < end) {
    nowIndex = timed.findIndex(t => new Date(t.ev.start) > now);
    if (nowIndex < 0) nowIndex = timed.length;
  }
  return { day, allDay, timed, due, nowIndex };
}

/**
 * `n` consecutive day models from `today` (2 = today + tomorrow, 7 = the upcoming week).
 * Day 0 uses dueToday / startsToday, later days dueWeek / startsWeek of the cards provider.
 */
function _todayAgendaDays(events, cards, today, n, now) {
  const days = [];
  for (let i = 0; i < n; i++) {
    const day = _todayAddDays(today, i);
    const c = i === 0
      ? { due: cards.dueToday || [], starts: cards.startsToday || [] }
      : { due: (cards.dueWeek || cards.dueTomorrow || []).filter(x => x.card.endDate === day),
          starts: (cards.startsWeek || []).filter(x => x.card.startDate === day) };
    days.push(_todayAgendaDay(events, c, day, now));
  }
  return days;
}

/** Number of agenda days: 7 (upcoming week) or 2 (today + tomorrow). */
function _todayAgendaRange(cfg) {
  return cfg?.widgets?.agenda?.days === 7 ? 7 : 2;
}

// ---- Agenda ----

async function _todayLoadAgenda() {
  await _initOverlayHost();
  const today = _todayToday();
  const to    = _todayAddDays(today, _todayAgendaRange(_todayCfg));   // exclusive
  const accounts = _calAccountsConfig || [];
  const [cards, ...cal] = await Promise.all([
    _todayFetchJson(_todayCardsUrl()),
    ...accounts.map(acc => _todayFetchJson(`/api/dashboard/calendar/${encodeURIComponent(acc.id)}?from=${today}&to=${to}`)
      .then(d => ({ acc, events: d.events || [], error: d.error || null }))
      .catch(err => ({ acc, events: [], error: err.message }))),
  ]);
  const events = [];
  for (const { acc, events: evs } of cal) {
    for (const ev of evs) {
      const tagged = { ...ev, _label: acc.label, _accountId: acc.id, _webUrl: acc.webInterfaceUrl || '', _color: acc.color || null, _accountType: acc.type || 'caldav' };
      _calEventMap.set(`${acc.id}\0${ev.uid}`, tagged);
      events.push(tagged);
    }
  }
  return { cards, events, errors: cal.filter(c => c.error).map(c => `${c.acc.label || c.acc.id}: ${c.error}`), accounts: accounts.length };
}

/** Some calendars deliver text with HTML entities ("Klettern &amp; Bouldern") — decode before escaping. */
function _todayDecodeEntities(str) {
  if (!str || !/&(#\d+|#x[\da-f]+|[a-z]+);/i.test(str)) return str || '';
  const t = document.createElement('textarea');
  t.innerHTML = str;   // a textarea never runs or renders markup — only entities are resolved
  return t.value;
}

/** Online-meeting providers recognised in an event's location / description (host + path). */
const _TODAY_MEETING_PROVIDERS = [
  { name: 'Teams',       re: /^https:\/\/(teams\.microsoft\.com|teams\.live\.com)\/(l\/meetup-join|meet)\//i },
  { name: 'Webex',       re: /^https:\/\/([\w-]+\.)*webex\.com\//i },
  { name: 'Google Meet', re: /^https:\/\/meet\.google\.com\/[a-z0-9-]+/i },
  { name: 'Zoom',        re: /^https:\/\/([\w-]+\.)*zoom(gov)?\.(us|com)\/(j|w|my|s)\//i },
];

/** First Teams / Webex / Google Meet / Zoom link in the location, else in the description → { name, url } | null. */
function _todayMeetingLink(ev) {
  for (const text of [ev.location, ev.description]) {
    const urls = _todayDecodeEntities(text || '').match(/https:\/\/[^\s<>"'`\])}|]+/gi) || [];
    for (const raw of urls) {
      const url = raw.replace(/[.,;:!?]+$/, '');
      const p = _TODAY_MEETING_PROVIDERS.find(p => p.re.test(url));
      if (p) return { name: p.name, url };
    }
  }
  return null;
}

function _todayMeetingHtml(meet) {
  return meet ? `<a class="today-ev-meet" href="${escHtml(meet.url)}" target="_blank" rel="noopener noreferrer" title="Join the ${escHtml(meet.name)} meeting in a new tab">${SVGICONS.openLink(11, 11)} ${escHtml(meet.name)}</a>` : '';
}

function _todayEventHtml(item, day) {
  const ev = item.ev;
  const meet = _todayMeetingLink(ev);
  const color = ev._color ? ` style="--card-color:${escHtml(ev._color)}"` : '';
  const refs  = ev.cardRefs?.length ? `<span class="today-ev-link" title="Linked to a card">${SVGICONS.card(12, 8)}</span>` : '';
  const attrs = `data-account-id="${escHtml(ev._accountId)}" data-uid="${escHtml(ev.uid)}" data-web-url="${escHtml(ev._webUrl || '')}"`;
  if (item.kind === 'event' && (ev.allDay || item.continues)) {
    return `<div class="today-chip today-ev" ${attrs}${color} title="${escHtml(`${_todayDecodeEntities(ev.title)}\n${_calEventWhen(ev)}`)}">${item.continues ? '<span class="today-muted">cont.</span> ' : ''}${escHtml(_todayDecodeEntities(ev.title))}${refs}${_todayMeetingHtml(meet)}</div>`;
  }
  const end = ev.end && ev.end !== ev.start ? `–${_todayFmtTime(ev.end)}` : '';
  const endsLater = ev.end && _todayLocalDay(new Date(new Date(ev.end) - 1)) > day ? ' →' : '';
  return `<div class="today-ev today-ev-row${item.past ? ' today-ev--past' : ''}" ${attrs} data-start="${escHtml(ev.start)}" data-end="${escHtml(ev.end || '')}"${color}>
    <span class="today-ev-time">${escHtml(_todayFmtTime(ev.start))}${escHtml(end)}${endsLater}</span>
    <span class="today-ev-title">${(() => {
      const title = _todayDecodeEntities(ev.title);
      let loc = _todayDecodeEntities(ev.location).trim();
      if (meet && loc === meet.url) loc = '';   // the link replaces a bare meeting URL
      return `<span class="today-ev-line" title="${escHtml(title)}">${escHtml(title)}</span>`
        + (loc ? `<span class="today-ev-line today-ev-loc" title="${escHtml(loc)}">${typeof _rtRouteBtnHtml === 'function' ? _rtRouteBtnHtml(loc, 11) : ''}${escHtml(loc)}</span>` : '')
        + (meet ? `<span class="today-ev-line">${_todayMeetingHtml(meet)}</span>` : '');
    })()}</span>${refs}
  </div>`;
}

function _todayDayHtml(model, { isToday }) {
  const parts = [];
  // All-day row: events only; cards (starting / due) are listed below in the card style
  const chips  = model.allDay.filter(it => it.kind === 'event').map(it => _todayEventHtml(it, model.day));
  const starts = model.allDay.filter(it => it.kind === 'card');
  if (chips.length) parts.push(`<div class="today-allday">${chips.join('')}</div>`);
  const rows = model.timed.map(it => _todayEventHtml(it, model.day));
  if (isToday && model.nowIndex >= 0) {
    rows.splice(model.nowIndex, 0, `<div class="today-now" data-now="1"><span>${escHtml(_todayFmtTime(new Date().toISOString()))}</span></div>`);
  }
  if (rows.length) parts.push(`<div class="today-timeline">${rows.join('')}</div>`);
  const cardList = (label, items) => `<div class="today-subhead">${label}</div><div class="today-card-list">${items.map(_todayKanbanCardHtml).join('')}</div>`;
  if (starts.length)     parts.push(cardList(isToday ? 'Starts today' : 'Starts', starts));
  if (model.due.length)  parts.push(cardList(isToday ? 'Due today' : 'Due', model.due));
  return parts.join('');
}

// ---- Now line ----
// The agenda's now line shows the current time whatever the refresh interval: once a minute (on the
// minute) its time is updated, it moves in front of the first event that hasn't started, and events
// that are over are dimmed — same rules as _todayAgendaDay. A new day reloads the agenda.

/** Now line position (pure): index of the first row starting after `now`, else the row count. */
function _todayNowIndex(starts, now) {
  const i = starts.findIndex(s => new Date(s) > now);
  return i < 0 ? starts.length : i;
}

let _todayNowTimer = null, _todayNowDay = null;
function _todayTickNow() {
  const now = new Date();
  const day = _todayToday();
  if (_todayNowDay && day !== _todayNowDay && _todayActiveTileIds().includes('agenda')) _todayLoadTile('agenda', { keepState: true });
  _todayNowDay = day;
  for (const line of document.querySelectorAll('#todayGrid .today-now[data-now]')) {
    line.querySelector('span').textContent = _todayFmtTime(now.toISOString());
    const timeline = line.parentElement;
    const rows = [...timeline.querySelectorAll(':scope > .today-ev-row[data-start]')];
    for (const r of rows) {
      const s = new Date(r.dataset.start), e = r.dataset.end && new Date(r.dataset.end) > s ? new Date(r.dataset.end) : s;
      r.classList.toggle('today-ev--past', +e === +s ? s < now : e <= now);
    }
    const before = rows[_todayNowIndex(rows.map(r => r.dataset.start), now)] || null;
    if (line.nextElementSibling !== before || (!before && timeline.lastElementChild !== line)) timeline.insertBefore(line, before);
  }
}

function _todayStartNowTicker() {
  clearTimeout(_todayNowTimer);
  const next = () => { _todayTickNow(); _todayNowTimer = setTimeout(next, 60_000 - Date.now() % 60_000 + 50); };
  _todayNowTimer = setTimeout(next, 60_000 - Date.now() % 60_000 + 50);
}

function _todayDayCount(m) { return m.allDay.length + m.timed.length + m.due.length; }

function _todayRenderAgenda(body, data, el) {
  const range = _todayAgendaRange(_todayCfg);
  const days  = _todayAgendaDays(data.events, data.cards, _todayToday(), range, new Date());
  const [t0, ...rest] = days;
  const n0 = _todayDayCount(t0);
  _todaySetCount(el, range === 7 ? days.reduce((s, d) => s + _todayDayCount(d), 0) : n0);
  const errors = data.errors.map(e => `<div class="dashboard-source-error">\u26a0 ${escHtml(e)}</div>`).join('');
  const todayHtml = n0 ? _todayDayHtml(t0, { isToday: true })
    : `<p class="dashboard-empty">${data.accounts ? 'Nothing scheduled today.' : 'Nothing due today. No calendar accounts configured.'}</p>`;

  if (range === 7) {
    // Upcoming week: one compact section per day
    const label = (m, i) => i === 0 ? 'Tomorrow'
      : _todayDayStart(m.day).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
    const weekHtml = rest.map((m, i) => {
      const n = _todayDayCount(m);
      return `<section class="today-day${n ? '' : ' today-day--empty'}">
        <div class="today-day-head"><span>${escHtml(label(m, i))}</span>${n ? `<span class="today-muted">${n}</span>` : '<span class="today-muted">nothing scheduled</span>'}</div>
        ${n ? _todayDayHtml(m, { isToday: false }) : ''}
      </section>`;
    }).join('');
    body.innerHTML = errors + `<div class="today-day-head today-day-head--first"><span>Today</span></div>` + todayHtml + weekHtml;
    return;
  }

  const t1 = rest[0];
  const n1 = _todayDayCount(t1);
  let open = false;
  try { open = localStorage.getItem('today-tomorrow-open') === '1'; } catch { /* ignore */ }
  const tomorrowHtml = `<details class="today-tomorrow"${open ? ' open' : ''}>
      <summary>Tomorrow <span class="today-muted">${n1 ? `${t1.allDay.length + t1.timed.length} events \u00b7 ${t1.due.length} due` : 'nothing scheduled'}</span></summary>
      ${n1 ? _todayDayHtml(t1, { isToday: false }) : ''}
    </details>`;
  body.innerHTML = errors + todayHtml + tomorrowHtml;
  body.querySelector('.today-tomorrow').addEventListener('toggle', e => {
    try { localStorage.setItem('today-tomorrow-open', e.target.open ? '1' : '0'); } catch { /* ignore */ }
  });
}

/** Agenda range toggle: applied at once, saved in the Today config (same on all devices). */
async function _todaySetAgendaRange(days) {
  const widgets = { ...(_todayCfg.widgets || {}), agenda: { days } };
  _todayCfg = { ..._todayCfg, widgets };
  _todayFetchMemo.delete(_todayCardsUrl());
  _todayLoadTile('agenda');
  try {
    const res = await fetch('/api/today/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ widgets }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    _todayCfg = data.config;
  } catch (err) {
    showMessage(`Could not save the agenda range: ${err.message}`);
  }
}

// ---- Tile ----

TODAY_TILES.agenda = {
  title: 'Agenda',
  desc: 'Calendar events and due / starting cards of today and tomorrow or the upcoming week',
  settings: true,
  load: _todayLoadAgenda,
  render: _todayRenderAgenda,
  actions: () => [
    { label: '7 days', title: 'Show the upcoming week (7 days incl. today)', active: _todayAgendaRange(_todayCfg) === 7,
      run: () => _todaySetAgendaRange(_todayAgendaRange(_todayCfg) === 7 ? 2 : 7) },
    { icon: SVGICONS.create(12, 12), title: 'New event', run: () => _todayNewEvent() },
    { icon: SVGICONS.date(12, 12),   title: 'Calendar view', run: () => _todayOpenCal('week') },
  ],
};
