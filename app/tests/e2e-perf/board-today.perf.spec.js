'use strict';
/**
 * Browser performance benchmarks (E-PF-*) — `npm run test:perf` (playwright.perf.config.js, port 3105).
 *
 * Board page: two synthetic boards shaped like the real large ones (tests/perf/fixtures.js) are
 * written to `e2e-perf-jobs` / `e2e-perf-org` and deleted afterwards. Measured: time to the
 * first card, render() in Chrome, long tasks, transferred bytes, the 5 s change poll, one save.
 * Today page: real board aggregates (the installation's boards plus the perf boards); mail,
 * calendar, weather and CV-App are mocked (no external requests). Measured: first load until
 * every tile is in, quiet auto-refreshes — requests, bytes, re-rendered tiles, long tasks.
 * Numbers go to tests/perf/results/latest.json (section "browser"), budgets in budgets.json.
 */
const { test, expect } = require('@playwright/test');
const fs   = require('fs');
const path = require('path');
const { PRESETS } = require('../perf/fixtures');
const { record, expectMax, expectWithinBudget } = require('../perf/bench');

const BASE_URL   = process.env.E2E_BASE_URL;
const AUTH_STATE = path.join(__dirname, '../e2e/.auth-state.json');
const BOARDS     = { 'e2e-perf-jobs': PRESETS.JOBS_LIKE, 'e2e-perf-org': PRESETS.ORG_LIKE };

test.use({ storageState: AUTH_STATE });

function authHeaders(extra = {}) {
  const state  = JSON.parse(fs.readFileSync(AUTH_STATE, 'utf8'));
  const cookie = state.cookies.find(c => c.name === 'kanban-session');
  return { Cookie: cookie ? `kanban-session=${cookie.value}` : '', ...extra };
}
const api = (method, p, body) => fetch(`${BASE_URL}${p}`, {
  method, headers: authHeaders({ 'Content-Type': 'application/json' }),
  body: body !== undefined ? JSON.stringify(body) : undefined,
});

/** p50 / p95 of a list of ms values, like bench.js. */
function stats(name, times) {
  const s = [...times].sort((a, b) => a - b);
  const at = p => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p / 100 * s.length) - 1))];
  const r = n => Math.round(n * 100) / 100;
  const res = { name, runs: s.length, p50: r(at(50)), p95: r(at(95)), min: r(s[0]), max: r(s[s.length - 1]) };
  record('timings', { [name]: res });
  return res;
}

/** Long tasks (> 50 ms main-thread blocks) collected from the first paint on. */
async function trackLongTasks(page) {
  await page.addInitScript(() => {
    window.__longTasks = [];
    try {
      new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longTasks.push(Math.round(e.duration)); })
        .observe({ type: 'longtask', buffered: true });
    } catch { /* unsupported */ }
  });
}

/** Record every render() call (start, duration) — wrapped once the classic scripts ran. */
async function trackRenders(page) {
  await page.addInitScript(() => {
    window.__renders = [];
    document.addEventListener('DOMContentLoaded', () => {
      const orig = render;
      // eslint-disable-next-line no-global-assign
      render = function () { const t = performance.now(); orig.apply(this, arguments); window.__renders.push(Math.round(performance.now() - t)); };
    });
  });
}

/** Count API requests and transferred body bytes (encoded, i.e. after gzip) while `fn` runs. */
async function traffic(page, fn, filter = () => true) {
  const seen = [];
  const onResp = res => {
    const req = res.request();
    if (!new URL(req.url()).pathname.startsWith('/api/') || !filter(req)) return;
    const status = res.status();
    // request.sizes() never settles for 304 responses — they carry no body, count 0 bytes
    const bytes = status === 304 ? Promise.resolve(0) : Promise.race([
      res.finished().then(() => req.sizes()).then(sz => sz.responseBodySize),
      new Promise(r => setTimeout(r, 5000)).then(() => res.body().then(b => b.length, () => 0)),
    ]);
    seen.push(bytes.then(b => ({ url: req.url(), bytes: b, status })).catch(() => null));
  };
  page.on('response', onResp);
  try { await fn(); } finally { page.off('response', onResp); }
  const list = (await Promise.all(seen)).filter(Boolean);
  return { requests: list.length, bytes: list.reduce((a, b) => a + b.bytes, 0), statuses: list.map(l => l.status), urls: list.map(l => new URL(l.url).pathname) };
}

// Mail / calendar / weather / CV-App never leave the test; Today config refresh = 1 minute
async function mockExternal(page) {
  await page.route('**/api/dashboard/config', r => r.request().method() === 'GET'
    ? r.fulfill({ json: { calendarAccounts: [], mailAccounts: [] } }) : r.fulfill({ json: { ok: true } }));
  await page.route(/\/api\/dashboard\/mail(\/|\?|$)/, r => r.fulfill({ json: [] }));
  await page.route(/\/api\/dashboard\/calendar(\/|\?|$)/, r => r.fulfill({ json: [] }));
  await page.route('**/api/today/widgets/weather', r => r.fulfill({ status: 400, json: { error: 'No weather location configured' } }));
  await page.route('**/api/today/widgets/cvapp', r => r.fulfill({ status: 400, json: { error: 'CV-App not configured' } }));
  await page.route('**/api/today/config', async r => {
    if (r.request().method() !== 'GET') return r.fulfill({ json: { ok: true } });
    const res = await r.fetch();
    const json = await res.json();
    return r.fulfill({ response: res, json: { ...json, refreshMinutes: 1 } });
  });
  await page.route('**/api/today/collapsed', r => r.fulfill({ json: { ok: true, collapsed: {} } }));
}

test.beforeAll(async () => {
  for (const [name, make] of Object.entries(BOARDS)) {
    await api('POST', `/api/boards/${name}`);
    const r = await api('PUT', `/api/${name}/board`, make());
    expect(r.ok).toBe(true);
  }
});

test.afterAll(async () => {
  for (const name of Object.keys(BOARDS)) await api('DELETE', `/api/boards/${name}`);
});

for (const name of Object.keys(BOARDS)) {
  test(`E-PF-1 board page ${name}: first card, render(), poll, save`, async ({ page }) => {
    await trackLongTasks(page);
    await trackRenders(page);
    await mockExternal(page);
    // The attachment set is the last thing the board page loads at startup (settings.js#afterAuth)
    const attachSet = page.waitForResponse(r => new URL(r.url()).pathname === `/api/${name}/cards/attachments`);
    const load = await traffic(page, async () => {
      await page.goto(`/board/${name}`);
      await page.locator('#board .card').first().waitFor();
    });
    const firstCard = await page.evaluate(() => performance.now());
    const nav = await page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      return { domContentLoaded: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) };
    });
    await attachSet;
    await page.waitForTimeout(300);
    const startupRenders = await page.evaluate(() => window.__renders.splice(0));
    const dom = await page.evaluate(() => ({ cards: document.querySelectorAll('#board .card').length, nodes: document.querySelectorAll('#board *').length }));

    // render() in Chrome (layout included: the scroll restore forces it anyway) — a full rebuild
    // (no reusable columns), after one card moved between two columns, and without any change
    const renderTimes = prep => page.evaluate(p => {
      const out = [];
      for (let i = 0; i < 8; i++) {
        if (p === 'full') _colCache.clear();
        if (p === 'move') { const a = state.columns[i % 2], b = state.columns[1 - i % 2]; if (a.cards.length) b.cards.unshift(a.cards.shift()); }
        const t = performance.now(); render(); void document.body.offsetHeight; out.push(performance.now() - t);
      }
      return out;
    }, prep);
    const rend     = stats(`browser render ${name}`, await renderTimes('full'));
    const rendMove = stats(`browser render after move ${name}`, await renderTimes('move'));
    const rendSame = stats(`browser render unchanged ${name}`, await renderTimes('same'));

    // Change poll (every 5 s): nothing changed → 304, the board is not sent again
    const poll = await traffic(page, async () => {
      for (let i = 0; i < 6; i++) await page.evaluate(() => checkForUpdates());
    }, req => new URL(req.url()).pathname === `/api/${name}/board`);

    // One save: move the first card of the second column to the top of the first
    const save = await page.evaluate(async () => {
      const t0 = performance.now();
      const [card] = state.columns[1].cards.splice(0, 1);
      state.columns[0].cards.unshift(card);
      const patch = buildPatch(baseState, state);
      const tPatch = performance.now() - t0;
      const body = JSON.stringify(patch).length;
      const resp = new Promise(res => {
        const orig = window.fetch;
        window.fetch = async (...a) => { const r = await orig(...a); if (a[1]?.method === 'PATCH') { window.fetch = orig; res(performance.now()); } return r; };
      });
      const tSched = performance.now();
      schedulesSave();
      const tDone = await resp;
      return { buildPatchMs: Math.round(tPatch * 100) / 100, patchBytes: body, saveMs: Math.round(tDone - tSched - 600) };   // minus the 600 ms debounce
    });
    const longTasks = await page.evaluate(() => window.__longTasks);

    record('browser', { [name]: {
      firstCardMs: Math.round(firstCard), ...nav, ...dom,
      loadRequests: load.requests, loadBytes: load.bytes,
      startupRenders: { count: startupRenders.length, totalMs: startupRenders.reduce((a, b) => a + b, 0) },
      render: rend, renderAfterMove: rendMove, renderUnchanged: rendSame, poll: { requests: poll.requests, bytes: poll.bytes },
      save, longTasks: { count: longTasks.length, totalMs: longTasks.reduce((a, b) => a + b, 0), max: Math.max(0, ...longTasks) },
    } });
    expectWithinBudget(rend, expect);
    expectWithinBudget(rendMove, expect);
    expectMax(`browser ${name} firstCardMs`, Math.round(firstCard), expect);
    expectMax(`browser ${name} pollBytes`, poll.bytes, expect);
    expectMax(`browser ${name} patchBytes`, save.patchBytes, expect);
    expectMax(`browser ${name} startupRenders`, startupRenders.length, expect);
    expect(poll.statuses.every(s => s === 304)).toBe(true);
  });
}

test('E-PF-2 Today: first load and quiet auto-refreshes', async ({ page }) => {
  await trackLongTasks(page);
  // ms after navigation start at which each tile got its data (data-loaded="1")
  await page.addInitScript(() => {
    window.__tileLoaded = {};
    new MutationObserver(list => {
      for (const m of list) {
        const el = m.target;
        if (el.dataset?.loaded === '1' && el.dataset.tile && !(el.dataset.tile in window.__tileLoaded)) window.__tileLoaded[el.dataset.tile] = Math.round(performance.now());
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-loaded'] });
  });
  await mockExternal(page);
  const loaded = () => page.waitForFunction(() => /Refreshed at|Partial load/.test(document.getElementById('dashboardFetchedAt')?.textContent || ''));

  const first = await traffic(page, async () => {
    await page.goto('/today');
    await loaded();
  });
  const firstMs = await page.evaluate(() => performance.now());
  const tiles = await page.evaluate(() => [...document.querySelectorAll('#todayGrid .today-tile')].map(t => t.dataset.tile));
  const tileLoaded = await page.evaluate(() => window.__tileLoaded);
  // Board data tiles (cards, boards, achievements …) — the notes tile waits for the WebDAV check on purpose
  const boardTilesMs = Math.max(0, ...['agenda', 'attention', 'boards', 'progress'].map(id => tileLoaded[id] || 0));

  // Which tile bodies change on a refresh with unchanged data
  await page.evaluate(() => {
    window.__rerendered = new Set();
    for (const body of document.querySelectorAll('#todayGrid .today-tile-body')) {
      const id = body.closest('.today-tile').dataset.tile;
      new MutationObserver(() => window.__rerendered.add(id)).observe(body, { childList: true, subtree: true });
    }
  });
  const runs = [];
  const perRefresh = [];   // tiles whose body changed, per refresh
  let refresh;
  for (let i = 0; i < 4; i++) {
    let ms;
    await page.evaluate(() => window.__rerendered.clear());
    const t = await traffic(page, async () => {
      ms = await page.evaluate(async () => { const t0 = performance.now(); await loadToday({ quiet: true }); return performance.now() - t0; });
    });
    runs.push(ms);
    refresh = t;
    perRefresh.push(await page.evaluate(() => [...window.__rerendered].sort()));
  }
  // The last refresh: the first ones may still settle (link icons that fail swap their <img>)
  const rerendered = perRefresh[perRefresh.length - 1];
  const r = stats('browser today quiet refresh', runs);
  const longTasks = await page.evaluate(() => window.__longTasks);

  record('browser', { today: {
    tiles, tileLoaded, boardTilesMs, firstLoadMs: Math.round(firstMs), firstLoadRequests: first.requests, firstLoadBytes: first.bytes,
    refresh: { ...r, requests: refresh.requests, bytes: refresh.bytes, urls: refresh.urls },
    rerenderedTiles: rerendered, rerenderedPerRefresh: perRefresh,
    longTasks: { count: longTasks.length, totalMs: longTasks.reduce((a, b) => a + b, 0), max: Math.max(0, ...longTasks) },
  } });
  expectWithinBudget(r, expect);
  expectMax('browser today boardTilesMs', boardTilesMs, expect);
  // shown from the server's index; the WebDAV check re-renders it afterwards only when it changed something
  expectMax('browser today notesTileMs', tileLoaded.notes || 0, expect);
  expectMax('browser today refreshBytes', refresh.bytes, expect);
  expectMax('browser today rerenderedTiles', rerendered.length, expect);
});
