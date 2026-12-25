'use strict';
/**
 * E2E — Today page (/today)
 *
 * All data endpoints are mocked with page.route (no CalDAV / IMAP / Open-Meteo / CV-App, and no
 * writes to the shared CouchDB — PUT /api/today/config is captured in the test).
 *
 * Scenarios: E-T-1 … E-T-18
 */
const { test, expect, chromium } = require('@playwright/test');
const path = require('path');

const AUTH_STATE = path.join(__dirname, '.auth-state.json');
test.use({ storageState: AUTH_STATE });

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const now = new Date();
const TODAY = ymd(now);
const at = (h, m = 0) => { const d = new Date(now); d.setHours(h, m, 0, 0); return d.toISOString(); };

const LAYOUTS = {
  lg: {
    columns: [{ width: 2 }, { width: 1 }],
    tiles: [
      { id: 'agenda',    col: 0, order: 0, size: '1/1' },
      { id: 'attention', col: 1, order: 0, size: 'container' },
      { id: 'cvapp',     col: 1, order: 1, size: '1/3' },
      { id: 'progress',  col: 1, order: 2, size: 'container' },
    ],
  },
};

const item = (id, text, extra = {}) => ({ board: 'e2e-today', column: 'TODO', card: { id, text, description: false, link: '', unread: false, ...extra } });

async function mockApis(page, state) {
  await page.route('**/api/today/config', async r => {
    if (r.request().method() === 'PUT') {
      state.put = JSON.parse(r.request().postData());
      state.layouts = { ...state.layouts, ...state.put.layouts };
      if (state.put.widgets) state.widgets = state.put.widgets;
      return r.fulfill({ json: { ok: true, config: { showBar: true, widgets: state.widgets || {}, layouts: state.layouts } } });
    }
    return r.fulfill({ json: { showBar: true, refreshMinutes: state.refreshMinutes, widgets: state.widgets || { cvapp: { apiUrl: 'http://cv', publicUrl: 'https://cv.example/', hasApiKey: true } }, layouts: state.layouts, collapsed: state.collapsed || {} } });
  });
  // Collapsed widgets per breakpoint: PUTs captured, never reach the real server
  await page.route('**/api/today/collapsed', r => {
    const { bp, tiles } = JSON.parse(r.request().postData());
    state.collapsed = { ...(state.collapsed || {}), [bp]: tiles };
    return r.fulfill({ json: { ok: true, collapsed: state.collapsed } });
  });
  await page.route('**/api/today/widgets/cards?**', r => r.fulfill({ json: {
    date: TODAY,
    overdue: [item('id-od1', 'Overdue report', { endDate: '2020-01-01' })],
    dueToday: [item('id-due1', 'Send offer', { endDate: TODAY, priority: 1 })],
    startsToday: [], dueTomorrow: [], unread: [],
    dueWeek: [item('id-soon1', 'Prepare slides', { endDate: ymd(new Date(now.getTime() + 86400000)) }),
              item('id-later', 'Later task', { endDate: ymd(new Date(now.getTime() + 5 * 86400000)) })],
    startsWeek: [],
    counts: { overdue: 1, dueToday: 1, startsToday: 0, dueTomorrow: 0, unread: 0 },
  } }));
  await page.route('**/api/today/widgets/weather', r => r.fulfill({ status: 400, json: { error: 'No weather location configured' } }));
  await page.route('**/api/today/widgets/cvapp', r => r.fulfill({ json: {
    total: 1, appUrl: 'https://cv.example/', statuses: [{ status: 'Versendet', count: 1 }],
    active: [{ id: 'a1', title: 'Engineering Manager', company: 'ACME', status: 'Versendet', statusNote: 'waiting for feedback', progress: '', appliedAt: TODAY, fitScore: 3, url: 'https://cv.example/#/applications?id=a1' }],
    recent: [{ id: 'a2', title: 'Old role', company: 'Foo', status: 'Absage', statusNote: '', progress: '', fitScore: null, url: 'https://cv.example/#/applications?id=a2' }],
  } }));
  await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [{ id: 'ca-e2e', label: 'Work', type: 'caldav', color: '#7c6af7' }], mailAccounts: [], cardSources: [], autoRefreshMs: 0 } }));
  await page.route('**/api/dashboard/mail-recent-folders', r => r.fulfill({ json: {} }));
  await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
  await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
    { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10) },
  ] } }));
  await page.route('**/api/achievements/today?**', r => r.fulfill({ json: { done: 2, moved: 3, created: 1, inboxCreated: 0 } }));
}

// Board (and its notes) edited in place from Today: GETs served from `data`, writes captured in `state`
async function mockBoard(page, name, data, state) {
  state.patches ||= {}; state.notesWrites ||= {};
  await page.route(`**/api/${name}/board`, r => {
    if (r.request().method() === 'GET') return r.fulfill({ json: data.board, headers: { ETag: '"1-a"' } });
    (state.patches[name] ||= []).push(JSON.parse(r.request().postData()));
    return r.fulfill({ json: { ok: true }, headers: { ETag: '"2-b"' } });
  });
  await page.route(`**/api/${name}/notes`, r => {
    if (r.request().method() === 'GET') return r.fulfill({ json: data.notes || { schemaVersion: 2, items: [] }, headers: { ETag: '"1-n"' } });
    (state.notesWrites[name] ||= []).push({ method: r.request().method(), body: r.request().postData() });
    return r.fulfill({ json: { ok: true }, headers: { ETag: '"2-n"' } });
  });
  for (const sub of ['webdav-config', 'webhook-config']) await page.route(`**/api/${name}/${sub}`, r => r.fulfill({ json: { enabled: false } }));
  await page.route(`**/api/${name}/recurring-tasks`, r => r.fulfill({ json: [] }));
  await page.route(`**/api/${name}/cards/attachments**`, r => r.fulfill({ json: [] }));
  await page.route(`**/api/${name}/notes/attachments/**`, r => r.fulfill({ json: [] }));
}

const BOARD_TODAY = { board: { columns: [{ id: 'c-todo', title: 'TODO', cards: [{ id: 'id-due1', text: 'Send offer', endDate: TODAY, priority: 1 }] }] } };


// Stickies tile: /api/stickies served from `state.stickies`, writes captured in `state.stickyWrites`
const STICKIES = () => [
  { id: 's-000000000003', text: 'First idea', color: '#fde68a', category: 'note', created: '2026-11-12T09:00:00.000Z', updated: '2026-11-12T09:00:00.000Z' },
  { id: 's-000000000002', text: `${'A very long thought that goes on and on. '.repeat(12).trim()} Donaudampfschifffahrtsgesellschaftskapitänsmützenhalterungsersatzteilbeschaffungsantragsformularausfüllhilfe`, color: '#93c5fd', category: 'other', created: '2026-11-11T09:00:00.000Z', updated: '2026-11-11T09:00:00.000Z' },
  { id: 's-000000000001', text: 'Simplicity is the ultimate sophistication', source: 'Leonardo da Vinci, https://en.wikipedia.org/wiki/Leonardo_da_Vinci_and_a_very_long_path', color: '#f9a8d4', category: 'quote', created: '2026-11-10T09:00:00.000Z', updated: '2026-11-10T09:00:00.000Z' },
];
const STICKY_LAYOUTS = {
  lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
    { id: 'agenda',   col: 0, order: 0, size: '1/1' },
    { id: 'stickies', col: 1, order: 0, size: 'container' },
  ] },
  sm: { columns: [{ width: 1 }], tiles: [{ id: 'stickies', col: 0, order: 0, size: 'container' }] },
};

async function mockStickies(page, state) {
  state.stickies = STICKIES();
  state.stickyWrites = [];
  state.stickyCats = [{ id: 'note', label: 'Note' }, { id: 'quote', label: 'Quote' }, { id: 'intervention', label: 'Intervention' }, { id: 'other', label: 'Other' }];
  await page.route('**/api/stickies**', r => {
    const req = r.request(), method = req.method();
    const url = new URL(req.url());
    const parts = url.pathname.replace(/^.*\/api\/stickies\/?/, '').split('/').filter(Boolean);
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (parts[0] === 'categories') {   // add / delete a category
      state.stickyWrites.push({ method, id: parts.join('/'), body });
      if (method === 'POST') {
        const category = { id: body.label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label: body.label };
        state.stickyCats.push(category);
        return r.fulfill({ status: 201, json: { category, categories: state.stickyCats } });
      }
      if (method === 'PUT') {   // new order
        state.stickyCats = body.order.map(id => state.stickyCats.find(c => c.id === id));
        return r.fulfill({ json: { ok: true, categories: state.stickyCats } });
      }
      if (method === 'PATCH') {   // rename
        state.stickyCats = state.stickyCats.map(c => (c.id === parts[1] ? { ...c, label: body.label } : c));
        return r.fulfill({ json: { ok: true, category: state.stickyCats.find(c => c.id === parts[1]), categories: state.stickyCats } });
      }
      state.stickyCats = state.stickyCats.filter(c => c.id !== parts[1]);
      const to = state.stickyCats[0].id;
      let moved = 0;
      state.stickies = state.stickies.map(x => (x.category === parts[1] ? (moved++, { ...x, category: to }) : x));
      return r.fulfill({ json: { ok: true, moved, to, categories: state.stickyCats } });
    }
    if (method === 'GET') return r.fulfill({ json: { items: state.stickies, categories: state.stickyCats } });
    const id = parts[0];
    state.stickyWrites.push({ method, id, body });
    const ts = new Date().toISOString();
    if (method === 'POST') {
      const n = state.stickyWrites.filter(w => w.method === 'POST' && w.id === undefined).length;
      const item = { id: n === 1 ? 's-0000000000ff' : `s-00000000a${n.toString(16).padStart(3, '0')}`, color: '#86efac', category: 'note', ...body, created: ts, updated: ts };
      state.stickies.unshift(item);
      return r.fulfill({ status: 201, json: { item } });
    }
    if (method === 'PUT') {
      const item = { ...state.stickies.find(x => x.id === id), ...body, updated: ts };
      state.stickies = state.stickies.map(x => (x.id === id ? item : x));
      return r.fulfill({ json: { item } });
    }
    state.stickies = state.stickies.filter(x => x.id !== id);
    return r.fulfill({ json: { ok: true } });
  });
}

// Route widget: OSM tiles + /api/today/route* mocked (never Nominatim / OSRM / Transitous); requests in `state.routeCalls`
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
async function mockRoute(page, state) {
  state.routeCalls = [];
  await page.route('https://tile.openstreetmap.org/**', r => r.fulfill({ body: PNG_1PX, contentType: 'image/png' }));
  await page.route('**/api/today/route/reverse?**', r => r.fulfill({ json: { label: 'Karlsplatz, Altstadt, München, Bayern, 80335, Deutschland' } }));
  await page.route('**/api/today/route/geocode?**', r => {
    const q = new URL(r.request().url()).searchParams.get('q');
    state.routeCalls.push({ geocode: q });
    return r.fulfill({ json: { results: [
      { label: `${q}, München, Bayern`, lat: 48.14, lon: 11.56 },
      { label: `${q}, Berlin`, lat: 52.52, lon: 13.4 },
    ] } });
  });
  await page.route('**/api/today/route?**', r => {
    const qs = new URL(r.request().url()).searchParams;
    state.routeCalls.push({ mode: qs.get('mode'), from: qs.get('from'), to: qs.get('to') });
    if (qs.get('mode') !== 'transit') {
      return r.fulfill({ json: { mode: qs.get('mode'), airKm: 1.2, km: 12.3, min: 21, geometry: { type: 'LineString', coordinates: [[11.56, 48.14], [11.57, 48.15]] } } });
    }
    const it = (h, line) => ({ min: 30, transfers: 1, departure: at(h), arrival: at(h, 30), km: 3.4,
      legs: [{ mode: 'WALK', from: 'Start', to: 'Hbf', departure: at(h), arrival: at(h, 5), min: 5 },
             { mode: 'SUBURBAN', line, headsign: 'Ostbahnhof', from: 'Hbf', to: 'Destination', departure: at(h, 5), arrival: at(h, 30), min: 25 }],
      geometry: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { mode: 'SUBURBAN', line }, geometry: { type: 'LineString', coordinates: [[11.56, 48.14], [11.58, 48.13]] } }] } });
    return r.fulfill({ json: { mode: 'transit', airKm: 1.2, itineraries: [it(9, 'S1'), it(10, 'S8')] } });
  });
}

const setSlider = (page, v) => page.locator('.today-stk-slider').evaluate((el, v) => {
  el.value = String(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, v);

const columnsOf = page => page.evaluate(() =>
  [...document.querySelectorAll('#todayGrid .today-col')].map(c => [...c.querySelectorAll('.today-tile')].map(t => `${t.dataset.tile}:${t.dataset.size}`)));

test.describe('Today page', () => {
  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1300, height: 900 }); });

  test('E-T-1 renders the layout; agenda and attention items open the detail panel', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.goto('/today');
    await expect(page.locator('.today-tile[data-tile="agenda"] .today-ev-row')).toContainText('Planning meeting');
    expect(await columnsOf(page)).toEqual([
      ['agenda:1/1'],
      ['attention:container', 'cvapp:1/3', 'progress:container'],
    ]);
    // Due card in the agenda
    await expect(page.locator('.today-tile[data-tile="agenda"] .today-kcard', { hasText: 'Send offer' })).toBeVisible();

    // Attention order; "due soon" = next 2 days only (the card due in 5 days is not listed)
    expect(await page.locator('details.today-att').evaluateAll(els => els.map(e => e.dataset.key))).toEqual(['overdue', 'due', 'soon']);
    const soon = page.locator('details.today-att[data-key="soon"]');
    await expect(soon.locator('.today-att-count')).toHaveText('1');
    await soon.locator('summary').click();
    await expect(soon.locator('.today-kcard .card-text')).toHaveText('Prepare slides');

    // Attention: expand "overdue" and open the card
    const overdue = page.locator('details.today-att[data-key="overdue"]');
    await expect(overdue.locator('summary')).toContainText('1');
    await overdue.locator('summary').click();
    await expect(overdue.locator('.today-kcard .card-date--overdue')).toBeVisible();
    await expect(overdue.locator('.today-kcard .dashboard-recent-context')).toHaveText('e2e-today · TODO');
    await overdue.locator('.today-kcard .card-text').click();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Overdue report');
    await page.click('#dashboardDetailClose');

    // Done circle on a kanban-style card marks it done (PATCH of the board)
    await page.route('**/api/e2e-today/board', r => r.request().method() === 'GET'
      ? r.fulfill({ json: { columns: [{ id: 'c', title: 'TODO', cards: [{ id: 'id-od1', text: 'Overdue report', endDate: '2020-01-01' }] }] } })
      : (state.patched = JSON.parse(r.request().postData()), r.fulfill({ json: { ok: true } })));
    await overdue.locator('.today-kcard [data-act="done"]').click();
    await expect.poll(() => state.patched?.updatedColumns?.[0]?.cards?.[0]?.done).toBe(true);

    // Applications: active list by default, status details behind (i), "Recent" toggles the list
    const cv = page.locator('.today-tile[data-tile="cvapp"]');
    await expect(cv.locator('.today-app-row')).toContainText('Engineering Manager');
    await expect(cv.locator('.today-cv-sent')).toBeVisible();
    await expect(cv.locator('.today-app-info')).toBeHidden();
    await cv.locator('.today-info-btn').click();
    await expect(cv.locator('.today-app-info')).toContainText('waiting for feedback');
    await cv.locator('.today-tile-btn--text').click();
    await expect(cv.locator('.today-app-row')).toContainText('Old role');
    await cv.locator('.today-tile-btn--text').click();

    // Unconfigured weather does not break the page (bar without weather)
    await expect(page.locator('#todayBar')).toContainText('CW');
  });

  test('E-T-56 Needs attention: todo cards before new cards; header button cycles one at a time / all collapsed / all open', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/today/widgets/cards?**', r => r.fulfill({ json: {
      date: TODAY,
      overdue: [item('id-od1', 'Overdue report', { endDate: '2020-01-01' })],
      dueToday: [], startsToday: [], dueTomorrow: [], dueWeek: [], startsWeek: [],
      unread: [item('id-new1', 'Fresh card', { unread: true })],
      todo: [item('id-td1', 'Write tests'), item('id-td2', 'Fix bug')],
      counts: { overdue: 1, dueToday: 0, startsToday: 0, dueTomorrow: 0, dueWeek: 0, startsWeek: 0, unread: 1, todo: 2 },
    } }));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="attention"]');
    const keys = () => tile.locator('details.today-att').evaluateAll(els => els.map(e => e.dataset.key));
    const openKeys = () => tile.locator('details.today-att').evaluateAll(els => els.filter(e => e.open).map(e => e.dataset.key));
    await expect.poll(keys).toEqual(['overdue', 'todo', 'new']);
    const todo = tile.locator('details.today-att[data-key="todo"]');
    await expect(todo.locator('.today-att-count')).toHaveText('2');
    await expect(todo.locator('summary')).toContainText('todo cards');
    await expect(tile.locator('.today-tile-count')).toHaveText('4');

    // Default "all open" mode → click: one at a time (none open yet → all stay closed)
    const modeBtn = tile.locator('.today-tile-actions .today-tile-btn').first();
    await expect(modeBtn).toHaveAttribute('title', /^All entries open/);
    await modeBtn.click();
    await expect(modeBtn).toHaveAttribute('title', /^One entry open at a time/);
    await tile.locator('details.today-att[data-key="overdue"] summary').click();
    await expect.poll(openKeys).toEqual(['overdue']);
    await todo.locator('summary').click();
    await expect.poll(openKeys).toEqual(['todo']);
    await expect(todo.locator('.today-kcard .card-text')).toHaveText(['Write tests', 'Fix bug']);

    await modeBtn.click();   // all collapsed
    await expect(modeBtn).toHaveAttribute('title', /^All entries collapsed/);
    await expect.poll(openKeys).toEqual([]);
    await modeBtn.click();   // all open
    await expect.poll(openKeys).toEqual(['overdue', 'todo', 'new']);

    // Mode and open entries survive a reload
    await page.reload();
    await expect.poll(openKeys).toEqual(['overdue', 'todo', 'new']);
    await expect(tile.locator('.today-tile-actions .today-tile-btn').first()).toHaveAttribute('title', /^All entries open/);
  });

  test('E-T-57 collapsed widgets skip the automatic refresh; opened after the interval they reload at once', async ({ page }) => {
    const state = { layouts: LAYOUTS, collapsed: { lg: ['attention'] } };
    await page.clock.install();
    await mockApis(page, state);
    let mailLoads = 0, cardLoads = 0;
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => { mailLoads++; r.fulfill({ json: [] }); });
    await page.route('**/api/today/widgets/cards?**', r => { cardLoads++; r.fulfill({ json: {
      date: TODAY, overdue: [], dueToday: [], startsToday: [], dueTomorrow: [], dueWeek: [], startsWeek: [], unread: [], todo: [],
      counts: { overdue: 0, dueToday: 0, startsToday: 0, dueTomorrow: 0, dueWeek: 0, startsWeek: 0, unread: 0, todo: 0 },
    } }); });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="attention"]');
    await expect(tile).toHaveClass(/today-tile--collapsed/);
    await expect(page.locator('.today-tile[data-tile="agenda"] .today-ev-row')).toContainText('Planning meeting');
    await expect.poll(() => mailLoads).toBeGreaterThan(0);   // first load: every tile
    await page.waitForLoadState('networkidle');
    const mail0 = mailLoads, cards0 = cardLoads;

    // Automatic refresh (1 min): the open agenda reloads, the collapsed attention tile does not
    await page.clock.runFor(61_000);
    await expect.poll(() => cardLoads).toBeGreaterThan(cards0);
    await page.waitForTimeout(300);
    expect(mailLoads).toBe(mail0);

    // Opened after more than the interval since its last load → reloaded right away
    await tile.locator('.today-tile-expand').click();
    await expect(tile).not.toHaveClass(/today-tile--collapsed/);
    await expect.poll(() => mailLoads).toBe(mail0 + 1);
    // Collapsed and opened again within the interval → no reload
    await tile.locator('.today-tile-header').dblclick();
    await expect(tile).toHaveClass(/today-tile--collapsed/);
    await tile.locator('.today-tile-expand').click();
    await page.waitForTimeout(300);
    expect(mailLoads).toBe(mail0 + 1);
  });

  test('E-T-58 a fresh start on the start page reopens the last view, also after a logout; links inside the app do not', async ({ page, context }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/board/e2e-today');
    await expect(page.locator('.column')).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem('last-view'))).toBe('/board/e2e-today');
    // Same tab (session running): /today stays on Today
    await page.goto('/today');
    await expect(page).toHaveURL(/\/today$/);
    expect(await page.evaluate(() => localStorage.getItem('last-view'))).toBe('/today');
    await page.goto('/board/e2e-today');
    await expect(page.locator('.column')).toHaveCount(1);
    await page.close();

    // Reopened (new tab, no session yet, no referrer) → back on the board
    const again = await context.newPage();
    await mockApis(again, state);
    await mockBoard(again, 'e2e-today', BOARD_TODAY, state);
    await again.goto('/');
    await expect(again).toHaveURL(/\/board\/e2e-today$/);
    await again.close();

    // Logged out: still the last view, with the login dialog on it
    await context.clearCookies();
    const loggedOut = await context.newPage();
    await loggedOut.goto('/today');
    await expect(loggedOut).toHaveURL(/\/board\/e2e-today$/);
    await expect(loggedOut.locator('#loginBackdrop')).toBeVisible();
  });

  test('E-T-58b Home-Screen app: every launch reopens the last view, even when sessionStorage survived; a reload does not', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    // Standalone display mode + a session marker iOS kept across the relaunch
    await page.addInitScript(() => {
      const mm = window.matchMedia.bind(window);
      window.matchMedia = q => (/display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q));
      sessionStorage.setItem('app-session', '1');
      if (!sessionStorage.getItem('e2e-seeded')) { localStorage.setItem('last-view', '/board/e2e-today'); sessionStorage.setItem('e2e-seeded', '1'); }
    });
    await page.goto('/');   // start_url "./" → /today → last view
    await expect(page).toHaveURL(/\/board\/e2e-today$/);
    await expect(page.locator('.column')).toHaveCount(1);

    // In-app link to Today (same-origin referrer) and a reload: Today stays
    await page.evaluate(() => { location.href = '/today'; });
    await expect(page).toHaveURL(/\/today$/);
    // The URL can match before the new document's head scripts ran (cached assets): wait for lastview.js
    expect(await (await page.waitForFunction(() => window._lastViewDebug?.reason)).jsonValue()).toBe('opened from inside the app');
    await page.reload();   // (pagehide stores /today first — the reload rule itself: unit LV-2)
    await expect(page).toHaveURL(/\/today$/);
  });

  test('E-T-74 agenda now line: the current time every minute, also without auto-refresh — moves past started events, dims ended ones', async ({ page }) => {
    const state = { layouts: LAYOUTS, refreshMinutes: 0 };   // auto-refresh off
    await mockApis(page, state);
    const start = new Date(now); start.setHours(8, 58, 30, 0);
    await page.clock.install({ time: start });
    await page.goto('/today');
    const timeline = page.locator('.today-tile[data-tile="agenda"] .today-timeline').first();
    const nowLine = timeline.locator('.today-now');
    await expect(nowLine).toHaveText(/^08:58/);   // (locale may add AM / PM)
    const order = () => timeline.evaluate(t => [...t.children].map(c => c.classList.contains('today-now') ? 'now' : c.classList.contains('today-ev--past') ? 'past' : 'ev'));
    expect(await order()).toEqual(['now', 'ev']);   // Planning meeting 09:00–10:00 still ahead
    await page.clock.runFor(60_000);
    await expect(nowLine).toHaveText(/^08:59/);
    await page.clock.runFor(3 * 60_000);
    await expect(nowLine).toHaveText(/^09:02/);
    expect(await order()).toEqual(['ev', 'now']);   // started: the line moves below it
    await page.clock.runFor(60 * 60_000);
    await expect(nowLine).toHaveText(/^10:02/);
    expect(await order()).toEqual(['past', 'now']);   // over: dimmed
  });

  test('E-T-75 board page with the mail / calendar view open: the board menu lists the board itself first — a click closes the view', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-b', label: 'Work', color: '#0a0' }] } }));
    await page.route('**/api/dashboard/mail/ma-b/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-b', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      return r.fulfill({ json: { size: 0, messages: 0 } });
    });
    await page.goto('/board/e2e-today?mail=ma-b&folder=INBOX');
    await expect(page.locator('#mailView')).toBeVisible();
    await page.locator('#headerHomeBtn').click();
    const current = page.locator('#boardSwitchMenu .board-switch-item--current');
    await expect(current).toHaveText('e2e-today');
    await expect(page.locator('#boardSwitchMenu .board-switch-item').first()).toHaveText('e2e-today');
    await current.click();
    await expect(page.locator('#mailView')).toBeHidden();
    await expect(page).toHaveURL(/\/board\/e2e-today$/);
    await expect(page.locator('#boardSwitchMenu')).not.toHaveClass(/open/);
    await expect(page.locator('.column')).toHaveCount(1);
    // Without a view: the board itself is not listed
    await page.locator('#headerHomeBtn').click();
    await expect(page.locator('#boardSwitchMenu')).toHaveClass(/open/);
    await expect(current).toHaveCount(0);
  });

  test('E-T-76 mail view Ctrl+Z: the last delete / move goes back (new UIDs from the server, else found by Message-ID); folder menu: Empty folder below the line', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msgs = [1, 2, 3].map(i => ({ id: String(i), subject: `Mail ${i}`, messageId: `<${i}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: new Date(Date.UTC(2026, 0, i)).toISOString(), size: 500, unread: false, flagged: false, flagColor: null }));
    const ops = [];   // [method, path, folder query, body folder]
    let moveUids = null, listLoads = 0;
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-u', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-u/**', r => {
      const u = new URL(r.request().url());
      const p = u.pathname.replace('/api/dashboard/mail/ma-u', '');
      const m = r.request().method();
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 3, unseen: 0 },
        { path: 'Archive', name: 'Archive', delimiter: '/', parent: '', specialUse: null, messages: 0, unseen: 0 },
        { path: 'Trash', name: 'Trash', delimiter: '/', parent: '', specialUse: '\\Trash', messages: 0, unseen: 0 }] } });
      if (p === '/messages') { listLoads++; return r.fulfill({ json: { messages: [...msgs].reverse(), total: 3, page: 0, pageSize: 50 } }); }
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/locate') { ops.push(['LOCATE', u.searchParams.get('messageId'), u.searchParams.get('folder'), u.searchParams.get('scope')]); return r.fulfill({ json: { folder: 'Archive', uid: '77' } }); }
      if (m === 'DELETE') { ops.push(['DELETE', p, u.searchParams.get('folder')]); return r.fulfill({ json: { ok: true, permanent: false, folder: 'Trash', uids: { 3: 55 } } }); }
      if (m === 'POST' && p.endsWith('/move')) {
        ops.push(['MOVE', p, u.searchParams.get('folder'), r.request().postDataJSON().folder]);
        return r.fulfill({ json: { ok: true, folder: r.request().postDataJSON().folder, uids: moveUids } });
      }
      if (p.startsWith('/message/')) return r.fulfill({ json: { ...msgs.find(x => x.id === p.split('/')[2]), body: 'Hello', bodyHtml: '', attachments: [] } });
      return r.fulfill({ json: { ok: true } });
    });
    await page.goto('/today?mail=ma-u&folder=INBOX');
    await expect(page.locator('#mailViewList .mv-msg')).toHaveCount(3);
    await page.locator('.mv-msg[data-mv-msg="3"]').click();

    // Delete → Ctrl+Z moves the copy in the trash (UID 55) back to INBOX and reloads the list
    await page.keyboard.press('Delete');
    await expect.poll(() => ops.length).toBe(1);
    expect(ops[0][0]).toBe('DELETE');
    await expect(page.locator('#mailViewFlash')).toContainText('moved to trash');   // undoable once the server answered
    const loads = listLoads;
    await page.keyboard.press('Control+z');
    await expect.poll(() => ops.length).toBe(2);
    expect(ops[1]).toEqual(['MOVE', '/message/55/move', 'Trash', 'INBOX']);
    await expect.poll(() => listLoads).toBeGreaterThan(loads);
    await expect(page.locator('#mailViewFlash')).toContainText(/moved back/);
    // Only once
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(300);
    expect(ops).toHaveLength(2);

    // Move of two with the server's new UIDs
    await expect(page.locator('#mailViewList .mv-msg')).toHaveCount(3);
    moveUids = { 1: 10, 2: 11 };
    await page.evaluate(() => _mvMoveMessages(['2', '1'], 'Archive'));
    await expect.poll(() => ops.length).toBe(3);
    moveUids = null;
    await page.keyboard.press('Control+z');
    await expect.poll(() => ops.length).toBe(4);
    expect(ops[3]).toEqual(['MOVE', '/message/11,10/move', 'Archive', 'INBOX']);

    // Server without new UIDs: found in the target by Message-ID
    await expect(page.locator('#mailViewList .mv-msg')).toHaveCount(3);
    await page.evaluate(() => _mvMoveMessages(['1'], 'Archive'));
    await expect.poll(() => ops.length).toBe(5);
    await page.keyboard.press('Control+z');
    await expect.poll(() => ops.length).toBe(7);
    expect(ops[5]).toEqual(['LOCATE', '<1@ex.com>', 'Archive', 'hint']);
    expect(ops[6]).toEqual(['MOVE', '/message/77/move', 'Archive', 'INBOX']);

    // Folder menu of the trash: Empty folder sits below the line, before Delete folder
    await page.locator('.mv-folder[data-mv-folder="Trash"]').click({ button: 'right' });
    const menu = page.locator('.context-menu').filter({ hasText: 'Empty folder' });
    const entries = await menu.locator(':scope > *').evaluateAll(els => els.filter(el => getComputedStyle(el).display !== 'none')
      .map(el => el.classList.contains('ctx-separator') ? '---' : el.textContent.trim()));
    expect(entries.slice(-3)).toEqual(['---', 'Empty folder', 'Delete folder']);
  });

  test('E-T-77 mail view Delete key: also with the focus inside the mail text (iframe) and as Backspace (Mac "delete"); arrows there stay with the text', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msgs = [1, 2, 3, 4].map(i => ({ id: String(i), subject: `Mail ${i}`, messageId: `<${i}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: new Date(Date.UTC(2026, 0, i)).toISOString(), size: 500, unread: false, flagged: false, flagColor: null }));
    const dels = [];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-k', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-k/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-k', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 4, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [...msgs].reverse(), total: 4, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (r.request().method() === 'DELETE') { dels.push(p); return r.fulfill({ json: { ok: true, permanent: false, folder: 'Trash', uids: null } }); }
      if (p.startsWith('/message/')) return r.fulfill({ json: { ...msgs.find(x => x.id === p.split('/')[2]), body: '', bodyHtml: '<p>Hello world text</p>', attachments: [] } });
      return r.fulfill({ json: { ok: true } });
    });
    await page.goto('/today?mail=ma-k&folder=INBOX');
    await expect(page.locator('#mailViewList .mv-msg')).toHaveCount(4);
    await page.locator('.mv-msg[data-mv-msg="4"]').click();
    // Focus in the mail text: arrows scroll the text (selection unchanged), Delete moves the mail to the trash
    const body = page.frameLocator('#mailViewReader iframe').first().locator('body');
    await expect(body).toContainText('Hello world');
    await body.click();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.mv-msg.active')).toHaveAttribute('data-mv-msg', '4');
    await page.keyboard.press('Delete');
    await expect.poll(() => dels).toEqual(['/message/4']);
    // The neighbour opens; Backspace on the list deletes it too
    await expect(page.locator('.mv-msg.active')).toHaveAttribute('data-mv-msg', '3');
    await page.locator('.mv-msg[data-mv-msg="3"]').click();
    await page.keyboard.press('Backspace');
    await expect.poll(() => dels).toEqual(['/message/4', '/message/3']);
  });

  test('E-T-78 mail folder icons: trash can for the trash, paper plane for the sent folder, sheet with pencil for drafts (account setting > special use > name); account hover = folders + mailbox size', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const F = (path, specialUse = null) => ({ path, name: path, delimiter: '/', parent: '', specialUse, messages: 0, unseen: 0 });
    const sizeCalls = [];
    const folders = {
      'ma-a': [F('INBOX', '\\Inbox'), F('Deleted Items', '\\Trash'), F('Trash'), F('Gesendet'), F('Archive'), F('Entwürfe')],
      'ma-b': [F('INBOX', '\\Inbox'), F('Sent', '\\Sent'), F('Outbox'), F('Papierkorb'), F('Notes', '\\Drafts'), F('Drafts')],
    };
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [
      { id: 'ma-a', label: 'A', color: '#0a0' }, { id: 'ma-b', label: 'B', color: '#00a', sentFolder: 'Outbox' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route(/\/api\/dashboard\/mail\/ma-[ab]\//, r => {
      const u = new URL(r.request().url());
      const [, acc, p] = u.pathname.match(/\/mail\/(ma-[ab])(\/.*)$/);
      if (p === '/folders') return r.fulfill({ json: { folders: folders[acc] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      if (p === '/mailbox-size') {
        sizeCalls.push(acc);
        return r.fulfill({ json: acc === 'ma-a' ? { folders: 6, size: 1536 * 1024 * 1024, limit: null, source: 'sum' }
          : { folders: 6, size: 5 * 1024 * 1024, limit: 1024 * 1024 * 1024, source: 'quota' } });
      }
      return r.fulfill({ json: { size: 0, messages: 0 } });
    });
    await page.goto('/today?mail=ma-a&folder=INBOX');
    const role = (acc, path) => page.locator(`.mv-folder[data-mv-acc="${acc}"][data-mv-folder="${path}"] .mv-folder-icon`);
    await expect(role('ma-b', 'Outbox')).toHaveAttribute('data-mv-role', 'sent');
    await expect(role('ma-a', 'Deleted Items')).toHaveAttribute('data-mv-role', 'trash');   // special use
    await expect(role('ma-a', 'Trash')).not.toHaveAttribute('data-mv-role', /./);          // a \Trash folder exists
    await expect(role('ma-a', 'Gesendet')).toHaveAttribute('data-mv-role', 'sent');        // by name
    await expect(role('ma-a', 'Archive')).not.toHaveAttribute('data-mv-role', /./);
    await expect(role('ma-b', 'Sent')).not.toHaveAttribute('data-mv-role', /./);           // account setting wins
    await expect(role('ma-b', 'Papierkorb')).toHaveAttribute('data-mv-role', 'trash');
    await expect(role('ma-a', 'Entwürfe')).toHaveAttribute('data-mv-role', 'drafts');      // by name
    await expect(role('ma-b', 'Notes')).toHaveAttribute('data-mv-role', 'drafts');         // special use
    await expect(role('ma-b', 'Drafts')).not.toHaveAttribute('data-mv-role', /./);         // a \Drafts folder exists
    await expect(role('ma-a', 'Gesendet').locator('path')).toHaveAttribute('d', 'M11 1L1 5.2l3.8 1.6L11 1L6.6 11L4.8 6.8');   // paper plane
    await expect(role('ma-a', 'Deleted Items').locator('path')).toHaveCount(2);   // trash can (lid + body)
    await expect(role('ma-a', 'Archive').locator('path')).toHaveCount(2);

    // Hover on an account: "N folders, X total" — the size fetched once, on the first hover
    const head = acc => page.locator(`.mv-account-head[data-mv-account="${acc}"]`);
    await expect(head('ma-a')).toHaveAttribute('title', /^6 folders, total size/);
    expect(sizeCalls).toEqual([]);
    await head('ma-a').locator('.mv-account-label').hover();
    await expect(head('ma-a')).toHaveAttribute('title', /^6 folders, 1\.50? GB total$/);
    await head('ma-b').locator('.mv-account-label').hover();
    await expect(head('ma-b')).toHaveAttribute('title', /^6 folders, 5(\.0+)? MB total \(of 1(\.0+)? GB\)$/);
    await head('ma-a').locator('.mv-account-label').hover();
    expect(sizeCalls).toEqual(['ma-a', 'ma-b']);
  });

  test('E-T-2 edit mode: move a tile to another column, resize it, save and reload', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(LAYOUTS)) };
    await mockApis(page, state);
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();

    await page.click('#todayEditBtn');
    await expect(page.locator('#todayEditBar')).toContainText('Large');
    await page.selectOption('.today-tile[data-tile="agenda"] .today-tile-size', '2/3');

    const handle = page.locator('.today-tile[data-tile="cvapp"] .today-tile-handle');
    const agenda = page.locator('.today-tile[data-tile="agenda"]');
    const hb = await handle.boundingBox();
    const ab = await agenda.boundingBox();
    await page.mouse.move(hb.x + 4, hb.y + 4);
    await page.mouse.down();
    await page.mouse.move(ab.x + 80, ab.y + ab.height - 10, { steps: 6 });
    await page.mouse.up();
    expect((await columnsOf(page))[0]).toEqual(['agenda:2/3', 'cvapp:1/3']);

    await page.click('[data-edit="save"]');
    await expect(page.locator('#todayEditBar')).toBeHidden();
    expect(state.put.layouts.lg.tiles.find(t => t.id === 'cvapp')).toMatchObject({ col: 0, size: '1/3' });

    await page.reload();
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();
    expect(await columnsOf(page)).toEqual([
      ['agenda:2/3', 'cvapp:1/3'],
      ['attention:container', 'progress:container'],
    ]);
  });

  test('E-T-6 edit mode follows the screen size: each size keeps its draft, Save writes all changed ones', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(LAYOUTS)) };
    await mockApis(page, state);
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();

    await page.click('#todayEditBtn');
    await expect(page.locator('.today-edit-badge')).toContainText('Large');
    await page.selectOption('.today-tile[data-tile="cvapp"] .today-tile-size', '1/2');

    // Wider window → the extra-large layout (derived from lg) is edited now
    await page.setViewportSize({ width: 1700, height: 900 });
    await expect(page.locator('select.today-edit-bp')).toHaveValue('xl');
    await expect(page.locator('.today-edit-status')).toHaveText('derived from lg');
    await expect(page.locator('.today-edit-pending')).toHaveText('also changed: lg');
    await page.selectOption('.today-tile[data-tile="attention"] .today-tile-size', '1/3');

    // Back → the lg draft is still there
    await page.setViewportSize({ width: 1300, height: 900 });
    await expect(page.locator('.today-edit-badge')).toContainText('Large');
    await expect(page.locator('.today-edit-pending')).toHaveText('also changed: xl');
    expect((await columnsOf(page))[1]).toContain('cvapp:1/2');

    await page.click('[data-edit="save"]');
    await expect(page.locator('#todayEditBar')).toBeHidden();
    expect(Object.keys(state.put.layouts).sort()).toEqual(['lg', 'xl']);
    expect(state.put.layouts.lg.tiles.find(t => t.id === 'cvapp').size).toBe('1/2');
    expect(state.put.layouts.xl.tiles.find(t => t.id === 'attention').size).toBe('1/3');
  });

  test('E-T-7 extra-large screen: the size drop-down previews and edits smaller sizes', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(LAYOUTS)) };
    await mockApis(page, state);
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();

    await page.click('#todayEditBtn');
    await expect(page.locator('select.today-edit-bp')).toHaveValue('xl');

    // Small (phone): grid narrowed to the phone width, one column
    await page.selectOption('select.today-edit-bp', 'sm');
    await expect(page.locator('#today')).toHaveClass(/today--preview/);
    await expect.poll(async () => (await columnsOf(page)).length).toBe(1);
    expect((await page.locator('#todayGrid').boundingBox()).width).toBeLessThanOrEqual(400);
    await page.selectOption('.today-tile[data-tile="progress"] .today-tile-size', '1/3');

    // Large: two columns at 1400 px; the phone change is listed
    await page.selectOption('select.today-edit-bp', 'lg');
    await expect.poll(async () => (await columnsOf(page)).length).toBe(2);
    await expect(page.locator('select.today-edit-bp option[value="sm"]')).toContainText('changed');

    await page.click('[data-edit="save"]');
    await expect(page.locator('#todayEditBar')).toBeHidden();
    await expect(page.locator('#today')).not.toHaveClass(/today--preview/);
    expect(state.put.layouts.sm.tiles.find(t => t.id === 'progress').size).toBe('1/3');
    expect(state.put.layouts.sm.columns).toHaveLength(1);
  });

  test('E-T-3 smaller viewport: the layout is derived and reflows to one column', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();
    await page.setViewportSize({ width: 600, height: 900 });
    await expect.poll(async () => (await columnsOf(page)).length).toBe(1);
    // Tall fractions become "fit content" on one column; small ones stay
    expect((await columnsOf(page))[0]).toEqual(['agenda:container', 'attention:container', 'cvapp:1/3', 'progress:container']);
  });

  test('E-T-5 mail actions in "Needs attention": mark as read and delete update the list at once', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const mails = [
      { id: '11', subject: 'First unread', from: 'a@example.org', date: at(8), unread: true },
      { id: '12', subject: 'Second unread', from: 'b@example.org', date: at(7), unread: true },
    ];
    let mailGets = 0;
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => { mailGets++; r.fulfill({ json: [{ accountId: 'ma-e2e', label: 'Mail', messages: mails.filter(m => m.unread && !m.gone) }] }); });
    await page.route('**/api/dashboard/mail/ma-e2e/message/*', r => {
      const id = r.request().url().split('/').pop().split('?')[0];
      const m = mails.find(x => x.id === id);
      if (r.request().method() === 'PATCH') m.unread = false;
      if (r.request().method() === 'DELETE') m.gone = true;
      r.fulfill({ json: { ok: true } });
    });
    await page.goto('/today');
    const mail = page.locator('details.today-att[data-key="mail"]');
    await expect(mail.locator('.today-att-count')).toHaveText('2');
    await mail.locator('summary').click();

    // Mark as read via the context menu
    await mail.locator('.today-mail-row', { hasText: 'First unread' }).click({ button: 'right' });
    await page.click('#mailCtxToggleRead');
    await expect(mail.locator('.today-mail-row', { hasText: 'First unread' })).toHaveCount(0);
    await expect(mail.locator('.today-att-count')).toHaveText('1');

    // Delete via the context menu: the last unread mail goes, so does the row
    await mail.locator('.today-mail-row', { hasText: 'Second unread' }).click({ button: 'right' });
    await page.click('#mailCtxDelete');
    await page.click('#dialogOkBtn');   // "Move this message to trash?"
    await expect(page.locator('details.today-att[data-key="mail"]')).toHaveCount(0);
    await expect.poll(() => mailGets).toBeGreaterThan(1);   // reloaded from the server afterwards
  });

  test('E-T-4 calendar view opens over Today; back returns to Today', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();
    await expect(page.locator('#todayBtn')).toBeHidden();
    await page.click('#dashboardCalBtn');
    await expect(page.locator('#calView')).toBeVisible();
    await expect(page.locator('#today')).toBeHidden();
    expect(new URL(page.url()).searchParams.get('cal')).toBeTruthy();
    // A view of its own: its icon gives way to the dashboard icon
    await expect(page.locator('#dashboardCalBtn')).toBeHidden();
    await expect(page.locator('#todayBtn')).toBeVisible();
    await expect(page.locator('#dashboardMailBtn')).toBeVisible();
    await page.goBack();
    await expect(page.locator('#today')).toBeVisible();
    await expect(page.locator('#calView')).toBeHidden();
    await expect(page.locator('#todayBtn')).toBeHidden();
    await expect(page.locator('#dashboardCalBtn')).toBeVisible();

    // Mail view: mail icon hidden; the dashboard icon returns to Today
    await page.click('#dashboardMailBtn');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#dashboardMailBtn')).toBeHidden();
    await expect(page.locator('#dashboardCalBtn')).toBeVisible();
    await page.click('#todayBtn');
    await expect(page.locator('#today')).toBeVisible();
    await expect(page.locator('#mailView')).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/today');
    await expect.poll(() => new URL(page.url()).searchParams.get('mail')).toBeNull();
    await expect(page.locator('#dashboardMailBtn')).toBeVisible();
  });

  test('E-T-8 card "Edit" from the context menu opens the dialog on Today; Save patches that board', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-kcard', { hasText: 'Send offer' }).click({ button: 'right' });
    await page.click('#ctxEdit');

    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#cardText')).toHaveValue('Send offer');
    expect(new URL(page.url()).pathname).toBe('/today');
    expect(new URL(page.url()).hash).toBe('');
    await expect(page.locator('#board .column')).toHaveCount(0);   // the board is not rendered
    await expect(page.locator('#modalGoBoardBtn')).toBeVisible();
    await expect(page.locator('#modalGoBoardBtn')).toHaveAttribute('href', '/board/e2e-today#card:id-due1');

    await page.fill('#cardText', 'Send offer (v2)');
    await page.click('#modalSubmitBtn');
    await expect(page.locator('#modal')).toBeHidden();
    await expect.poll(() => state.patches['e2e-today']?.at(-1)?.updatedColumns?.[0]?.cards?.[0]?.text).toBe('Send offer (v2)');
    expect(new URL(page.url()).pathname).toBe('/today');
  });

  test('E-T-9 detail panel "Edit" opens the dialog in place; "Go to board" asks about changes, then opens the board', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-kcard', { hasText: 'Send offer' }).click();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#dashboardDetail')).toBeHidden();
    await expect(page.locator('#modal')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/today');

    // Unsaved change: Go to board asks first; cancelling keeps the dialog on Today
    await page.fill('#cardText', 'Changed');
    await page.click('#modalGoBoardBtn');
    await expect(page.locator('#dialogBackdrop')).toBeVisible();
    await page.click('#dialogCancelBtn');
    await expect(page.locator('#modal')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/today');

    // Discard → the board opens with the same card dialog
    await page.click('#modalGoBoardBtn');
    await page.click('#dialogOkBtn');
    await expect(page).toHaveURL(/\/board\/e2e-today#card:id-due1$/);
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#cardText')).toHaveValue('Send offer');
    expect(state.patches['e2e-today'] || []).toEqual([]);   // nothing was saved
  });

  test('E-T-10 cards of two boards edited one after the other are saved to their own board', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/today/widgets/cards?**', r => r.fulfill({ json: {
      date: TODAY, overdue: [], startsToday: [], dueTomorrow: [], unread: [], dueWeek: [], startsWeek: [],
      dueToday: [item('id-due1', 'Send offer', { endDate: TODAY }), { ...item('id-oth1', 'Call Bob', { endDate: TODAY }), board: 'e2e-other' }],
      counts: { overdue: 0, dueToday: 2, startsToday: 0, dueTomorrow: 0, unread: 0 },
    } }));
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await mockBoard(page, 'e2e-other', { board: { columns: [{ id: 'c-x', title: 'DOING', cards: [{ id: 'id-oth1', text: 'Call Bob', endDate: TODAY }] }] } }, state);
    await page.goto('/today');
    const agenda = page.locator('.today-tile[data-tile="agenda"]');

    await agenda.locator('.today-kcard', { hasText: 'Send offer' }).click({ button: 'right' });
    await page.click('#ctxEdit');
    await page.fill('#cardText', 'Send offer A');
    await page.click('#modalSubmitBtn');
    await expect(page.locator('#modal')).toBeHidden();

    await agenda.locator('.today-kcard', { hasText: 'Call Bob' }).click({ button: 'right' });
    await page.click('#ctxEdit');
    await expect(page.locator('#cardText')).toHaveValue('Call Bob');
    await expect(page.locator('#modalGoBoardBtn')).toHaveAttribute('href', '/board/e2e-other#card:id-oth1');
    await page.fill('#cardText', 'Call Bob B');
    await page.click('#modalSubmitBtn');

    await expect.poll(() => state.patches['e2e-other']?.at(-1)?.updatedColumns?.[0]?.cards?.[0]?.text).toBe('Call Bob B');
    expect(state.patches['e2e-today'].at(-1).updatedColumns[0].cards[0].text).toBe('Send offer A');
    expect(JSON.stringify(state.patches['e2e-today'])).not.toContain('Call Bob');
  });

  test('E-T-11 a note page in the Notes tile opens the note detail panel; Edit opens the note dialog on Today; Save writes that board\'s notes', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'notes', col: 0, order: 0, size: '1/1' }] } } };
    await mockApis(page, state);
    await page.route(/\/api\/today\/widgets\/notes(\?.*)?$/, r => r.fulfill({ json: {
      total: 1, boards: [{ board: 'e2e-today', pages: 1, webdav: false, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes' }] }],
    } }));
    await mockBoard(page, 'e2e-today', { ...BOARD_TODAY, notes: { schemaVersion: 2, items: [{ type: 'folder', id: 'f-1', title: 'Team', children: [
      { type: 'page', id: 'n-abc1', title: 'Meeting notes', description: '## Agenda\n\nhello **world**\n\n' + Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n\n'), link: 'https://example.com/m', linkedCards: ['id-due1'],
        hasAttachments: true, lastModified: '2026-11-10T09:00:00Z' },
    ] }] } }, state);
    await page.route('**/api/e2e-today/notes/attachments/n-abc1', r => r.fulfill({ json: [{ name: 'minutes.pdf', size: 2048 }] }));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="notes"]');
    await tile.locator('.today-nboard > summary').click();
    await tile.locator('.today-npage', { hasText: 'Meeting notes' }).click();

    // Detail panel: board / folder / link / linked card, Markdown body, attachments; no dialog yet
    const detail = page.locator('#dashboardDetail');
    await expect(detail).toBeVisible();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Meeting notes');
    await expect(detail.locator('.dashboard-detail-table')).toContainText('Team');
    await expect(detail.locator('.dashboard-detail-table a[href="https://example.com/m"]')).toBeVisible();
    await expect(detail.locator('.dash-linked-card')).toHaveText('Send offer · e2e-today / TODO');
    await expect(detail.locator('.dash-doc-preview h2')).toHaveText('Agenda');
    await expect(detail.locator('.dash-doc-preview strong')).toHaveText('world');
    await expect(detail.locator('.dash-card-attach-item')).toContainText('minutes.pdf');
    // Layout: table at the top, attachments at the bottom of the panel, only the text scrolls in between
    const box = await page.evaluate(() => {
      const r = sel => document.querySelector(`#dashboardDetail ${sel}`).getBoundingClientRect();
      const body = document.getElementById('dashboardDetailBody'), pv = document.querySelector('#dashboardDetail .dash-doc-preview');
      return { table: r('.dashboard-detail-table'), preview: r('.dash-doc-preview'), section: r('.dash-card-detail-section'), body: body.getBoundingClientRect(),
        bodyScrolls: body.scrollHeight > body.clientHeight, previewScrolls: pv.scrollHeight > pv.clientHeight };
    });
    expect(box.table.bottom).toBeLessThanOrEqual(box.preview.top);
    expect(box.preview.bottom).toBeLessThanOrEqual(box.section.top);
    expect(box.body.bottom - box.section.bottom).toBeLessThan(20);
    expect(box.bodyScrolls).toBe(false);
    expect(box.previewScrolls).toBe(true);
    await expect(page.locator('#noteModal')).toBeHidden();
    await expect(page.locator('#dashboardDetailEditBtn')).toHaveAttribute('href', '/board/e2e-today#note:n-abc1');

    await page.click('#dashboardDetailEditBtn');
    await expect(detail).toBeHidden();
    await expect(page.locator('#noteModal')).toBeVisible();
    await expect(page.locator('#notePageTitle')).toHaveValue('Meeting notes');
    expect(new URL(page.url()).pathname).toBe('/today');
    expect(new URL(page.url()).hash).toBe('');
    await expect(page.locator('#noteModalGoBoardBtn')).toBeVisible();
    await expect(page.locator('#notesSidebar')).not.toHaveClass(/notes-sidebar--open/);

    await page.fill('#notePageTitle', 'Meeting notes (edited)');
    await page.click('#noteModalSaveBtn');
    await expect(page.locator('#noteModal')).toBeHidden();
    await expect.poll(() => (state.notesWrites['e2e-today'] || []).map(w => w.body).join('')).toContain('Meeting notes (edited)');
  });

  test('E-T-12 Find on Today searches all boards; a result opens the card dialog in place', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.route('**/api/boards', r => r.fulfill({ json: [{ name: 'e2e-today', columnBadges: [] }] }));
    await page.route('**/api/e2e-today/all-columns', r => r.fulfill({ json: { TODO: [{ id: 'id-due1', text: 'Send offer' }] } }));
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();
    await page.click('#headerMenuBtn');
    await page.click('#menuFindCard');
    await page.click('#searchOverview [data-mode="cards"]');
    await page.fill('#searchText', 'send off');
    const hit = page.locator('#searchResults .search-result-item', { hasText: 'Send offer' });
    await expect(hit).toContainText('e2e-today › TODO');
    await hit.click();
    await expect(page.locator('#searchBackdrop')).toBeHidden();
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#cardText')).toHaveValue('Send offer');
    expect(new URL(page.url()).pathname).toBe('/today');
  });
  test('E-T-13 Quick access: shown entries + "Show more"; settings form adds a link (emoji) and saves it', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      { id: 'agenda', col: 0, order: 0, size: '1/1' }, { id: 'quickaccess', col: 1, order: 0, size: 'container' },
    ] } } };
    await mockApis(page, state);
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    let quickaccess = { visible: 2, size: 'm', items: [
      { id: 'qa-1', url: 'https://one.example/', title: 'One', icon: { type: 'image', file: 'qa-0123456789abcdef.png' } },
      { id: 'qa-2', url: 'https://two.example/', title: 'Two', icon: { type: 'emoji', value: '📈' } },
      { id: 'qa-3', url: 'https://three.example/', icon: { type: 'image', file: 'qa-fedcba9876543210.png' } },   // missing file
    ] };
    const cfg = () => ({ showBar: true, refreshMinutes: 0, widgets: { quickaccess }, layouts: state.layouts });
    // One handler for GET + PUT (registered last → runs before mockApis' handler)
    await page.route('**/api/today/config', async r => {
      if (r.request().method() === 'PUT') {
        state.put = JSON.parse(r.request().postData());
        quickaccess = state.put.widgets?.quickaccess || quickaccess;
        return r.fulfill({ json: { ok: true, config: cfg() } });
      }
      return r.fulfill({ json: cfg() });
    });
    await page.route('**/api/today/quickaccess/icon/*', r => r.request().url().includes('0123456789abcdef')
      ? r.fulfill({ body: PNG, contentType: 'image/png' })
      : r.fulfill({ status: 404, json: { error: 'Icon not found' } }));
    await page.goto('/today');

    const tile = page.locator('.today-tile[data-tile="quickaccess"]');
    await expect(tile.locator('.today-qa-item:visible')).toHaveCount(2);
    await expect(tile.locator('[data-qa="qa-1"]')).toHaveAttribute('href', 'https://one.example/');
    await expect(tile.locator('[data-qa="qa-1"]')).toHaveAttribute('target', '_blank');
    await expect(tile.locator('[data-qa="qa-2"] .today-qa-emoji')).toHaveText('📈');
    await tile.locator('.today-qa-toggle').click();
    await expect(tile.locator('.today-qa-item:visible')).toHaveCount(3);
    await expect(tile.locator('[data-qa="qa-3"] .today-qa-title')).toHaveText('three.example');   // host as title
    await expect(tile.locator('[data-qa="qa-3"] .today-qa-letter')).toHaveText('T');              // broken icon → letter
    await expect(tile.locator('.today-qa-toggle')).toHaveText('Show less');

    // Gear action → Settings → Dashboard with the Quick access row expanded
    await tile.locator('.today-tile-actions .today-tile-btn').click();
    const row = page.locator('.today-wrow[data-widget="quickaccess"]');
    await expect(row).toHaveClass(/today-wrow--open/);
    await expect(row.locator('.today-qa-row')).toHaveCount(3);
    await page.click('#todayQaAddBtn');
    await page.fill('#todayQaUrl', 'https://nas.example:5000/');
    await page.fill('#todayQaTitle', 'NAS');
    await page.check('input[name="todayQaIconType"][value="emoji"]');
    await page.click('#todayQaEmojiBtn');
    await page.locator('#todayQaEmojiPop [data-mv-emoji]').first().click();
    await page.click('#todayQaSaveBtn');
    await expect(page.locator('#todayQaForm')).toBeHidden();
    const added = state.put.widgets.quickaccess.items.at(-1);
    expect(added).toMatchObject({ url: 'https://nas.example:5000/', title: 'NAS', icon: { type: 'emoji' } });
    expect(added.id).toMatch(/^qa-[a-z0-9]+$/);
    expect(state.put.widgets.quickaccess).toMatchObject({ visible: 2, size: 'm' });
    await expect(row.locator('.today-qa-row')).toHaveCount(4);
  });
  test('E-T-14 edit mode: a removed widget is added back via "Add widget" at the end of a column', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(LAYOUTS)) };
    await mockApis(page, state);
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row').waitFor();
    await page.click('#todayEditBtn');

    // Every active widget missing from this layout counts (weather, quickaccess, boards, notes, search, stickies, map)
    const addBtn = page.locator('[data-edit="add-tile"]');
    await expect(addBtn).toHaveText('+ Widget (7)');
    await page.locator('.today-tile[data-tile="progress"] .today-tile-hide').click();
    await expect(addBtn).toHaveText('+ Widget (8)');
    await expect(page.locator('#todayGrid .today-col-add')).toHaveCount(2);   // one per column
    // The add slot is the last element of each column
    expect(await page.locator('#todayGrid .today-col').evaluateAll(cols => cols.map(c => c.lastElementChild.className))).toEqual(['today-col-add', 'today-col-add']);

    await page.locator('#todayGrid .today-col[data-col="0"] .today-col-add').click();
    await page.locator('#_genericCtxMenu .ctx-item', { hasText: 'Achievements' }).click();
    expect((await columnsOf(page))[0]).toEqual(['agenda:1/1', 'progress:container']);
    await expect(page.locator('.today-tile[data-tile="progress"] .today-stat').first()).toBeVisible();   // data loaded
    await expect(addBtn).toHaveText('+ Widget (7)');

    await page.click('[data-edit="save"]');
    await expect(page.locator('#todayEditBar')).toBeHidden();
    await expect(page.locator('#todayGrid .today-col-add')).toHaveCount(0);
    expect(state.put.layouts.lg.tiles.find(t => t.id === 'progress')).toMatchObject({ col: 0, size: 'container' });
  });

  test('E-T-16 event detail: Edit in the header (series → occurrence / series menu), no footer, online meeting as link', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const teams = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc';
    await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
      { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10), location: `Microsoft Teams Meeting ${teams}` },
      { uid: 'ev2', title: 'Weekly sync', start: at(11), end: at(12), location: 'Room 4', hasRrule: true, rruleStr: 'FREQ=WEEKLY' },
    ] } }));
    await page.goto('/today');
    const agenda = page.locator('.today-tile[data-tile="agenda"]');

    // Single event: Where = meeting link; Edit opens the event dialog directly
    await agenda.locator('.today-ev-row', { hasText: 'Planning meeting' }).click();
    const detail = page.locator('#dashboardDetail');
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Planning meeting');
    const where = detail.locator('.dashboard-detail-table tr', { hasText: 'Where' }).locator('a');
    await expect(where).toHaveText(/Teams/);
    await expect(where).toHaveAttribute('href', teams);
    await expect(detail.locator('.dash-detail-footer')).toHaveCount(0);
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#calEventModal')).toBeVisible();
    await expect(page.locator('#calEventTitle')).toHaveValue('Planning meeting');
    await page.click('#calEventModalClose');
    await page.click('#dashboardDetailClose');

    // Series: Edit asks first — this occurrence or the entire series
    await agenda.locator('.today-ev-row', { hasText: 'Weekly sync' }).click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Weekly sync');
    await expect(detail.locator('.dashboard-detail-table tr', { hasText: 'Where' })).toContainText('Room 4');
    await expect(detail.locator('.dash-detail-footer')).toHaveCount(0);
    await page.click('#dashboardDetailEditBtn');
    const menu = page.locator('#_genericCtxMenu');
    await expect(menu.locator('.ctx-item')).toHaveText(['This occurrence', 'Entire series']);
    await menu.locator('.ctx-item', { hasText: 'Entire series' }).click();
    await expect(page.locator('#calEventModal')).toBeVisible();
    await expect(page.locator('#calEventTitle')).toHaveValue('Weekly sync');
  });

  test('E-T-94 all-day event dialog: shows the last day (stored end exclusive), saves end + 1 day; one-day event, end before start refused', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const plus = n => { const d = new Date(now); d.setDate(d.getDate() + n); return ymd(d); };
    await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
      { uid: 'ev-ad', title: 'Farm stay', start: TODAY, end: plus(3), allDay: true },   // days TODAY … TODAY+2
    ] } }));
    const puts = [];
    await page.route('**/api/dashboard/calendar/ca-e2e/event/ev-ad', r => {
      if (r.request().method() === 'PUT') { puts.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); }
      return r.fulfill({ json: { uid: 'ev-ad', etag: '"e1"', href: '/cal/ev-ad.ics' } });
    });
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"] .today-allday > .today-ev', { hasText: 'Farm stay' }).first().click();
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#calEventModal')).toBeVisible();
    await expect(page.locator('#calEventStartDate')).toHaveValue(TODAY);
    await expect(page.locator('#calEventEndDate')).toHaveValue(plus(2));   // the last day, as other calendar apps show it

    // End before the start: refused, nothing sent
    await page.fill('#calEventEndDate', plus(-1));
    await expect(page.locator('#calEventSaveBtn')).toBeEnabled();
    await page.click('#calEventSaveBtn');
    await expect(page.locator('#calEventError')).toHaveText('End date is before the start date.');
    expect(puts).toHaveLength(0);

    // Unchanged last day → stored end unchanged (exclusive)
    await page.fill('#calEventEndDate', plus(2));
    await page.click('#calEventSaveBtn');
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toMatchObject({ allDay: true, start: TODAY, end: plus(3) });
  });

  test('E-T-17 event organiser "mailto:" writes a mail in the mail view (default mail program without a sending account)', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
      { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10), organizer: 'mailto:boss@example.org' },
    ] } }));
    let smtp = null;   // no sending account at first
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: {
      calendarAccounts: [{ id: 'ca-e2e', label: 'Work', type: 'caldav', color: '#7c6af7' }],
      mailAccounts: smtp ? [{ id: 'ma-e2e', label: 'Mail', user: 'me@example.org', smtp }] : [],
    } }));
    await page.route('**/api/dashboard/mail/ma-e2e/**', r => r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/' }], messages: [], total: 0, page: 1, pageSize: 50 } }));
    await page.goto('/today');
    const agenda = page.locator('.today-tile[data-tile="agenda"]');
    const organiser = page.locator('#dashboardDetail .dashboard-detail-table tr', { hasText: 'Organiser' }).locator('a');

    // Without a sending account: a plain mailto: link (the click hands it to the mail program)
    await agenda.locator('.today-ev-row', { hasText: 'Planning meeting' }).click();
    await expect(organiser).toHaveText('boss@example.org');
    await expect(organiser).toHaveAttribute('href', 'mailto:boss@example.org');
    const mailto = page.waitForRequest(req => req.url().startsWith('mailto:'), { timeout: 3000 }).catch(() => null);
    await organiser.click();
    await mailto;
    await expect(page.locator('#mailView')).toBeHidden();
    await page.click('#dashboardDetailClose');

    // With a sending account: the mail view opens a new message to the organiser
    smtp = { host: 'smtp.example.org', port: 587 };
    await agenda.locator('.today-ev-row', { hasText: 'Planning meeting' }).click();
    await organiser.click();
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#mailViewReader input[name="to"]')).toHaveValue('boss@example.org');
    // The event panel stays underneath and is back once the mail view closes (mailto: links — E-T-64)
    await page.click('#mailViewClose');
    await expect(page.locator('#dashboardDetail')).toBeVisible();
  });

  test('E-T-18 Notes tile: "Open next level" opens one folder level per click; "Collapse all" starts over', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'notes', col: 0, order: 0, size: '1/1' }] } } };
    await mockApis(page, state);
    const page_ = (id, title) => ({ type: 'page', id, title });
    await page.route(/\/api\/today\/widgets\/notes(\?.*)?$/, r => r.fulfill({ json: { total: 3, boards: [
      { board: 'b-one', pages: 2, webdav: false, items: [
        { type: 'folder', id: 'f1', title: 'Projects', children: [{ type: 'folder', id: 'f2', title: 'Archive', children: [page_('n-1', 'Old plan')] }] },
        page_('n-2', 'Ideas'),
      ] },
      { board: 'b-two', pages: 1, webdav: false, items: [page_('n-3', 'Todo list')] },
    ] } }));
    await page.addInitScript(() => localStorage.removeItem('today-notes-open'));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="notes"]');
    const open = () => tile.locator('.today-ntree details[open] > summary .today-nlabel').allTextContents();
    await tile.locator('.today-ntree').waitFor();
    expect(await open()).toEqual([]);

    const next = tile.locator('.today-tile-btn[title="Open next level"]');
    await next.click();
    expect(await open()).toEqual(['b-one', 'b-two']);
    await next.click();
    expect(await open()).toEqual(['b-one', 'Projects', 'b-two']);
    await next.click();
    expect(await open()).toEqual(['b-one', 'Projects', 'Archive', 'b-two']);
    await next.click();   // nothing left to open
    expect(await open()).toEqual(['b-one', 'Projects', 'Archive', 'b-two']);

    await tile.locator('.today-tile-btn[title="Collapse all"]').click();
    expect(await open()).toEqual([]);
    await next.click();
    expect(await open()).toEqual(['b-one', 'b-two']);
  });

  test('E-T-19 Search tile: groups per source, include checkbox per category / All / None, full text, results open in place or a new tab', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'search', col: 0, order: 0, size: '1/1' }] } } };
    await mockApis(page, state);
    const calls = [];
    // One handler for the whole search API (the last registered handler wins — see memory notes)
    await page.route('**/api/today/search**', r => {
      const url = new URL(r.request().url());
      if (url.pathname.endsWith('/api/today/search')) {
        return r.fulfill({ json: { types: ['cards', 'notes', 'events', 'mail', 'applications'], mailAccounts: [{ id: 'ma-e2e', label: 'Mail', color: '#0a0', webInterfaceUrl: null }] } });
      }
      const type = url.pathname.split('/').pop();
      calls.push(`${type}${url.searchParams.get('full') ? '+full' : ''}:${url.searchParams.get('q')}`);
      const json = {
        cards: { items: [item('id-s1', 'ACME | Backend Dev', { created: TODAY }), item('id-s2', 'ACME old task', { done: true }),
          { board: 'e2e-today', column: '⏰ Scheduled', card: { id: 'id-s3', text: 'ACME weekly report', description: false, link: '' } }], total: 3 },
        notes: url.searchParams.get('full') ? { items: [{ board: 'e2e-today', id: 'n-s1', title: 'ACME research', path: ['Jobs'] }], total: 1 } : { items: [], total: 0 },
        events: { items: [{ uid: 'ev-s1', title: 'Interview ACME', location: 'Köln', start: at(14), end: at(15), accountId: 'ca-e2e', label: 'Work', color: '#7c6af7', webUrl: '' }], total: 1 },
        mail: { items: [{ id: '42', subject: 'Offer from ACME', from: 'HR <hr@acme.com>', to: 'me@x', date: now.toISOString(), folder: 'Archive', unread: false }], total: 1 },
        applications: { items: [{ id: 'a9', title: 'Data Engineer', company: 'ACME', location: 'Berlin', status: 'Versendet', url: 'https://cv.example/#/applications?id=a9' }], total: 1 },
      }[type];
      return r.fulfill({ json });
    });
    await page.route('**/api/dashboard/calendar/ca-e2e/event/**', r => r.fulfill({ json: { uid: 'ev-s1', title: 'Interview ACME', location: 'Köln', start: at(14), end: at(15) } }));
    let mailUrl = '';
    await page.route('**/api/dashboard/mail/ma-e2e/message/**', r => {
      mailUrl = r.request().url();
      r.fulfill({ json: { id: '42', subject: 'Offer from ACME', from: 'hr@acme.com', to: 'me@x', date: now.toISOString(), text: 'Hello', attachments: [] } });
    });
    const SEARCH_BOARD = { settings: { scheduledColumnId: 'c-sched' }, columns: [
      { id: 'c-sched', title: '⏰ Scheduled', cards: [{ id: 'id-s3', text: 'ACME weekly report', scheduledFor: '2026-01-05', scheduledTarget: 'c-todo',
        recurrence: { type: 'weekly', interval: 1, daysOfWeek: [1] } }] },
      { id: 'c-todo', title: 'TODO', cards: [{ id: 'id-s1', text: 'ACME | Backend Dev', description: '## Role\n\n' + Array.from({ length: 60 }, (_, i) => `req ${i}`).join('\n\n') }, { id: 'id-s2', text: 'ACME old task', done: true }] },
    ] };
    await mockBoard(page, 'e2e-today', { board: SEARCH_BOARD, notes: { schemaVersion: 2, items: [{ type: 'folder', id: 'f-j', title: 'Jobs', children: [
      { type: 'page', id: 'n-s1', title: 'ACME research', description: 'Salary range' }] }] } }, state);
    await page.addInitScript(() => localStorage.removeItem('today-search'));
    await page.goto('/today');

    const tile  = page.locator('.today-tile[data-tile="search"]');
    const input = tile.locator('.today-search-input');
    // Every available category is listed (ticked) before anything is searched
    await expect(tile.locator('.today-search-group')).toHaveCount(5);
    await expect(tile.locator('.today-search-check:checked')).toHaveCount(5);
    await expect(tile.locator('.today-tile-title')).toHaveText('Find');
    // Searching starts at 3 characters
    await input.fill('ac');
    await page.waitForTimeout(600);   // > debounce
    expect(calls).toEqual([]);
    await input.fill('acme');
    await expect.poll(() => calls.length).toBe(5);
    await expect(tile.locator('.today-search-dots')).toHaveCount(0);   // no category still searching
    expect(await tile.locator('.today-search-group').evaluateAll(els => els.map(e => e.dataset.type))).toEqual(['cards', 'notes', 'events', 'mail', 'applications']);
    expect(calls.sort()).toEqual(['applications:acme', 'cards:acme', 'events:acme', 'mail:acme', 'notes:acme']);
    await expect(tile.locator('.today-tile-count')).toHaveText('6');
    // Header magnifier: the detailed Find dialog, overview first, the typed text taken along
    await tile.locator('.today-tile-btn[aria-label^="Detailed find"]').click();
    await expect(page.locator('#searchOverview')).toBeVisible();
    await expect(page.locator('#searchText')).toHaveValue('acme');
    await page.keyboard.press('Escape');
    await expect(page.locator('#searchBackdrop')).toBeHidden();
    // A source without hits stays listed: "0", no triangle (not a <details>)
    const notesRow = tile.locator('.today-search-group[data-type="notes"]');
    await expect(notesRow).toHaveClass(/today-search-group--empty/);
    await expect(notesRow.locator('.today-search-n')).toHaveText('0');
    await expect(notesRow.locator('summary')).toHaveCount(0);

    // Categories start collapsed; the summary shows the hit count; a click opens one
    await expect(tile.locator('details.today-search-group[open]')).toHaveCount(0);
    await expect(tile.locator('.today-search-group[data-type="cards"] .today-search-n')).toHaveText('3');
    await expect(tile.locator('.today-search-group[data-type="cards"] .today-kcard').first()).toBeHidden();
    for (const type of ['cards', 'events', 'mail', 'applications']) await tile.locator(`.today-search-group[data-type="${type}"] > summary`).click();

    // Card → detail panel; mail → detail panel with its folder; application → new tab link
    await tile.locator('.today-search-group[data-type="cards"] .today-kcard', { hasText: 'ACME | Backend Dev' }).locator('.card-text').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('ACME | Backend Dev');
    await expect(page.locator('#dashboardDetail .dash-card-where')).toHaveText('e2e-today › TODO');
    // Same layout as notes: table on top, the description scrolls in its own box, the body doesn't
    await expect(page.locator('#dashboardDetail .dash-doc-preview h2')).toHaveText('Role');
    expect(await page.evaluate(() => {
      const body = document.getElementById('dashboardDetailBody'), pv = document.querySelector('#dashboardDetail .dash-doc-preview');
      const t = document.querySelector('#dashboardDetail .dashboard-detail-table').getBoundingClientRect();
      return [t.bottom <= pv.getBoundingClientRect().top, body.scrollHeight > body.clientHeight, pv.scrollHeight > pv.clientHeight];
    })).toEqual([true, false, true]);
    await expect(page.locator('#dashboardDetail th', { hasText: 'Scheduled' })).toHaveCount(0);
    await page.click('#dashboardDetailClose');
    // Done card: filled circle (no button), struck through
    const doneCard = tile.locator('.today-kcard', { hasText: 'ACME old task' });
    await expect(doneCard.locator('.today-check--done')).toBeVisible();
    await expect(doneCard.locator('button.today-check')).toHaveCount(0);
    await expect(tile.locator('.today-kcard', { hasText: 'ACME | Backend Dev' }).locator('button.today-check')).toHaveCount(1);
    // Card in the Scheduled column: scheduling line in the detail panel
    await tile.locator('.today-kcard', { hasText: 'ACME weekly report' }).locator('.card-text').click();
    await expect(page.locator('#dashboardDetail .dash-card-where')).toHaveText('e2e-today › ⏰ Scheduled');
    const sched = page.locator('#dashboardDetail tr', { has: page.locator('th', { hasText: 'Scheduled' }) });
    await expect(sched).toContainText('↻ weekly Mon');
    await expect(sched).toContainText('→ TODO');
    await expect(sched).toContainText('from');
    await page.click('#dashboardDetailClose');
    await tile.locator('.today-search-group[data-type="mail"] .today-mail-row').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Offer from ACME');
    expect(mailUrl).toContain('/message/42?folder=Archive');
    await page.click('#dashboardDetailClose');
    await tile.locator('.today-search-group[data-type="events"] .today-ev').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Interview ACME');
    await page.click('#dashboardDetailClose');
    const app = tile.locator('.today-search-group[data-type="applications"] a.today-search-app');
    await expect(app).toHaveAttribute('target', '_blank');
    await expect(app).toHaveAttribute('href', 'https://cv.example/#/applications?id=a9');

    // Checkbox per category: unticking keeps the row (no count, no triangle) without a new request
    // and doesn't open the category; "None" unticks all; "All" re-shows the cached results
    calls.length = 0;
    const mailRow = tile.locator('.today-search-group[data-type="mail"]');
    await mailRow.locator('.today-search-check').uncheck();
    await expect(mailRow).toHaveClass(/today-search-group--off/);
    await expect(mailRow.locator('summary, .today-search-n')).toHaveCount(0);
    await expect(tile.locator('.today-tile-count')).toHaveText('5');
    await tile.locator('[data-ts-all="0"]').click();
    await expect(tile.locator('.today-search-group--off')).toHaveCount(5);
    await expect(tile.locator('.today-search-check:checked')).toHaveCount(0);
    await tile.locator('[data-ts-all="1"]').click();
    await expect(tile.locator('.today-search-check:checked')).toHaveCount(5);
    await expect(tile.locator('details.today-search-group[open]')).toHaveCount(4);   // opened ones stay open
    expect(calls).toEqual([]);
    // Ticking inside a collapsed category's header doesn't open it
    await tile.locator('.today-search-group[data-type="cards"] > summary').click();   // close
    await tile.locator('.today-search-group[data-type="cards"] .today-search-check').uncheck();
    await tile.locator('.today-search-group[data-type="cards"] .today-search-check').check();
    await expect(tile.locator('.today-search-group[data-type="cards"]')).not.toHaveAttribute('open', '');
    expect(calls).toEqual([]);

    // Full text: a new search of every source with full=1, kept per browser
    await tile.locator('.today-tile-btn', { hasText: 'Full text' }).click();
    await expect.poll(() => calls.length).toBe(5);
    expect(calls.every(c => c.includes('+full:acme'))).toBe(true);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('today-search')).full)).toBe(true);
    await expect(tile.locator('details.today-search-group[open]')).toHaveCount(0);   // new search: collapsed again

    // A note hit opens the note detail panel
    await tile.locator('.today-search-group[data-type="notes"] > summary').click();
    await tile.locator('.today-search-group[data-type="notes"] .today-npage').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('ACME research');
    await expect(page.locator('#dashboardDetail .dash-doc-preview')).toContainText('Salary range');
    await page.click('#dashboardDetailClose');

    // Auto-refresh keeps query and results without searching again
    calls.length = 0;
    await page.evaluate(() => loadToday({ quiet: true }));
    await expect(input).toHaveValue('acme');
    await expect(tile.locator('.today-search-group')).toHaveCount(5);
    expect(calls).toEqual([]);
  });
  test('E-T-21 while a search runs, reloads are held back and run once afterwards', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      { id: 'search', col: 0, order: 0, size: '1/1' }, { id: 'attention', col: 1, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    let cardLoads = 0;
    await page.route('**/api/today/widgets/cards?**', r => { cardLoads++; r.fulfill({ json: {
      date: TODAY, overdue: [], dueToday: [], startsToday: [], dueTomorrow: [], dueWeek: [], startsWeek: [], unread: [],
      counts: { overdue: 0, dueToday: 0, startsToday: 0, dueTomorrow: 0, unread: 0 } } }); });
    let releaseMail;
    await page.route('**/api/today/search**', async r => {
      const url = new URL(r.request().url());
      if (url.pathname.endsWith('/api/today/search')) return r.fulfill({ json: { types: ['cards', 'mail'], mailAccounts: [{ id: 'ma', label: 'M' }] } });
      if (url.pathname.endsWith('/mail')) await new Promise(res => { releaseMail = res; });
      return r.fulfill({ json: { items: [], total: 0 } });
    });
    await page.goto('/today');
    await page.waitForLoadState('networkidle');
    const base = cardLoads;
    await page.locator('.today-search-input').fill('acme');
    await expect(page.locator('.today-search-group[data-type="mail"] .today-search-dots')).toBeVisible();

    // Auto-refresh, refresh button and an action refresh during the search: nothing is fetched
    await page.evaluate(() => { loadToday({ quiet: true }); _todayRefresh('cards'); _todayRefreshAll(); });
    await page.waitForTimeout(300);
    expect(cardLoads).toBe(base);

    // Search done → one full reload
    releaseMail();
    await expect(page.locator('.today-search-group[data-type="mail"] .today-search-n')).toHaveText('0');
    await expect.poll(() => cardLoads).toBe(base + 1);
    await page.waitForTimeout(300);
    expect(cardLoads).toBe(base + 1);
    await expect(page.locator('.today-search-input')).toHaveValue('acme');
  });
  test('E-T-23 detail panel keeps a card unread, Edit marks it read; "Last edited" cards open the panel', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }, { width: 1 }], tiles: [
      { id: 'attention', col: 0, order: 0, size: 'container' }, { id: 'boards', col: 1, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    const board = { columns: [{ id: 'c-todo', title: 'TODO', cards: [{ id: 'id-new1', text: 'Fresh import', unread: true }, { id: 'id-r1', text: 'Recently edited', priority: 2 }] }] };
    await mockBoard(page, 'e2e-today', { board }, state);
    await page.route('**/api/today/widgets/cards?**', r => r.fulfill({ json: {
      date: TODAY, overdue: [], dueToday: [], startsToday: [], dueTomorrow: [], dueWeek: [], startsWeek: [],
      unread: [item('id-new1', 'Fresh import', { unread: true })],
      counts: { overdue: 0, dueToday: 0, startsToday: 0, dueTomorrow: 0, unread: 1 } } }));
    await page.route('**/api/boards', r => r.fulfill({ json: [{ name: 'e2e-today', columnBadges: [] }] }));
    await page.route('**/api/dashboard/recent?**', r => r.fulfill({ json: [
      { type: 'card', id: 'id-r1', title: 'Recently edited', board: 'e2e-today', context: 'TODO', at: new Date().toISOString(), color: '' }] }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ new: true })));
    await page.goto('/today');

    // Viewing in the panel: still unread, nothing written
    const row = page.locator('details.today-att[data-key="new"] .today-kcard', { hasText: 'Fresh import' });
    await expect(row).toHaveClass(/card--unread/);
    await row.locator('.card-text').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Fresh import');
    await page.waitForTimeout(300);
    expect(state.patches['e2e-today'] || []).toEqual([]);
    await expect(row).toHaveClass(/card--unread/);

    // Edit from the panel opens the dialog and marks it read (saved to the board)
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#modal')).toBeVisible();
    await expect.poll(() => JSON.stringify(state.patches['e2e-today'] || [])).toContain('"unread":false');
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal')).toBeHidden();

    // Boards tile → Last edited: a card opens the panel (href keeps the card on its board for new tabs)
    const recent = page.locator('.today-tile[data-tile="boards"] .today-recent');
    await recent.locator('summary').click();
    const link = recent.locator('a.dashboard-recent-item', { hasText: 'Recently edited' });
    await expect(link).toHaveAttribute('href', '/board/e2e-today#card:id-r1');
    await link.click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Recently edited');
    await expect(page.locator('#dashboardDetail .dash-card-where')).toHaveText('e2e-today › TODO');
    expect(new URL(page.url()).pathname).toBe('/today');
  });
  test('E-T-24 Edit from a full-screen detail panel opens the card / note dialog in full screen', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'notes', col: 0, order: 0, size: '1/1' }] } } };
    await mockApis(page, state);
    await page.route(/\/api\/today\/widgets\/notes(\?.*)?$/, r => r.fulfill({ json: {
      total: 1, boards: [{ board: 'e2e-today', pages: 1, webdav: false, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes' }] }],
    } }));
    await mockBoard(page, 'e2e-today', { ...BOARD_TODAY, notes: { schemaVersion: 2, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes', description: 'hi' }] } }, state);
    await page.goto('/today');
    const panel = page.locator('#dashboardDetail .modal');

    // Card: panel in full screen → Edit → dialog in full screen
    await page.evaluate(() => _openCardDetail('e2e-today', { id: 'id-due1', text: 'Send offer' }));
    await page.click('#dashboardDetailFsBtn');
    await expect(panel).toHaveClass(/modal--fullscreen/);
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#modal .modal')).toHaveClass(/modal--fullscreen/);
    await page.keyboard.press('Escape');   // leaves full screen
    await page.keyboard.press('Escape');   // closes
    await expect(page.locator('#modal')).toBeHidden();

    // Panel not in full screen → dialog not in full screen
    await page.evaluate(() => _openCardDetail('e2e-today', { id: 'id-due1', text: 'Send offer' }));
    await expect(panel).not.toHaveClass(/modal--fullscreen/);
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#modal .modal')).not.toHaveClass(/modal--fullscreen/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal')).toBeHidden();

    // Note: same
    await page.locator('.today-tile[data-tile="notes"] .today-nboard > summary').click();
    await page.locator('.today-npage', { hasText: 'Meeting notes' }).click();
    await page.click('#dashboardDetailFsBtn');
    await page.click('#dashboardDetailEditBtn');
    await expect(page.locator('#noteModal')).toBeVisible();
    await expect(page.locator('#noteModal .modal')).toHaveClass(/modal--fullscreen/);
  });
  test('E-T-26 board menu on Today lists all active boards (also after an in-place edit); full-screen icon only on phones', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/boards', r => r.fulfill({ json: [
      { name: 'alpha', columnBadges: [] }, { name: 'e2e-today', columnBadges: [] }, { name: 'old', archived: true, columnBadges: [] }] }));
    await page.goto('/today');
    await page.evaluate(() => setBoardContext('e2e-today'));   // as after editing a card of that board in place
    await page.click('#headerHomeBtn');
    await expect(page.locator('#boardSwitchMenu .board-switch-item')).toHaveText(['alpha', 'e2e-today']);
    await page.keyboard.press('Escape');

    await page.goto('/today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    await expect(page.locator('#calView [data-view-fs]')).toBeHidden();
    await page.click('#headerHomeBtn');
    await expect(page.locator('#boardSwitchMenu .board-switch-item')).toHaveText(['alpha', 'e2e-today']);
  });

  test('E-T-79 Find starts where it is called: overview on Today, events from the calendar view, mail (the open account) from the mail view', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/today/search**', r => r.fulfill({ json: { types: ['cards', 'notes', 'events', 'mail'],
      mailAccounts: [{ id: 'ma-a', label: 'Work' }, { id: 'ma-s', label: 'Home' }], calendarAccounts: [{ id: 'ca-e2e', label: 'Work' }] } }));
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail/ma-s/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-s', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      return r.fulfill({ json: { size: 0, messages: 0 } });
    });
    const find = async () => { await page.click('#headerMenuBtn'); await page.click('#menuFindCard'); };

    // Today: the category overview
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="agenda"]').waitFor();
    await find();
    await expect(page.locator('#searchOverview')).toBeVisible();
    await expect(page.locator('#searchMain')).toBeHidden();
    await page.keyboard.press('Escape');

    // Calendar view: the event search
    await page.goto('/today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    await page.keyboard.press('Control+f');
    await expect(page.locator('#searchToggleEvents')).toHaveClass(/active/);
    await expect(page.locator('#searchOverview')).toBeHidden();
    await expect(page.locator('#searchText')).toBeFocused();
    await page.keyboard.press('Escape');

    // Mail view: the mail search, the open account preselected
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-a', label: 'Work' }, { id: 'ma-s', label: 'Home' }] } }));
    await page.goto('/today?mail=ma-s&folder=INBOX');
    await expect(page.locator('#mailView')).toBeVisible();
    await find();
    await expect(page.locator('#searchToggleMail')).toHaveClass(/active/);
    await expect(page.locator('#searchOverview')).toBeHidden();
    await expect(page.locator('#searchAccount')).toHaveValue('ma-s');
    await expect(page.locator('#searchTitle')).toHaveText('Find mail');
    await expect(page.locator('#searchText')).toBeFocused();
  });

  test('E-T-80 view Refresh reloads only that view: calendar (fresh) / mail (folders, open folder, the open message stays); also over a board', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail/ma-r/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-r', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 1, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [{ id: '5', subject: 'Hello there', from: 'a@x', date: '2026-11-20T10:00:00Z', seen: true }], total: 1, page: 0, pageSize: 50 } });
      if (p === '/message/5') return r.fulfill({ json: { id: '5', subject: 'Hello there', from: 'a@x', to: 'me@x', date: '2026-11-20T10:00:00Z', text: 'Body', attachments: [], seen: true } });
      return r.fulfill({ json: { size: 0, messages: 0 } });
    });
    const calls = [];
    page.on('request', r => { if (r.url().includes('/api/')) calls.push(new URL(r.url()).pathname + new URL(r.url()).search); });
    const settle = () => page.waitForLoadState('networkidle');
    const other = list => list.filter(u => u.startsWith('/api/today/') || /\/api\/dashboard\/mail(\?|$)/.test(u) || u.startsWith('/api/e2e-today/'));

    // Calendar view on Today: only its range, past the server's short cache
    await page.goto('/today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    await settle();
    calls.length = 0;
    await page.click('#calViewRefresh');
    await expect.poll(() => calls.filter(u => u.startsWith('/api/dashboard/calendar/ca-e2e?')).length).toBe(1);
    expect(calls.find(u => u.startsWith('/api/dashboard/calendar/ca-e2e?'))).toContain('fresh=1');
    await settle();
    expect(other(calls)).toEqual([]);

    // Mail view: folders + open folder; the open message stays
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-r', label: 'Work' }] } }));
    await page.goto('/today?mail=ma-r&folder=INBOX');
    await page.locator('#mailView .mv-msg', { hasText: 'Hello there' }).click();
    await expect(page.locator('#mailViewReader')).toContainText('me@x');
    await settle();
    calls.length = 0;
    await page.click('#mailViewRefresh');
    await expect.poll(() => calls.some(u => u.startsWith('/api/dashboard/mail/ma-r/folders'))).toBe(true);
    await expect.poll(() => calls.some(u => u.startsWith('/api/dashboard/mail/ma-r/messages'))).toBe(true);
    await settle();
    expect(other(calls)).toEqual([]);
    expect(calls.filter(u => u === '/api/dashboard/config')).toEqual([]);
    await expect(page.locator('#mailViewReader')).toContainText('me@x');

    // Over a board: the button works there too and leaves the board alone
    await page.goto('/board/e2e-today?mail=ma-r&folder=INBOX');
    await expect(page.locator('#mailView .mv-msg', { hasText: 'Hello there' })).toBeVisible();
    await settle();
    calls.length = 0;
    await page.click('#mailViewRefresh');
    await expect.poll(() => calls.some(u => u.startsWith('/api/dashboard/mail/ma-r/messages'))).toBe(true);
    await settle();
    expect(other(calls)).toEqual([]);
  });

  test('E-T-81 Map widget: square map, Place search → Route here from the home address, location / home start, modes, fullscreen; event locations open the route panel; home address in the settings', async ({ page }) => {
    const HOME = { label: 'Leopoldstraße 10, Schwabing, München, Bayern, 80802, Deutschland', lat: 48.155, lon: 11.585 };
    const state = { widgets: { map: { home: HOME } }, layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      { id: 'agenda', col: 0, order: 0, size: '1/1' },
      { id: 'map',    col: 1, order: 0, size: 'container' },
    ] } } };
    await mockApis(page, state);
    await mockRoute(page, state);
    await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
      { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10), location: 'Marienplatz 1, München' },
      { uid: 'ev2', title: 'Online sync', start: at(11), end: at(12), location: 'Microsoft Teams Meeting' },
    ] } }));
    await page.route('**/api/dashboard/calendar/ca-e2e/event/**', r => {
      const uid = decodeURIComponent(new URL(r.request().url()).pathname.split('/').pop());
      return r.fulfill({ json: uid === 'ev2'
        ? { uid: 'ev2', title: 'Online sync', start: at(11), end: at(12), location: 'Microsoft Teams Meeting' }
        : { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10), location: 'Marienplatz 1, München' } });
    });
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: 48.139, longitude: 11.566 });
    await page.goto('/today');

    // Map first, square; below it Place | Route — Place by default
    const tile = page.locator('.today-tile[data-tile="map"]');
    await expect(tile.locator('.today-tile-title, .panel-hdr-title').first()).toHaveText(/map/i);
    await expect(tile.locator('.rt-map.leaflet-container')).toBeVisible();
    const sq = await tile.locator('.rt-map').boundingBox();
    expect(Math.abs(sq.width - sq.height)).toBeLessThan(2);
    const tabs = await tile.locator('.rt').evaluate(rt => [...rt.querySelectorAll('.rt-map, .rt-tabs')].map(el => el.className.split(' ')[0]));
    expect(tabs).toEqual(['rt-map', 'rt-tabs']);
    await expect(tile.locator('[data-rt-tab="place"]')).toHaveAttribute('aria-selected', 'true');
    await expect(tile.locator('[data-rt-pane="route"]')).toBeHidden();

    // Place: search (Enter) → first match on the map, others in a select
    await tile.locator('.rt-input--place').fill('Hauptbahnhof');
    await tile.locator('.rt-input--place').press('Enter');
    await expect(tile.locator('.rt-place-label')).toHaveText('Hauptbahnhof, München, Bayern');
    await expect(tile.locator('[data-rt-pick="place"] select option')).toHaveCount(2);
    await expect(tile.locator('.rt-place .rt-osm')).toHaveAttribute('href', /mlat=48\.14000&mlon=11\.56000/);

    // Current location as the place (browser allows it): marker + address; then back to the searched place
    await expect(tile.locator('[data-rt-pane="place"] [data-rt-act="here"]')).toBeVisible();
    await tile.locator('[data-rt-pane="place"] [data-rt-act="here"]').click();
    await expect(tile.locator('.rt-input--place')).toHaveValue('Karlsplatz, Altstadt, München');
    await expect(tile.locator('.rt-place-label')).toHaveText('Karlsplatz, Altstadt, München, Bayern, 80335, Deutschland');
    await expect(tile.locator('.rt-place .rt-osm')).toHaveAttribute('href', /mlat=48\.13900&mlon=11\.56600/);
    await expect(tile.locator('[data-rt-pick="place"]')).toBeHidden();
    await tile.locator('.rt-input--place').fill('Hauptbahnhof');
    await tile.locator('.rt-input--place').press('Enter');
    await expect(tile.locator('.rt-place-label')).toHaveText('Hauptbahnhof, München, Bayern');

    // Route here → Route tab; the start is the home address (default), car route
    await tile.locator('[data-rt-act="route-here"]').click();
    await expect(tile.locator('[data-rt-tab="route"]')).toHaveAttribute('aria-selected', 'true');
    await expect(tile.locator('.rt-input--from')).toHaveValue('Leopoldstraße 10, Schwabing, München');
    await expect(tile.locator('.rt-input--to')).toHaveValue('Hauptbahnhof');
    await expect(tile.locator('.rt-sum')).toContainText('12.3 km · ca. 25 min');
    expect(state.routeCalls.at(-1)).toEqual({ mode: 'car', from: '48.155,11.585', to: '48.14,11.56' });
    // Searched twice in the Place tab (before / after the location); neither home nor the destination searched again
    expect(state.routeCalls.filter(c => c.geocode)).toEqual([{ geocode: 'Hauptbahnhof' }, { geocode: 'Hauptbahnhof' }]);

    // My location as start (reverse label), then back to home
    await tile.locator('[data-rt-act="locate"]').click();
    await expect(tile.locator('.rt-input--from')).toHaveValue('Karlsplatz, Altstadt, München');
    await expect.poll(() => state.routeCalls.at(-1).from).toBe('48.139,11.566');
    await tile.locator('[data-rt-act="home"]').click();
    await expect(tile.locator('.rt-input--from')).toHaveValue('Leopoldstraße 10, Schwabing, München');
    await expect.poll(() => state.routeCalls.at(-1).from).toBe('48.155,11.585');

    // Modes (≥ 640 px): one button after the tabs (Route only) with the current mode's icon, the modes as a menu;
    // each pick routes again; transit lists connections
    const modesBtn = tile.locator('[data-rt-act="modes"]');
    await expect(tile.locator('.rt-modes')).toBeHidden();
    await expect(modesBtn).toHaveAttribute('title', 'Means of transport: Car');
    const tabsB = await tile.locator('.rt-tabs').boundingBox(), modesB = await modesBtn.boundingBox();
    expect(modesB.x).toBeGreaterThan(tabsB.x + tabsB.width - 1);
    expect(Math.abs(modesB.y - tabsB.y)).toBeLessThan(2);
    const modeMenu = page.locator('#_genericCtxMenu');
    const pickMode = async label => { await modesBtn.click(); await modeMenu.locator('.ctx-item', { hasText: label }).click(); };
    await modesBtn.click();
    await expect(modeMenu.locator('.ctx-item')).toHaveText([/Car/, /Walk/, /Bike/, /Public transport/]);
    await expect(modeMenu.locator('.ctx-item').first()).toContainText('✓');
    await modeMenu.locator('.ctx-item', { hasText: 'Walk' }).click();
    await expect.poll(() => state.routeCalls.at(-1).mode).toBe('foot');
    await expect(modesBtn).toHaveAttribute('title', 'Means of transport: Walk');
    await expect(tile.locator('.rt-result .rt-osm')).toHaveAttribute('href', /engine=fossgis_osrm_foot/);
    await pickMode('Public transport');
    await expect.poll(() => state.routeCalls.at(-1).mode).toBe('transit');
    await expect(tile.locator('.rt-conn')).toHaveCount(2);
    await expect(tile.locator('.rt-conn').first()).toHaveAttribute('open', '');
    await expect(tile.locator('.rt-depart')).toBeVisible();
    await tile.locator('.rt-conn').nth(1).locator('summary').click();
    await expect(tile.locator('.rt-conn').first()).not.toHaveAttribute('open', '');
    expect(await page.evaluate(() => [localStorage.getItem('route-mode'), localStorage.getItem('map-tab')])).toEqual(['"transit"', '"route"']);

    // Fullscreen + Escape; the planner (fields, result) survives
    await tile.locator('.today-tile-actions [title="Fullscreen"]').click();
    await expect(tile).toHaveClass(/today-tile--fs/);
    expect((await tile.locator('.rt-map').boundingBox()).width).toBeGreaterThan(500);
    await expect(modesBtn).toBeVisible();   // fullscreen tile: the modes menu button too
    await tile.locator('[data-rt-tab="place"]').click();
    await expect(modesBtn).toBeHidden();    // Place: no modes
    await tile.locator('[data-rt-tab="route"]').click();
    await page.keyboard.press('Escape');
    await expect(tile).not.toHaveClass(/today-tile--fs/);
    await expect(tile.locator('.rt-input--to')).toHaveValue('Hauptbahnhof');

    // Agenda: the route button opens the route panel (not the event detail) — from home to the event location
    // Online meetings (Teams, Meet, Zoom …) get no route button — in the agenda nor in the detail panel
    const teamsRow = page.locator('.today-tile[data-tile="agenda"] .today-ev-row', { hasText: 'Online sync' });
    await expect(teamsRow.locator('.today-ev-loc')).toHaveText('Microsoft Teams Meeting');
    await expect(teamsRow.locator('[data-route-to]')).toHaveCount(0);
    await teamsRow.locator('.today-ev-time').click();
    await expect(page.locator('#dashboardDetailBody')).toContainText('Microsoft Teams Meeting');
    await expect(page.locator('#dashboardDetailBody [data-route-to]')).toHaveCount(0);
    await page.click('#dashboardDetailClose');

    const agendaBtn = page.locator('.today-tile[data-tile="agenda"] .today-ev-row [data-route-to]');
    await expect(agendaBtn).toHaveCount(1);
    await expect(agendaBtn).toHaveAttribute('data-route-to', 'Marienplatz 1, München');
    await agendaBtn.click();
    const view = page.locator('#routeView');
    await expect(view).toBeVisible();
    await expect(page.locator('#dashboardDetail')).toBeHidden();
    await expect(view.locator('[data-rt-tab="route"]')).toHaveAttribute('aria-selected', 'true');
    await expect(view.locator('.rt-input--to')).toHaveValue('Marienplatz 1, München');
    await expect(view.locator('.rt-input--from')).toHaveValue('Leopoldstraße 10, Schwabing, München');
    await expect(view.locator('.rt-conn')).toHaveCount(2);   // last mode (transit) kept
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();

    // Event detail panel: route button next to "Where"; the route panel opens above the detail panel
    await page.locator('.today-tile[data-tile="agenda"] .today-ev-row', { hasText: 'Planning meeting' }).locator('.today-ev-time').click();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    // The tile's map (Leaflet panes / zoom buttons, z-index up to 1000) stays below the panel's backdrop
    const mapCovered = await tile.locator('.leaflet-control-zoom-in').evaluate(btn => {
      const r = btn.getBoundingClientRect();
      return !document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.rt-map');
    });
    expect(mapCovered).toBe(true);
    await page.locator('#dashboardDetailBody [data-route-to]').click();
    await expect(view).toBeVisible();
    expect(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('#routeView'))).toBe(true);
    await page.click('#routeViewClose');
    await expect(view).toBeHidden();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    await page.click('#dashboardDetailClose');

    // Settings → Dashboard → Map: a new home address (street-level search); the tile's start follows it
    await tile.locator('.today-tile-actions [title="Widget settings (home address)"]').click();
    await expect(page.locator('#todayMapHomeLabel')).toBeVisible();   // Map row expanded
    await expect(page.locator('#todayMapHomeLabel')).toHaveText(HOME.label);
    await page.fill('#todayMapHomeQuery', 'Sendlinger Tor');
    await page.click('#todayMapHomeSearchBtn');
    await page.locator('#todayMapHomeResults .today-geo-result').first().click();
    await expect.poll(() => state.put?.widgets?.map?.home).toEqual({ label: 'Sendlinger Tor, München, Bayern', lat: 48.14, lon: 11.56 });
    await expect(page.locator('#todayMapHomeLabel')).toHaveText('Sendlinger Tor, München, Bayern');
    await expect(tile.locator('.rt-input--from')).toHaveValue('Sendlinger Tor, München, Bayern');
    await page.click('#todayMapHomeClearBtn');
    await expect.poll(() => state.put?.widgets?.map?.home).toBeUndefined();
    await page.evaluate(() => { document.getElementById('settingsBackdrop').style.display = 'none'; });
    await expect(tile.locator('.rt-input--from')).toHaveValue('');   // no home any more: the start is empty

    // No start yet: Route shows just the destination (one marker, no route requested, no result)
    const routes0 = state.routeCalls.filter(c => c.mode).length;
    await tile.locator('[data-rt-act="go"]').click();
    await expect(tile.locator('.rt-msg')).toHaveText('Enter a start or use your location to get a route.');
    await expect(tile.locator('.rt-result')).toBeEmpty();
    await expect(tile.locator('.rt-map path.leaflet-interactive')).toHaveCount(1);
    await expect(tile.locator('.rt-input--from')).toBeFocused();
    expect(state.routeCalls.filter(c => c.mode).length).toBe(routes0);

    // No home, location still allowed: event locations keep the route button
    const planBtn = page.locator('.today-tile[data-tile="agenda"] .today-ev-row', { hasText: 'Planning meeting' }).locator('[data-route-to]');
    await expect(planBtn).toHaveAttribute('title', 'Route to Marienplatz 1, München');
    // Neither home nor location: the pin — the location is only shown on the map (Place tab, no route requested)
    await page.context().clearPermissions();
    await page.reload();
    await expect(planBtn).toHaveAttribute('title', 'Show Marienplatz 1, München on the map');
    await expect(planBtn).toHaveClass(/rt-to-btn--place/);
    const routesBefore = state.routeCalls.filter(c => c.mode).length;
    await planBtn.click();
    await expect(view).toBeVisible();
    await expect(page.locator('#routeViewTitle')).toHaveText('Map');
    await expect(view.locator('[data-rt-tab="place"]')).toHaveAttribute('aria-selected', 'true');
    await expect(view.locator('.rt-input--place')).toHaveValue('Marienplatz 1, München');
    await expect(view.locator('.rt-place-label')).toHaveText('Marienplatz 1, München, München, Bayern');
    expect(state.routeCalls.filter(c => c.mode).length).toBe(routesBefore);
  });

  test('E-T-82 route from an event without a start: the destination at once, the route once the (slow) browser location arrives; no location → just the destination', async ({ page }) => {
    const state = { widgets: {}, layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: '1/1' }] } } };
    await mockApis(page, state);
    await mockRoute(page, state);
    await page.route('**/api/dashboard/calendar/ca-e2e?**', r => r.fulfill({ json: { type: 'caldav', events: [
      { uid: 'ev1', title: 'Planning meeting', start: at(9), end: at(10), location: 'Marienplatz 1, München' },
    ] } }));
    await page.context().grantPermissions(['geolocation']);   // allowed → route icon, but the position comes late
    await page.addInitScript(() => {
      window._geo = [];
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
        getCurrentPosition(ok, err) { window._geo.push({ ok, err }); }, watchPosition() { return 0; }, clearWatch() {},
      } });
      window._geoRelease = (lat, lon) => window._geo.splice(0).forEach(c => c.ok({ coords: { latitude: lat, longitude: lon, accuracy: 10 } }));
      window._geoFail = () => window._geo.splice(0).forEach(c => c.err({ code: 2, message: 'Position unavailable' }));
    });
    await page.goto('/today');
    const btn = page.locator('.today-tile[data-tile="agenda"] .today-ev-row [data-route-to]');
    await expect(btn).toHaveAttribute('title', 'Route to Marienplatz 1, München');
    const view = page.locator('#routeView');
    const markers = view.locator('.rt-map path.leaflet-interactive');
    const routes = () => state.routeCalls.filter(c => c.mode);

    // Location pending: the destination shows at once (one marker), no route yet
    await btn.click();
    await expect(view.locator('.rt-input--to')).toHaveValue('Marienplatz 1, München');
    await expect(view.locator('.rt-msg')).toHaveText('Finding your location for the route…');
    await expect(markers).toHaveCount(1);
    expect(routes()).toHaveLength(0);
    // The location arrives → start filled, the route follows by itself
    await page.evaluate(() => window._geoRelease(48.139, 11.566));
    await expect(view.locator('.rt-input--from')).toHaveValue('Karlsplatz, Altstadt, München');
    await expect(view.locator('.rt-sum')).toContainText('12.3 km');
    expect(routes().at(-1)).toMatchObject({ from: '48.139,11.566', to: '48.14,11.56' });

    // No location at all: just the destination, then the request for a start
    await page.reload();
    await btn.click();
    await expect(view.locator('.rt-msg')).toHaveText('Finding your location for the route…');
    await expect(markers).toHaveCount(1);
    await page.evaluate(() => window._geoFail());
    await expect(view.locator('.rt-msg')).toHaveText('Enter a start or use your location to get a route.');
    await expect(view.locator('.rt-input--from')).toBeFocused();
    await expect(markers).toHaveCount(1);
    await expect(view.locator('.rt-result')).toBeEmpty();
    expect(routes()).toHaveLength(1);   // only the one from before the reload
  });

  test('E-T-86 card location: field after the dates, pin toggles a small map with the place; Route here starts at the browser location, else home; phones open the full-screen map', async ({ page }) => {
    const HOME = { label: 'Leopoldstraße 1, München', lat: 48.1, lon: 11.5 };
    const state = { layouts: LAYOUTS, widgets: { map: { home: HOME } } };
    await mockApis(page, state);
    await mockRoute(page, state);
    await mockBoard(page, 'e2e-today', { board: { columns: [{ id: 'c-todo', title: 'TODO', cards: [
      { id: 'id-loc1', text: 'Customer visit', location: 'Marienplatz 1, München' },
    ] }] } }, state);
    // Location permission not decided yet (prompt): the stub answers like a user who allows / refuses it
    await page.addInitScript(() => {
      window._geoOk = true;
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
        getCurrentPosition(ok, err) {
          setTimeout(() => (window._geoOk ? ok({ coords: { latitude: 48.139, longitude: 11.566, accuracy: 10 } }) : err({ code: 1, message: 'denied' })), 50);
        },
        watchPosition() { return 0; }, clearWatch() {},
      } });
    });
    await page.goto('/today');
    await expect(page.locator('.today-tile[data-tile="agenda"] .today-ev-row')).toContainText('Planning meeting');
    const openCard = () => page.evaluate(() => _todayEditCard('e2e-today', 'id-loc1'));
    const routes = () => state.routeCalls.filter(c => c.mode);

    await openCard();
    const modal = page.locator('#modal');
    await expect(modal).toBeVisible();
    // Property section right after the dates, toggle right after the date toggle
    expect(await page.evaluate(() => document.getElementById('cardDateSection').nextElementSibling.id)).toBe('cardLocationSection');
    expect(await page.evaluate(() => document.getElementById('cardToggleDate').nextElementSibling.id)).toBe('cardToggleLocation');
    await expect(page.locator('#cardLocation')).toHaveValue('Marienplatz 1, München');
    const map = page.locator('#cardLocationMap');
    await expect(map).toBeHidden();
    // Card maps: the found place = the Place select's chosen option (no place label)
    const placeSel = loc => loc.locator('[data-rt-pick="place"] select option:checked');

    // Pin = toggle: the place on a small map, the start left empty (location not allowed yet)
    const pinBtn = page.locator('#cardLocationMapBtn');
    await pinBtn.click();
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(placeSel(map)).toContainText('Marienplatz 1, München, München, Bayern');
    await expect(map.locator('.rt-map path.leaflet-interactive')).toHaveCount(1);
    await expect(map.locator('.rt-input--from')).toHaveValue('');
    await expect(map.locator('.rt-privacy')).toBeHidden();   // no "Data transfer" note on cards
    await expect(map.locator('.rt-place-label')).toBeHidden();
    await expect(map.locator('[data-rt-pick="place"] .rt-pick-pin')).toBeVisible();
    const pinColor = await map.locator('[data-rt-pick="place"] .rt-pick-pin').evaluate(el => getComputedStyle(el).color);
    expect(pinColor).toBe('rgb(214, 40, 40)');
    const pinBox = await map.locator('.rt-pick-pin').boundingBox(), selBox = await map.locator('[data-rt-pick="place"] select').boundingBox();
    expect(pinBox.x + pinBox.width).toBeLessThanOrEqual(selBox.x + 1);   // pin in front of the select
    const box = await map.locator('.rt-map').boundingBox();
    expect(box.width).toBeLessThan(500);

    // Place (≥ 640 px): no tabs; pin + select, search, fullscreen in one row, Route here below; no place input
    const placePane = map.locator('[data-rt-pane="place"]');
    await expect(map.locator('.rt-tabs')).toBeHidden();
    for (const sel of ['.rt-input--place', '[data-rt-act="here"]', '.rt-osm'])
      await expect(placePane.locator(sel)).toBeHidden();
    const rowY = async sel => (b => b.y + b.height / 2)(await map.locator(sel).boundingBox());
    const selX = await map.locator('[data-rt-pick="place"] select').boundingBox();
    const findX = await placePane.locator('[data-rt-act="find"]').boundingBox(), fsX = await map.locator('[data-rt-act="fs"]').boundingBox();
    expect(findX.x).toBeGreaterThan(selX.x + selX.width - 1);
    expect(fsX.x).toBeGreaterThan(findX.x + findX.width - 1);   // fullscreen right after search
    for (const sel of ['[data-rt-act="find"]', '[data-rt-act="fs"]'])
      expect(Math.abs(await rowY(sel) - await rowY('[data-rt-pick="place"] select'))).toBeLessThan(3);

    // The card location is also the Route tab's destination (the place found reused, no second search);
    // Route here with an empty start: the browser location first (asked now)
    await expect(map.locator('.rt-input--to')).toHaveValue('Marienplatz 1, München');
    await placePane.locator('[data-rt-act="route-here"]').click();
    await expect(map.locator('.rt-tabs')).toBeVisible();   // Route: the tabs lead back to Place
    // Modes: one menu button between the tabs and fullscreen instead of the mode buttons
    const modesBtn = map.locator('[data-rt-act="modes"]');
    await expect(map.locator('.rt-modes')).toBeHidden();
    await expect(modesBtn).toBeVisible();
    await expect(modesBtn).toHaveAttribute('title', 'Means of transport: Car');
    const tabsB = await map.locator('.rt-tabs').boundingBox(), modesB = await modesBtn.boundingBox();
    const fsB = await map.locator('.rt-tabbar [data-rt-act="fs"]').boundingBox();
    expect(modesB.x).toBeGreaterThan(tabsB.x + tabsB.width - 1);
    expect(fsB.x).toBeGreaterThan(modesB.x + modesB.width - 1);
    expect(Math.abs(modesB.y - tabsB.y)).toBeLessThan(2);
    await expect(map.locator('.rt-sum')).toContainText('12.3 km');
    expect(state.routeCalls.filter(c => c.geocode === 'Marienplatz 1, München')).toHaveLength(1);
    // Cards: no start → destination addresses, no OSM directions link
    await expect(map.locator('.rt-result .rt-ends')).toBeHidden();
    await expect(map.locator('.rt-result .rt-osm')).toBeHidden();
    expect(routes().at(-1)).toMatchObject({ from: '48.139,11.566', to: '48.14,11.56' });
    await expect(map.locator('.rt-input--from')).toHaveValue('Karlsplatz, Altstadt, München');
    expect(await page.evaluate(() => localStorage.getItem('map-tab'))).toBeNull();   // the widget's tab is left alone
    // The modes menu: all four, the current one ticked; a pick routes in that mode
    await modesBtn.click();
    const modeMenu = page.locator('#_genericCtxMenu');
    await expect(modeMenu.locator('.ctx-item')).toHaveText([/Car/, /Walk/, /Bike/, /Public transport/]);
    await expect(modeMenu.locator('.ctx-item').first()).toContainText('✓');
    await modeMenu.locator('.ctx-item', { hasText: 'Bike' }).click();
    await expect.poll(() => routes().at(-1)?.mode).toBe('bike');
    await expect(modesBtn).toHaveAttribute('title', 'Means of transport: Bike');
    await modesBtn.click();
    await modeMenu.locator('.ctx-item', { hasText: 'Car' }).click();
    await expect.poll(() => routes().at(-1)?.mode).toBe('car');

    // Route tab: no visible select — a picker button after the field; the full label as the field's tooltip
    await expect(map.locator('[data-rt-pick="to"]')).toBeHidden();
    await expect(map.locator('.rt-input--to')).toHaveAttribute('title', 'Marienplatz 1, München, München, Bayern');
    await expect(map.locator('.rt-input--from')).toHaveAttribute('title', 'Karlsplatz, Altstadt, München, Bayern, 80335, Deutschland');
    const toPick = map.locator('[data-rt-pickbtn="to"]');
    await expect(toPick).toBeVisible();
    await expect(map.locator('[data-rt-pickbtn="from"]')).toBeHidden();   // the location: one place, nothing to pick
    const toBox = await map.locator('.rt-input--to').boundingBox(), toPickBox = await toPick.boundingBox();
    expect(toPickBox.x).toBeGreaterThan(toBox.x + toBox.width - 1);   // right after the field
    await toPick.click();
    const menu = page.locator('#_genericCtxMenu');
    await expect(menu.locator('.ctx-item')).toHaveCount(2);
    await expect(menu.locator('.ctx-item').first()).toContainText('✓');
    await menu.locator('.ctx-item', { hasText: 'Berlin' }).click();
    await expect.poll(() => routes().at(-1)?.to).toBe('52.52,13.4');
    await expect(map.locator('.rt-input--to')).toHaveAttribute('title', 'Marienplatz 1, München, Berlin');    await expect(modal).toBeVisible();
    await toPick.click();
    await menu.locator('.ctx-item').first().click();   // back to the first match
    await expect.poll(() => routes().at(-1)?.to).toBe('48.14,11.56');

    // Fullscreen icon next to Place | Route: the same map full screen (route kept), Escape brings it back
    const fsBtn = map.locator('[data-rt-act="fs"]');
    await expect(fsBtn).toBeVisible();
    const tabsBox = await map.locator('.rt-tabs').boundingBox(), fsBox = await fsBtn.boundingBox();
    expect(fsBox.x).toBeGreaterThan(tabsBox.x + tabsBox.width - 1);
    expect(Math.abs(fsBox.y - tabsBox.y)).toBeLessThan(2);
    await fsBtn.click();
    const fsView = page.locator('#routeView');
    await expect(fsView).toBeVisible();
    await expect(fsView.locator('#routeViewTitle')).toHaveText('Map');
    await expect(fsView.locator('.rt-sum')).toContainText('12.3 km');
    await expect(fsView.locator('.rt-result .rt-ends')).toBeHidden();
    await expect(fsView.locator('[data-rt-act="fs"]')).toBeHidden();
    expect((await fsView.locator('.rt-map').boundingBox()).width).toBeGreaterThan(600);
    await expect(map.locator('.rt')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(fsView).toBeHidden();
    await expect(modal).toBeVisible();
    await expect(map.locator('.rt-sum')).toContainText('12.3 km');
    expect(Math.round((await map.locator('.rt-map').boundingBox()).width)).toBe(Math.round(box.width));

    // Enter in the map's fields routes there, never submits the card
    await map.locator('.rt-input--to').press('Enter');
    await expect(modal).toBeVisible();
    // A new location + Enter shows it on the open map (dialog stays open)
    await page.locator('#cardLocation').fill('Odeonsplatz');
    await page.locator('#cardLocation').press('Enter');
    await expect(map.locator('.rt-input--place')).toHaveValue('Odeonsplatz');
    await expect(placeSel(map)).toContainText('Odeonsplatz, München, Bayern');
    await expect(map.locator('.rt-input--to')).toHaveValue('Odeonsplatz');   // destination follows, old route dropped
    await expect(map.locator('.rt-result')).toBeEmpty();
    await expect(modal).toBeVisible();
    // Toggle off, then save → location in the PATCH
    await pinBtn.click();
    await expect(map).toBeHidden();
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#modalSubmitBtn').click();
    await expect(modal).toBeHidden();
    await expect.poll(() => (state.patches['e2e-today'] || []).length).toBeGreaterThan(0);
    const saved = state.patches['e2e-today'].at(-1).updatedColumns[0].cards.find(c => c.id === 'id-loc1');
    expect(saved.location).toBe('Odeonsplatz');

    // Location refused → the home address is the start
    await page.reload();
    await page.evaluate(() => { window._geoOk = false; });
    await openCard();
    await page.locator('#cardLocationMapBtn').click();
    await expect(placeSel(map)).toContainText('Marienplatz 1, München');
    await map.locator('[data-rt-act="route-here"]').click();
    await expect(map.locator('.rt-input--from')).toHaveValue('Leopoldstraße 1, München');
    expect(routes().at(-1)).toMatchObject({ from: '48.1,11.5', to: '48.14,11.56' });

    // 640–1199 px: a 200 × 200 map, Place | Route to its right
    await page.setViewportSize({ width: 900, height: 800 });
    await page.reload();
    await openCard();
    await page.locator('#cardToggleLocation').click();   // sections start closed below 1200 px …
    await expect(map).toBeVisible();                     // … and the map opens together with the field
    await expect(page.locator('#cardLocationMapBtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(placeSel(map)).toContainText('Marienplatz 1, München');
    const mapBox = await map.locator('.rt-map').boundingBox();
    const sideBox = await map.locator('.rt-side').boundingBox();
    expect(Math.round(mapBox.width)).toBe(200);
    expect(Math.round(mapBox.height)).toBe(200);
    expect(sideBox.x).toBeGreaterThanOrEqual(mapBox.x + mapBox.width);
    expect(Math.abs(sideBox.y - mapBox.y)).toBeLessThan(2);
    await expect(map.locator('[data-rt-act="fs"]')).toBeVisible();
    await expect(page.locator('#routeView')).toBeHidden();
    // Place tab reduced to: pin + select, search + fullscreen icons (same line), Route here; no tabs
    await expect(map.locator('.rt-tabs')).toBeHidden();
    await expect(placePane.locator('[data-rt-act="fs"]')).toBeVisible();
    for (const sel of ['.rt-input--place', '[data-rt-act="here"]', '.rt-osm', '.rt-place-label'])
      await expect(placePane.locator(sel)).toBeHidden();
    for (const sel of ['.rt-pick-pin', '[data-rt-pick="place"] select', '[data-rt-act="find"]', '[data-rt-act="route-here"]'])
      await expect(placePane.locator(sel)).toBeVisible();
    const selB = await placePane.locator('[data-rt-pick="place"] select').boundingBox();
    const findB = await placePane.locator('[data-rt-act="find"]').boundingBox();
    const hereB = await placePane.locator('[data-rt-act="route-here"]').boundingBox();
    expect(findB.x).toBeGreaterThan(selB.x + selB.width - 1);                          // search icon right of the select
    expect(Math.abs((findB.y + findB.height / 2) - (selB.y + selB.height / 2))).toBeLessThan(3);   // same line
    expect(hereB.y).toBeGreaterThan(selB.y + selB.height - 1);                         // Route here below
    await placePane.locator('[data-rt-act="find"]').click();                           // searches the card location again
    await expect.poll(() => state.routeCalls.filter(c => c.geocode === 'Marienplatz 1, München').length).toBeGreaterThan(1);
    await placePane.locator('[data-rt-act="route-here"]').click();
    await expect(map.locator('[data-rt-tab="route"]')).toHaveAttribute('aria-selected', 'true');
    await expect(map.locator('.rt-tabbar [data-rt-act="fs"]')).toBeVisible();   // fullscreen back next to the tabs
    await map.locator('[data-rt-tab="place"]').click();
    await expect(map.locator('.rt-tabs')).toBeHidden();
    await expect(placePane.locator('[data-rt-act="fs"]')).toBeVisible();
    // The pin still closes it; closing and reopening the section opens it again
    await page.locator('#cardLocationMapBtn').click();
    await expect(map).toBeHidden();
    await page.locator('#cardToggleLocation').click();
    await page.locator('#cardToggleLocation').click();
    await expect(map).toBeVisible();

    // Phone: the pin opens the full-screen map panel; Escape closes only the map
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await openCard();
    await page.locator('#cardToggleLocation').click();   // sections start closed on small screens
    await page.locator('#cardLocationMapBtn').click();
    const view = page.locator('#routeView');
    await expect(view).toBeVisible();
    await expect(view.locator('#routeViewTitle')).toHaveText('Map');
    await expect(placeSel(view)).toContainText('Marienplatz 1, München');
    await expect(view.locator('.rt-input--to')).toHaveValue('Marienplatz 1, München');
    await expect(map).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(view).toBeHidden();
    await expect(modal).toBeVisible();
  });

  test('E-T-83 small screens: fullscreen also works for widgets in the "More …" area (Map, Stickies)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.addInitScript(() => localStorage.setItem('today-more-open', '1'));
    const state = { widgets: {}, layouts: {
      sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] },
      xl: { columns: [{ width: 1 }, { width: 1 }], tiles: [
        { id: 'agenda', col: 0, order: 0, size: '1/1' },
        { id: 'map', col: 1, order: 0, size: 'container' },
        { id: 'stickies', col: 1, order: 1, size: 'container' },
      ] },
    } };
    await mockApis(page, state);
    await mockRoute(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const box = t => t.evaluate(el => { const r = el.getBoundingClientRect(); return [getComputedStyle(el).position, ...[r.left, r.top, r.width, r.height].map(Math.round)]; });
    for (const [id, title] of [['map', 'Fullscreen'], ['stickies', 'Fullscreen — all stickies']]) {
      const tile = page.locator(`.today-tile[data-tile="${id}"]`);
      await expect(tile).toBeVisible();
      expect(await tile.evaluate(el => el.parentElement.className)).toBe('today-more-tiles');   // placed by "More …", not a layout column
      await tile.locator(`.today-tile-actions [title="${title}"]`).click();
      await expect(tile).toHaveClass(/today-tile--fs/);
      await expect.poll(() => box(tile)).toEqual(['fixed', 0, 0, 390, 800]);
      await page.keyboard.press('Escape');
      await expect(tile).not.toHaveClass(/today-tile--fs/);
      expect((await box(tile))[0]).toBe('static');
    }
    // The map fills the fullscreen tile
    const map = page.locator('.today-tile[data-tile="map"]');
    await map.locator('.today-tile-actions [title="Fullscreen"]').click();
    expect((await map.locator('.rt-map').boundingBox()).height).toBeGreaterThan(400);
  });

  test('E-T-28 calendar / mail view open over a board without loading Today; close returns to the board', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    const todayCalls = [];
    page.on('request', r => { if (r.url().includes('/api/today/')) todayCalls.push(r.url()); });
    await page.goto('/board/e2e-today');
    await expect(page.locator('.column .card', { hasText: 'Send offer' })).toBeVisible();
    // Header order: board icons, dashboard, boards, mail, calendar, menu; no menu entries for the views on wide screens
    const order = await page.$$eval('header .header-menu > .header-menu-btn, header #headerHomeBtn',
      els => els.filter(e => e.offsetParent).map(e => e.id));
    expect(order).toEqual(['notesToggleBtn', 'schedToggleBtn', 'todayBtn', 'headerHomeBtn', 'dashboardMailBtn', 'dashboardCalBtn', 'headerMenuBtn']);
    await page.click('#headerMenuBtn');
    await expect(page.locator('#menuCalendar')).toBeHidden();
    await page.click('#headerMenuBtn');

    await page.click('#dashboardCalBtn');
    await expect(page.locator('#calView')).toBeVisible();
    await expect(page.locator('#calView')).toContainText('Planning meeting');
    expect(new URL(page.url()).pathname).toBe('/board/e2e-today');
    expect(new URL(page.url()).searchParams.get('cal')).toBeTruthy();
    await expect(page.locator('#today')).toBeHidden();
    // The view covers the board below the header
    const hdr = await page.locator('header').boundingBox();
    expect(Math.round((await page.locator('#dashboard').boundingBox()).y)).toBe(Math.round(hdr.y + hdr.height));

    // Mail view takes over; Escape closes it and returns to the board (history entry popped)
    await expect(page.locator('#dashboardCalBtn')).toBeHidden();
    await expect(page.locator('#notesToggleBtn')).toBeHidden();
    await page.click('#dashboardMailBtn');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#calView')).toBeHidden();
    await expect(page.locator('#dashboardMailBtn')).toBeHidden();
    await expect(page.locator('#dashboardCalBtn')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#mailView')).toBeHidden();
    await expect(page.locator('#dashboard')).toBeHidden();
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await expect(page.locator('.column .card', { hasText: 'Send offer' })).toBeVisible();

    // Reload with ?cal= reopens the view over the board
    await page.goto('/board/e2e-today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    expect(todayCalls).toEqual([]);
  });

  test('E-T-30 mail folders: hide via the folder menu (saved in the settings), "Show more … (N)" reveals them, Show folder brings one back', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    // A list from the old per-browser storage is moved to the server once
    await page.addInitScript(() => { if (!sessionStorage.getItem('e2e-hid')) { localStorage.setItem('mail-view-hidden', JSON.stringify(['ma-h\nLists'])); sessionStorage.setItem('e2e-hid', '1'); } });
    let hidden = {};
    const puts = [];
    await page.route('**/api/dashboard/mail-hidden-folders', r => {
      if (r.request().method() === 'PUT') {
        const { accountId, folders } = JSON.parse(r.request().postData());
        puts.push({ accountId, folders });
        if (folders.length) hidden[accountId] = folders; else delete hidden[accountId];
        return r.fulfill({ json: { ok: true, folders: hidden } });
      }
      return r.fulfill({ json: { folders: hidden } });
    });
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-h', label: 'Work' }] } }));
    await page.route('**/api/dashboard/mail/ma-h/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-h', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [
        { path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 0, unseen: 0 },
        { path: 'Old', name: 'Old', delimiter: '/', parent: '', messages: 0, unseen: 0 },
        { path: 'Old/2019', name: '2019', delimiter: '/', parent: 'Old', messages: 0, unseen: 0 },
        { path: 'Lists', name: 'Lists', delimiter: '/', parent: '', messages: 0, unseen: 0 },
      ] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      return r.fulfill({ json: { size: 0, messages: 0 } });
    });
    await page.goto('/today?mail=ma-h&folder=INBOX');
    const row = path => page.locator(`#mailView .mv-folder[data-mv-folder="${path}"]`);
    await expect(row('Old/2019')).toBeVisible();
    await expect(row('Lists')).toHaveCount(0);
    await expect.poll(() => hidden).toEqual({ 'ma-h': ['Lists'] });
    expect(await page.evaluate(() => localStorage.getItem('mail-view-hidden'))).toBeNull();
    await row('Old').click({ button: 'right' });
    await page.locator('.ctx-item:visible', { hasText: 'Hide folder' }).click();
    await expect(row('Old')).toHaveCount(0);
    await expect(row('Old/2019')).toHaveCount(0);   // subfolders go with it
    const more = page.locator('#mailView [data-mv-hidden-toggle="ma-h"]');
    await expect(more).toHaveText('Show more … (2)');
    await expect.poll(() => hidden).toEqual({ 'ma-h': ['Lists', 'Old'] });

    // Saved on the server (settings), not in the browser
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(row('INBOX')).toBeVisible();
    await expect(row('Old')).toHaveCount(0);

    await more.click();
    await expect(row('Old')).toHaveClass(/mv-folder--hidden/);
    await expect(more).toHaveText('Show less');
    await row('Old').click({ button: 'right' });
    await page.locator('.ctx-item:visible', { hasText: 'Show folder' }).click();
    await expect(row('Old')).not.toHaveClass(/mv-folder--hidden/);
    await expect.poll(() => hidden).toEqual({ 'ma-h': ['Lists'] });
    await expect(more).toHaveText('Show less');

    // Settings → Mail lists them; the eye shows one again (also in the open mail view)
    await page.evaluate(() => openSettingsDialog('mail-accounts'));
    const list = page.locator('#mailHiddenList');
    await page.locator('#mail-hidden-folders > summary').click();
    await expect(list.locator('.mail-trusted-row')).toHaveCount(1);
    await expect(list).toContainText('Lists');
    await expect(list).toContainText('Work');
    await list.locator('[data-hidden-show="ma-h"]').click();
    await expect.poll(() => hidden).toEqual({});
    await expect(list).toContainText('No hidden folders.');
    expect(await page.evaluate(() => _mvHidden.size)).toBe(0);
  });

  test('E-T-29 mail folder menu "Delete duplicates": scan, confirm count, move the copies to the trash', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const deletes = [];
    let dupes = [5, 7];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-d', label: 'Work', color: '#0a0' }] } }));
    await page.route('**/api/dashboard/mail/ma-d/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-d', '');
      if (r.request().method() === 'DELETE') { deletes.push(`${p}?${url.searchParams}`); return r.fulfill({ json: { ok: true, permanent: false } }); }
      if (p === '/folders') return r.fulfill({ json: { folders: [
        { path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 3, unseen: 0 },
        { path: 'Projects', name: 'Projects', delimiter: '/', parent: '', messages: 9, unseen: 0 },
      ] } });
      if (p === '/messages') {
        const msg = (id, subject) => ({ id, subject, messageId: `<${subject}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com', date: '2026-11-01T10:00:00.000Z', size: 500, unread: false });
        return r.fulfill({ json: { messages: [msg('8', 'Offer'), { ...msg('4', 'Offer'), size: 300 }, msg('5', 'Other')], total: 3, page: 0, pageSize: 50 } });
      }
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/duplicates') return r.fulfill({ json: { messages: 9, uids: dupes } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.goto('/today?mail=ma-d&folder=INBOX');
    // Loaded duplicates are marked like duplicate cards: same Message-ID, the smaller copy (UID 4) — the largest is kept
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="4"] .card-duplicate-badge')).toHaveText('duplicate');
    await expect(page.locator('#mailView .card-duplicate-badge')).toHaveCount(1);
    const folder = page.locator('#mailView .mv-folder[data-mv-folder="Projects"]');
    await folder.click({ button: 'right' });
    await page.locator('.ctx-item:visible', { hasText: 'Delete duplicates' }).click();
    await expect(page.locator('#dialogMsg')).toContainText('Found 2 duplicates in "Projects" (9 messages checked');
    await expect(page.locator('#dialogOkBtn')).toHaveText('Move to trash');
    await page.click('#dialogOkBtn');
    await expect.poll(() => deletes).toEqual(['/message/5,7?folder=Projects']);

    // Nothing found: just a message, nothing deleted
    dupes = [];
    await folder.click({ button: 'right' });
    await page.locator('.ctx-item:visible', { hasText: 'Delete duplicates' }).click();
    await expect(page.locator('#dialogMsg')).toContainText('No duplicates found in "Projects"');
    expect(deletes).toHaveLength(1);
  });

  test('E-T-35 mail flags (Apple colours): set in the mail view list / reader, flagged mails in Needs attention, unflag there', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const patches = [];
    const msg = (id, subject, extra = {}) => ({ id, subject, messageId: `<${id}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: false, flagged: false, flagColor: null, ...extra });
    const flagged = [msg('2', 'Old contract', { flagged: true, flagColor: 'green', date: '2025-03-01T10:00:00.000Z' })];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-f', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-f', label: 'Work', folder: 'INBOX',
      messages: [], flagged: flagged.filter(m => m.flagColor), flaggedTotal: flagged.filter(m => m.flagColor).length, error: null }] }));
    await page.route('**/api/dashboard/mail/ma-f/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-f', '');
      if (r.request().method() === 'PATCH') {
        const body = r.request().postDataJSON();
        patches.push([p, body]);
        if (p === '/message/2') flagged[0].flagColor = body.flag;
        return r.fulfill({ json: { ok: true } });
      }
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 2, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [msg('8', 'Offer'), msg('7', 'Invoice', { flagged: true, flagColor: 'blue' })], total: 2, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p.startsWith('/message/')) return r.fulfill({ json: { ...msg(p.split('/')[2], 'Offer'), body: 'Hello', bodyHtml: '', attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ flagged: true })));

    // Needs attention: flagged mails, however old, with the flag colour
    await page.goto('/today');
    const att = page.locator('.today-att--flagged');
    await expect(att.locator('.today-att-count')).toHaveText('1');
    await expect(att).toContainText('flagged mail');
    const row = att.locator('.today-mail-row[data-msg-id="2"]');
    await expect(row).toContainText('Old contract');
    await expect(row.locator('.mail-flag')).toHaveAttribute('title', 'Flagged (Green)');
    // Context menu → Flag → Clear flag: leaves the list
    await row.click({ button: 'right' });
    await page.hover('#mailCtxFlagWrap');
    await page.locator('#mailCtxFlagList .ctx-item', { hasText: 'Clear flag' }).click();
    await expect.poll(() => patches).toEqual([['/message/2', { flag: null }]]);
    await expect(page.locator('.today-att--flagged')).toHaveCount(0);

    // Mail view: flag shown in the list; context menu → Flag → Orange
    await page.goto('/today?mail=ma-f&folder=INBOX');
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="7"] .mail-flag')).toHaveAttribute('title', 'Flagged (Blue)');
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="8"] .mail-flag')).toHaveCount(0);
    await page.locator('#mailView .mv-msg[data-mv-msg="8"]').click({ button: 'right' });
    await page.locator('.ctx-item:visible', { hasText: /^Flag/ }).hover();
    await page.locator('.ctx-submenu .ctx-item:visible', { hasText: 'Orange' }).click();
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="8"] .mail-flag')).toHaveAttribute('title', 'Flagged (Orange)');
    await expect.poll(() => patches.at(-1)).toEqual(['/message/8', { flag: 'orange' }]);

    // Reader: Flag button shows the colour and opens the colour menu; `s` toggles
    await page.locator('#mailView .mv-msg[data-mv-msg="7"]').click();
    const flagBtn = page.locator('#mailViewReaderActions [data-mv-act="flag"]');
    await expect(flagBtn).toHaveAttribute('aria-label', 'Flagged (Blue)');
    await flagBtn.click();
    await page.locator('#_genericCtxMenu .ctx-item:visible', { hasText: 'Clear flag' }).click();
    await expect(flagBtn).toHaveAttribute('aria-label', 'Flag');
    await expect.poll(() => patches.at(-1)).toEqual(['/message/7', { flag: null }]);
    await page.locator('#mailView .mv-msg[data-mv-msg="7"]').click();
    await page.keyboard.press('s');
    await expect(flagBtn).toHaveAttribute('aria-label', 'Flagged (Red)');
    await expect.poll(() => patches.at(-1)).toEqual(['/message/7', { flag: 'red' }]);
  });

  test('E-T-59 card from an HTML mail: the description keeps the mail formatting as Markdown, attached images embedded', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msg = { id: '7', subject: 'Project kickoff', messageId: '<7@ex.com>', from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: true, flagged: false, flagColor: null };
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX', messages: [msg], flagged: [], flaggedTotal: 0, error: null }] }));
    // 1×1 PNG served for the mail's image attachments (the dialog preview loads them from the mail)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const attachmentLoads = [];
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
      const m = new URL(r.request().url()).pathname.match(/\/message\/7\/attachment\/(\d+)$/);
      if (m) { attachmentLoads.push(m[1]); return r.fulfill({ body: png, contentType: 'image/png' }); }
      if (new URL(r.request().url()).pathname.endsWith('/message/7')) return r.fulfill({ json: { ...msg, body: 'plain fallback',
        attachments: [{ part: '2', name: 'PastedGraphic-1.png', type: 'image/png', size: 10, cid: 'pg1@ex.com' },
                      { part: '3', name: 'photo.jpg', type: 'image/jpeg', size: 10 }],
        bodyHtml: '<html><head><style>p{}</style></head><body><p>Hi <b>team</b>,</p><ul><li>Scope</li><li>Dates</li></ul>' +
          '<p>Details: <a href="https://ex.com/plan">the plan</a></p><img src="cid:pg1@ex.com"><img src="https://t.ex.com/p.gif" width="1" height="1"></body></html>' } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true })));
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="attention"] .today-mail-row[data-msg-id="7"]').click({ button: 'right' });
    await page.locator('#mailCtxCreateCardWrap').click();
    await expect(page.locator('#modal')).toBeVisible();
    await expect.poll(() => page.locator('#cardDesc').inputValue()).toContain('Hi **team**,');
    const desc = await page.locator('#cardDesc').inputValue();
    expect(desc).toContain('**From:** Jane <jane@ex.com>');
    expect(desc).toContain('---\n\nHi **team**,\n\n- Scope\n- Dates\n\nDetails: [the plan](https://ex.com/plan)\n\n' +
      '![PastedGraphic-1.png](attachment:PastedGraphic-1.png)\n\n![photo.jpg](attachment:photo.jpg)');
    expect(desc).not.toContain('p.gif');
    // The preview shows both images right away (no board chosen yet — nothing on the card so far)
    const imgs = page.locator('#modal img[alt="PastedGraphic-1.png"], #modal img[alt="photo.jpg"]');
    await expect(imgs).toHaveCount(2);
    await expect.poll(() => imgs.evaluateAll(els => els.map(e => e.src.startsWith('blob:') && e.naturalWidth > 0))).toEqual([true, true]);
    expect(attachmentLoads.sort()).toEqual(['2', '3']);
  });

  test('E-T-89 Needs attention: draft mails below unread mails (recipient, count, no swipe); a click continues the draft in the mail view', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msg = (id, subject, extra = {}) => ({ id, subject, messageId: `<${id}@ex.com>`, from: 'Me <me@ex.com>', to: 'Bob <bob@ex.com>',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: false, flagged: false, flagColor: null, ...extra });
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX',
      messages: [msg('5', 'Budget question', { unread: true, from: 'Jane <jane@ex.com>', to: 'me@ex.com' })], flagged: [], flaggedTotal: 0,
      draftsFolder: 'Entwürfe', drafts: [msg('9', 'Offer draft', { date: '2026-11-03T10:00:00.000Z' }), msg('8', '', { to: '' })], draftsTotal: 2, error: null }] }));
    const requested = [];
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-o', '');
      requested.push(`${r.request().method()} ${p}?${url.searchParams.get('folder') || ''}`);
      if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
      if (p === '/folders') return r.fulfill({ json: { folders: [
        { path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 1, unseen: 1 },
        { path: 'Entwürfe', name: 'Entwürfe', delimiter: '/', parent: '', specialUse: '\\Drafts', messages: 2, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/message/9') return r.fulfill({ json: { ...msg('9', 'Offer draft'), draft: true, body: 'Dear Bob', bodyHtml: '', attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true, drafts: true })));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="attention"]');
    // Order: unread mails, then drafts
    await expect(tile.locator('details.today-att').evaluateAll(ds => ds.map(d => d.dataset.key).slice(0, 2))).resolves.toEqual(['mail', 'drafts']);
    const drafts = tile.locator('details.today-att[data-key="drafts"]');
    await expect(drafts.locator('summary')).toContainText('2');
    await expect(drafts.locator('summary')).toContainText('draft mails');
    const rows = drafts.locator('.today-mail-row[data-draft]');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Offer draft');
    await expect(rows.nth(0)).toContainText('To: Bob');
    await expect(rows.nth(1)).toContainText('(no subject)');
    await expect(rows.nth(1)).toContainText('no recipient');
    await expect(drafts.locator('.today-swipe')).toHaveCount(0);   // swipe actions act on the account folder
    await expect(rows.nth(0)).toHaveAttribute('data-folder', 'Entwürfe');

    // Click: the mail view opens with the draft in the compose form
    await rows.nth(0).click();
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#mailViewReader [name="subject"]')).toHaveValue('Offer draft');
    expect(requested).toContain('GET /message/9?Entwürfe');
    await expect(page.locator('#dashboardDetail')).toBeHidden();
  });

  test('E-T-90 emoji picker in the card / note description toolbars: inserts at the cursor, recent list shared, Escape closes only the picker', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'attention', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', { ...BOARD_TODAY, notes: { schemaVersion: 2, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes', description: 'Notes' }] } }, state);
    await page.addInitScript(() => localStorage.removeItem('mail-emoji-recent'));
    await page.goto('/today');
    const descOf = (id) => page.evaluate((id) => getEditorValue(id), id);

    // Card: type, pick an emoji — inserted at the cursor, editor keeps the focus
    await page.evaluate(() => _todayEditCard('e2e-today', 'id-due1'));
    await expect(page.locator('#modal .modal')).toBeVisible();
    await page.evaluate(() => setEditorValue('cardDesc', 'Hello world'));
    await page.evaluate(() => applyEditorFormat('cardDesc', 'insert', ''));   // activate the editor
    await page.locator('#cardDesc-mount .cm-content').click();
    await page.keyboard.press('End');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');   // cursor after "Hello"
    const toggle = page.locator('#cardDescToolbar [data-emoji-toggle]');
    const pop = page.locator('#cardDescToolbar .mv-emoji-pop');
    await toggle.click();
    await expect(pop).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // Right-aligned with the button
    const [pr, br] = await Promise.all([pop.boundingBox(), toggle.boundingBox()]);
    expect(Math.round(pr.x + pr.width)).toBe(Math.round(br.x + br.width));
    await pop.locator('[data-mv-emoji="🎉"]').count().then(async n => { if (!n) await pop.locator('[data-mv-emoji-tab="Activities"]').click(); });
    await pop.locator('[data-mv-emoji="🎉"]').click();
    await expect(pop).toBeHidden();
    expect(await descOf('cardDesc')).toBe('Hello🎉 world');
    await expect(page.locator('#cardDesc-mount .cm-content')).toBeFocused();
    // Escape closes the picker, not the dialog
    await toggle.click();
    await expect(pop).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    await expect(page.locator('#modal')).toBeVisible();
    await page.evaluate(() => { document.getElementById('modal').style.display = 'none'; });

    // Note page: the same picker, the recent list now starts with the emoji used above
    await page.evaluate(() => _todayEditNote('e2e-today', 'n-abc1'));
    await expect(page.locator('#noteModal .modal')).toBeVisible();
    await page.evaluate(() => applyEditorFormat('notePageDesc', 'insert', ''));
    await page.locator('#notePageDesc-mount .cm-content').click();
    await page.keyboard.press('Control+End');
    const npop = page.locator('#noteDescToolbar .mv-emoji-pop');
    await page.locator('#noteDescToolbar [data-emoji-toggle]').click();
    await npop.locator('[data-mv-emoji-tab="Recent"]').click();   // the picker remembers the last category (Activities)
    await expect(npop.locator('.mv-emoji-grid button').first()).toHaveAttribute('data-mv-emoji', '🎉');
    await npop.locator('.mv-emoji-grid [data-mv-emoji="🎉"]').click();
    expect(await descOf('notePageDesc')).toBe('Notes🎉');
    // Outside click closes it
    await page.locator('#noteDescToolbar [data-emoji-toggle]').click();
    await expect(npop).toBeVisible();
    await page.locator('#notePageTitle').click();
    await expect(npop).toBeHidden();
  });

  test('E-T-91 re-login (session expired) with the mail / calendar view open: only the view shows, Today is wired once', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [{ id: 'ca-e2e', label: 'Work', type: 'caldav', color: '#7c6af7' }], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example' } }] } }));
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    // the login form's success path (settings.js tryLogin): login hidden, afterAuth, dialogs back
    const relogin = () => page.evaluate(async () => {
      handleSessionExpired();
      document.getElementById('loginBackdrop').style.display = 'none';
      await afterAuth();
      afterLoginRestore();
    });
    for (const [open, view] of [[() => _todayOpenMail('ma-o'), '#mailView'], [() => _todayOpenCal('week'), '#calView']]) {
      await page.goto('/today');
      await expect(page.locator('#today')).toBeVisible();
      await page.evaluate(`(${open})()`);
      await expect(page.locator(view)).toBeVisible();
      await expect(page.locator('#today')).toBeHidden();
      await relogin();
      await expect(page.locator(view)).toBeVisible();
      await expect(page.locator('#today')).toBeHidden();
      // the dashboard icon returns to Today — once (a second listener would close / reopen again)
      await page.click('#todayBtn');
      await expect(page.locator(view)).toBeHidden();
      await expect(page.locator('#today')).toBeVisible();
      expect(await page.evaluate(() => [location.search.includes('mail='), location.search.includes('cal=')])).toEqual([false, false]);
    }
  });

  test('E-T-92 new-mail check: first check right after loading, every 5 s, at once when the page is visible again; also on a board page with the mail view open', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    const msg = (id, subject) => ({ id, subject, messageId: `<${id}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: true, flagged: false, flagColor: null });
    const mail = { list: [msg('1', 'First mail')], sig: 's1' };
    const checks = [];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX',
      messages: mail.list, flagged: [], flaggedTotal: 0, drafts: [], draftsTotal: 0, error: null }] }));
    await page.route(/\/api\/dashboard\/mail-check/, r => {
      const u = new URL(r.request().url());
      checks.push({ t: Date.now(), view: u.searchParams.get('view') });
      return r.fulfill({ json: { 'ma-o': mail.sig, ...(u.searchParams.get('view') ? { view: mail.sig } : {}) } });
    });
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: mail.list.length, unseen: mail.list.length }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: mail.list, total: mail.list.length, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true })));
    const t0 = Date.now();
    await page.goto('/today');
    const rows = page.locator('.today-tile[data-tile="attention"] .today-mail-row');
    await expect(rows).toHaveCount(1);
    // First check right away (the baseline), not after one interval
    await expect.poll(() => checks.length).toBeGreaterThan(0);
    expect(checks[0].t - t0).toBeLessThan(4000);

    // New mail: shows with the next tick (≤ 5 s + reload)
    mail.list = [msg('2', 'Second mail'), ...mail.list]; mail.sig = 's2';
    const tNew = Date.now();
    await expect(rows).toHaveCount(2, { timeout: 8000 });
    expect(Date.now() - tNew).toBeLessThan(7000);
    await expect(rows.first()).toContainText('Second mail');

    // Back in the window (focus / visible again): checked at once, no waiting for the tick
    await expect.poll(() => checks.length, { timeout: 7000 }).toBeGreaterThan(checks.length);   // a tick just ran
    mail.list = [msg('3', 'Third mail'), ...mail.list]; mail.sig = 's3';
    const tFocus = Date.now();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(rows).toHaveCount(3, { timeout: 8000 });
    expect(Date.now() - tFocus).toBeLessThan(2500);

    // Board page, mail view open over it: the view's folder is checked too and its list follows
    await page.goto('/board/e2e-today?mail=ma-o&folder=INBOX');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect.poll(() => checks.some(c => c.view === 'ma-o')).toBe(true);
    mail.list = [msg('4', 'Fourth mail'), ...mail.list]; mail.sig = 's4';
    await expect(page.locator('#mailView')).not.toContainText('Fourth mail');
    const tBoard = Date.now();
    await expect(page.locator('#mailView')).toContainText('Fourth mail', { timeout: 8000 });
    expect(Date.now() - tBoard).toBeLessThan(7000);
  });

  test('E-T-46 Needs attention mail: detail header icon opens the mail view; context menu Open / Reply / Forward, no webmail', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msg = (id, subject, extra = {}) => ({ id, subject, messageId: `<${id}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: true, flagged: false, flagColor: null, ...extra });
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', webInterfaceUrl: 'https://webmail.example/', smtp: { host: 'smtp.example' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'Work/In', webInterfaceUrl: 'https://webmail.example/',
      messages: [msg('5', 'Budget question')], flagged: [], flaggedTotal: 0, error: null }] }));
    const requested = [];
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-o', '');
      requested.push(`${r.request().method()} ${p}?${url.searchParams.get('folder') || ''}`);
      if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'Work/In', name: 'In', delimiter: '/', parent: '', specialUse: null, messages: 1, unseen: 1 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [msg('5', 'Budget question')], total: 1, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/message/5') return r.fulfill({ json: { ...msg('5', 'Budget question'), body: 'Can we talk?', bodyHtml: '', attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true })));
    await page.goto('/today');
    const row = page.locator('.today-tile[data-tile="attention"] .today-mail-row[data-msg-id="5"]');

    // Detail panel: no webmail link, the edit icon opens the mail in the mail view
    await row.click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Budget question');
    await expect(page.locator('#dashboardDetailWebUrl')).toHaveCount(0);
    const edit = page.locator('#dashboardDetailEditBtn');
    await expect(edit).toBeVisible();
    await expect(edit).toHaveAttribute('title', 'Open in mail view');
    await expect(edit).toHaveAttribute('href', /\/today\?mail=ma-o&folder=Work%2FIn&mid=%3C5%40ex\.com%3E/);
    await edit.click();
    await expect(page.locator('#dashboardDetail')).toBeHidden();
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#mailViewReader .mv-subject')).toHaveText('Budget question');
    expect(requested).toContain('GET /message/5?Work/In');
    await page.click('#mailViewClose');
    await expect(page.locator('#mailView')).toBeHidden();

    // Context menu: Open / Reply / Forward, no "Open webmail"
    await row.click({ button: 'right' });
    const menu = page.locator('#mailContextMenu');
    await expect(menu.locator('.ctx-item', { hasText: 'webmail' })).toHaveCount(0);
    await expect(page.locator('#mailCtxOpen')).toBeVisible();
    await page.click('#mailCtxReply');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#mailViewReader .mv-compose .mv-subject')).toHaveText('Reply');
    await expect(page.locator('#mailViewReader [name="subject"]')).toHaveValue('Re: Budget question');
    await page.click('#mailViewClose');
    await expect(page.locator('#mailView')).toBeHidden();
    await row.click({ button: 'right' });
    await page.click('#mailCtxForward');
    await expect(page.locator('#mailViewReader .mv-compose .mv-subject')).toHaveText('Forward');
    await expect(page.locator('#mailViewReader [name="subject"]')).toHaveValue(/Budget question/);
  });

  test('E-T-60 compose: toolbar and Send row always in sight, the editor scrolls; fields fold to one line for long messages', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the original message`).join('\n');
    const msg = { id: '5', subject: 'Budget question', messageId: '<5@ex.com>', from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: true, flagged: false, flagColor: null };
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example', fromAddress: 'me@ex.com' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX', messages: [msg], flagged: [], flaggedTotal: 0, error: null }] }));
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: null, messages: 1, unseen: 1 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [msg], total: 1, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/message/5') return r.fulfill({ json: { ...msg, body: long, bodyHtml: '', attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true })));
    await page.goto('/today');

    const reader = page.locator('#mailViewReader');
    const form = reader.locator('.mv-compose');
    // Toolbar and Send row inside the visible reader pane; the editor is the scroller
    const inSight = async () => {
      const r = await reader.boundingBox();
      for (const sel of ['.mv-toolbar', '.mv-compose-foot']) {
        const b = await form.locator(sel).boundingBox();
        expect(b.y, sel).toBeGreaterThanOrEqual(r.y - 1);
        expect(b.y + b.height, sel).toBeLessThanOrEqual(r.y + r.height + 1);
      }
      expect(await reader.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    };

    // Reply to a long mail: the quote overflows → fields folded to a one-line summary
    await page.locator('.today-tile[data-tile="attention"] .today-mail-row[data-msg-id="5"]').click({ button: 'right' });
    await page.click('#mailCtxReply');
    await expect(form.locator('.mv-subject')).toHaveText('Reply');
    await expect(form).toHaveClass(/mv-compose--folded/);
    await expect(form.locator('.mv-compose-fields')).toBeHidden();
    const summary = form.locator('.mv-compose-summary');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('To');
    await expect(summary).toContainText('jane@ex.com');
    await expect(summary).toContainText('Re: Budget question');
    expect((await summary.boundingBox()).height).toBeLessThan(40);   // one line
    await inSight();
    expect(await form.locator('.mv-editor').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);

    // Summary click opens the fields (focus in To); back in the message they fold again
    await summary.click();
    await expect(form.locator('.mv-compose-fields')).toBeVisible();
    await expect(form.locator('[name="to"]')).toBeFocused();
    await inSight();
    await form.locator('.mv-editor').click();
    await expect(form).toHaveClass(/mv-compose--folded/);

    // New message: short → fields shown; a long text folds them, the toolbar / Send row stay in sight
    await page.evaluate(() => _mvOpenCompose('new'));
    await expect(form.locator('.mv-subject')).toHaveText('New message');
    await expect(form.locator('.mv-compose-fields')).toBeVisible();
    await form.locator('.mv-editor').click();
    await expect(form).not.toHaveClass(/mv-compose--folded/);
    await page.keyboard.type('Hello\n'.repeat(60));
    await expect(form).toHaveClass(/mv-compose--folded/);
    await inSight();

    // Phone: same rules in the full-width reader pane
    await page.setViewportSize({ width: 390, height: 760 });
    await expect(form).toHaveClass(/mv-compose--folded/);
    await inSight();
  });

  test('E-T-61 a written mail looks the same in the editor and in the reader: line distance, inline styles in the sent HTML', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    let sent = null;
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example', fromAddress: 'me@ex.com' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX', messages: [], flagged: [], flaggedTotal: 0, error: null }] }));
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (p === '/send') {
        sent = JSON.parse(r.request().postDataBuffer().toString('utf8').match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/)[1]);
        return r.fulfill({ json: { ok: true, messageId: '<x@ex.com>' } });
      }
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: null, messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    // Line metrics of the three typed lines (init script: the app's CSP forbids eval in page.evaluate)
    await page.addInitScript(() => {
      window.__lineMetrics = (doc, root) => {
        const ps = [...root.querySelectorAll('p')].filter(p => /line$/.test(p.textContent.trim()));
        const a = ps[0].getBoundingClientRect(), c = ps[2].getBoundingClientRect();
        const cs = doc.defaultView.getComputedStyle(ps[0]);
        return { count: ps.length, dist: Math.round(c.top - a.top), fontSize: cs.fontSize, lineHeight: cs.lineHeight };
      };
    });
    await page.goto('/today?mail=ma-o');
    await expect(page.locator('#mailView')).toBeVisible();
    await page.waitForFunction(() => _mvAccounts.length > 0);   // accounts load asynchronously
    await page.evaluate(() => _mvOpenCompose('new'));
    const form = page.locator('#mailViewReader .mv-compose');
    await form.locator('[name="to"]').fill('bob@ex.com');
    await form.locator('[name="subject"]').fill('Spacing');
    await form.locator('.mv-editor').click();
    await page.keyboard.type('First line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Third line');
    // Distance first → third line and line height in the editor
    const inEditor = await form.locator('.mv-editor').evaluate(el => window.__lineMetrics(document, el));
    expect(inEditor.count).toBe(3);

    await form.locator('.mv-send').click();
    await expect.poll(() => sent).not.toBeNull();
    expect(sent.html).toMatch(/^<div style="font-family:[^"]*font-size:14px;line-height:1\.6">/);
    expect(sent.html).toContain('<p style="margin:0">First line</p>');

    // The sent HTML in the reader's iframe (same renderer as the mail view)
    const inReader = await page.evaluate(async ({ html }) => {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:0;top:0;width:600px;z-index:99999;background:#fff';
      document.body.appendChild(box);
      await _renderMailBody(box, { id: 'x', from: 'me@ex.com', bodyHtml: html, body: '' });
      for (let i = 0; i < 50 && !box.querySelector('iframe'); i++) await new Promise(r => setTimeout(r, 50));
      const iframe = box.querySelector('iframe');
      await new Promise(res => (iframe.contentDocument?.readyState === 'complete' && iframe.contentDocument.body?.childElementCount ? res() : iframe.addEventListener('load', res)));
      return window.__lineMetrics(iframe.contentDocument, iframe.contentDocument.body);
    }, { html: sent.html });
    expect(inReader).toEqual(inEditor);
  });

  test('E-T-62 compose toolbar: font, size and colour on the selection and at the caret; sent as inline styles', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    let sent = null;
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example', fromAddress: 'me@ex.com' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX', messages: [], flagged: [], flaggedTotal: 0, error: null }] }));
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (p === '/send') {
        sent = JSON.parse(r.request().postDataBuffer().toString('utf8').match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/)[1]);
        return r.fulfill({ json: { ok: true, messageId: '<x@ex.com>' } });
      }
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: null, messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    await page.goto('/today?mail=ma-o');
    await expect(page.locator('#mailView')).toBeVisible();
    await page.waitForFunction(() => _mvAccounts.length > 0);   // accounts load asynchronously
    await page.evaluate(() => _mvOpenCompose('new'));
    const form = page.locator('#mailViewReader .mv-compose');
    const editor = form.locator('.mv-editor');
    await form.locator('[name="to"]').fill('bob@ex.com');
    await form.locator('[name="subject"]').fill('Fonts');
    await editor.click();
    await page.keyboard.type('Hello world');
    // Select "world"
    await page.keyboard.down('Shift');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    const pick = async (kind, value) => {
      await form.locator(`[data-mv-fmt-toggle="${kind}"]`).click();
      const pop = form.locator(`.mv-fmt-pop--${kind}`);
      await expect(pop).toBeVisible();
      await pop.locator(`[data-mv-fmt="${kind}"][data-value="${value}"]`).click();
      await expect(pop).toBeHidden();
    };
    const styleOf = text => editor.evaluate((el, t) => {
      const node = [...el.querySelectorAll('span')].find(sp => sp.textContent.replace(/​/g, '') === t);
      if (!node) return null;
      const cs = getComputedStyle(node);
      return { color: cs.color, size: cs.fontSize, face: cs.fontFamily };
    }, text);
    const selected = () => page.evaluate(() => getSelection().toString());

    await pick('color', '#d0021b');
    expect(await selected()).toBe('world');            // the selection survives
    await pick('face', 'Georgia,serif');
    await pick('size', '24px');
    expect(await selected()).toBe('world');
    expect(await styleOf('world')).toEqual({ color: 'rgb(208, 2, 27)', size: '24px', face: 'Georgia, serif' });
    // One span for all three, no <font> left
    expect(await editor.evaluate(el => el.querySelectorAll('font').length)).toBe(0);

    // Colour back to Default: removed again
    await pick('color', '');
    expect(await editor.evaluate(el => [...el.querySelectorAll('span')].some(sp => sp.style.color))).toBe(false);

    // Caret only: the size applies to what is typed next
    await page.keyboard.press('End');
    await pick('size', '18px');
    await page.keyboard.type(' big');
    expect((await styleOf(' big'))?.size).toBe('18px');

    await form.locator('.mv-send').click();
    await expect.poll(() => sent).not.toBeNull();
    // " big" was typed at the end of "world": nested in its span (Georgia inherited), own size
    expect(sent.html).toContain('Hello <span style="font-family: Georgia, serif; font-size: 24px;">world<span style="font-size: 18px;"> big</span></span>');
    expect(sent.html).not.toContain('​');
    expect(sent.html).not.toMatch(/background-color|rgb\(1, 2, 3\)/);
    expect(sent.text).toBe('Hello world big');
  });

  test('E-T-63 test instance: "[TEST] " before every page title, also after the frontend changes it; version in the label', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/today');
    test.skip(!(await page.locator('meta[name="test-instance"]').count()), 'server not started with TEST_INSTANCE=1');
    await expect(page.locator('.test-instance-label')).toBeVisible();
    // App version in the label, not on small screens
    const version = require('../../package.json').version;
    await expect(page.locator('.test-instance-label')).toHaveText(`Test v${version}`);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.locator('.test-instance-version')).toBeHidden();
    expect(await page.locator('.test-instance-label').evaluate(el => el.innerText)).toBe('TEST');
    await page.setViewportSize({ width: 1300, height: 900 });
    await expect(page).toHaveTitle('[TEST] jc://today/');
    await page.evaluate(() => { document.title = 'Changed'; });
    await expect(page).toHaveTitle('[TEST] Changed');
    await page.goto('/board/e2e-today');
    await expect(page.locator('.column')).toHaveCount(1);
    await expect(page).toHaveTitle('[TEST] jc://e2e-today/');
    // Card dialog title, then back
    await page.locator('.card', { hasText: 'Send offer' }).click();
    await expect(page).toHaveTitle('[TEST] e2e-today - Send offer (card)');
  });

  test('E-T-72 mail view drag & drop: dragged rows dimmed, drag image = row copy at 50 % (count for a selection), folders too', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msgs = [1, 2, 3].map(i => ({ id: String(i), subject: `Mail ${i}`, messageId: `<${i}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: new Date(Date.UTC(2026, 0, i)).toISOString(), size: 500, unread: false, flagged: false, flagColor: null }));
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-d', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-d/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-d', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 3, unseen: 0 },
        { path: 'Archive', name: 'Archive', delimiter: '/', parent: '', specialUse: null, messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [...msgs].reverse(), total: 3, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p.startsWith('/message/')) return r.fulfill({ json: { ...msgs.find(m => m.id === p.split('/')[2]), body: 'Hello', bodyHtml: '', attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.goto('/today?mail=ma-d&folder=INBOX');
    await expect(page.locator('#mailViewList .mv-msg')).toHaveCount(3);
    await page.locator('.mv-msg[data-mv-msg="3"]').click();
    await page.locator('.mv-msg[data-mv-msg="2"]').click({ modifiers: ['Control'] });

    const drag = sel => page.evaluate(sel => {
      const dt = new DataTransfer();
      let img = null;
      dt.setDragImage = el => { img = { cls: el.className, opacity: getComputedStyle(el.querySelector('.mv-msg, .mv-folder')).opacity, bg: getComputedStyle(el).backgroundColor, rows: el.querySelectorAll('.mv-msg, .mv-folder').length,
        count: el.querySelector('.mv-drag-count')?.textContent || null, inDom: el.isConnected }; };
      document.querySelector(sel).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return { img, dimmed: [...document.querySelectorAll('.mv-dragging')].map(el => el.dataset.mvMsg || el.dataset.mvFolder) };
    }, sel);
    // Selection of two: both rows dimmed, drag image = the grabbed row + "2 messages", 50 %
    const sel = await drag('.mv-msg[data-mv-msg="2"]');
    expect(sel.dimmed.sort()).toEqual(['2', '3']);
    expect(sel.img).toMatchObject({ opacity: '0.5', rows: 1, count: '2 messages', inDom: true });
    expect(sel.img.cls).toContain('mv-drag-image');
    expect(sel.img.bg).toMatch(/0\.5\)$/);   // half-transparent background
    await page.evaluate(() => document.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
    await expect(page.locator('.mv-dragging')).toHaveCount(0);
    await expect(page.locator('.mv-drag-image')).toHaveCount(0);   // removed after the snapshot

    // A row outside the selection: only that one, no count
    const one = await drag('.mv-msg[data-mv-msg="1"]');
    expect(one.dimmed).toEqual(['1']);
    expect(one.img).toMatchObject({ opacity: '0.5', count: null });
    await page.evaluate(() => document.dispatchEvent(new DragEvent('dragend', { bubbles: true })));

    // Folders
    const folder = await drag('.mv-folder[draggable="true"][data-mv-folder="Archive"]');
    expect(folder.dimmed).toEqual(['Archive']);
    expect(folder.img).toMatchObject({ opacity: '0.5', rows: 1 });
    await page.evaluate(() => document.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
    await expect(page.locator('.mv-dragging')).toHaveCount(0);
  });

  test('E-T-73 drafts: autosave while writing (replaces the previous one), saved when leaving without a question, reply hint → Continue → Send deletes it; Discard deletes', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const orig = { id: '5', subject: 'Plan', messageId: '<plan@ex.com>', from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-01-05T10:00:00.000Z', size: 500, unread: false, flagged: false, flagColor: null };
    const other = { ...orig, id: '6', subject: 'Other', messageId: '<other@ex.com>' };
    const drafts = [], deletes = [], sends = [];
    let draftList = [];   // what GET …/drafts answers
    const form = req => JSON.parse(req.postDataBuffer().toString('utf8').match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/)[1]);
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-r', label: 'Work', color: '#0a0', smtp: { host: 'smtp.example', fromAddress: 'me@ex.com' } }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-r/**', r => {
      const req = r.request(), url = new URL(req.url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-r', '');
      if (p === '/draft' && req.method() === 'POST') { drafts.push(form(req)); return r.fulfill({ json: { ok: true, uid: String(30 + drafts.length), folder: 'Drafts', attachments: [] } }); }
      if (p.startsWith('/draft/') && req.method() === 'DELETE') { deletes.push(p.split('/')[2]); return r.fulfill({ json: { ok: true, deleted: true } }); }
      if (p === '/send') { sends.push(form(req)); return r.fulfill({ json: { ok: true, messageId: '<sent@ex.com>' } }); }
      if (p === '/drafts') return r.fulfill({ json: { folder: 'Drafts', drafts: url.searchParams.get('inReplyTo') === '<plan@ex.com>' ? draftList : [] } });
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 2, unseen: 0 },
        { path: 'Drafts', name: 'Drafts', delimiter: '/', parent: '', specialUse: '\\Drafts', messages: 0, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [other, orig], total: 2, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/message/31' || p === '/message/32') return r.fulfill({ json: { id: p.split('/')[2], subject: 'Re: Plan', from: 'me@ex.com', to: 'jane@ex.com', cc: '', bcc: 'boss@ex.com',
        inReplyTo: '<plan@ex.com>', references: ['<plan@ex.com>'], draft: true, bodyHtml: '<div style="font-family:system-ui;font-size:14px"><p>Half written</p></div>', body: 'Half written', attachments: [] } });
      if (p.startsWith('/message/')) { const m = [orig, other].find(x => x.id === p.split('/')[2]); return r.fulfill({ json: { ...m, body: 'Hello', bodyHtml: '', attachments: [] } }); }
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.clock.install();
    await page.goto('/today?mail=ma-r&folder=INBOX');
    await page.locator('.mv-msg[data-mv-msg="5"]').click();
    await expect(page.locator('#mailViewReader')).toContainText('Hello');
    await expect(page.locator('#mailViewReader .mv-draft-hint')).toBeHidden();   // no draft reply yet

    // Reply: nothing saved until something is written, then 3 s after the last change
    await page.locator('[data-mv-act="reply"]').click();
    const editor = page.locator('#mailViewReader .mv-editor');
    await page.clock.runFor(5000);
    expect(drafts).toHaveLength(0);
    await editor.pressSequentially('Half');
    await page.clock.runFor(1000);
    expect(drafts).toHaveLength(0);
    await page.clock.runFor(3000);
    await expect.poll(() => drafts.length).toBe(1);
    expect(drafts[0]).toMatchObject({ to: 'Jane <jane@ex.com>', inReplyTo: '<plan@ex.com>', replyUid: '5', replyFolder: 'INBOX' });
    expect(drafts[0].html).toContain('Half');
    expect(drafts[0].draftUid).toBeUndefined();
    await expect(page.locator('.mv-compose-status')).toContainText('Draft saved');
    // Next save replaces it
    await editor.pressSequentially(' written');
    await page.clock.runFor(3500);
    await expect.poll(() => drafts.length).toBe(2);
    expect(drafts[1]).toMatchObject({ draftUid: '31', draftFolder: 'Drafts' });

    // Leaving the form: unsaved changes are saved right away, no question
    await editor.pressSequentially('!');
    await page.locator('.mv-msg[data-mv-msg="6"]').click();
    await expect.poll(() => drafts.length).toBe(3);
    expect(drafts[2].draftUid).toBe('32');
    await expect(page.locator('#dialogMsg')).toBeHidden();
    await expect(page.locator('#mailViewReader .mv-subject')).toHaveText('Other');

    // Back on the original: hint → Continue opens the draft (body, Bcc, reply); Send continues and deletes it
    draftList = [{ id: '32', subject: 'Re: Plan', date: '2026-01-06T09:30:00.000Z' }];
    await page.locator('.mv-msg[data-mv-msg="5"]').click();
    const hint = page.locator('#mailViewReader .mv-draft-hint');
    await expect(hint).toContainText('You started a reply to this message');
    await hint.locator('[data-mv-draft-continue]').click();
    await expect(page.locator('#mailViewReader .mv-subject')).toContainText('Reply');
    await expect(editor).toHaveText('Half written');
    await expect(page.locator('#mailViewReader [name="bcc"]')).toHaveValue('boss@ex.com');
    await page.locator('#mailViewReader .mv-send').click();
    await expect.poll(() => sends.length).toBe(1);
    expect(sends[0]).toMatchObject({ to: 'jane@ex.com', bcc: 'boss@ex.com', replyUid: '5', draftUid: '32', draftFolder: 'Drafts', inReplyTo: '<plan@ex.com>' });

    // Discard of a saved draft: asks, then deletes it
    draftList = [{ id: '31', subject: 'Re: Plan', date: '' }];
    await page.locator('.mv-msg[data-mv-msg="6"]').click();
    await page.locator('.mv-msg[data-mv-msg="5"]').click();
    await page.locator('#mailViewReader [data-mv-draft-continue]').click();
    await expect(editor).toHaveText('Half written');
    await page.locator('#mailViewReader [data-mv-discard]').click();
    await expect(page.locator('#dialogMsg')).toContainText('saved draft is deleted');
    await page.locator('#dialogOkBtn').click();
    await expect.poll(() => deletes).toEqual(['31']);

    // Closing the view while writing: saved as a draft, no question
    await page.locator('[data-mv-act="reply"]').click();
    await editor.pressSequentially('Later');
    const before = drafts.length;
    await page.evaluate(() => closeMailView());
    await expect.poll(() => drafts.length).toBe(before + 1);
    expect(drafts.at(-1).html).toContain('Later');
  });

  test('E-T-65 mail list: Load all (kept across search / filters, reset by a folder switch), sort & filter popup, Ctrl+A, Home / End, read only after 5 s alone', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msgs = Array.from({ length: 120 }, (_, i) => ({ id: String(i + 1), subject: `Mail ${i + 1}`, messageId: `<${i + 1}@ex.com>`,
      from: 'Jane <jane@ex.com>', to: 'me@ex.com', date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), size: 500,
      unread: true, flagged: false, flagColor: null, hasAttachments: i % 10 === 0, duplicate: (i + 1) % 40 === 0 }));
    const lists = [], patches = [];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-l', label: 'Work', color: '#0a0' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-l/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-l', '');
      if (r.request().method() === 'PATCH') { patches.push([p, r.request().postDataJSON()]); return r.fulfill({ json: { ok: true } }); }
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 120, unseen: 120 },
        { path: 'Archive', name: 'Archive', delimiter: '/', parent: '', specialUse: null, messages: 120, unseen: 0 }] } });
      if (p === '/messages') {
        const q = url.searchParams;
        lists.push(Object.fromEntries(q));
        let list = [...msgs].reverse();
        if (q.get('sort') === 'date-asc') list.reverse();
        if (q.get('attachments') === '1') list = list.filter(m => m.hasAttachments);
        if (q.get('duplicates') === '1') list = list.filter(m => m.duplicate);
        const page = +q.get('page') || 0;
        const slice = list.slice(page * 50, q.get('all') === '1' ? undefined : (page + 1) * 50);
        return r.fulfill({ json: { messages: slice, total: list.length, page, pageSize: 50 } });
      }
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p.startsWith('/message/')) {
        const m = msgs.find(x => x.id === p.split('/')[2]);
        return r.fulfill({ json: { ...m, body: 'Hello', bodyHtml: '', attachments: [] } });
      }
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.clock.install();
    await page.goto('/today?mail=ma-l&folder=INBOX');
    const rows = page.locator('#mailViewList .mv-msg');
    await expect(rows).toHaveCount(50);

    // Load more / Load all
    await expect(page.locator('[data-mv-more]')).toHaveText('Load more (50)');
    await expect(page.locator('#mailViewCount')).toHaveText('120 messages · 50 loaded');
    await page.locator('[data-mv-all]').click();
    await expect(rows).toHaveCount(120);
    expect(lists.at(-1)).toMatchObject({ page: '1', all: '1' });
    await expect(page.locator('[data-mv-more], [data-mv-all]')).toHaveCount(0);

    // Read only after 5 s as the only open message
    await page.locator('.mv-msg[data-mv-msg="120"]').click();
    await expect(page.locator('#mailViewReader')).toContainText('Hello');
    await page.clock.runFor(4000);
    expect(patches).toEqual([]);
    await page.clock.runFor(1500);
    await expect.poll(() => patches).toEqual([['/message/120', { seen: true }]]);
    // Moving on within 5 s leaves it unread
    await page.locator('.mv-msg[data-mv-msg="119"]').click();
    await page.clock.runFor(2000);
    await page.keyboard.press('ArrowDown');   // → 118
    await page.clock.runFor(3500);
    expect(patches).toHaveLength(1);
    // Ctrl+A selects every listed message, none of them is marked read
    await page.keyboard.press('Control+a');
    await expect(page.locator('#mailViewList .mv-msg.selected')).toHaveCount(120);
    await expect(page.locator('#mailViewCount')).toHaveText('120 messages · 120 selected');
    await page.clock.runFor(6000);
    expect(patches).toHaveLength(1);
    // Ctrl+click adds a second message: the pending read is dropped
    await page.locator('.mv-msg[data-mv-msg="110"]').click();
    await page.locator('.mv-msg[data-mv-msg="109"]').click({ modifiers: ['Control'] });
    await page.clock.runFor(6000);
    expect(patches).toHaveLength(1);
    // Home / End open the first / last message of the list
    await page.keyboard.press('End');
    await expect(page.locator('#mailViewList .mv-msg.active')).toHaveAttribute('data-mv-msg', '1');
    await page.keyboard.press('Home');
    await expect(page.locator('#mailViewList .mv-msg.active')).toHaveAttribute('data-mv-msg', '120');

    // Load all stays on when the search text changes
    await page.locator('#mailViewSearch').fill('Mail');
    await expect.poll(() => lists.at(-1)).toMatchObject({ q: 'Mail', page: '0', all: '1' });
    await expect(rows).toHaveCount(120);
    await page.locator('#mailViewSearch').fill('');
    await expect.poll(() => lists.at(-1).q).toBeUndefined();

    // Sort & filter popup
    const btn = page.locator('#mailViewListOpts'), pop = page.locator('#mailViewListOptsPop');
    await btn.click();
    await expect(pop).toBeVisible();
    await expect(pop.getByLabel('Load all')).toBeChecked();
    await pop.getByLabel('Oldest first').check();
    await expect.poll(() => lists.at(-1)).toMatchObject({ sort: 'date-asc', all: '1' });
    await expect(rows.first()).toHaveAttribute('data-mv-msg', '1');
    await expect(rows).toHaveCount(120);
    await expect(btn).toHaveClass(/mv-listopts-btn--on/);
    await pop.locator('[data-mv-opts-range]').selectOption('between');
    await expect(pop.locator('[data-mv-opts-to]')).toBeVisible();
    await pop.locator('[data-mv-opts-from]').fill('2026-02-01');
    await pop.locator('[data-mv-opts-to]').fill('2026-02-28');
    await expect.poll(() => lists.at(-1)).toMatchObject({ since: expect.any(String), before: expect.any(String), sort: 'date-asc' });
    await pop.getByLabel('Has attachments').check();
    await expect.poll(() => lists.at(-1).attachments).toBe('1');
    await expect(page.locator('#mailViewCount')).toHaveText(/found/);
    await pop.getByLabel('Is duplicate').check();
    await expect.poll(() => lists.at(-1)).toMatchObject({ duplicates: '1', attachments: '1' });
    await pop.getByLabel('Has attachments').uncheck();
    await pop.locator('[data-mv-opts-range]').selectOption('');
    await expect(rows).toHaveCount(3);   // 40, 80, 120
    // Every hit carries the label, although no original is loaded (server-side `duplicate`)
    await expect(page.locator('#mailViewList .mv-msg .card-duplicate-badge')).toHaveCount(3);
    // Escape closes only the popup
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    await expect(page.locator('#mailView')).toBeVisible();
    await btn.click();
    await pop.locator('[data-mv-opts-reset]').click();
    await expect.poll(() => lists.at(-1)).toEqual({ folder: 'INBOX', page: '0' });
    await expect(btn).not.toHaveClass(/mv-listopts-btn--on/);
    await expect(pop.getByLabel('Load all')).not.toBeChecked();
    await expect(rows).toHaveCount(50);

    // The checkbox loads the rest at once; a folder switch resets it
    await pop.getByLabel('Load all').check();
    await expect.poll(() => lists.at(-1)).toMatchObject({ page: '1', all: '1' });
    await expect(rows).toHaveCount(120);
    await page.keyboard.press('Escape');
    await page.locator('#mailViewFolders .mv-folder[data-mv-folder="Archive"]').click();
    await expect.poll(() => lists.at(-1)).toEqual({ folder: 'Archive', page: '0' });
    await expect(rows).toHaveCount(50);
    await btn.click();
    await expect(pop.getByLabel('Load all')).not.toBeChecked();
  });

  test('E-T-66 ICS attachment → Add to calendar: untrusted sender asks first, trusted does not; dialog prefilled (mail view + detail panel); trusted badge in the list', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const msg = (id, from) => ({ id, subject: `Invitation ${id}`, messageId: `<${id}@ex.com>`, from, to: 'me@ex.com',
      date: '2026-11-15T10:00:00.000Z', size: 900, unread: false, hasAttachments: true });
    const msgs = [msg('1', 'Stranger <x@spam.com>'), msg('2', 'Boss <boss@ex.com>')];
    const event = { uid: 'meet-1', title: 'Kick-off', start: '2026-11-20T09:00:00.000Z', end: '2026-11-20T10:30:00.000Z', allDay: false,
      location: 'Room 4', description: 'Agenda', organizer: 'jane@ex.com', timezone: 'Europe/Berlin', rruleStr: 'FREQ=WEEKLY;COUNT=3' };
    const parsed = [];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: {
      calendarAccounts: [{ id: 'ca-e2e', label: 'Work', type: 'caldav', color: '#7c6af7' }], mailAccounts: [{ id: 'ma-i', label: 'Mail', color: '#0a0' }] } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: ['boss@ex.com'] } }));
    await page.route('**/api/dashboard/mail/ma-i/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-i', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 2, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: msgs, total: 2, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 2 } });
      const ev = p.match(/^\/message\/(\d+)\/attachment\/2\/event$/);
      if (ev) { parsed.push(ev[1]); return r.fulfill({ json: { method: 'REQUEST', events: [event] } }); }
      const one = p.match(/^\/message\/(\d+)$/);
      if (one) return r.fulfill({ json: { ...msgs.find(m => m.id === one[1]), body: 'See attached', bodyHtml: '',
        attachments: [{ part: '2', name: 'invite.ics', type: 'application/ics', size: 500 }, { part: '3', name: 'notes.pdf', type: 'application/pdf', size: 10 }] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.goto('/today?mail=ma-i&folder=INBOX');
    const modal = page.locator('#calEventModal');

    // Trusted senders carry the shield badge after the sender in the list too
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="2"] .mail-trusted-badge')).toBeVisible();
    await expect(page.locator('#mailView .mv-msg[data-mv-msg="1"] .mail-trusted-badge')).toBeHidden();
    // … right behind the sender name (not pushed to the date)
    const gap = await page.locator('#mailView .mv-msg[data-mv-msg="2"]').evaluate(row =>
      row.querySelector('.mail-trusted-badge').getBoundingClientRect().left - row.querySelector('.dashboard-mail-from').getBoundingClientRect().right);
    expect(gap).toBeLessThan(8);

    // Untrusted sender: asks first — Cancel leaves it, OK opens the dialog
    await page.locator('#mailView .mv-msg[data-mv-msg="1"]').click();
    const add = page.locator('#mailViewReader .mail-ics-add');
    await expect(add).toHaveCount(1);   // only next to the ICS file
    await add.click();
    await expect(page.locator('#dialogMsg')).toContainText('x@spam.com is not a trusted sender');
    await expect(page.locator('#dialogMsg')).toContainText('Kick-off');
    await page.click('#dialogCancelBtn');
    await expect(modal).toBeHidden();
    await add.click();
    await page.click('#dialogOkBtn');
    await expect(modal).toBeVisible();
    await expect(page.locator('#calEventTitle')).toHaveValue('Kick-off');
    await expect(page.locator('#calEventLocation')).toHaveValue('Room 4');
    await expect(page.locator('#calEventDescription')).toHaveValue('Agenda\n\nOrganizer: jane@ex.com');
    await expect(page.locator('#calEventRepeat')).toBeChecked();
    const local = await page.evaluate(() => { const d = new Date('2026-11-20T09:00:00.000Z'); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; });
    await expect(page.locator('#calEventStartTime')).toHaveValue(local);
    await expect(page.locator('#calEventStartDate')).toHaveValue('2026-11-20');
    await page.click('#calEventModalClose');

    // Trusted sender: no question
    await page.locator('#mailView .mv-msg[data-mv-msg="2"]').click();
    await add.click();
    await expect(modal).toBeVisible();
    await expect(page.locator('#dialogMsg')).toBeHidden();
    await page.click('#calEventModalClose');
    expect(parsed).toEqual(['1', '1', '2']);

    // Mail detail panel: the same button next to the ICS link
    await page.keyboard.press('Escape');
    await expect(page.locator('#mailView')).toBeHidden();
    await page.evaluate(() => _openMailDetail('ma-i', '1', 'INBOX'));
    const detailAdd = page.locator('#dashboardDetail .mail-ics-add');
    await expect(detailAdd).toHaveCount(1);
    await detailAdd.click();
    await page.click('#dialogOkBtn');
    await expect(modal).toBeVisible();
    await expect(page.locator('#calEventTitle')).toHaveValue('Kick-off');
  });

  test('E-T-67 ?cal= / ?mail= on load: the view loads first, Today\'s tiles / the board behind it afterwards', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    const log = [];
    const slow = ms => new Promise(r => setTimeout(r, ms));
    page.on('request', req => {
      const u = new URL(req.url());
      if (u.pathname.startsWith('/api/today/widgets/')) log.push('today');
      if (u.pathname === '/api/e2e-today/board' && req.method() === 'GET') log.push('board');
    });
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: {
      calendarAccounts: [{ id: 'ca-e2e', label: 'Work', type: 'caldav', color: '#7c6af7' }], mailAccounts: [{ id: 'ma-o', label: 'Mail', color: '#0a0' }] } }));
    // The calendar view asks for a week (from / to); the agenda tile uses the same route — only week ranges count
    await page.route('**/api/dashboard/calendar/ca-e2e?**', async r => {
      const u = new URL(r.request().url());
      const days = (new Date(u.searchParams.get('to')) - new Date(u.searchParams.get('from'))) / 86400000;
      if (days >= 7) { await slow(400); log.push('calendar'); }
      return r.fulfill({ json: { type: 'caldav', events: [] } });
    });
    await page.route('**/api/dashboard/mail/ma-o/**', async r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 0, unseen: 0 }] } });
      if (p === '/messages') { await slow(400); log.push('mail'); return r.fulfill({ json: { messages: [], total: 0, page: 0, pageSize: 50 } }); }
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    const firstAfter = (what, then) => { const i = log.indexOf(what); return i >= 0 && log.indexOf(then) > i; };

    // Today + mail view: the message list is in before any tile loads
    await page.goto('/today?mail=ma-o&folder=INBOX');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect.poll(() => firstAfter('mail', 'today')).toBe(true);
    expect(log.indexOf('today')).toBeGreaterThan(log.indexOf('mail'));
    // Closing the view shows Today with its tiles
    await page.keyboard.press('Escape');
    await expect(page.locator('#today')).toBeVisible();
    await expect(page.locator('.today-tile[data-tile="attention"] .today-tile-body')).not.toBeEmpty();
    await expect(page.locator('.today-tile[data-tile="agenda"]')).toBeVisible();

    // Today + calendar view
    log.length = 0;
    await page.goto('/today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    await expect.poll(() => firstAfter('calendar', 'today')).toBe(true);
    expect(log.slice(0, log.indexOf('calendar'))).not.toContain('today');

    // Board + calendar view: the board is fetched after the week's events
    log.length = 0;
    await page.goto('/board/e2e-today?cal=week');
    await expect(page.locator('#calView')).toBeVisible();
    await expect.poll(() => firstAfter('calendar', 'board')).toBe(true);
    expect(log.slice(0, log.indexOf('calendar'))).not.toContain('board');
    await page.keyboard.press('Escape');
    await expect(page.locator('.column').first()).toBeVisible();
  });

  test('E-T-69 mail view conversations: grouping toggle (popup + list button), conversation row = first message + count, chevron-only expand / expand all, open a reply from Sent, reader strip ‹ › in the header format, delete in its own folder, move with replies (asks first)', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const msg = (id, folder, subject, from, day, extra = {}) => ({ id, folder, subject, from, to: 'me@ex.com', messageId: `<${folder}-${id}>`,
      date: `2026-11-0${day}T10:00:00.000Z`, size: 500, unread: false, flagged: false, flagColor: null, hasAttachments: false, ...extra });
    const tree = () => [
      { id: 'm:<a>', messages: [
        { ...msg('1', 'INBOX', 'Plan', 'Jane <jane@ex.com>', 1), node: 'm:<a>', parent: null, depth: 0, foreign: false },
        { ...msg('5', 'Sent', 'Re: Plan', 'Me <me@ex.com>', 2), node: 'm:<b>', parent: 'm:<a>', depth: 1, foreign: true },
        { ...msg('2', 'INBOX', 'Re: Plan', 'Jane <jane@ex.com>', 3, { unread: true }), node: 'm:<c>', parent: 'm:<b>', depth: 2, foreign: false },
        { ...msg('9', 'Archive', 'Re: Plan', 'Bob <bob@ex.com>', 4), node: 'm:<d>', parent: 'm:<c>', depth: 3, foreign: true },
      ] },
      { id: 'm:<z>', messages: [{ ...msg('3', 'INBOX', 'Other', 'Ann <ann@ex.com>', 2), node: 'm:<z>', parent: null, depth: 0, foreign: false }] },
    ];
    const lists = [], deletes = [], moves = [];
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-t', label: 'Work', color: '#0a0', user: 'me@ex.com' }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [] }));
    await page.route('**/api/dashboard/mail/ma-t/**', r => {
      const url = new URL(r.request().url());
      const p = url.pathname.replace('/api/dashboard/mail/ma-t', '');
      const folder = url.searchParams.get('folder') || 'INBOX';
      if (r.request().method() === 'DELETE') { deletes.push(`${p}?folder=${folder}`); return r.fulfill({ json: { ok: true, permanent: false } }); }
      if (r.request().method() === 'PATCH') return r.fulfill({ json: { ok: true } });
      if (r.request().method() === 'POST' && p.endsWith('/move')) { moves.push([`${p}?folder=${folder}`, r.request().postDataJSON().folder]); return r.fulfill({ json: { ok: true } }); }
      if (p === '/folders') return r.fulfill({ json: { folders: ['INBOX', 'Sent', 'Archive'].map(path => ({ path, name: path, delimiter: '/', parent: '',
        specialUse: path === 'INBOX' ? '\\Inbox' : path === 'Sent' ? '\\Sent' : null, messages: 3, unseen: 0 })) } });
      if (p === '/messages') {
        lists.push(Object.fromEntries(url.searchParams));
        const threads = tree();
        const own = threads.flatMap(t => t.messages.filter(m => !m.foreign));
        if (url.searchParams.get('threads') === '1') return r.fulfill({ json: { threads, messages: own, total: 2, totalMessages: 3, page: 0, pageSize: 50 } });
        return r.fulfill({ json: { messages: own.sort((a, b) => b.date.localeCompare(a.date)), total: 3, page: 0, pageSize: 50 } });
      }
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p.startsWith('/message/')) {
        const m = tree().flatMap(t => t.messages).find(x => x.id === p.split('/')[2] && x.folder === folder);
        return m ? r.fulfill({ json: { ...m, body: `Body ${folder}/${m.id}`, bodyHtml: '', attachments: [] } }) : r.fulfill({ status: 404, json: { error: 'nf' } });
      }
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.goto('/today?mail=ma-t&folder=INBOX');
    const rows = page.locator('#mailViewList .mv-msg');
    await expect(rows).toHaveCount(3);
    await expect(page.locator('#mailViewThreadsAll')).toBeHidden();

    // List button: grouping on / off
    await page.locator('#mailViewThreads').click();
    await expect.poll(() => lists.at(-1)).toMatchObject({ threads: '1' });
    await expect(page.locator('#mailViewThreads')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(2);
    await page.locator('#mailViewThreads').click();
    await expect(rows).toHaveCount(3);
    await expect(page.locator('#mailViewThreads')).toHaveAttribute('aria-pressed', 'false');

    // Group conversations (sort & filter popup) — kept per browser
    await page.locator('#mailViewListOpts').click();
    await page.locator('[data-mv-opts-threads]').check();
    await expect.poll(() => lists.at(-1)).toMatchObject({ threads: '1' });
    await page.keyboard.press('Escape');
    await expect(rows).toHaveCount(2);
    const head = page.locator('#mailViewList .mv-thread');
    await expect(head).toHaveAttribute('data-mv-msg', '1');   // the conversation's first message
    await expect(head.locator('.mv-thread-subject')).toHaveText('Plan');
    await expect(head.locator('.mv-thread-count')).toHaveText('4 · 1');
    await expect(head).toHaveClass(/mv-unread/);
    await expect(page.locator('#mailViewCount')).toHaveText('2 conversations · 3 messages');
    expect(await page.evaluate(() => localStorage.getItem('mail-view-threads'))).toBe('1');

    // Expand all / collapse all (list button), then the row's own chevron
    const all = page.locator('#mailViewThreadsAll');
    await expect(all).toHaveAttribute('title', 'Expand all conversations');
    await all.click();
    await expect(rows).toHaveCount(5);
    await expect(all).toHaveAttribute('title', 'Collapse all conversations');
    await all.click();
    await expect(rows).toHaveCount(2);
    // Expand: the replies below the first message (not repeated), from Sent / Archive dimmed with their folder
    await head.locator('[data-mv-tchev]').click();
    await expect(rows).toHaveCount(5);
    await expect(page.locator('#mailViewList [data-mv-msg="1"]')).toHaveCount(1);
    await expect(page.locator('#mailViewList .mv-msg--foreign')).toHaveCount(2);
    await expect(page.locator('#mailViewList .mv-msg--foreign .mv-folder-chip')).toHaveText(['Sent', 'Archive']);
    await expect(page.locator('#mailViewList [data-mv-msg="2"]')).toHaveAttribute('style', /--mv-depth:2/);

    // Open the reply in Sent: read in its folder, reader shows the folder and the conversation strip
    await page.locator('#mailViewList [data-mv-ext-uid="5"][data-mv-ext-folder="Sent"]').click();
    const reader = page.locator('#mailViewReader');
    await expect(reader).toContainText('Body Sent/5');
    await expect(reader.locator('.mv-show-folder')).toHaveText('Sent');
    await expect(reader.locator('.mv-thread-toggle')).toContainText('Conversation · 4 messages · 3 folders');
    // Widget header format (skins restyle .panel / .panel-hdr)
    await expect(reader.locator('#mailViewThread')).toHaveClass(/\bpanel\b/);
    await expect(reader.locator('.mv-thread-bar')).toHaveClass(/panel-hdr/);
    await expect(reader.locator('.mv-thread-pos')).toHaveText('2 / 4');
    await expect(page.locator('#mailViewList .mv-msg.active')).toHaveAttribute('data-mv-ext-folder', 'Sent');

    // ] / [ walk through the conversation in date order, across folders
    await page.keyboard.press(']');
    await expect(reader).toContainText('Body INBOX/2');
    await expect(page.locator('#mailViewList .mv-msg.active')).toHaveAttribute('data-mv-msg', '2');
    await reader.locator('[data-mv-tnav="1"]').click();
    await expect(reader).toContainText('Body Archive/9');
    await expect(reader.locator('[data-mv-tnav="1"]')).toBeDisabled();
    // The tree in the strip opens any message
    await reader.locator('[data-mv-ttoggle]').click();
    await expect(reader.locator('.mv-thread-node')).toHaveCount(4);
    await reader.locator('.mv-thread-node[data-mv-topen="5"]').click();
    await expect(reader).toContainText('Body Sent/5');

    // Delete acts on the message's own folder; it leaves the conversation
    await reader.locator('[data-mv-act="delete"]').click();
    await expect.poll(() => deletes).toEqual(['/message/5?folder=Sent']);
    await expect(page.locator('#mailViewList .mv-msg--foreign')).toHaveCount(1);
    await expect(head.locator('.mv-thread-count')).toHaveText('3 · 1');

    // Collapse again: one row; a click opens the first message and does not expand
    await head.locator('[data-mv-tchev]').click();
    await expect(rows).toHaveCount(2);
    await head.locator('.mv-thread-subject').click();
    await expect(reader).toContainText('Body INBOX/1');
    await expect(rows).toHaveCount(2);
    await expect(head).toHaveClass(/active/);

    // Move: a message of another folder without replies moves at once (its own folder)
    await head.locator('[data-mv-tchev]').click();
    await page.locator('#mailViewList [data-mv-ext-uid="9"]').click({ button: 'right' });
    await page.locator('.context-menu:visible').getByText('Move to…').click();
    await page.locator('#mailViewPicker [data-mv-pick="Sent"]').click();
    await expect.poll(() => moves).toEqual([['/message/9/move?folder=Archive', 'Sent']]);
    await expect(page.locator('#mailViewList .mv-msg--foreign')).toHaveCount(0);
    // The first message takes its reply along — asked first
    await head.click({ button: 'right' });
    await page.locator('.context-menu:visible').getByText(/^Move to…/).click();
    await page.locator('#mailViewPicker [data-mv-pick="Archive"]').click();
    await expect(page.locator('#dialogMsg')).toHaveText('Move this message and 1 reply to "Archive"?');
    await page.locator('#dialogOkBtn').click();
    await expect.poll(() => moves.length).toBe(2);
    expect(moves[1]).toEqual(['/message/1,2/move?folder=INBOX', 'Archive']);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Other');
  });

  test('E-T-87 mail view reader: the mail body iframe grows / shrinks with expanded content (<details>)', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const m = { id: '1', subject: 'Mail 1', messageId: '<1@ex.com>', from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-15T10:00:00.000Z', size: 500, unread: false };
    const bodyHtml = '<p>Intro</p><details id="d"><summary id="s">More</summary>' + '<p>Hidden line</p>'.repeat(30) + '</details>';
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-f', label: 'Mail', color: '#0a0' }] } }));
    await page.route('**/api/dashboard/mail/ma-f/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-f', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 1, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [m], total: 1, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 1 } });
      if (p === '/message/1') return r.fulfill({ json: { ...m, body: 'Intro', bodyHtml, attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.goto('/today?mail=ma-f&folder=INBOX');
    await page.locator('#mailView .mv-msg[data-mv-msg="1"]').click();
    const iframe = page.locator('#mailViewReader .dashboard-mail-iframe');
    const frame = page.frameLocator('#mailViewReader .dashboard-mail-iframe');
    await expect(frame.locator('#s')).toHaveText('More');
    const height = async () => (await iframe.boundingBox()).height;
    const collapsed = await height();
    await frame.locator('#s').click();
    await expect.poll(height).toBeGreaterThan(collapsed + 300);
    // Fits the content: no scrolling inside the frame
    expect(await frame.locator('body').evaluate(b => b.ownerDocument.documentElement.scrollHeight <= b.ownerDocument.defaultView.innerHeight + 1)).toBe(true);
    await frame.locator('#s').click();
    await expect.poll(height).toBeLessThan(collapsed + 20);
  });

  test('E-T-68 dark mode: mail view reader shows mails on the app header colour with white text; sun / moon button switches to white (kept); light mode unchanged', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    const msg = (id, extra) => ({ id, subject: `Mail ${id}`, messageId: `<${id}@ex.com>`, from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-15T10:00:00.000Z', size: 500, unread: false, ...extra });
    const msgs = [msg('1', {}), msg('2', {})];
    const full = {
      1: { body: 'Hello', bodyHtml: '<style>.job-offer { background-color: rgb(230, 230, 230); padding: 15px; } .job-offer .title { color: rgb(0, 0, 0); }</style>'
        + '<div id="frame" style="background:#eeeeee;padding:4px"><div style="background:#ffffff"><p id="t" style="color:#333333">Styled text</p><a id="l" href="https://ex.com">Link</a>'
        + '<div id="c" style="background:#2563eb;color:#ffffff"><span id="cs">Button</span> <a id="cl" href="https://ex.com" style="color:#fde68a">go</a></div>'
        + '<div id="g" style="background:#f5f5f5;color:#111111">Grey box</div></div>'
        + '<details id="d" class="job-offer" open><summary><div id="dt" class="title">Principal Consultant</div></summary>Offer text</details>'
        + '<p>' + 'Filler line<br>'.repeat(12) + '</p></div>' },
      2: { body: 'Plain only', bodyHtml: '' },
    };
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-d', label: 'Mail', color: '#0a0' }] } }));
    await page.route('**/api/dashboard/mail/ma-d/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-d', '');
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: '\\Inbox', messages: 2, unseen: 0 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: msgs, total: 2, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 2 } });
      const one = p.match(/^\/message\/(\d+)$/);
      if (one) return r.fulfill({ json: { ...msgs.find(m => m.id === one[1]), ...full[one[1]], attachments: [] } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    const frame = page.frameLocator('#mailViewReader .dashboard-mail-iframe');
    const colors = async () => frame.locator('#t').evaluate(el => {
      const cs = el.ownerDocument.defaultView.getComputedStyle.bind(el.ownerDocument.defaultView);
      return { bg: cs(el.ownerDocument.body).backgroundColor, text: cs(el).color, link: cs(el.ownerDocument.getElementById('l')).color };
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/today?mail=ma-d&folder=INBOX');
    await page.locator('#mailView .mv-msg[data-mv-msg="1"]').click();
    await expect(frame.locator('#t')).toHaveText('Styled text');
    // Background = the app header's colour (not black)
    const headerBg = await page.evaluate(() => getComputedStyle(document.querySelector('header')).backgroundColor);
    expect(headerBg).not.toBe('rgb(0, 0, 0)');
    expect(await colors()).toEqual({ bg: headerBg, text: 'rgb(255, 255, 255)', link: 'rgb(138, 180, 248)' });
    // The mail's own white box is see-through now
    expect(await frame.locator('#t').evaluate(el => getComputedStyle(el.parentElement).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    // A coloured box keeps its background and its own text / link colours (as in light mode); a light grey one turns dark
    const style = (id, prop) => frame.locator(`#${id}`).evaluate((el, p) => getComputedStyle(el)[p], prop);
    await expect.poll(() => style('c', 'backgroundColor')).toBe('rgb(37, 99, 235)');
    expect(await style('cs', 'color')).toBe('rgb(255, 255, 255)');
    expect(await style('cl', 'color')).toBe('rgb(253, 230, 138)');
    expect(await style('g', 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
    expect(await style('g', 'color')).toBe('rgb(255, 255, 255)');
    // A light grey box styled by the mail's stylesheet (<details class="job-offer">) keeps its grey and its black title;
    // the grey frame around the whole mail is a page background and turns dark
    expect(await style('d', 'backgroundColor')).toBe('rgb(230, 230, 230)');
    expect(await style('dt', 'color')).toBe('rgb(0, 0, 0)');
    // … and text inside it without a colour of its own is dark as in light mode, not the dark body's white
    expect(await style('d', 'color')).toBe('rgb(34, 34, 34)');
    expect(await style('frame', 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
    // Icons only, also on a wide screen (labels stay as tooltip / aria-label)
    await page.setViewportSize({ width: 1800, height: 900 });
    await expect(page.locator('#mailViewReaderActions .mv-act-label').first()).toBeHidden();
    await expect(page.locator('#mailViewReaderActions [data-mv-act="reply"]')).toHaveAttribute('aria-label', 'Reply');
    // Wider gaps between the groups: Forward | Mark read, Delete | TXT
    const gaps = await page.locator('#mailViewReaderActions').evaluate(bar => {
      const r = act => bar.querySelector(`[data-mv-act="${act}"]`).getBoundingClientRect();
      return { group: [r('unread').left - r('forward').right, r('format').left - r('delete').right], inner: r('replyall').left - r('reply').right };
    });
    expect(gaps.group.every(g => g >= gaps.inner + 8)).toBe(true);
    // Toolbar end: … Delete, TXT, (i), background
    expect(await page.locator('#mailViewReaderActions > button').evaluateAll(bs => bs.slice(-4).map(b => b.dataset.mvAct))).toEqual(['delete', 'format', 'source', 'theme']);

    // Sun → white background, the mail's own colours
    const theme = page.locator('#mailViewReaderActions [data-mv-act="theme"]');
    await expect(theme).toHaveAttribute('aria-label', 'White background');
    await theme.click();
    await expect(theme).toHaveAttribute('aria-label', 'Dark background');
    await expect.poll(colors).toEqual({ bg: 'rgb(255, 255, 255)', text: 'rgb(51, 51, 51)', link: 'rgb(79, 70, 229)' });
    // Kept across mails and reloads
    await page.reload();
    await page.locator('#mailView .mv-msg[data-mv-msg="1"]').click();
    await expect(frame.locator('#t')).toHaveText('Styled text');
    expect((await colors()).bg).toBe('rgb(255, 255, 255)');
    await theme.click();   // back to black

    // Plain-text mail: header-coloured box with white text
    await page.locator('#mailView .mv-msg[data-mv-msg="2"]').click();
    const pre = page.locator('#mailViewReader .dashboard-mail-body');
    await expect(pre).toHaveText('Plain only');
    expect(await pre.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])).toEqual([headerBg, 'rgb(255, 255, 255)']);

    // Light mode: no button, mails as they are
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('#mailView .mv-msg[data-mv-msg="1"]').click();
    await expect(frame.locator('#t')).toHaveText('Styled text');
    await expect(theme).toHaveCount(0);
    expect((await colors()).text).toBe('rgb(51, 51, 51)');
  });

  test('E-T-64 mailto: links write a mail in the mail view (card dialog stays underneath, mail body iframe, reader address); without SMTP the mail program', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    let smtp = true;
    const msg = { id: '9', subject: 'Contact', messageId: '<9@ex.com>', from: 'Jane <jane@ex.com>', to: 'me@ex.com',
      date: '2026-11-01T10:00:00.000Z', size: 500, unread: true, flagged: false, flagColor: null };
    await page.route('**/api/dashboard/config', r => r.fulfill({ json: { calendarAccounts: [], mailAccounts: [{ id: 'ma-o', label: 'Work', color: '#0a0',
      ...(smtp ? { smtp: { host: 'smtp.example', fromAddress: 'me@ex.com' } } : {}) }] } }));
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-o', label: 'Work', folder: 'INBOX', messages: [msg], flagged: [], flaggedTotal: 0, error: null }] }));
    await page.route('**/api/dashboard/mail/ma-o/**', r => {
      const p = new URL(r.request().url()).pathname.replace('/api/dashboard/mail/ma-o', '');
      if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
      if (p === '/folders') return r.fulfill({ json: { folders: [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: '', specialUse: null, messages: 1, unseen: 1 }] } });
      if (p === '/messages') return r.fulfill({ json: { messages: [msg], total: 1, page: 0, pageSize: 50 } });
      if (p === '/folder-size') return r.fulfill({ json: { size: 0, messages: 0 } });
      if (p === '/message/9') return r.fulfill({ json: { ...msg, body: '', attachments: [],
        bodyHtml: '<p>Write to <a href="mailto:sales@ex.com?subject=Offer">sales</a></p>' } });
      return r.fulfill({ status: 404, json: { error: 'nf' } });
    });
    await page.route('**/api/dashboard/mail-hidden-folders', r => r.fulfill({ json: { folders: {} } }));
    await page.route('**/api/dashboard/mail-trusted-senders', r => r.fulfill({ json: { senders: [] } }));
    const board = { board: { columns: [{ id: 'c-todo', title: 'TODO', cards: [{ id: 'id-mt1', text: 'Call Bob',
      description: 'Contact [Bob](mailto:bob@ex.com?subject=Hi%20there&cc=c@ex.com&bcc=x@ex.com&body=First%0ASecond)' }] }] } };
    await mockBoard(page, 'e2e-today', board, state);
    const form = page.locator('#mailViewReader .mv-compose');

    // 1. Card dialog on a board page: the mail view opens above it, prefilled; closing returns to the dialog
    await page.goto('/board/e2e-today');
    await page.locator('.card', { hasText: 'Call Bob' }).click();
    await expect(page.locator('#modal')).toBeVisible();
    const link = page.locator('#modal a[href^="mailto:bob@ex.com"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(form.locator('.mv-subject')).toHaveText('New message');
    await expect(form.locator('[name="to"]')).toHaveValue('bob@ex.com');
    await expect(form.locator('[name="cc"]')).toHaveValue('c@ex.com');
    await expect(form.locator('[name="bcc"]')).toBeVisible();
    await expect(form.locator('[name="bcc"]')).toHaveValue('x@ex.com');
    await expect(form.locator('[name="subject"]')).toHaveValue('Hi there');
    await expect(form.locator('.mv-editor')).toHaveText('FirstSecond');
    // On top of the card dialog (hit test at the Send button)
    const send = await form.locator('.mv-send').boundingBox();
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.mv-compose'), { x: send.x + 5, y: send.y + 5 })).toBe(true);
    await page.click('#mailViewClose');
    await expect(page.locator('#mailView')).toBeHidden();
    await expect(page.locator('#modal')).toBeVisible();
    expect(await page.evaluate(() => document.body.classList.contains('mail-over-dialog'))).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal')).toBeHidden();

    // 2. Mail body (iframe) in the detail panel on Today
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true })));
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="attention"] .today-mail-row[data-msg-id="9"]').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Contact');
    await page.frameLocator('#dashboardDetail iframe').locator('a[href^="mailto:sales"]').click();
    await expect(form.locator('[name="to"]')).toHaveValue('sales@ex.com');
    await expect(form.locator('[name="subject"]')).toHaveValue('Offer');
    await expect(form.locator('.mv-editor')).toBeFocused();   // To and subject given: start in the text
    await page.click('#mailViewClose');
    await expect(page.locator('#mailView')).toBeHidden();

    // 3. An address in the mail reader's header: compose in the open view
    await page.locator('#dashboardDetail').evaluate(el => { el.style.display = 'none'; });
    await page.evaluate(() => openMailView('ma-o'));
    await page.locator('#mailView .mv-msg', { hasText: 'Contact' }).first().click();
    const janeLink = page.locator('#mailViewReader .mv-headers a[href^="mailto:jane@ex.com"]');
    // Right-click: the bare address (not clickable) first, then Copy address and trust
    await expect(janeLink).toHaveText('Jane');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await janeLink.click({ button: 'right' });
    const menu = page.locator('#_genericCtxMenu');
    await expect(menu).toBeVisible();
    await expect(menu.locator(':scope > *').first()).toHaveClass('ctx-header');
    await expect(menu.locator('.ctx-header')).toHaveText('jane@ex.com');
    await expect(menu.locator('.ctx-item')).toHaveText(['Write email', 'Copy address', 'Trust sender and load images']);
    await menu.locator('.ctx-header').click();   // not an action: the menu stays
    await expect(menu).toBeVisible();
    await menu.locator('.ctx-item', { hasText: 'Copy address' }).click();
    await expect(menu).toBeHidden();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('jane@ex.com');
    // Write email from the menu
    await janeLink.click({ button: 'right' });
    await menu.locator('.ctx-item', { hasText: 'Write email' }).click();
    await expect(form.locator('[name="to"]')).toHaveValue('jane@ex.com');
    await expect(form.locator('[name="subject"]')).toBeFocused();
    await page.locator('#mailView .mv-msg', { hasText: 'Contact' }).first().click();
    // A left click does the same
    await janeLink.click();
    await expect(form.locator('[name="to"]')).toHaveValue('jane@ex.com');
    await expect(form.locator('[name="subject"]')).toBeFocused();
    await page.click('#mailViewClose');

    // 4. No account with SMTP: the link goes to the mail program, the view stays closed
    smtp = false;
    await page.goto('/today');
    await page.locator('.today-tile[data-tile="attention"] .today-mail-row[data-msg-id="9"]').click();
    const nav = page.waitForEvent('request', req => req.url().startsWith('mailto:'), { timeout: 3000 }).catch(() => null);
    await page.frameLocator('#dashboardDetail iframe').locator('a[href^="mailto:sales"]').click();
    await nav;
    await page.waitForTimeout(300);
    await expect(page.locator('#mailView')).toBeHidden();
  });

  test('E-T-47 collapsed widgets: saved per screen size, restored from the config; a collapsed header shows only the open icon', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await page.goto('/today');
    const bp = await page.evaluate(() => _todayBpFor(window.innerWidth));
    const agenda = page.locator('.today-tile[data-tile="agenda"]');
    await expect(agenda.locator('.today-tile-actions')).toBeVisible();
    await expect(agenda.locator('.today-tile-expand')).toBeHidden();
    await agenda.locator('.today-tile-title').dblclick();
    await expect(agenda).toHaveClass(/today-tile--collapsed/);
    // Header: the tile actions give way to the open icon
    await expect(agenda.locator('.today-tile-actions')).toBeHidden();
    await expect(agenda.locator('.today-tile-expand')).toBeVisible();
    await expect.poll(() => state.collapsed?.[bp]).toEqual(['agenda']);

    // Another device (fresh browser storage) of the same size opens in that state
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(agenda).toHaveClass(/today-tile--collapsed/);
    await agenda.locator('.today-tile-expand').click();
    await expect(agenda).not.toHaveClass(/today-tile--collapsed/);
    await expect(agenda.locator('.today-tile-actions')).toBeVisible();
    await expect.poll(() => state.collapsed?.[bp]).toEqual([]);

    // Other sizes keep their own state
    state.collapsed = { ...state.collapsed, sm: ['agenda', 'attention'] };
    await page.reload();
    await expect(agenda).not.toHaveClass(/today-tile--collapsed/);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(agenda).toHaveClass(/today-tile--collapsed/);
    await expect(page.locator('.today-tile[data-tile="attention"]')).toHaveClass(/today-tile--collapsed/);
  });

  test('E-T-48 weather: "7 days" toggles between today and the 7-day forecast, saved in the Today config', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 1 }], tiles: [{ id: 'weather', col: 0, order: 0, size: 'container' }] } },
      widgets: { weather: { lat: 1, lon: 2, label: 'Berlin' } } };
    await mockApis(page, state);
    const day = i => ymd(new Date(now.getTime() + i * 86400000));
    let calls = 0;
    await page.route('**/api/today/widgets/weather', r => { calls++; return r.fulfill({ json: {
      label: 'Berlin', current: { time: `${TODAY}T10:00`, temp: 8, code: 3, isDay: true },
      today: { date: TODAY, min: 4, max: 11, code: 61, precipMax: 60 }, tomorrow: { date: day(1), min: 2, max: 9, code: 3, precipMax: 10 },
      days: Array.from({ length: 7 }, (_, i) => ({ date: day(i), min: i, max: 10 + i, code: i % 2 ? 0 : 61, precipMax: i * 10 })),
      hours: [{ time: `${TODAY}T10:00`, temp: 8, precip: 10, code: 3 }],
    } }); });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="weather"]');
    await expect(tile.locator('.today-wx-hours')).toBeVisible();
    await expect(tile.locator('.today-wx-week')).toHaveCount(0);
    const toggle = tile.locator('.today-tile-actions .today-tile-btn', { hasText: '7 days' });
    await page.waitForLoadState('networkidle');
    const before = calls;
    await toggle.click();
    await expect(tile.locator('.today-wx-wday')).toHaveCount(6);   // today is the top area, not in the row
    // Top area as in the today view (condition, today's range); the days in one row, date only
    await expect(tile.locator('.today-wx-now')).toContainText('Overcast');
    await expect(tile.locator('.today-wx-day')).toContainText('4° / 11°');
    const d3 = new Date(now.getTime() + 3 * 86400000);
    await expect(tile.locator('.today-wx-wday').nth(2)).toContainText(d3.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit' }));
    await expect(tile.locator('.today-wx-wday').nth(2)).toContainText('13°');
    expect(await tile.locator('.today-wx-wday').evaluateAll(els => new Set(els.map(e => Math.round(e.getBoundingClientRect().top))).size)).toBe(1);
    await expect(tile.locator('.today-wx-hour:not(.today-wx-wday)')).toHaveCount(0);   // hourly strip replaced
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => state.put?.widgets?.weather).toEqual({ lat: 1, lon: 2, label: 'Berlin', days: 7 });
    expect(calls).toBe(before);   // switching reuses the loaded forecast
    await toggle.click();
    await expect(tile.locator('.today-wx-wday')).toHaveCount(0);
    await expect(tile.locator('.today-wx-hour')).toHaveCount(1);
    await expect.poll(() => state.put?.widgets?.weather?.days).toBe(1);
  });

  test('E-T-49 Stickies: Markdown + {-} on the paper, icon-only panel buttons, Save closes; footer font scales; grid tilts both ways', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    state.stickies[0].text = '**Bold** *it* __under__ ~~old~~ Donau{-}dampf';
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const top  = tile.locator('.today-stk-paper--top .today-stk-text');
    await expect(top.locator('strong')).toHaveText('Bold');
    await expect(top.locator('em')).toHaveText('it');
    await expect(top.locator('u')).toHaveText('under');
    await expect(top.locator('s')).toHaveText('old');
    expect(await top.textContent()).toContain('Donau\u00addampf');

    // Panel: icon-only buttons with labels in the tooltip; Save saves and closes
    await tile.locator('.today-stk-paper--top').dblclick();
    const detail = page.locator('#dashboardDetail');
    await expect(detail.locator('.stk-detail-hint')).toContainText('{-}');
    for (const b of await detail.locator('.stk-detail-footer button').all()) {
      expect((await b.textContent()).trim()).toBe('');
      expect(await b.getAttribute('aria-label')).toBeTruthy();
    }
    await detail.locator('.stk-detail-text').fill('Changed text');
    await detail.locator('[data-stk-save]').click();
    await expect(detail).toBeHidden();
    await expect.poll(() => state.stickyWrites.find(w => w.method === 'PUT')?.body?.text).toBe('Changed text');

    // Footer font follows the paper size: 0.68rem (10.88 px) at 250 px
    const ratio = await tile.locator('.today-stk-paper--top').evaluate(p =>
      parseFloat(getComputedStyle(p.querySelector('.today-stk-foot')).fontSize) / p.offsetWidth);
    expect(ratio).toBeCloseTo(10.88 / 250, 3);

    // Fullscreen grid: random tilt per position, both directions among enough stickies
    for (let i = 0; i < 12; i++) state.stickies.push({ id: `s-0000000001${i.toString(16).padStart(2, '0')}`, text: `Extra ${i}`, color: '#fde68a', category: 'note', created: `2026-11-0${1 + (i % 9)}T09:00:00.000Z`, updated: '2026-11-01T09:00:00.000Z' });
    await page.reload();
    await tile.locator('.today-tile-actions .today-tile-btn[title^="Fullscreen"]').click();
    const tilts = await tile.locator('.today-stk-cell .today-stk-paper').evaluateAll(els => els.map(e => parseFloat(e.style.getPropertyValue('--stk-tilt'))));
    expect(tilts).toHaveLength(15);
    expect(tilts.some(a => a > 0) && tilts.some(a => a < 0)).toBe(true);
  });

  test('E-T-50 a column with a "fit content" Stickies tile that overflows stacks its headers', async ({ page }) => {
    const t = (id, col, order, size) => ({ id, col, order, size });
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      t('agenda', 0, 0, '1/1'), t('stickies', 1, 0, 'container'), t('progress', 1, 1, 'container') ] } } };   // only the stack makes it overflow
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto('/today');
    const col = page.locator('.today-col').nth(1);
    await expect(col.locator('.today-stk-paper--top')).toBeVisible();
    expect(await col.evaluate(c => c.scrollHeight > c.clientHeight)).toBe(true);
    await expect(col).toHaveClass(/today-col--stack/);
    await expect(col.locator('.today-tile[data-tile="stickies"] .today-tile-header')).toHaveCSS('position', 'sticky');
  });

  test('E-T-53 "available" below "fit content": takes the remaining space and scrolls inside, the column does not overflow', async ({ page }) => {
    const t = (id, col, order, size) => ({ id, col, order, size });
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      t('agenda', 0, 0, '1/1'), t('progress', 1, 0, 'container'), t('notes', 1, 1, 'available') ] } } };
    await mockApis(page, state);
    const boards = Array.from({ length: 60 }, (_, i) => ({ board: `board-${i}`, pages: 1, webdav: false,
      items: [{ type: 'page', id: `n-p${i}`, title: `Page ${i}` }] }));
    await page.route(/\/api\/today\/widgets\/notes(\?.*)?$/, r => r.fulfill({ json: { boards, total: 60 } }));
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto('/today');
    const col  = page.locator('.today-col').nth(1);
    const body = col.locator('.today-tile[data-tile="notes"] .today-tile-body');
    await expect(body).toContainText('board-59');
    await page.waitForTimeout(100);   // _todayFitColumns runs once per frame
    await expect(col).not.toHaveClass(/today-col--over/);
    expect(await col.evaluate(c => c.scrollHeight <= c.clientHeight + 1)).toBe(true);
    expect(await body.evaluate(b => b.scrollHeight > b.clientHeight)).toBe(true);
    const colBox = await col.boundingBox(), tileBox = await col.locator('.today-tile[data-tile="notes"]').boundingBox();
    expect(tileBox.y + tileBox.height).toBeLessThanOrEqual(colBox.y + colBox.height + 1);
  });

  test('E-T-39 Stickies: rotated stack, slider / keys flip, text fits, double-click edits, new / delete, turn into a card', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const top  = tile.locator('.today-stk-paper--top');
    await expect(top).toContainText('First idea');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 3');
    await expect(tile.locator('.today-stk-paper--back')).toHaveCount(2);
    // Every sticky is rotated, each at its own angle
    const angles = () => tile.locator('.today-stk-paper').evaluateAll(els => els.map(e => parseFloat(e.style.getPropertyValue('--stk-tilt'))));
    const a0 = await angles();   // [2nd behind, 1st behind, top]
    expect(new Set(a0).size).toBe(3);
    for (const a of a0) expect(Math.abs(a)).toBeGreaterThanOrEqual(1.5);
    // Flipping forward: the paper behind comes up with its angle, the stack gets a fresh one
    await tile.locator('.today-stk').press('ArrowRight');
    await expect(tile.locator('.today-stk-pos')).toHaveText('2 / 3');
    const a1 = await angles();
    expect(a1[2]).toBe(a0[1]);
    expect(a1[1]).toBe(a0[0]);
    await tile.locator('.today-stk').press('ArrowLeft');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 3');

    // Slider → the long sticky; its text is scaled down to fit the square
    await setSlider(page, 2);
    await expect(top).toContainText('A very long thought');
    await expect(tile.locator('.today-stk-pos')).toHaveText('2 / 3');
    const fit = await top.locator('.today-stk-textbox').evaluate(b => ({ h: b.firstElementChild.offsetHeight, H: b.clientHeight, font: parseFloat(b.firstElementChild.style.fontSize) }));
    expect(fit.h).toBeLessThanOrEqual(fit.H);
    expect(fit.font).toBeLessThan(20);
    // Words never break: the long one sits on one line, inside the paper
    const word = await top.locator('.today-stk-text').evaluate(el => {
      const node = el.firstChild, w = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenhalterungsersatzteilbeschaffungsantragsformularausfüllhilfe';
      const range = document.createRange();
      range.setStart(node, node.data.indexOf(w));
      range.setEnd(node, node.data.indexOf(w) + w.length);
      const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
      const box = el.parentElement.getBoundingClientRect(), r = range.getBoundingClientRect();
      return { lines, inside: r.left >= box.left - 1 && r.right <= box.right + 1 };
    });
    expect(word).toEqual({ lines: 1, inside: true });
    const shortFont = await tile.locator('.today-stk-paper--back[data-stk-id="s-000000000001"] .today-stk-text').evaluate(e => parseFloat(e.style.fontSize));
    expect(shortFont).toBeGreaterThan(fit.font);

    // Keyboard: → next (wraps), ← back
    await tile.locator('.today-stk').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tile.locator('.today-stk-pos')).toHaveText('3 / 3');
    await page.keyboard.press('ArrowRight');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 3');
    await page.keyboard.press('ArrowLeft');
    await expect(top).toContainText('Simplicity');
    // Source after the category: the URL is a link (without the scheme), cut with an ellipsis
    const src = top.locator('.today-stk-src');
    await expect(src).toContainText('Leonardo da Vinci,');
    await expect(src.locator('a')).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Leonardo_da_Vinci_and_a_very_long_path');
    await expect(src.locator('a')).toHaveText('en.wikipedia.org/wiki/Leonardo_da_Vinci_and_a_very_long_path');
    expect(await src.evaluate(e => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow)).toBe('ellipsis');
    // A click on the link opens it in a new tab, not the sticky
    const [popup] = await Promise.all([page.context().waitForEvent('page'), src.locator('a').click()]);
    await popup.close();
    await expect(page.locator('#dashboardDetail')).toBeHidden();

    // Double-click opens the detail panel; typing saves (debounced PUT)
    await top.dblclick();
    const detail = page.locator('#dashboardDetail');
    await expect(detail).toBeVisible();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Sticky · Quote');
    const ta = detail.locator('.stk-detail-text');
    await expect(ta).toHaveValue('Simplicity is the ultimate sophistication');
    await expect(detail.locator('.stk-detail-source')).toHaveValue('Leonardo da Vinci, https://en.wikipedia.org/wiki/Leonardo_da_Vinci_and_a_very_long_path');
    await ta.press('End');
    await ta.type('.');
    await detail.locator('[data-stk-color="#86efac"]').click();
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'PUT').length).toBeGreaterThan(0);
    expect(state.stickyWrites.at(-1)).toMatchObject({ method: 'PUT', id: 's-000000000001', body: { text: 'Simplicity is the ultimate sophistication.', source: 'Leonardo da Vinci, https://en.wikipedia.org/wiki/Leonardo_da_Vinci_and_a_very_long_path', color: '#86efac', category: 'quote' } });

    // Turn into a card: the inbox dialog opens prefilled
    await detail.locator('[data-stk-convert="card"]').click();
    await expect(detail).toBeHidden();
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#cardText')).toHaveValue('Simplicity is the ultimate sophistication.');
    await page.keyboard.press('Escape');   // inbox dialog: closes without asking
    await expect(page.locator('#modal')).toBeHidden();

    // New sticky: created on the first save, shown on top
    await tile.locator('[title="New sticky"]').click();
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('New sticky');
    await detail.locator('.stk-detail-text').fill('Call the plumber');
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'POST').length).toBe(1);
    expect(state.stickyWrites.find(w => w.method === 'POST').body).toMatchObject({ text: 'Call the plumber', category: 'note' });
    await expect(page.locator('#dashboardDetailTitle')).toHaveText('Sticky · Note');
    await expect(top).toContainText('Call the plumber');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 4');

    // Delete (confirm)
    await detail.locator('[data-stk-delete]').click();
    await page.click('#dialogOkBtn');
    await expect(detail).toBeHidden();
    expect(state.stickyWrites.at(-1)).toMatchObject({ method: 'DELETE', id: 's-0000000000ff' });
    await expect(tile.locator('.today-stk-pos')).toHaveText(/ \/ 3$/);
    await expect(top).not.toContainText('Call the plumber');
  });

  test('E-T-42 Stickies: category filter chips with counts limit the stack, are saved in the Today config, new stickies get the category, save & add another', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    state.stickies.push({ id: 's-000000000000', text: 'Be yourself', color: '#c4b5fd', category: 'quote', created: '2026-11-09T09:00:00.000Z', updated: '2026-11-09T09:00:00.000Z' });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const chip = id => tile.locator(`[data-stk-filter="${id}"]`);
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 4');
    expect(await tile.locator('[data-stk-filter]').evaluateAll(els => els.map(e => e.textContent))).toEqual(['All4', 'Note1', 'Quote2', 'Other1']);   // Intervention: no stickies, hidden
    await expect(chip('all')).toHaveAttribute('aria-checked', 'true');

    // Quote: only the two quotes, flipping stays inside them
    await chip('quote').click();
    await expect(chip('quote')).toHaveAttribute('aria-checked', 'true');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 2');
    await expect(tile.locator('.today-stk-paper--top')).toContainText('Simplicity');
    await tile.locator('.today-stk').press('ArrowRight');
    await expect(tile.locator('.today-stk-paper--top')).toContainText('Be yourself');
    await tile.locator('.today-stk').press('ArrowRight');
    await expect(tile.locator('.today-stk-paper--top')).toContainText('Simplicity');
    await expect(tile.locator('.today-stk-paper')).toHaveCount(2);

    // Note: a single sticky, no slider
    await chip('note').click();
    await expect(tile.locator('.today-stk-paper--top')).toContainText('First idea');
    await expect(tile.locator('.today-stk-nav')).toHaveCount(0);

    // Saved in the Today config (same on all devices), kept after a reload
    await chip('quote').click();
    await expect.poll(() => state.widgets?.stickies?.filter).toBe('quote');
    expect(state.widgets.cvapp).toMatchObject({ apiUrl: 'http://cv' });   // other widget settings kept
    expect(await page.evaluate(() => localStorage.getItem('today-stickies-filter'))).toBeNull();
    await page.reload();
    await expect(chip('quote')).toHaveAttribute('aria-checked', 'true');
    await expect(tile.locator('.today-stk-pos')).toHaveText(/ \/ 2$/);

    // A new sticky starts in the filtered category and joins the filtered stack
    await tile.locator('[title="New sticky"]').click();
    await expect(page.locator('#dashboardDetail [data-stk-cat="quote"]')).toHaveAttribute('aria-checked', 'true');
    await page.locator('#dashboardDetail .stk-detail-text').fill('Less is more');
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'POST').length).toBe(1);
    expect(state.stickyWrites.find(w => w.method === 'POST').body).toMatchObject({ text: 'Less is more', category: 'quote' });
    await page.click('#dashboardDetailClose');
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 3');
    await expect(chip('quote')).toHaveText('Quote3');

    // Save & add another (button, then Ctrl+Shift+Enter): saved, a blank sticky in the same category follows
    await tile.locator('[title="New sticky"]').click();
    const detail = page.locator('#dashboardDetail');
    await expect(detail.locator('[data-stk-save-new]')).toBeDisabled();   // nothing typed yet
    await detail.locator('.stk-detail-text').fill('First of many');
    await detail.locator('[data-stk-save-new]').click();
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'POST').length).toBe(2);
    await expect(detail.locator('.stk-detail-text')).toHaveValue('');
    await expect(detail.locator('.stk-detail-text')).toBeFocused();
    await expect(detail.locator('[data-stk-cat="quote"]')).toHaveAttribute('aria-checked', 'true');
    await detail.locator('.stk-detail-text').fill('Second of many');
    await detail.locator('.stk-detail-text').press('Control+Shift+Enter');
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'POST').length).toBe(3);
    await expect(detail.locator('.stk-detail-text')).toHaveValue('');
    await page.click('#dashboardDetailClose');
    expect(state.stickyWrites.filter(w => w.method === 'POST').length).toBe(3);   // the blank one is not saved
    await expect(chip('quote')).toHaveText('Quote5');
    // An existing sticky has no "Save & add another"
    await tile.locator('.today-stk-paper--top').dblclick();
    await expect(detail.locator('.stk-detail-text')).not.toHaveValue('');
    await expect(detail.locator('[data-stk-save-new]')).toHaveCount(0);
    await page.click('#dashboardDetailClose');

    // Back to all
    await chip('all').click();
    await expect(tile.locator('.today-stk-pos')).toHaveText(/ \/ 7$/);
  });

  test('E-T-40 Stickies: a due rhythm brings a random sticky to the top, the dice picks one on request', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await page.route('**/api/today/config', r => r.fulfill({ json: { showBar: true, widgets: { stickies: { rhythm: 60 } }, layouts: state.layouts } }));
    await mockStickies(page, state);
    // Last random pick two hours ago, current = the first sticky
    await page.addInitScript(() => {
      localStorage.setItem('today-stickies-pos', 's-000000000003');
      localStorage.setItem('today-stickies-random', JSON.stringify({ at: Date.now() - 2 * 3600000 }));
    });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    await expect(tile.locator('.today-stk-paper--top')).not.toHaveAttribute('data-stk-id', 's-000000000003');
    const at = await page.evaluate(() => JSON.parse(localStorage.getItem('today-stickies-random')).at);
    expect(Date.now() - at).toBeLessThan(60000);

    const before = await tile.locator('.today-stk-paper--top').getAttribute('data-stk-id');
    await tile.locator('[title="Random sticky"]').click();
    await expect(tile.locator('.today-stk-paper--top')).not.toHaveAttribute('data-stk-id', before);
  });

  test('E-T-43 Stickies in a fixed-height tile scale to fit without scrolling; wide tiles get an upright slider', async ({ page }) => {
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      { id: 'stickies', col: 0, order: 0, size: '1/3' },
      { id: 'agenda',   col: 1, order: 0, size: '1/1' },
    ] } } };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const body = tile.locator('.today-tile-body');
    const noScroll = () => body.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1);
    await expect(tile.locator('.today-stk')).toHaveClass(/today-stk--wide/);
    await expect.poll(noScroll).toBe(true);
    const slider = await tile.locator('.today-stk-slider').boundingBox();
    const stack  = await tile.locator('.today-stk-stack').boundingBox();
    expect(slider.height).toBeGreaterThan(slider.width);   // upright …
    expect(slider.x).toBeGreaterThan(stack.x + stack.width);   // … right of the stack
    const tb = await tile.boundingBox();
    expect(tb.x + tb.width - (slider.x + slider.width)).toBeLessThan(8);   // … at the tile's right border
    await expect(tile.locator('.today-stk-navbtn')).toHaveCount(0);   // slider only, no ‹ ›

    // "available" below a 1/3 tile in a narrow column: takes the remaining space, still no scrolling
    state.layouts = { lg: { columns: [{ width: 1 }, { width: 2 }], tiles: [
      { id: 'agenda',   col: 0, order: 0, size: '1/3' },
      { id: 'stickies', col: 0, order: 1, size: 'available' },
    ] } };
    await page.reload();
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    await expect.poll(noScroll).toBe(true);
    const colH = await page.locator('#todayGrid .today-col').first().evaluate(el => el.clientHeight);
    const tileH = await tile.evaluate(el => el.offsetHeight);
    expect(tileH).toBeGreaterThan(colH * 0.6);   // filled the rest of the column

    // "fit content" (container) keeps the natural, width-based size
    state.layouts.lg.tiles[1].size = 'container';
    await page.reload();
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    await expect(tile.locator('.today-stk')).not.toHaveClass(/today-stk--wide/);
  });

  test('E-T-44 Stickies fullscreen: all stickies in a tilted grid, click opens, drag & drop saves the place, Escape leaves', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    await expect(tile).toHaveClass(/today-tile--fs/);
    const box = await tile.boundingBox();
    const vp  = page.viewportSize();
    expect(box.width).toBe(vp.width);
    expect(box.height).toBe(vp.height);

    const cells = tile.locator('.today-stk-cell');
    await expect(cells).toHaveCount(3);
    const order = () => cells.evaluateAll(els => els.map(e => e.dataset.stkId));
    expect(await order()).toEqual(['s-000000000003', 's-000000000002', 's-000000000001']);   // newest first
    const tilts = await tile.locator('.today-stk-paper--grid').evaluateAll(els => els.map(e => parseFloat(e.style.getPropertyValue('--stk-tilt'))));
    expect(new Set(tilts).size).toBe(3);
    for (const a of tilts) expect(Math.abs(a)).toBeGreaterThanOrEqual(1.5);

    // Click opens the sticky in the detail panel (above the fullscreen tile)
    await cells.nth(1).click();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    await expect(page.locator('#dashboardDetail .stk-detail-text')).toHaveValue(/^A very long thought/);
    await page.keyboard.press('Escape');   // the panel is open: fullscreen stays
    await expect(tile).toHaveClass(/today-tile--fs/);
    await page.click('#dashboardDetailClose');
    await expect(page.locator('#dashboardDetail')).toBeHidden();

    // Drag the last sticky onto the first: it moves to the front, its new sort key is saved
    const from = await cells.nth(2).boundingBox(), to = await cells.nth(0).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect.poll(order).toEqual(['s-000000000001', 's-000000000003', 's-000000000002']);
    await expect.poll(() => state.stickyWrites.filter(w => w.method === 'PUT').length).toBe(1);
    const put = state.stickyWrites.find(w => w.method === 'PUT');
    expect(put.id).toBe('s-000000000001');
    expect(Object.keys(put.body)).toEqual(['pos']);
    expect(put.body.pos).toBeLessThan(-Date.parse('2026-11-12T09:00:00.000Z'));
    await expect(page.locator('#dashboardDetail')).toBeHidden();   // the drop opened nothing
    // The order holds after a reload (the server keeps pos)
    await page.reload();
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    await expect(cells).toHaveCount(3);
    expect(await order()).toEqual(['s-000000000001', 's-000000000003', 's-000000000002']);

    // Escape leaves fullscreen
    await page.keyboard.press('Escape');
    await expect(tile).not.toHaveClass(/today-tile--fs/);
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
  });

  test('E-T-51 Stickies fullscreen: category packs in the lower 280 px — filter, drop a sticky to move it, add / delete categories; keyword filter', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    const cells = tile.locator('.today-stk-cell');
    await expect(cells).toHaveCount(3);
    const order = () => cells.evaluateAll(els => els.map(e => e.dataset.stkId));

    // Packs: one per category (empty ones too) + "add", in the lower 280 px of the screen
    const packs = tile.locator('.today-stk-packs');
    const pb = await packs.boundingBox();
    expect(Math.round(pb.height)).toBe(280);
    expect(pb.y + pb.height).toBeGreaterThanOrEqual(796);   // at the bottom (tile border aside)
    await expect(packs.locator('[data-stk-pack]')).toHaveCount(4);
    await expect(packs.locator('[data-stk-pack="quote"] .today-stk-pack-n')).toHaveText('1');
    await expect(packs.locator('[data-stk-pack="intervention"] .today-stk-pack-empty')).toHaveCount(1);
    // Edge to edge; the + box at the height of the empty stack; no dice in the header, settings in the packs' lower left corner
    expect(Math.round(pb.x)).toBe(0);
    expect(Math.round(pb.width)).toBe(1280);
    const empty = await packs.locator('[data-stk-pack="intervention"] .today-stk-pack-empty').boundingBox();
    const plus  = await packs.locator('[data-stk-cat-add]').boundingBox();
    expect(Math.abs(plus.y - empty.y)).toBeLessThan(1.5);
    expect(Math.abs(plus.height - empty.height)).toBeLessThan(1.5);
    await expect(tile.locator('.today-tile-actions [title="Random sticky"]')).toHaveCount(0);
    await expect(tile.locator('.today-tile-actions [title="Random rhythm (settings)"]')).toHaveCount(0);
    const gear = await packs.locator('[data-stk-settings]').boundingBox();
    expect(gear.x).toBeLessThan(40);
    expect(gear.y + gear.height).toBeGreaterThan(pb.y + pb.height - 40);

    // Keyword filter (accent-insensitive, text + source); Escape clears it first
    const q = tile.locator('.today-stk-q');
    await q.fill('leonardo');
    await expect.poll(order).toEqual(['s-000000000001']);
    await q.press('Escape');
    await expect(cells).toHaveCount(3);
    await expect(tile).toHaveClass(/today-tile--fs/);

    // A click on a pack filters by it, a second click shows all again
    await packs.locator('[data-stk-pack="quote"]').click();
    await expect.poll(order).toEqual(['s-000000000001']);
    await expect(packs.locator('[data-stk-pack="quote"]')).toHaveClass(/today-stk-pack--on/);
    await packs.locator('[data-stk-pack="quote"]').click();
    await expect(cells).toHaveCount(3);

    // Drag "First idea" (note) onto the Intervention pack: it moves there, `pos` untouched
    const from = await cells.nth(0).boundingBox();
    const target = await packs.locator('[data-stk-pack="intervention"]').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 15 });
    await expect(packs.locator('[data-stk-pack="intervention"]')).toHaveClass(/today-stk-pack--drop/);
    await page.mouse.up();
    await expect.poll(() => state.stickyWrites.find(w => w.method === 'PUT')?.body).toEqual({ category: 'intervention' });
    expect(state.stickyWrites.find(w => w.method === 'PUT').id).toBe('s-000000000003');
    await expect(packs.locator('[data-stk-pack="intervention"] .today-stk-pack-n')).toHaveText('1');
    await expect(packs.locator('[data-stk-pack="intervention"] .today-stk-paper--pack')).toHaveCount(1);
    await expect(page.locator('#dashboardDetail')).toBeHidden();   // the drop opened nothing

    // Add a category: + → name → Enter
    await packs.locator('[data-stk-cat-add]').click();
    await packs.locator('.today-stk-pack-input').fill('Books');
    await packs.locator('.today-stk-pack-input').press('Enter');
    await expect(packs.locator('[data-stk-pack="books"] .today-stk-pack-name')).toHaveText('Books');
    expect(state.stickyWrites.find(w => w.method === 'POST' && w.id === 'categories').body).toEqual({ label: 'Books' });
    await expect(tile.locator('.today-stk-chip[data-stk-filter="books"]')).toHaveCount(0);   // empty: no chip

    // Delete a category: its stickies move to the first remaining one (confirmed)
    await packs.locator('[data-stk-pack="intervention"]').hover();
    await packs.locator('[data-stk-cat-del="intervention"]').click();
    await expect(page.locator('#dialogMsg')).toContainText('Its 1 sticky moves to "Note"');
    await page.click('#dialogOkBtn');
    await expect(packs.locator('[data-stk-pack="intervention"]')).toHaveCount(0);
    await expect(packs.locator('[data-stk-pack="note"] .today-stk-pack-n')).toHaveText('1');
    expect(state.stickyWrites.find(w => w.method === 'DELETE').id).toBe('categories/intervention');

    // The detail panel offers the current categories
    await cells.nth(0).click();
    await expect(page.locator('#dashboardDetail .stk-cat')).toHaveText(['Note', 'Quote', 'Other', 'Books']);
  });

  test('E-T-84 Stickies: the dice sits at the lower right corner of the stack (not in the header); fullscreen packs: rename (pencil / F2), drag to reorder', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();

    // Dice: no header action, a 56 px button overlapping the stack's lower right corner; it flips to a random one
    await expect(tile.locator('.today-tile-actions [title="Random sticky"]')).toHaveCount(0);
    const fab = tile.locator('.today-stk-stackbox > .today-stk-dice-fab');
    const stack = await tile.locator('.today-stk-stack').boundingBox(), fb = await fab.boundingBox(), body = await tile.locator('.today-tile-body').boundingBox();
    expect(Math.round(fb.width)).toBe(56);
    expect(Number(await fab.evaluate(el => getComputedStyle(el).opacity))).toBeLessThan(1);   // a bit transparent …
    await fab.hover();
    await expect.poll(() => fab.evaluate(el => getComputedStyle(el).opacity)).toBe('1');      // … opaque on hover
    expect(fb.x).toBeLessThan(stack.x + stack.width);
    expect(fb.x + fb.width).toBeGreaterThan(stack.x + stack.width);
    expect(fb.y).toBeLessThan(stack.y + stack.height);
    expect(fb.x + fb.width).toBeLessThanOrEqual(body.x + body.width);   // room kept: never cut off by the tile
    const topId = await tile.locator('.today-stk-paper--top').getAttribute('data-stk-id');
    await fab.click();
    await expect(tile.locator('.today-stk-paper--top')).not.toHaveAttribute('data-stk-id', topId);

    // Fullscreen packs: rename with the pencil (Enter saves), F2 + Escape cancels
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    const names = () => tile.locator('.today-stk-pack[data-stk-pack] .today-stk-pack-name').allTextContents();
    await expect.poll(names).toEqual(['Note', 'Quote', 'Intervention', 'Other']);
    const quote = tile.locator('[data-stk-pack="quote"]');
    await quote.hover();
    await quote.locator('[data-stk-cat-ren]').click();
    const input = quote.locator('.today-stk-pack-rename');
    await expect(input).toBeFocused();
    await input.fill('Zitate');
    await input.press('Enter');
    await expect.poll(names).toEqual(['Note', 'Zitate', 'Intervention', 'Other']);
    expect(state.stickyWrites.at(-1)).toEqual({ method: 'PATCH', id: 'categories/quote', body: { label: 'Zitate' } });
    await expect(tile.locator('[data-stk-filter="quote"]')).toContainText('Zitate');   // the chips follow
    const writes = state.stickyWrites.length;
    await tile.locator('[data-stk-pack="note"]').focus();
    await page.keyboard.press('F2');
    await tile.locator('[data-stk-pack="note"] .today-stk-pack-rename').fill('Nope');
    await page.keyboard.press('Escape');
    await expect.poll(names).toEqual(['Note', 'Zitate', 'Intervention', 'Other']);
    expect(state.stickyWrites.length).toBe(writes);
    await expect(tile).toHaveClass(/today-tile--fs/);   // Escape cancelled the rename, fullscreen stays

    // Drag "Note" behind "Intervention": the order is saved; a plain click still filters
    const from = await tile.locator('[data-stk-pack="note"]').boundingBox();
    const to = await tile.locator('[data-stk-pack="intervention"]').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + 40);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + from.width / 2 + (to.x + to.width * 0.75 - from.x - from.width / 2) * i / 12, from.y + 40);
    await page.mouse.up();
    await expect.poll(names).toEqual(['Zitate', 'Intervention', 'Note', 'Other']);
    expect(state.stickyWrites.at(-1)).toEqual({ method: 'PUT', id: 'categories', body: { order: ['quote', 'intervention', 'note', 'other'] } });
    await expect(tile.locator('[data-stk-pack="note"]')).toHaveAttribute('aria-pressed', 'false');   // the drop did not filter
    expect(await tile.locator('.today-stk-filter [data-stk-filter]').evaluateAll(cs => cs.map(c => c.dataset.stkFilter))).toEqual(['all', 'quote', 'note', 'other']);   // chips in the new order (empty ones hidden)
    await tile.locator('[data-stk-pack="other"]').click();
    await expect(tile.locator('[data-stk-pack="other"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('E-T-52 Settings → Dashboard → Stickies: export downloads the Markdown file, import reports the counts and reloads the tile', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    let imported = null;
    await page.route('**/api/stickies/export', r => r.fulfill({ body: '# Stickies\n', headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="stickies-2026-11-12.md"' } }));
    await page.route('**/api/stickies/import', r => {
      imported = r.request().postDataJSON();
      state.stickies.unshift({ id: 's-0000000000ee', text: 'Imported one', color: '#fde68a', category: 'books', created: '2026-11-12T12:00:00.000Z', updated: '2026-11-12T12:00:00.000Z' });
      state.stickyCats.push({ id: 'books', label: 'Books' });
      return r.fulfill({ json: { ok: true, added: 1, updated: 2, skipped: 0, categoriesAdded: 1, categories: state.stickyCats } });
    });
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    await tile.locator('[title="Random rhythm (settings)"]').click();
    const exportBtn = page.locator('#todayStickiesExport');
    await expect(exportBtn).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), exportBtn.click()]);
    expect(download.suggestedFilename()).toBe('stickies-2026-11-12.md');
    await expect(page.locator('#todaySettingsResult')).toContainText('Exported stickies-2026-11-12.md');

    await page.locator('#todayStickiesImportFile').setInputFiles({ name: 'mine.md', mimeType: 'text/markdown', buffer: Buffer.from('## Books\nImported one\n') });
    await expect(page.locator('#todaySettingsResult')).toContainText('Imported mine.md: 1 sticky added, 2 updated, 1 new category.');
    expect(imported).toEqual({ markdown: '## Books\nImported one\n' });
    await expect(tile.locator('.today-stk-chip[data-stk-filter="books"]')).toHaveCount(1);   // tile reloaded
  });
});

// Touch swipe via CDP (Chromium): real touch events → pointer events with pointerType 'touch'
async function swipe(page, locator, dx) {
  await page.waitForLoadState('networkidle');   // the tile re-renders after each action: let it settle
  await locator.waitFor();
  const b = await locator.boundingBox();
  const y = b.y + b.height / 2, x0 = b.x + b.width / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + dx * i / 8, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test.describe('Today page — phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('E-T-71 phone: "More …" below the last widget expands the widgets other sizes place, without changing the layout', async ({ page }) => {
    const t = (id, col, order, size) => ({ id, col, order, size });
    const state = { layouts: {
      xl: { columns: [{ width: 2 }, { width: 1 }], tiles: [t('agenda', 0, 0, '1/1'), t('cvapp', 1, 0, 'container'), t('progress', 1, 1, 'container')] },
      sm: { columns: [{ width: 1 }], tiles: [t('agenda', 0, 0, 'container')] },
    } };
    await mockApis(page, state);
    await page.goto('/today');
    const toggle = page.locator('#todayGrid .today-more-toggle');
    await expect(toggle).toHaveText('More … (2)');
    // Below the last widget, closed: its widgets not shown (nor loaded)
    await expect(page.locator('#todayGrid .today-more-tiles')).toBeHidden();
    expect(await page.evaluate(() => _todayShownTileIds())).toEqual(['agenda']);
    await toggle.click();
    await expect(toggle).toHaveText('Less');
    const more = page.locator('#todayGrid .today-more-tiles');
    await expect(more.locator('.today-tile[data-tile="cvapp"]')).toContainText('Engineering Manager');
    await expect(more.locator('.today-tile[data-tile="progress"] .today-stat')).toHaveCount(4);
    expect(await page.evaluate(() => _todayShownTileIds())).toEqual(['agenda', 'cvapp', 'progress']);   // registry order
    // Open state kept per browser; the layout itself was never saved
    await page.reload();
    await expect(page.locator('#todayGrid .today-more-tiles .today-tile[data-tile="cvapp"]')).toContainText('Engineering Manager');
    expect(state.put).toBeUndefined();
    // Edit mode (edits the phone layout itself): no "More"
    await page.evaluate(() => _todayToggleEdit());
    await expect(page.locator('#todayGrid .today-more')).toHaveCount(0);
    await page.evaluate(() => _todayToggleEdit());
    await expect(page.locator('#todayGrid .today-more-toggle')).toHaveText('Less');
  });

  test('E-T-41 Stickies on a phone: swipe flips the stack, a tap opens the sticky without the keyboard', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    state.stickies.push({ id: 's-000000000009', text: 'Ask why five times', color: '#93c5fd', category: 'intervention', created: '2026-11-01T09:00:00.000Z', updated: '2026-11-01T09:00:00.000Z' });
    await page.addInitScript(() => localStorage.setItem('today-stickies-pos', 's-000000000003'));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const top  = tile.locator('.today-stk-paper--top');
    await expect(top).toContainText('First idea');

    // All five chips stay in one line; too wide for the phone → scrolls sideways with ‹ › instead of a scrollbar
    const chips = tile.locator('[data-stk-filter]');
    await expect(chips).toHaveCount(5);
    expect(new Set(await chips.evaluateAll(els => els.map(e => e.offsetTop))).size).toBe(1);
    const row = tile.locator('.today-stk-filter');
    expect(await row.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    const wrap = tile.locator('.today-stk-filter-wrap');
    await expect(wrap.locator('.today-hscroll-btn--left')).toBeHidden();
    await expect(wrap.locator('.today-hscroll-btn--right')).toBeVisible();
    await wrap.locator('.today-hscroll-btn--right').click();
    await expect(wrap.locator('.today-hscroll-btn--left')).toBeVisible();
    await expect.poll(() => row.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    await wrap.locator('.today-hscroll-btn--left').click();
    await expect.poll(() => row.evaluate(el => el.scrollLeft)).toBe(0);
    await expect(tile.locator('.today-stk-slider')).toBeHidden();   // swipe instead; the position stays
    await expect(tile.locator('.today-stk-pos')).toBeVisible();
    await swipe(page, top, -220);   // left = next
    await expect(tile.locator('.today-stk-pos')).toHaveText('2 / 4');
    await swipe(page, top, 220);    // right = previous
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 4');
    await swipe(page, top, 20);     // too short: springs back
    await expect(tile.locator('.today-stk-pos')).toHaveText('1 / 4');

    await top.tap();
    await expect(page.locator('#dashboardDetail')).toBeVisible();
    await expect(page.locator('#dashboardDetail .stk-detail-text')).toHaveValue('First idea');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('stk-detail-text'))).toBe(false);
  });

  test('E-T-45 Stickies fullscreen on a phone: the stack, just full-screen; a header tap does not collapse it', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    const before = (await tile.locator('.today-stk-stack').boundingBox()).width;
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    await expect(tile).toHaveClass(/today-tile--fs/);
    await expect(tile.locator('.today-stk-grid')).toHaveCount(0);
    await expect(tile.locator('.today-stk-paper--top')).toBeVisible();
    const vp = page.viewportSize();
    expect((await tile.boundingBox()).height).toBe(vp.height);
    expect((await tile.locator('.today-stk-stack').boundingBox()).width).toBeGreaterThanOrEqual(before);
    const body = tile.locator('.today-tile-body');
    expect(await body.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);   // scaled, no scrolling
    // The stack sits in the middle of the space below the chips (± a few px for the position line)
    const head = await tile.locator('.today-stk-head').boundingBox();
    const stack = await tile.locator('.today-stk-stack').boundingBox();
    const bodyBox = await body.boundingBox();
    expect(Math.abs((stack.x + stack.width / 2) - vp.width / 2)).toBeLessThan(4);
    const above = stack.y - (head.y + head.height), below = bodyBox.y + bodyBox.height - (stack.y + stack.height);
    expect(Math.abs(above - below)).toBeLessThan(60);
    // No dice / settings in the header: a big dice button at the stack's lower right corner picks a random sticky
    const actions = tile.locator('.today-tile-actions');
    await expect(actions.locator('[title="Random sticky"]')).toHaveCount(0);
    await expect(actions.locator('[title="Random rhythm (settings)"]')).toHaveCount(0);
    const fab = tile.locator('.today-stk-dice-fab');
    const fabBox = await fab.boundingBox();
    expect(fabBox.width).toBeGreaterThanOrEqual(48);
    expect(fabBox.x + fabBox.width).toBeGreaterThan(stack.x + stack.width);    // reaches beyond the stack's right edge …
    expect(fabBox.x).toBeLessThan(stack.x + stack.width);                       // … and overlaps the papers
    expect(Math.abs(fabBox.y + fabBox.height - (stack.y + stack.height))).toBeLessThan(20);
    expect(fabBox.x + fabBox.width).toBeLessThanOrEqual(vp.width);
    const topId = await tile.locator('.today-stk-paper--top').getAttribute('data-stk-id');
    await fab.tap();
    await expect(tile.locator('.today-stk-paper--top')).not.toHaveAttribute('data-stk-id', topId);
    await tile.locator('.today-tile-title').tap();
    await expect(tile).not.toHaveClass(/today-tile--collapsed/);
    await tile.locator('[title="Exit fullscreen (Esc)"]').tap();
    await expect(tile).not.toHaveClass(/today-tile--fs/);
  });

  test('E-T-37 board on a phone: calendar and mail move from the header to the menu', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/board/e2e-today');
    await expect(page.locator('.column .card', { hasText: 'Send offer' })).toBeVisible();
    await expect(page.locator('#dashboardCalBtn')).toBeHidden();
    await expect(page.locator('#dashboardMailBtn')).toBeHidden();
    await page.click('#headerMenuBtn');
    await page.click('#menuCalendar');
    await expect(page.locator('#calView')).toBeVisible();
    await expect(page.locator('#headerDropdown')).not.toHaveClass(/open/);
    await page.click('#headerMenuBtn');
    await page.click('#menuMail');
    await expect(page.locator('#mailView')).toBeVisible();
    await expect(page.locator('#calView')).toBeHidden();
  });

  test('E-T-38 Today on a phone: calendar and mail stay in the header, not in the menu', async ({ page }) => {
    await mockApis(page, { layouts: LAYOUTS });
    await page.goto('/today');
    await expect(page.locator('#dashboardCalBtn')).toBeVisible();
    await expect(page.locator('#dashboardMailBtn')).toBeVisible();
    await page.click('#headerMenuBtn');
    await expect(page.locator('#menuFindCard')).toBeVisible();
    await expect(page.locator('#menuCalendar')).toBeHidden();
    await expect(page.locator('#menuMail')).toBeHidden();
  });

  test('E-T-25 calendar / mail view full screen on phones: header icon, covers the screen, kept per browser', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await page.addInitScript(() => {   // start without the mode once; later navigations keep it
      if (!sessionStorage.getItem('e2e-fs-reset')) { localStorage.removeItem('view-fullscreen'); sessionStorage.setItem('e2e-fs-reset', '1'); }
    });
    await page.goto('/today?cal=week');
    const view = page.locator('#calView');
    await expect(view).toBeVisible();
    const fsBtn = view.locator('[data-view-fs]');
    await expect(fsBtn).toBeVisible();
    const before = await view.boundingBox();
    expect(before.y).toBeGreaterThan(20);   // below the app header

    await fsBtn.click();
    await expect(fsBtn).toHaveAttribute('aria-pressed', 'true');
    const vp = page.viewportSize();
    const fs = await view.boundingBox();
    expect([Math.round(fs.x), Math.round(fs.y), Math.round(fs.width), Math.round(fs.height)]).toEqual([0, 0, vp.width, vp.height]);
    expect(await page.evaluate(() => localStorage.getItem('view-fullscreen'))).toBe('1');

    // The mail view shares the mode
    await page.goto('/today?mail=ma-x');
    await expect(page.locator('#mailView [data-view-fs]')).toHaveAttribute('aria-pressed', 'true');
    await page.goto('/today?cal=week');
    await page.locator('#calView [data-view-fs]').click();
    expect((await page.locator('#calView').boundingBox()).y).toBeGreaterThan(20);
  });

  test('E-T-25b calendar / mail view full screen on phones works on board pages too', async ({ page }) => {
    const state = { layouts: {} };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('e2e-fs-reset')) { localStorage.removeItem('view-fullscreen'); sessionStorage.setItem('e2e-fs-reset', '1'); }
    });
    await page.goto('/board/e2e-today?cal=week');
    const view = page.locator('#calView');
    await expect(view).toBeVisible();
    const fsBtn = view.locator('[data-view-fs]');
    await fsBtn.click();
    await expect(fsBtn).toHaveAttribute('aria-pressed', 'true');
    const vp = page.viewportSize();
    const fs = await view.boundingBox();
    expect([Math.round(fs.x), Math.round(fs.y), Math.round(fs.width), Math.round(fs.height)]).toEqual([0, 0, vp.width, vp.height]);
    await fsBtn.click();
    await expect(fsBtn).toHaveAttribute('aria-pressed', 'false');
    expect((await view.boundingBox()).y).toBeGreaterThan(20);
  });

  test('E-T-22 detail panel stays inside the safe area (iPhone insets): centred, full screen below the status bar', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'attention', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.goto('/today');
    await page.addStyleTag({ content: ':root { --safe-top: 47px; --safe-bottom: 34px; }' });
    await page.evaluate(() => _openCardDetail('e2e-today', { id: 'id-due1', text: 'Send offer' }));
    const modal = page.locator('#dashboardDetail .modal');
    await expect(modal).toBeVisible();
    await page.waitForTimeout(300);   // scale-in animation
    const vh = page.viewportSize().height;
    const r = await modal.boundingBox();
    // the app header stays visible above every modal (overlay.css --modal-top): the area starts below it
    const top = Math.max(47, await page.evaluate(() => document.querySelector('body > header').getBoundingClientRect().bottom));
    expect(r.y).toBeGreaterThanOrEqual(top - 1);
    expect(r.y + r.height).toBeLessThanOrEqual(vh - 34);
    // centred in the safe area below the header
    expect(Math.abs((r.y - top) - (vh - 34 - (r.y + r.height)))).toBeLessThanOrEqual(2);

    // Full screen: covers the screen, the header runs under the status bar; title and icons sit below the
    // status bar plus the blurred band (16 px), the content above the home indicator
    await page.click('#dashboardDetailFsBtn');
    await page.waitForTimeout(100);
    const f = await modal.boundingBox();
    expect(Math.round(f.y)).toBe(0);
    expect(Math.round(f.y + f.height)).toBe(vh);
    const title = await page.locator('#dashboardDetailTitle').boundingBox();
    expect(title.y).toBeGreaterThanOrEqual(47 + 16);
    const pad = await page.evaluate(() => getComputedStyle(document.getElementById('dashboardDetailBody')).paddingBottom);
    expect(pad).toBe('42px');   // 8 px + home indicator

    // iOS Home-Screen app with a short viewport (viewport.js sets --vp-gap): overlays reach the screen bottom
    await page.evaluate(() => document.documentElement.style.setProperty('--vp-gap', '62px'));
    const g = await page.locator('#dashboardDetail').boundingBox();
    expect(Math.round(g.y + g.height)).toBe(vh + 62);
    // the page height follows only its own gap (100dvh may already be full height — no overshoot)
    const bodyH = () => page.evaluate(() => Math.round(document.body.getBoundingClientRect().height));
    expect(await bodyH()).toBe(vh);
    await page.evaluate(() => document.documentElement.style.setProperty('--vp-dvh-gap', '62px'));
    expect(await bodyH()).toBe(vh + 62);
  });

  test('E-T-54 full-screen top bars under the iOS status bar look as without full screen (both skins; widget headers square), content below the band — every surface of statusbar.css', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await mockRoute(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    await page.addInitScript(() => localStorage.setItem('view-fullscreen', '1'));
    const SAFE = ':root { --safe-top: 47px; --safe-bottom: 34px; }';
    const PHONE = { width: 390, height: 844 }, WIDE = { width: 1280, height: 900 };
    // The look of a bar per skin (colours, gradient, shadow, filter) — full screen must not change it
    const look = (sel) => page.evaluate(async (sel) => {
      const out = {};
      for (const skin of ['default', 'glass']) {
        document.documentElement.dataset.skin = skin;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const cs = getComputedStyle(document.querySelector(sel));
        out[skin] = { bg: cs.backgroundColor, image: cs.backgroundImage, shadow: cs.boxShadow, filter: cs.backdropFilter, color: cs.color };
      }
      document.documentElement.dataset.skin = 'default';
      return out;
    }, sel);
    // Geometry under the status bar: the bar at the top edge, its content below the band
    const checkBand = async (sel) => {
      const r = await page.evaluate((sel) => {
        const bar = document.querySelector(sel);
        const kids = [...bar.children].filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
        return { top: Math.round(bar.getBoundingClientRect().top), contentTop: Math.min(...kids.map(el => el.getBoundingClientRect().top)) };
      }, sel);
      expect({ sel, top: r.top }).toEqual({ sel, top: 0 });
      expect(r.contentTop).toBeGreaterThanOrEqual(47 + 16);   // below the status bar and the edge beneath it
    };

    // Full-screen widget headers never have rounded corners (both skins)
    const checkSquare = async (sel) => {
      for (const skin of ['default', 'glass']) {
        const radius = await page.evaluate(([sel, skin]) => {
          document.documentElement.dataset.skin = skin;
          const cs = getComputedStyle(document.querySelector(sel));
          return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomLeftRadius, cs.borderBottomRightRadius];
        }, [sel, skin]);
        expect({ sel, skin, radius }).toEqual({ sel, skin, radius: ['0px', '0px', '0px', '0px'] });
      }
      await page.evaluate(() => { document.documentElement.dataset.skin = 'default'; });
    };

    await page.goto('/today');
    await page.addStyleTag({ content: SAFE });

    // Detail panel: normal → fullscreen
    await page.evaluate(() => _openCardDetail('e2e-today', { id: 'id-due1', text: 'Send offer', color: '#60a5fa' }));
    await expect(page.locator('#dashboardDetail .modal')).toBeVisible();
    const detailBar = '#dashboardDetail .modal > .dashboard-detail-titlebar';
    const detailNormal = await look(detailBar);
    await page.click('#dashboardDetailFsBtn');
    await page.waitForTimeout(300);
    expect(await look(detailBar)).toEqual(detailNormal);
    expect(detailNormal.glass.image).not.toBe('none');   // the glass gradient stays
    await checkBand(detailBar);
    await page.evaluate(() => _closeDetail());

    // Card / note editors and settings: always full screen on a phone (E-T-55) — compared with a wide window
    for (const [open, bar, close] of [
      [() => _todayEditCard('e2e-today', 'id-due1'), '#modal .modal > .panel-modal-bar', 'modal'],
      [() => openSettings(), '#settingsBackdrop .modal > .panel-modal-bar', 'settingsBackdrop'],
    ]) {
      await page.setViewportSize(WIDE);
      await page.evaluate(open);
      await expect(page.locator(bar)).toBeVisible();
      await page.waitForTimeout(300);
      const normal = await look(bar);
      await page.evaluate((id) => { document.getElementById(id).style.display = 'none'; }, close);
      await page.setViewportSize(PHONE);
      await page.evaluate(open);
      await expect(page.locator(bar)).toBeVisible();
      await page.waitForTimeout(300);
      expect({ bar, ...(await look(bar)) }).toEqual({ bar, ...normal });
      await checkBand(bar);
      await page.evaluate((id) => { document.getElementById(id).style.display = 'none'; }, close);
    }

    // Fullscreen Stickies tile: header as in the grid
    const tile = page.locator('.today-tile[data-tile="stickies"]');
    const tileBar = '.today-tile[data-tile="stickies"] > .today-tile-header';
    const tileNormal = await look(tileBar);
    await tile.locator('[title="Fullscreen — all stickies"]').click();
    await expect(tile).toHaveClass(/today-tile--fs/);
    expect(await look(tileBar)).toEqual(tileNormal);
    await checkBand(tileBar);
    await checkSquare(tileBar);
    // …and its body keeps the tile's own background (no container painted in the header colour)
    const tileBg = await page.evaluate(() => getComputedStyle(document.querySelector('.today-tile[data-tile="stickies"]')).backgroundImage);
    expect(tileBg).not.toBe('none');

    // Route panel (event locations), attachment viewer: geometry
    await page.evaluate(() => openRouteTo('Marienplatz 1, München'));
    await expect(page.locator('#routeView')).toBeVisible();
    await page.waitForTimeout(300);   // scale-in animation
    await checkBand('#routeView .modal > .dashboard-detail-titlebar');
    await page.click('#routeViewClose');
    await page.evaluate(() => { document.getElementById('attachViewer').style.display = 'flex'; });
    await checkBand('#attachViewer .attach-viewer-bar');

    // Calendar and mail view: full-screen mode vs normal
    for (const [url, sel] of [['/today?cal=week', '#calView > .calview-bar'], ['/today?mail=ma-x', '#mailView > .calview-bar']]) {
      await page.goto(url);
      await page.addStyleTag({ content: SAFE });
      await expect(page.locator(sel)).toBeVisible();
      const fs = await look(sel);
      await checkBand(sel);
      await checkSquare(sel);
      await page.evaluate(() => document.documentElement.classList.remove('views-fs'));
      expect({ sel, ...(await look(sel)) }).toEqual({ sel, ...fs });
    }
  });

  test('E-T-88 phone: the card editor / full-screen detail header is tinted with the card colour like a column header; the page background stays', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await mockBoard(page, 'e2e-today', { board: { columns: [{ id: 'c-todo', title: 'TODO',
      cards: [{ id: 'id-due1', text: 'Send offer', endDate: TODAY, priority: 1, color: '#f87171' }] }] } }, state);
    await page.goto('/today');
    await page.evaluate(() => { document.documentElement.dataset.skin = 'default'; });   // glass: the tint is in the gradient
    const pageBg = () => page.evaluate(() => [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]);
    const before = await pageBg();
    // The tint of a column header (panel.css: --hdr-accent at --hdr-tint over --hdr-base)
    const tint = (color) => page.evaluate((color) => {
      const el = document.createElement('div');
      el.style.background = `color-mix(in srgb, ${color} var(--hdr-tint), var(--hdr-base))`;
      document.body.appendChild(el);
      const c = getComputedStyle(el).backgroundColor;
      el.remove();
      return c;
    }, color);
    const bar = (sel) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).backgroundColor, sel);

    await page.evaluate(() => _todayEditCard('e2e-today', 'id-due1'));
    await expect(page.locator('#modal .modal')).toBeVisible();
    const cardBar = '#modal .modal > .panel-modal-bar';
    await expect.poll(() => bar(cardBar)).toBe(await tint('#f87171'));
    await page.evaluate(() => { selectColor('#1e3a8a'); });
    await expect.poll(() => bar(cardBar)).toBe(await tint('#1e3a8a'));
    expect(await pageBg()).toEqual(before);
    await expect(page.locator('#modal')).not.toHaveAttribute('data-card-hdr');
    await expect(page.locator('html')).not.toHaveAttribute('data-fs-page-bg');
    await page.evaluate(() => { document.getElementById('modal').style.display = 'none'; });

    await page.evaluate(() => _openCardDetail('e2e-today', { id: 'id-due1', text: 'Send offer', color: '#f87171' }));
    await expect(page.locator('#dashboardDetail .modal')).toBeVisible();
    await page.click('#dashboardDetailFsBtn');
    await expect.poll(() => bar('#dashboardDetail .modal > .dashboard-detail-titlebar')).toBe(await tint('#f87171'));
    expect(await pageBg()).toEqual(before);
  });

  test('E-T-93 app header fixed and flat at the top edge (iOS blur): the page starts below it (--app-header-h), Today and board page', async ({ page }) => {
    const state = { layouts: JSON.parse(JSON.stringify(STICKY_LAYOUTS)) };
    await mockApis(page, state);
    await mockStickies(page, state);
    await mockBoard(page, 'e2e-today', BOARD_TODAY, state);
    const check = async (content) => {
      const r = await page.evaluate((content) => {
        const h = document.querySelector('body > header'), cs = getComputedStyle(h), hr = h.getBoundingClientRect();
        return { position: cs.position, image: cs.backgroundImage, top: Math.round(hr.top), bottom: Math.round(hr.bottom),
          width: Math.round(hr.width), win: window.innerWidth,
          headerH: getComputedStyle(document.documentElement).getPropertyValue('--app-header-h').trim(),
          contentTop: Math.round(document.querySelector(content).getBoundingClientRect().top) };
      }, content);
      expect({ position: r.position, image: r.image, top: r.top, width: r.width }).toEqual({ position: 'fixed', image: 'none', top: 0, width: r.win });
      expect(r.headerH).toBe(`${r.bottom}px`);
      expect(r.contentTop).toBeGreaterThanOrEqual(r.bottom);
    };
    await page.goto('/today');
    await expect(page.locator('#today')).toBeVisible();
    await check('#today');
    await page.goto('/board/e2e-today');
    await expect(page.locator('.board-wrapper')).toBeVisible();
    await check('.board-area');
  });

  test('E-T-55 card / note editors and settings on a phone always fill the screen (normal and full-screen mode, all fields kept), actions 20px (settings) / 10px (editors) above the bottom', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'attention', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await mockBoard(page, 'e2e-today', { ...BOARD_TODAY, notes: { schemaVersion: 2, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes',
      description: Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n\n') }] } }, state);
    await page.goto('/today');
    await page.addStyleTag({ content: ':root { --safe-top: 47px; --safe-bottom: 34px; }' });
    const vh = page.viewportSize().height;
    const box = (sel) => page.evaluate((sel) => {
      const m = document.querySelector(sel), r = m.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), scrollY: Math.round(scrollY),
        fs: m.classList.contains('modal--fullscreen'),
        actionsMb: getComputedStyle(m.querySelector(':scope > .modal-actions')).marginBottom,
        side: m.querySelector('.modal-col-side') ? getComputedStyle(m.querySelector('.modal-col-side')).display !== 'none' : null,
        titleTop: Math.round(m.querySelector('.panel-modal-bar > *').getBoundingClientRect().top) };
    }, sel);
    for (const [open, sel, close] of [
      [(fs) => _todayEditCard('e2e-today', 'id-due1', { fullscreen: fs }), '#modal .modal', '#modal'],
      [(fs) => _todayEditNote('e2e-today', 'n-abc1', { fullscreen: fs }), '#noteModal .modal', '#noteModal'],
      [() => openSettings(), '#settingsBackdrop .modal', '#settingsBackdrop'],
    ]) {
      for (const fs of [false, true]) {   // normal mode keeps side column and buttons, full-screen mode is distraction-free
        await page.evaluate(`(${open})(${fs})`);
        await expect(page.locator(sel)).toBeVisible();
        await page.waitForTimeout(400);   // scale-in animation, content loaded
        const r = await box(sel);
        // covers the screen, the bar under the status bar, its content below the band
        const isSettings = sel.startsWith('#settings');
        expect({ sel, fs: r.fs, rect: [r.top, r.bottom, r.scrollY], actionsMb: r.actionsMb, side: r.side })
          .toEqual({ sel, fs: fs && !isSettings, rect: [0, vh, 0], actionsMb: isSettings ? '20px' : '10px', side: isSettings ? null : !fs });
        expect(r.titleTop).toBeGreaterThanOrEqual(47 + 16);
        await page.evaluate((close) => { document.querySelector(close).style.display = 'none'; }, close);
      }
    }
  });

  test('E-T-85 phone focus mode: Markdown editor / textarea full screen above the keyboard, toolbar at the bottom (not in the dialog), Undo / Done', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'attention', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    const board = JSON.parse(JSON.stringify(BOARD_TODAY));
    board.board.columns[0].cards[0].description = 'Hello world';
    await mockBoard(page, 'e2e-today', board, state);
    // Controllable visualViewport: the keyboard is simulated by shrinking its height
    await page.addInitScript(() => {
      const vv = new EventTarget();
      vv._h = null; vv._top = 0;
      Object.defineProperties(vv, {
        height: { get() { return this._h ?? innerHeight; } }, width: { get() { return innerWidth; } },
        offsetTop: { get() { return this._top; } }, offsetLeft: { value: 0 }, pageTop: { get() { return scrollY + this._top; } },
        pageLeft: { value: 0 }, scale: { value: 1 },
      });
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
      window.__vv = vv;
    });
    await page.goto('/today');
    await page.addStyleTag({ content: ':root { --safe-top: 47px; --safe-bottom: 34px; }' });
    const vh = page.viewportSize().height;
    await page.evaluate(() => _todayEditCard('e2e-today', 'id-due1'));
    await expect(page.locator('#modal .modal')).toBeVisible();
    await page.waitForTimeout(400);
    const geo = () => page.evaluate(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
      const hdr = document.querySelector('.mfocus-header'), tools = document.querySelector('.mfocus-tools');
      return { hdr: r(hdr), mount: r(document.getElementById('cardDesc-mount')), tools: r(tools),
        title: hdr.querySelector('.mfocus-title').textContent,
        titleTop: Math.round(hdr.querySelector('.mfocus-title').getBoundingClientRect().top),
        toolbarIn: !!tools.querySelector('#cardDescToolbar'), focused: !!document.activeElement.closest('#cardDesc-mount') };
    });

    // Phones: no formatting toolbar in the dialog — the focus mode brings its own
    await expect(page.locator('#modal .modal-field-label-row #cardDescToolbar')).toBeHidden();

    // Tap on the preview → editor covers the screen: header, editor, formatting toolbar at the bottom
    await page.locator('#cardDesc-mount .cm-preview').tap();
    await expect(page.locator('#cardDesc-mount')).toHaveClass(/mfocus-el/);
    await expect(page.locator('.mfocus-header')).toBeVisible();
    let g = await geo();
    expect(g.title).toBe('Send offer');
    expect(g.toolbarIn).toBe(true);
    expect(g.focused).toBe(true);
    expect(g.hdr.top).toBe(0);
    expect(g.titleTop).toBeGreaterThanOrEqual(47 + 16);   // below the status bar band (statusbar.css)
    expect(g.mount.top).toBe(g.hdr.bottom);
    expect(g.mount.bottom).toBe(g.tools.top);
    expect(g.tools.bottom).toBe(vh);
    const hdrStyle = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('.mfocus-header')); return [cs.backgroundImage, cs.backdropFilter, /rgba/.test(cs.backgroundColor)]; });
    expect(hdrStyle).toEqual(['none', 'none', false]);

    // Keyboard opens: everything moves into the visible area above it
    await page.evaluate(() => { __vv._h = 480; __vv.dispatchEvent(new Event('resize')); });
    g = await geo();
    expect(g.tools.bottom).toBe(480);
    expect(g.mount.bottom).toBe(g.tools.top);
    expect(await page.evaluate(() => document.body.classList.contains('mfocus-kb'))).toBe(true);

    // Toolbar and Undo keep the focus (and the keyboard) in the editor
    await page.evaluate(() => getEditorValue('cardDesc').length).then(n => expect(n).toBe(11));
    await page.locator('.mfocus-tools [data-fmt="bold"]').tap();
    await expect(page.locator('#cardDesc')).toHaveValue(/\*\*\*\*/);
    expect((await geo()).focused).toBe(true);
    await page.locator('.mfocus-header [data-act="undo"]').tap();
    await expect(page.locator('#cardDesc')).toHaveValue('Hello world');
    expect((await geo()).focused).toBe(true);
    await expect(page.locator('#cardDesc-mount')).toHaveClass(/mfocus-el/);

    // Headings: one "H1…" button instead of H1 / H2 / H3, so the whole toolbar fits on one line
    await expect(page.locator('.mfocus-tools [data-fmt="h2"]')).toBeHidden();
    const fit = await page.evaluate(() => {
      const tb = document.querySelector('.mfocus-tools .note-desc-toolbar');
      const toc = tb.querySelector('[data-emoji-toggle]').getBoundingClientRect();   // the last button (emoji picker)
      return { overflow: tb.scrollWidth - tb.clientWidth, tocRight: Math.round(toc.right) };
    });
    expect(fit.overflow).toBeLessThanOrEqual(0);
    expect(fit.tocRight).toBeLessThanOrEqual(390);
    // Emoji picker from the bottom bar: opens upwards above it, inserts, the focus mode stays
    await page.locator('.mfocus-tools [data-emoji-toggle]').tap();
    const up = await page.evaluate(() => {
      const pop = document.querySelector('.mfocus-tools .mv-emoji-pop'), bar = document.querySelector('.mfocus-tools');
      return { visible: !pop.hidden, above: pop.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1,
        inside: pop.getBoundingClientRect().left >= 0 && pop.getBoundingClientRect().right <= innerWidth };
    });
    expect(up).toEqual({ visible: true, above: true, inside: true });
    await page.locator('.mfocus-tools .mv-emoji-grid button').first().tap();
    await expect(page.locator('.mfocus-tools .mv-emoji-pop')).toBeHidden();
    await expect(page.locator('#cardDesc-mount')).toHaveClass(/mfocus-el/);
    expect((await geo()).focused).toBe(true);
    await expect(page.locator('#cardDesc')).toHaveValue('Hello world😀');
    await page.locator('.mfocus-header [data-act="undo"]').tap();   // Undo takes the emoji back out
    await expect(page.locator('#cardDesc')).toHaveValue('Hello world');
    await page.locator('.mfocus-hbtn').tap();
    await expect(page.locator('.mfocus-hmenu')).toBeVisible();
    await page.locator('.mfocus-hmenu [data-h="h2"]').tap();
    await expect(page.locator('#cardDesc')).toHaveValue('## Hello world');
    await expect(page.locator('.mfocus-hmenu')).toBeHidden();
    expect((await geo()).focused).toBe(true);
    await page.locator('.mfocus-header [data-act="undo"]').tap();
    await expect(page.locator('#cardDesc')).toHaveValue('Hello world');

    // Done: back to the preview, toolbar back in the dialog, overlay gone
    await page.locator('.mfocus-done').tap();
    await expect(page.locator('#cardDesc-mount')).not.toHaveClass(/mfocus-el/);
    await expect(page.locator('.mfocus-header')).toHaveCount(0);
    await expect(page.locator('#modal .modal-field-label-row #cardDescToolbar')).toHaveCount(1);
    await expect(page.locator('.mfocus-hbtn')).toHaveCount(0);
    await expect(page.locator('#cardDescToolbar')).toBeHidden();   // phones: the toolbar only in the focus mode
    await expect(page.locator('#cardDesc-mount .cm-preview')).toBeVisible();
    expect(await page.evaluate(() => document.body.classList.contains('mfocus-open'))).toBe(false);
    await page.evaluate(() => { document.getElementById('modal').style.display = 'none'; });

    // Textareas with data-mobile-focus: on focus, no toolbar; blur ends it
    await page.evaluate(() => {
      const ta = document.createElement('textarea');
      ta.id = 'mfTest'; ta.dataset.mobileFocus = 'Prompt'; ta.rows = 3;
      document.getElementById('today').prepend(ta);
    });
    await page.locator('#mfTest').tap();
    await expect(page.locator('#mfTest')).toHaveClass(/mfocus-el/);
    await expect(page.locator('.mfocus-title')).toHaveText('Prompt');
    await expect(page.locator('.mfocus-tools')).toBeHidden();
    const ta = await page.locator('#mfTest').boundingBox();
    expect(Math.round(ta.y + ta.height)).toBe(480);
    await page.locator('.mfocus-done').tap();
    await expect(page.locator('#mfTest')).not.toHaveClass(/mfocus-el/);
    await expect(page.locator('.mfocus-header')).toHaveCount(0);
  });

  test('E-T-27 phone calendar view and Today page end above the home indicator', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await page.addInitScript(() => localStorage.removeItem('view-fullscreen'));
    await page.goto('/today');
    await page.addStyleTag({ content: ':root { --safe-top: 47px; --safe-bottom: 34px; }' });
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('today')).paddingBottom)).toBe('66px');
    await page.goto('/today?cal=week');
    await page.addStyleTag({ content: ':root { --safe-top: 47px; --safe-bottom: 34px; }' });
    const r = await page.locator('#calView').boundingBox();
    expect(Math.round(r.y + r.height)).toBe(page.viewportSize().height - 34);
  });

  test('E-T-20 note detail on a phone: table and attachments are not fixed, the whole panel scrolls', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'notes', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await page.route(/\/api\/today\/widgets\/notes(\?.*)?$/, r => r.fulfill({ json: {
      total: 1, boards: [{ board: 'e2e-today', pages: 1, webdav: false, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes' }] }],
    } }));
    await mockBoard(page, 'e2e-today', { ...BOARD_TODAY, notes: { schemaVersion: 2, items: [{ type: 'page', id: 'n-abc1', title: 'Meeting notes',
      description: Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n\n'), hasAttachments: true }] } }, state);
    await page.route('**/api/e2e-today/notes/attachments/n-abc1', r => r.fulfill({ json: [{ name: 'minutes.pdf', size: 2048 }] }));
    await page.goto('/today');
    const tile = page.locator('.today-tile[data-tile="notes"]');
    await tile.locator('.today-nboard > summary').click();
    await tile.locator('.today-npage', { hasText: 'Meeting notes' }).click();
    await expect(page.locator('#dashboardDetail .dash-card-attach-item')).toBeVisible();
    const m = await page.evaluate(() => {
      const body = document.getElementById('dashboardDetailBody'), pv = document.querySelector('#dashboardDetail .dash-doc-preview');
      return { bodyScrolls: body.scrollHeight > body.clientHeight, previewScrolls: pv.scrollHeight > pv.clientHeight };
    });
    expect(m).toEqual({ bodyScrolls: true, previewScrolls: false });
  });

  test('E-T-15 swipe actions in "Needs attention": mail read / flag / move, card move to column / edit / delete', async ({ page }) => {
    const state = { layouts: LAYOUTS };
    await mockApis(page, state);
    const board = { board: { columns: [
      { id: 'c-todo', title: 'TODO', cards: [{ id: 'id-od1', text: 'Overdue report', endDate: '2020-01-01' }, { id: 'id-due1', text: 'Send offer', endDate: TODAY }] },
      { id: 'c-done', title: 'DONE', cards: [] },
    ] } };
    await mockBoard(page, 'e2e-today', board, state);
    const mails = [
      { id: '11', subject: 'First unread', from: 'a@example.org', date: at(8), unread: true },
      { id: '12', subject: 'Second unread', from: 'b@example.org', date: at(7), unread: true },
    ];
    const mailCalls = [];
    await page.route(/\/api\/dashboard\/mail(\?.*)?$/, r => r.fulfill({ json: [{ accountId: 'ma-e2e', label: 'Mail', messages: mails.filter(m => m.unread && !m.gone) }] }));
    await page.route('**/api/dashboard/mail/ma-e2e/folders', r => r.fulfill({ json: { folders: [
      { path: 'INBOX', name: 'INBOX', delimiter: '/' }, { path: 'Archive', name: 'Archive', delimiter: '/' },
    ] } }));
    await page.route('**/api/dashboard/mail/ma-e2e/message/**', r => {
      const [id, action] = r.request().url().split('/message/')[1].split('?')[0].split('/');
      mailCalls.push({ method: r.request().method(), id, action, body: r.request().postData() });
      const m = mails.find(x => x.id === id);
      if (r.request().method() === 'PATCH') { const b = JSON.parse(r.request().postData()); if ('seen' in b) m.unread = !b.seen; if ('flag' in b) m.flagColor = b.flag; }
      else m.gone = true;
      r.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/dashboard/mail/ma-e2e/recent-folders', r => r.fulfill({ json: { ok: true } }));
    // Sections open from the start (clicking a summary could race the tile's re-render after an action)
    await page.addInitScript(() => localStorage.setItem('today-att-open', JSON.stringify({ mail: true, overdue: true, due: true })));
    await page.goto('/today');

    // Mail: right swipe → Mark as read
    const mail = page.locator('details.today-att[data-key="mail"]');
    await swipe(page, mail.locator('.today-mail-row', { hasText: 'First unread' }), 200);
    await mail.locator('[data-today-swipe="read"]').click();
    await expect(mail.locator('.today-mail-row', { hasText: 'First unread' })).toHaveCount(0);
    expect(mailCalls.at(-1)).toMatchObject({ method: 'PATCH', id: '11' });
    expect(JSON.parse(mailCalls.at(-1).body)).toEqual({ seen: true });

    // Mail: right swipe → Flag (orange by default) next to Mark as read
    await swipe(page, mail.locator('.today-mail-row', { hasText: 'Second unread' }), 200);
    await expect(mail.locator('.mv-swipe-actions--start [data-today-swipe]')).toHaveCount(2);
    await mail.locator('[data-today-swipe="flag"]').click();
    await expect.poll(() => mailCalls.at(-1)).toMatchObject({ method: 'PATCH', id: '12' });
    expect(JSON.parse(mailCalls.at(-1).body)).toEqual({ flag: 'orange' });

    // Mail: left swipe → Move → folder picker (current folder INBOX not offered)
    await swipe(page, mail.locator('.today-mail-row', { hasText: 'Second unread' }), -200);
    await mail.locator('[data-today-swipe="move"]').click();
    await expect(page.locator('.today-picker .mv-picker-item')).toHaveText(['Archive']);
    await page.locator('.today-picker .mv-picker-item', { hasText: 'Archive' }).click();
    await expect.poll(() => mailCalls.at(-1)).toMatchObject({ method: 'POST', id: '12', action: 'move' });
    expect(JSON.parse(mailCalls.at(-1).body)).toEqual({ folder: 'Archive' });
    await expect(mail).toHaveCount(0);   // no unread mail left

    // Card: left swipe → Move to column → DONE
    const overdue = page.locator('details.today-att[data-key="overdue"]');
    await swipe(page, overdue.locator('.today-kcard', { hasText: 'Overdue report' }), -200);
    await overdue.locator('[data-today-swipe="move"]').click();
    await expect(page.locator('.today-picker .mv-picker-item')).toHaveText(['DONE']);
    await page.locator('.today-picker .mv-picker-item', { hasText: 'DONE' }).click();
    await expect.poll(() => state.patches['e2e-today']?.length).toBe(1);
    const cols = state.patches['e2e-today'][0].updatedColumns;
    expect(cols.find(c => c.id === 'c-todo').cards.map(c => c.id)).toEqual(['id-due1']);
    expect(cols.find(c => c.id === 'c-done').cards.map(c => c.id)).toEqual(['id-od1']);

    // Card: right swipe → Edit opens the card dialog in place
    const due = page.locator('details.today-att[data-key="due"]');
    const sendOffer = due.locator('.today-kcard', { hasText: 'Send offer' });
    await swipe(page, sendOffer, 120);
    await expect(due.locator('[data-today-swipe="edit"]')).toBeVisible();
    await due.locator('[data-today-swipe="edit"]').click();
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#cardText')).toHaveValue('Send offer');
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal')).toBeHidden();

    // Card: left swipe → Delete asks first; Cancel keeps the card
    await swipe(page, due.locator('.today-kcard', { hasText: 'Send offer' }), -200);
    await due.locator('[data-today-swipe="delete"]').click();
    await expect(page.locator('#dialogMsg')).toHaveText('Delete card "Send offer"?');
    await page.click('#dialogCancelBtn');
    expect(state.patches['e2e-today']).toHaveLength(1);
  });

  test('E-T-31 widget mode button: one open at a time (header tap), all collapsed, all open', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [
      { id: 'agenda', col: 0, order: 0, size: 'container' },
      { id: 'attention', col: 0, order: 1, size: 'container' },
      { id: 'progress', col: 0, order: 2, size: 'container' },
    ] } } };
    await mockApis(page, state);
    await page.goto('/today');
    const btn = page.locator('#todayBar [data-bar="collapse"]');
    await expect(btn).toBeVisible();
    const collapsed = () => page.evaluate(() =>
      [...document.querySelectorAll('#todayGrid .today-tile')].filter(t => t.classList.contains('today-tile--collapsed')).map(t => t.dataset.tile));
    expect(await collapsed()).toEqual([]);

    await btn.click();   // all open → one at a time: the first open tile stays open
    expect(await collapsed()).toEqual(['attention', 'progress']);
    await page.locator('.today-tile[data-tile="attention"] .today-tile-title').click();   // single tap on phones
    expect(await collapsed()).toEqual(['agenda', 'progress']);
    await page.locator('.today-tile[data-tile="attention"] .today-tile-title').click();   // closing keeps the others closed
    expect(await collapsed()).toEqual(['agenda', 'attention', 'progress']);

    await btn.click();   // → all collapsed
    expect(await collapsed()).toEqual(['agenda', 'attention', 'progress']);
    await page.locator('.today-tile[data-tile="agenda"] .today-tile-title').click();
    await page.locator('.today-tile[data-tile="progress"] .today-tile-title').click();
    expect(await collapsed()).toEqual(['attention']);   // free toggling outside "one at a time"

    await btn.click();   // → all open
    expect(await collapsed()).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem('today-collapse-mode'))).toBe('open');
  });

  test('E-T-32 phone week view: hours fixed while the days scroll, today centred, swipe past the last day offers the next week', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await page.goto('/today?cal=week');
    const week = page.locator('#calViewBody .cv-week');
    await expect(week.locator('.cv-daycol')).toHaveCount(7);
    // Today's column is centred in the area right of the hours (as far as the scroll range allows)
    const pos = () => page.evaluate(ymd => {
      const w = document.querySelector('#calViewBody .cv-week');
      const hours = w.querySelector('.cv-hours').getBoundingClientRect();
      const col = w.querySelector(`.cv-daycol[data-date="${ymd}"]`).getBoundingClientRect();
      return { left: w.scrollLeft, max: w.scrollWidth - w.clientWidth, hoursX: hours.left - w.getBoundingClientRect().left,
        colMid: col.left + col.width / 2, areaMid: hours.right + (w.getBoundingClientRect().right - hours.right) / 2 };
    }, TODAY);
    const p0 = await pos();
    expect(p0.max).toBeGreaterThan(0);
    if (p0.left > 1 && p0.left < p0.max - 1) expect(Math.abs(p0.colMid - p0.areaMid)).toBeLessThan(3);
    // Scrolled to the end: the hours stay where they are
    await week.evaluate(w => { w.scrollLeft = w.scrollWidth; });
    const p1 = await pos();
    expect(p1.left).toBe(p1.max);
    expect(Math.round(p1.hoursX)).toBe(0);
    // Swipe left at the last day → offer the next week; tapping it shows that week from its first day
    const firstBefore = await week.locator('.cv-daycol').first().getAttribute('data-date');
    const shift = days => ymd(new Date(new Date(`${firstBefore}T12:00:00`).getTime() + days * 86400000));
    const edgeSwipe = async dx => {   // touch pull from the middle of the grid; native scroll stops at the edge
      const box = await week.boundingBox();
      const cdp = await page.context().newCDPSession(page);
      const y = box.y + box.height / 2, x0 = box.x + box.width / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + dx * i / 8, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
    await edgeSwipe(-80);
    const offer = page.locator('#calViewBody .cv-edge-offer--next');
    await expect(offer).toHaveText(/Next week/);
    await offer.click();
    await expect(week.locator('.cv-daycol').first()).toHaveAttribute('data-date', shift(7));
    expect(await week.evaluate(w => w.scrollLeft)).toBe(0);

    // At the first day: a pull right offers the previous week, a second pull jumps there (at its last day)
    await edgeSwipe(80);
    await expect(page.locator('#calViewBody .cv-edge-offer--prev')).toHaveText(/Previous week/);
    await edgeSwipe(80);
    await expect(week.locator('.cv-daycol').first()).toHaveAttribute('data-date', shift(0));
    await expect(page.locator('#calViewBody .cv-edge-offer')).toHaveCount(0);
    await expect.poll(() => week.evaluate(w => w.scrollWidth - w.clientWidth - w.scrollLeft)).toBeLessThan(2);

    // One long pull past the last day: offer, then the jump in the same gesture
    await edgeSwipe(-200);
    await expect(week.locator('.cv-daycol').first()).toHaveAttribute('data-date', shift(7));
  });

  test('E-T-33 swipe actions on the cards of Boards → "Last edited"', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'boards', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    const board = { board: { columns: [
      { id: 'c-todo', title: 'TODO', cards: [{ id: 'id-due1', text: 'Send offer' }] },
      { id: 'c-done', title: 'DONE', cards: [] },
    ] } };
    await mockBoard(page, 'e2e-today', board, state);
    await page.route('**/api/boards', r => r.fulfill({ json: [{ name: 'e2e-today', columnBadges: [] }] }));
    await page.route('**/api/dashboard/recent?**', r => r.fulfill({ json: [
      { type: 'card', board: 'e2e-today', id: 'id-due1', title: 'Send offer', context: 'TODO', at: new Date().toISOString() },
      { type: 'note', board: 'e2e-today', id: 'n-abc', title: 'A note', at: new Date().toISOString() },
    ] }));
    await page.goto('/today');
    const recent = page.locator('.today-tile[data-tile="boards"] details.today-recent');
    await recent.locator('summary').click();
    // Only cards swipe (notes have no swipe wrapper)
    await expect(recent.locator('.today-swipe > .dashboard-recent-item')).toHaveCount(1);
    await swipe(page, recent.locator('.dashboard-recent-item', { hasText: 'Send offer' }), -200);
    await recent.locator('[data-today-swipe="move"]').click();
    await expect(page.locator('.today-picker .mv-picker-item')).toHaveText(['DONE']);
    await page.locator('.today-picker .mv-picker-item', { hasText: 'DONE' }).click();
    await expect.poll(() => state.patches['e2e-today']?.length).toBe(1);
    const cols = state.patches['e2e-today'][0].updatedColumns;
    expect(cols.find(c => c.id === 'c-done').cards.map(c => c.id)).toEqual(['id-due1']);
    expect(page.url()).toMatch(/\/today$/);   // the swipe did not follow the card's link
  });

  test('E-T-34 phone calendar: touch edit mode — tap marks the event, moves only after 1 s, stays editable 5 s after the change', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    const puts = [];
    await page.route('**/api/dashboard/calendar/ca-e2e/event/**', r => {
      if (r.request().method() === 'PUT') { puts.push(JSON.parse(r.request().postData())); return r.fulfill({ json: { ok: true } }); }
      return r.fulfill({ status: 404, json: { error: 'not mocked' } });
    });
    await page.goto('/today?cal=week');
    const ev = page.locator('#calViewBody .cv-timed', { hasText: 'Planning meeting' });
    await expect(ev).toBeVisible();
    const touch = async (from, dy) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y: from.y + dy * i / 8 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
    const centre = async () => { const b = await ev.boundingBox(); return { x: b.x + b.width / 2, y: b.y + 8 }; };

    // Dragging before the tap: no change (the grid may scroll, the event is not moved)
    await touch(await centre(), 60);
    expect(puts).toHaveLength(0);
    await expect(ev).not.toHaveClass(/cv-ev--touch-edit/);

    // Tap → marked; a drag right away does not move it
    await ev.tap();
    await expect(ev).toHaveClass(/cv-ev--touch-edit/);
    await expect(ev).not.toHaveClass(/cv-ev--touch-ready/);
    await expect(page.locator('#dashboardDetail .modal')).toBeHidden();   // no detail panel
    await touch(await centre(), 48);
    expect(puts).toHaveLength(0);

    // 1 s later: ready — a drag moves it one hour later
    await expect(ev).toHaveClass(/cv-ev--touch-ready/);
    await page.locator('#calViewBody .cv-week').evaluate(w => { w.scrollTop = 7 * 48 - 10; });
    await touch(await centre(), 48);
    await expect.poll(() => puts.length).toBe(1);
    expect(new Date(puts[0].start).getHours()).toBe(10);
    // Still in edit mode after the change (also after the reload re-rendered it) …
    await expect(page.locator('#calViewBody .cv-ev--touch-ready')).toHaveCount(1);
    // … until 5 s after it
    await expect(page.locator('#calViewBody .cv-ev--touch-edit')).toHaveCount(0, { timeout: 8000 });

    // A second tap on the marked event opens its details and ends the mode
    await ev.tap();
    await expect(ev).toHaveClass(/cv-ev--touch-edit/);
    await ev.tap();
    await expect(page.locator('#dashboardDetail .modal')).toBeVisible();
    await expect(page.locator('#calViewBody .cv-ev--touch-edit')).toHaveCount(0);
  });

  test('E-T-36 date, widget mode and Refresh share the first line; short date when narrow', async ({ page }) => {
    const state = { layouts: { sm: { columns: [{ width: 1 }], tiles: [{ id: 'agenda', col: 0, order: 0, size: 'container' }] } } };
    await mockApis(page, state);
    await page.goto('/today');
    const date = page.locator('#todayBar .today-bar-date strong');
    const sameLine = async () => {
      const [d, c, r] = await Promise.all([date, page.locator('#todayBar [data-bar="collapse"]'),
        page.locator('#todayBar .today-bar-refresh-sm[data-bar="refresh"]')].map(l => l.boundingBox()));
      const mid = b => b.y + b.height / 2;
      expect(Math.abs(mid(c) - mid(d))).toBeLessThan(12);
      expect(Math.abs(mid(r) - mid(d))).toBeLessThan(12);
    };
    await sameLine();
    const long = await date.getAttribute('data-long');
    const short = await date.getAttribute('data-short');
    expect(short).toMatch(/, \d\d\.\d\d\.\d{4}$/);

    await page.setViewportSize({ width: 280, height: 700 });
    await expect(date).toHaveText(short);
    await sameLine();
    await page.setViewportSize({ width: 700, height: 844 });
    await expect(date).toHaveText(long);
    await sameLine();
  });
});

// Real (space-taking) scrollbars: headless Chrome hides them by default, so a column scrollbar never
// changes the column width there — the flicker loop of E-T-70 needs them
test.describe('Today page — classic scrollbars', () => {
  test('E-T-70 no flicker: a Stickies + Applications column at every height around its overflow limit stays still', async ({}, testInfo) => {
    // Stickies sizes itself from the column width; a column scrollbar coming and going changed that width,
    // the Stickies height and so the overflow again — an endless loop at heights close to the limit.
    // Own browser: launch options can't be set per describe (forces a new worker)
    test.setTimeout(120_000);
    const browser = await chromium.launch({ ...testInfo.project.use.launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
    const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, storageState: AUTH_STATE });
    const page = await context.newPage();
    try {
    const t = (id, col, order, size) => ({ id, col, order, size });
    const state = { layouts: { lg: { columns: [{ width: 2 }, { width: 1 }], tiles: [
      t('agenda', 0, 0, '1/1'), t('stickies', 1, 0, 'container'), t('cvapp', 1, 1, 'available') ] } } };
    await mockApis(page, state);
    await mockStickies(page, state);
    await page.setViewportSize({ width: 1270, height: 700 });
    await page.goto('/today');
    await expect(page.locator('.today-stk-paper--top')).toBeVisible();
    await expect(page.locator('.today-tile[data-tile="cvapp"]')).toContainText('Engineering Manager');
    await page.evaluate(() => document.fonts.ready);
    // Mutations of the grid's classes / styles within 400 ms
    const restlessFor = () => page.evaluate(() => new Promise(resolve => {
      let n = 0;
      const mo = new MutationObserver(list => { for (const m of list) if (m.oldValue !== m.target.getAttribute(m.attributeName)) n++; });
      mo.observe(document.getElementById('todayGrid'), { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style'] });
      setTimeout(() => { mo.disconnect(); resolve(n); }, 400);
    }));
    // Heights from "fits" to "clearly over"; a loop keeps changing — a one-time re-fit (late font) does not,
    // so only a height that is still restless in a second window counts
    const restless = [];
    for (let h = Number(process.env.FLICKER_FROM || 740); h <= Number(process.env.FLICKER_TO || 840); h += Number(process.env.FLICKER_STEP || 2)) {   // looped at 792 px before the fix
      await page.setViewportSize({ width: 1270, height: h });
      await page.waitForTimeout(250);
      const n = (await restlessFor()) && await restlessFor();
      if (n) restless.push(`${h}px: ${n}`);
      if (process.env.FLICKER_LOG) console.log(h, n, await page.locator('.today-col').nth(1).evaluate(c => `${c.className} sh=${c.scrollHeight} ch=${c.clientHeight} w=${c.clientWidth}`));
    }
    if (process.env.FLICKER_LOG) console.log(restless.join('\n'));
    expect(restless).toEqual([]);
    } finally { await browser.close(); }
  });
});
