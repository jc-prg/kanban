'use strict';
// "Today" page (/today): config (layouts per breakpoint + widget settings) and widget providers.
const express = require('express');
const multer  = require('multer');
const router  = express.Router();
const { writeRateLimit, uploadRateLimit }  = require('../../../backend/auth');
const { withHandler }                      = require('../../../backend/db');
const { getTodayConfig, saveTodayConfig, getDashboardConfig } = require('../../../backend/global-db');
const { validateTodayConfig, QA_ICON_FILE, schemaError } = require('../../../backend/schemas');
const { TODAY_ICONS_DIR }                  = require('../../../backend/config');
const { defaultTodayConfig, BREAKPOINTS }  = require('./defaults');
const { fetchTodayCards }                  = require('./cards');
const { fetchWeather, geocode }            = require('./weather');
const { fetchApplications }                = require('./cvapp');
const { fetchNoteTrees }                   = require('./notes');
const { fetchIcon, saveIcon, pruneIcons, MAX_ICON } = require('./quickaccess');
const search                               = require('./search');
const routeGeo                             = require('./route');

const _ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Widget providers — one entry per server-side data source. `fetch(settings, req)` gets the
 * widget's stored settings (secrets included); tiles without a provider (progress, boards,
 * agenda's calendar part) use existing endpoints.
 */
const PROVIDERS = {
  cards: {
    fetch: (settings, req) => {
      const date = typeof req.query.date === 'string' && _ISO_DAY.test(req.query.date)
        ? req.query.date : new Date().toISOString().slice(0, 10);
      return fetchTodayCards(date);
    },
  },
  weather: { fetch: settings => fetchWeather(settings) },
  cvapp:   { fetch: settings => fetchApplications(settings) },
  // Auto-refresh (?quiet=1): answer from the index, the WebDAV check runs in the background
  notes:   { fetch: (settings, req) => fetchNoteTrees({ waitMs: req.query.quiet === '1' ? 0 : 3000 }) },
};

async function _loadConfig() {
  const stored   = await getTodayConfig();
  const defaults = defaultTodayConfig();
  if (!stored) return defaults;
  return {
    ...defaults,
    ...stored,
    widgets: stored.widgets || {},
    layouts: stored.layouts || defaults.layouts,
  };
}

/** Config for the browser: secrets replaced by has* flags. */
function stripSecrets(cfg) {
  const widgets = { ...(cfg.widgets || {}) };
  if (widgets.cvapp) {
    const { apiKey, ...rest } = widgets.cvapp;
    widgets.cvapp = { ...rest, hasApiKey: !!apiKey };
  }
  return { ...cfg, widgets };
}

/** Keep the stored CV-App key unless a new one is sent; `hasApiKey: false` clears it. */
function mergeSecrets(stored, incoming) {
  const widgets = { ...(incoming.widgets || {}) };
  if (widgets.cvapp) {
    const { hasApiKey, ...cv } = widgets.cvapp;
    const storedKey = stored.widgets?.cvapp?.apiKey;
    if ((!('apiKey' in cv) || cv.apiKey === '') && storedKey && hasApiKey !== false) cv.apiKey = storedKey;
    if (!cv.apiKey) delete cv.apiKey;
    widgets.cvapp = cv;
  }
  return { ...incoming, widgets };
}

/** Semantic checks the JSON schema can't express. Returns an error message or null. */
function checkLayouts(layouts) {
  for (const bp of BREAKPOINTS) {
    const l = layouts?.[bp];
    if (!l) continue;
    const ids = new Set();
    const fill = new Set();   // columns that already have an "available" tile
    for (const t of l.tiles) {
      if (t.col >= l.columns.length) return `layouts.${bp}: tile "${t.id}" is in column ${t.col + 1}, but the layout has ${l.columns.length}`;
      if (ids.has(t.id)) return `layouts.${bp}: tile "${t.id}" appears twice`;
      if (t.size === 'available' && fill.has(t.col)) return `layouts.${bp}: column ${t.col + 1} has more than one tile of size "available"`;
      ids.add(t.id);
      if (t.size === 'available') fill.add(t.col);
    }
  }
  return null;
}

function checkWidgets(widgets) {
  const cv = widgets?.cvapp;
  if (cv) {
    for (const k of ['apiUrl', 'publicUrl']) {
      if (cv[k] && !/^https?:\/\/[^\s]+$/i.test(cv[k])) return `widgets.cvapp.${k} must be an http(s) URL`;
    }
  }
  const qa = widgets?.quickaccess;
  if (qa?.items) {
    const ids = new Set();
    for (const it of qa.items) {
      if (ids.has(it.id)) return `widgets.quickaccess: entry "${it.id}" appears twice`;
      ids.add(it.id);
    }
  }
  const w = widgets?.weather;
  if (w && (('lat' in w) !== ('lon' in w))) return 'widgets.weather needs both lat and lon';
  return null;
}

router.get('/today/config', withHandler(async (req, res) => {
  res.json(stripSecrets(await _loadConfig()));
}));

// Partial update: top-level keys that are sent replace the stored ones (layouts / widgets / showBar)
router.put('/today/config', writeRateLimit, withHandler(async (req, res) => {
  if (!validateTodayConfig(req.body)) return res.status(400).json({ error: schemaError(validateTodayConfig) });
  const err = checkLayouts(req.body.layouts) || checkWidgets(req.body.widgets);
  if (err) return res.status(400).json({ error: err });

  const stored = await _loadConfig();
  const incoming = 'widgets' in req.body ? mergeSecrets(stored, req.body) : req.body;
  const merged = { ...stored, ...incoming };
  await saveTodayConfig(merged);
  if ('widgets' in req.body) pruneIcons(merged).catch(() => {});   // icons of removed Quick access entries
  res.json({ ok: true, config: stripSecrets(merged) });
}));

// Widgets collapsed to their header, per breakpoint (the same on every device of that size).
// Only the sent breakpoint is replaced, so devices of other sizes don't overwrite each other.
const _TILE_ID = /^[a-z0-9-]{1,32}$/;
router.put('/today/collapsed', writeRateLimit, withHandler(async (req, res) => {
  const { bp, tiles } = req.body || {};
  if (!BREAKPOINTS.includes(bp)) return res.status(400).json({ error: `bp must be one of ${BREAKPOINTS.join(', ')}` });
  if (!Array.isArray(tiles) || tiles.length > 50 || !tiles.every(t => typeof t === 'string' && _TILE_ID.test(t)))
    return res.status(400).json({ error: 'tiles must be a list of up to 50 widget ids' });
  const stored = await _loadConfig();
  const collapsed = { ...(stored.collapsed || {}), [bp]: [...new Set(tiles)] };
  await saveTodayConfig({ ...stored, collapsed });
  res.json({ ok: true, collapsed });
}));

router.post('/today/config/reset-layouts', writeRateLimit, withHandler(async (req, res) => {
  const merged = { ...(await _loadConfig()), layouts: defaultTodayConfig().layouts };
  await saveTodayConfig(merged);
  res.json({ ok: true, config: stripSecrets(merged) });
}));

router.get('/today/widgets/:id', withHandler(async (req, res) => {
  const provider = Object.hasOwn(PROVIDERS, req.params.id) ? PROVIDERS[req.params.id] : null;
  if (!provider) return res.status(404).json({ error: 'Unknown widget' });
  const cfg = await _loadConfig();
  try {
    res.json(await provider.fetch(cfg.widgets?.[req.params.id] || {}, req));
  } catch (e) {
    res.status(e.statusCode || 502).json({ error: e.message || 'Widget failed' });
  }
}));

// ---- Search widget: one request per source (mail: per account), so fast sources show first ----

const SEARCH_TYPES = ['cards', 'notes', 'events', 'mail', 'applications'];

/** Sources the search can use: { types, mailAccounts: [{ id, label, color, webInterfaceUrl }], calendarAccounts: [{ id, label, color }] }. */
router.get('/today/search', withHandler(async (req, res) => {
  const [cfg, dash] = await Promise.all([_loadConfig(), getDashboardConfig()]);
  const mail = dash.mailAccounts || [];
  const types = ['cards', 'notes'];
  if ((dash.calendarAccounts || []).length) types.push('events');
  if (mail.length) types.push('mail');
  if (/^https?:\/\//i.test(cfg.widgets?.cvapp?.apiUrl || '')) types.push('applications');
  res.json({
    types,
    mailAccounts: mail.map(a => ({ id: a.id, label: a.label || a.id, color: a.color || null, webInterfaceUrl: a.webInterfaceUrl || null })),
    calendarAccounts: (dash.calendarAccounts || []).map(a => ({ id: a.id, label: a.label || a.id, color: a.color || null })),
  });
}));

/** `from` / `to` query parameters (YYYY-MM-DD, both optional and inclusive) → { from, to } or { error }. */
function _searchRange(query) {
  const out = {};
  for (const k of ['from', 'to']) {
    const v = query[k];
    if (v === undefined || v === '') continue;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(`${v}T00:00:00Z`))) return { error: `${k} must be YYYY-MM-DD` };
    out[k] = v;
  }
  if (out.from && out.to && out.from > out.to) return { error: 'from must not be after to' };
  return out;
}

router.get('/today/search/:type', withHandler(async (req, res) => {
  const { type } = req.params;
  if (!SEARCH_TYPES.includes(type)) return res.status(404).json({ error: 'Unknown search type' });
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 3 || q.length > 200) return res.status(400).json({ error: 'q must be 3–200 characters' });
  const full = req.query.full === '1' || req.query.full === 'true';
  // Find dialog: date range (events, mail) and one mail folder
  const range = _searchRange(req.query);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to } = range;
  const folder = typeof req.query.folder === 'string' && req.query.folder ? req.query.folder : undefined;
  if (folder && (folder.length > 500 || /[\r\n\0]/.test(folder))) return res.status(400).json({ error: 'Invalid folder' });
  try {
    if (type === 'cards') return res.json(await search.searchCards(q, { full }));
    if (type === 'notes') return res.json(await search.searchNotes(q, { full }));
    if (type === 'applications') {
      const cfg = await _loadConfig();
      return res.json(await search.searchApplications(q, { full, settings: cfg.widgets?.cvapp || {} }));
    }
    const dash = await getDashboardConfig();
    if (type === 'events') {
      // Find dialog: one calendar account (`account`), else all
      let accounts = dash.calendarAccounts || [];
      if (req.query.account) {
        accounts = accounts.filter(a => a.id === req.query.account);
        if (!accounts.length) return res.status(404).json({ error: 'Calendar account not found' });
      }
      return res.json(await search.searchEvents(q, { full, accounts, from, to }));
    }
    const account = (dash.mailAccounts || []).find(a => a.id === req.query.account);
    if (!account) return res.status(404).json({ error: 'Mail account not found' });
    res.json(await search.searchMail(account, q, { full, folder, from, to }));
  } catch (e) {
    res.status(e.statusCode || 502).json({ error: e.message || 'Search failed' });
  }
}));

// ---- Quick access icons (stored once under TODAY_ICONS_DIR, content-addressed names) ----

router.post('/today/quickaccess/icon', writeRateLimit, withHandler(async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!/^https?:\/\/\S+$/i.test(url) || url.length > 2000) return res.status(400).json({ error: 'url must be an http(s) URL' });
  try {
    res.json(await fetchIcon(url));
  } catch (e) {
    res.status(e.statusCode || 502).json({ error: e.message || 'Icon could not be loaded' });
  }
}));

const _iconUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ICON, files: 1 } }).single('file');

router.post('/today/quickaccess/icon/upload', uploadRateLimit, (req, res) => {
  _iconUpload(req, res, async err => {
    if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Image too large (max 512 KB)' : err.message });
    if (!req.file) return res.status(400).json({ error: 'file missing' });
    try {
      res.json(await saveIcon(req.file.buffer));
    } catch (e) {
      res.status(e.statusCode || 500).json({ error: e.message });
    }
  });
});

router.get('/today/quickaccess/icon/:file', (req, res) => {
  const { file } = req.params;
  if (!QA_ICON_FILE.test(file)) return res.status(400).json({ error: 'Invalid icon name' });
  res.set({
    'Cache-Control': 'private, max-age=31536000, immutable',   // content-addressed name
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",   // SVG opened directly
  });
  res.sendFile(file, { root: TODAY_ICONS_DIR }, err => {
    if (err && !res.headersSent) res.status(err.statusCode === 404 || err.code === 'ENOENT' ? 404 : 500).json({ error: 'Icon not found' });
  });
});

/**
 * Forecast for the MCP tool get_weather (open to `weather` access keys): no params = the widget's location,
 * `place` = first Open-Meteo geocoding hit (answer adds `place`), `lat` + `lon` = that point.
 */
router.get('/today/weather', withHandler(async (req, res) => {
  const { place, lat, lon } = req.query;
  try {
    if (place !== undefined) {
      const q = typeof place === 'string' ? place.trim() : '';
      if (q.length < 2 || q.length > 100) return res.status(400).json({ error: 'place must be 2–100 characters' });
      const [hit] = await geocode(q);
      if (!hit) return res.status(404).json({ error: `Place "${q}" not found` });
      const label = [hit.name, hit.admin1, hit.country].filter(Boolean).join(', ');
      return res.json({ ...(await fetchWeather({ lat: hit.lat, lon: hit.lon, label })), place: hit });
    }
    if (lat !== undefined || lon !== undefined) {
      const la = Number(lat), lo = Number(lon);
      if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180)
        return res.status(400).json({ error: 'lat and lon must be valid coordinates' });
      return res.json(await fetchWeather({ lat: la, lon: lo }));
    }
    const cfg = await _loadConfig();
    res.json(await fetchWeather(cfg.widgets?.weather || {}));
  } catch (e) {
    res.status(e.statusCode || 502).json({ error: e.message || 'Weather failed' });
  }
}));

router.get('/today/geocode', withHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) return res.status(400).json({ error: 'q must be 2–100 characters' });
  try {
    res.json({ results: await geocode(q) });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}));

// ---- Route widget: place search, reverse lookup, routes (features/today/backend/route.js) ----

const _num = v => (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const _validLatLon = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
function _point(v) {
  const m = typeof v === 'string' ? v.split(',') : [];
  if (m.length !== 2) return null;
  const lat = _num(m[0]), lon = _num(m[1]);
  return _validLatLon(lat, lon) ? { lat, lon } : null;
}
const _routeFail = (res, e) => res.status(e.statusCode || 502).json({ error: e.message });

router.get('/today/route/geocode', withHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 200) return res.status(400).json({ error: 'q must be 2–200 characters' });
  const limit = Math.min(10, Math.max(1, parseInt(req.query.limit, 10) || 5));
  try { res.json({ results: await routeGeo.geocode(q, limit) }); } catch (e) { _routeFail(res, e); }
}));

router.get('/today/route/reverse', withHandler(async (req, res) => {
  const lat = _num(req.query.lat), lon = _num(req.query.lon);
  if (!_validLatLon(lat, lon)) return res.status(400).json({ error: 'lat / lon invalid' });
  try { res.json(await routeGeo.reverse(lat, lon)); } catch (e) { _routeFail(res, e); }
}));

router.get('/today/route', withHandler(async (req, res) => {
  const from = _point(req.query.from), to = _point(req.query.to);
  if (!from || !to) return res.status(400).json({ error: 'from / to must be "lat,lon"' });
  const mode = req.query.mode || 'car';
  if (!routeGeo.ROUTE_MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${routeGeo.ROUTE_MODES.join(', ')}` });
  let depart = new Date();
  if (req.query.depart) {
    depart = new Date(String(req.query.depart));
    if (Number.isNaN(depart.getTime())) return res.status(400).json({ error: 'depart must be an ISO date / time' });
  }
  try { res.json(await routeGeo.route(from, to, mode, depart)); } catch (e) { _routeFail(res, e); }
}));

// ---- Map widget: loaded directly by the MCP tool `show_in_map` (no link to click) ----
// One slot in memory (single-user app): the latest `map=…` request; the open Today page polls it (today-route.js).
// Only the link's hash part is kept — the browser parses and validates it (_rtParseMapHash) like a clicked link.

const MAP_PUSH_TTL_MS = 10 * 60 * 1000;   // a push nobody picked up is not applied to a page opened much later
let _mapPush = { id: 0, hash: '', at: 0 };
const _MAP_HASH = /^(?:today)?#?(map=[A-Za-z0-9_.~%+=&,:*!'()-]{1,1900})$/;

router.post('/today/map/push', writeRateLimit, withHandler(async (req, res) => {
  const m = typeof req.body?.link === 'string' ? _MAP_HASH.exec(req.body.link.trim()) : null;
  if (!m) return res.status(400).json({ error: 'link must be a Map widget link (today#map=…)' });
  _mapPush = { id: _mapPush.id + 1, hash: m[1], at: Date.now() };
  res.json({ ok: true, id: _mapPush.id });
}));

// ?after=<id>: { id } plus { hash } when there is a newer, fresh push; without after only the current id (a page that
// just opened must not apply an old push)
router.get('/today/map/push', withHandler(async (req, res) => {
  const after = Number(req.query.after);
  const fresh = Number.isInteger(after) && _mapPush.id > after && Date.now() - _mapPush.at < MAP_PUSH_TTL_MS;
  res.json(fresh ? { id: _mapPush.id, hash: _mapPush.hash } : { id: _mapPush.id });
}));

module.exports = router;
module.exports._resetMapPush = () => { _mapPush = { id: 0, hash: '', at: 0 }; };   // tests
module.exports.stripSecrets = stripSecrets;
module.exports.mergeSecrets = mergeSecrets;
