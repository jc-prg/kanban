'use strict';
// Map widget (TODAY_TILES.map): square OpenStreetMap map, below it "Place" (search a place / address)
// and "Route" (by car, on foot, by bike or by public transport). Same approach as the CV-App's Suchradius view: the server
// proxies Nominatim (search / reverse), FOSSGIS OSRM (car / bike / foot) and Transitous (transit) —
// /api/today/route*, features/today/backend/route.js. Leaflet is loaded on first use (vendor-libs/leaflet).
//
// One planner (_rtCreate) per container: the tile body, and the full-screen panel #routeView that
// event locations open (openRouteTo — event detail panel, agenda rows; also on board pages).
// Default start = the home address from the settings (widgets.map.home); the browser location
// (geolocation, https only) on request, or automatically when allowed and no home is set.

const _RT_MODES = {
  car:     { label: 'Car',              icon: 'car',     osm: 'fossgis_osrm_car',  line: { color: '#c85b42', weight: 5, opacity: 0.85 } },
  foot:    { label: 'Walk',             icon: 'walk',    osm: 'fossgis_osrm_foot', line: { color: '#7c5cd6', weight: 5, opacity: 0.85, dashArray: '1 9', lineCap: 'round' } },
  bike:    { label: 'Bike',             icon: 'bike',    osm: 'fossgis_osrm_bike', line: { color: '#1f7ae0', weight: 5, opacity: 0.85 } },
  transit: { label: 'Public transport', icon: 'transit', osm: null,                line: { color: '#2e8b57', weight: 5, opacity: 0.9 } },
};
const _RT_WALK_LINE = { color: '#777', weight: 4, opacity: 0.85, dashArray: '2 7', lineCap: 'round' };
const _RT_LEG_LABELS = {
  WALK: 'Walk', BIKE: 'Bike', CAR: 'Car', BUS: 'Bus', COACH: 'Coach', TRAM: 'Tram', SUBWAY: 'Subway', SUBURBAN: 'S-Bahn',
  RAIL: 'Train', REGIONAL_RAIL: 'Regional train', REGIONAL_FAST_RAIL: 'Regional express', HIGHSPEED_RAIL: 'High-speed train',
  LONG_DISTANCE: 'Long-distance train', NIGHT_RAIL: 'Night train', FERRY: 'Ferry', AIRPLANE: 'Flight', FUNICULAR: 'Funicular',
  AERIAL_LIFT: 'Cable car', OTHER: 'Other',
};
const _RT_RECENT_MAX = 8;
const _RT_GERMANY = [[47.27, 5.87], [55.06, 15.04]];

// ---- Pure helpers (unit TU-38) ----

/** Minutes → "25 min" / "1 h 05 min". */
function _rtFmtMin(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
/** Road routes are estimates: "ca." + rounded up to 5 minutes. */
function _rtFmtApprox(min) { return `ca. ${_rtFmtMin(Math.ceil((Number(min) || 0) / 5) * 5)}`; }
function _rtFmtKm(km) { return `${(Number(km) || 0).toLocaleString(undefined, { maximumFractionDigits: 1 })} km`; }

/** Turn-by-turn directions on openstreetmap.org (car / bike / foot), else ''. */
function _rtOsmUrl(mode, a, b) {
  const engine = _RT_MODES[mode]?.osm;
  if (!engine || !a || !b) return '';
  const p = x => `${Number(x.lat).toFixed(5)},${Number(x.lon).toFixed(5)}`;
  return `https://www.openstreetmap.org/directions?engine=${engine}&route=${encodeURIComponent(`${p(a)};${p(b)}`)}`;
}

/** Recent destinations: `text` first, duplicates (case-insensitive) dropped, ≤ 8. */
function _rtAddRecent(list, text) {
  const t = String(text || '').trim();
  if (!t) return list.slice(0, _RT_RECENT_MAX);
  return [t, ...list.filter(x => x.toLowerCase() !== t.toLowerCase())].slice(0, _RT_RECENT_MAX);
}

/** Nominatim's long display_name → its first three parts (street, place …) for the field. */
function _rtShortLabel(label) {
  return String(label || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 3).join(', ');
}

/** Datetime-local value ("YYYY-MM-DDTHH:MM", local) → ISO string, '' when empty / invalid. */
function _rtDepartIso(v) {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** ISO string → datetime-local value (local time, "YYYY-MM-DDTHH:MM"), '' when invalid — inverse of _rtDepartIso. */
function _rtDepartLocal(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function _rtTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
/** Departure: time, with a short date when it is not today. */
function _rtClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const t = _rtTime(iso);
  const day = d.toDateString() === new Date().toDateString() ? '' : `${d.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: '2-digit' })} `;
  return day + t;
}

// ---- Storage (per browser) ----

function _rtLs(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function _rtLsSet(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } }
function _rtMode() { const m = _rtLs('route-mode', 'car'); return _RT_MODES[m] ? m : 'car'; }

// ---- Network ----

async function _rtJson(url) {
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

let _rtLeafletP = null;
/** Leaflet (JS + CSS) on first use — board pages and Today without the widget never load it. */
function _rtLoadLeaflet() {
  if (window.L?.map) return Promise.resolve(window.L);
  if (_rtLeafletP) return _rtLeafletP;
  const base = `${typeof BASE_PATH === 'string' ? BASE_PATH : ''}/vendor-libs/leaflet/`;
  _rtLeafletP = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${base}leaflet.css`;
      link.dataset.leaflet = '1';
      // Before the app's stylesheets, so route.css overrides Leaflet's defaults
      document.head.insertBefore(link, document.head.querySelector('link[rel="stylesheet"]'));
    }
    const s = document.createElement('script');
    s.src = `${base}leaflet.js`;
    s.onload = () => (window.L?.map ? resolve(window.L) : reject(new Error('Map library missing')));
    s.onerror = () => { _rtLeafletP = null; reject(new Error('Map library could not be loaded')); };
    document.head.appendChild(s);
  });
  return _rtLeafletP;
}

// ---- Home address (Settings → Dashboard → Map: widgets.map.home = { label, lat, lon }) ----

let _rtHomeCfg;   // board pages (no _todayCfg): loaded once; undefined = not loaded yet
function _rtHome() {
  const cfg = typeof _todayCfg !== 'undefined' && _todayCfg ? _todayCfg : { widgets: { map: { home: _rtHomeCfg } } };
  const h = cfg.widgets?.map?.home;
  return h && Number.isFinite(h.lat) && Number.isFinite(h.lon) ? h : null;
}
let _rtHomeP = null;
function _rtHomeKnown() { return !!(typeof _todayCfg !== 'undefined' && _todayCfg) || _rtHomeCfg !== undefined; }
function _rtEnsureHome() {
  if (_rtHomeKnown()) return Promise.resolve();
  return (_rtHomeP ||= _rtJson('/api/today/config')
    .then(c => { _rtHomeCfg = c.widgets?.map?.home || null; }, () => { _rtHomeCfg = null; })
    .finally(() => { _rtHomeP = null; _rtSyncRouteBtns(); }));
}

// Browser location already allowed for this site (Permissions API; never asks) — kept current
let _rtGeoGranted = false;
let _rtGeoDenied  = false;   // blocked for this site: the Place tab hides its location button
if (typeof navigator !== 'undefined') {
  navigator.permissions?.query?.({ name: 'geolocation' }).then(st => {
    const set = () => { _rtGeoGranted = st.state === 'granted'; _rtGeoDenied = st.state === 'denied'; _rtSyncRouteBtns(); _rtSyncGeoBtns(); };
    st.onchange = set;
    set();
  }).catch(() => {});
}

/** The browser can give a position here (API, secure context) and the site is not blocked. */
function _rtGeoAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.geolocation && window.isSecureContext !== false && !_rtGeoDenied;
}
/** Place tab location buttons: only where the browser allows a location. */
function _rtSyncGeoBtns() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('[data-rt-act="here"]').forEach(b => { b.hidden = !_rtGeoAvailable(); });
}

/** A route has a start without asking: home address set, or the browser location allowed. */
function _rtCanRoute() {
  return !!_rtHome() || (_rtGeoGranted && typeof navigator !== 'undefined' && !!navigator.geolocation && window.isSecureContext !== false);
}
/** Home as a resolved start. */
function _rtHomeEnd(h) { return { text: _rtShortLabel(h.label) || 'Home', lat: h.lat, lon: h.lon, label: h.label, home: true }; }

// ---- Planner ----

const _rtInstances = new WeakMap();   // root element → planner

function _rtHtml(uid) {
  const modeBtns = Object.entries(_RT_MODES).map(([id, m]) =>
    `<button type="button" class="rt-mode" data-rt-mode="${id}" role="radio" aria-checked="false" title="${escHtml(m.label)}" aria-label="${escHtml(m.label)}">${SVGICONS[m.icon](18, 18)}</button>`).join('');
  return `
    <div class="rt-map" aria-label="Map"></div>
    <div class="rt-side">
      <div class="rt-tabbar">
        <div class="rt-hist" role="group" aria-label="Previous searches and routes" hidden>
          <button type="button" class="rt-icon-btn" data-rt-act="back" title="Back" aria-label="Back" disabled>${SVGICONS.chevronLeft(14, 14)}</button>
          <span class="rt-hist-pos" aria-live="polite"></span>
          <button type="button" class="rt-icon-btn" data-rt-act="fwd" title="Forward" aria-label="Forward" disabled>${SVGICONS.chevronRight(14, 14)}</button>
        </div>
        <div class="rt-tabs" role="tablist" aria-label="Map mode">
          <button type="button" class="rt-tab" role="tab" data-rt-tab="place" aria-selected="false">${SVGICONS.pin(14, 14)} Place</button>
          <button type="button" class="rt-tab" role="tab" data-rt-tab="route" aria-selected="false">${SVGICONS.route(14, 14)} Route</button>
        </div>
        <button type="button" class="rt-icon-btn rt-modes-btn" data-rt-act="modes" aria-haspopup="menu"></button>
        <button type="button" class="rt-icon-btn rt-fs-btn" data-rt-act="fs" title="Full screen" aria-label="Full screen">${SVGICONS.fullscreen(14, 14)}</button>
      </div>
      <div class="rt-pane" data-rt-pane="place" role="tabpanel">
        <div class="rt-field">
          <input type="text" class="rt-input rt-input--place" data-rt-field="place" placeholder="Search a place or address" autocomplete="off" list="${uid}-recent" aria-label="Place">
          <button type="button" class="rt-icon-btn" data-rt-act="find" title="Search" aria-label="Search">${SVGICONS.search(15, 15)}</button>
          <button type="button" class="rt-icon-btn" data-rt-act="here" title="Show my current location" aria-label="Show my current location"${_rtGeoAvailable() ? '' : ' hidden'}>${SVGICONS.locate(16, 16)}</button>
        </div>
        <div class="rt-pick" data-rt-pick="place" hidden></div>
        <div class="rt-place"></div>
      </div>
      <div class="rt-pane" data-rt-pane="route" role="tabpanel" hidden>
      <div class="rt-modes" role="radiogroup" aria-label="Means of transport">${modeBtns}</div>
      <div class="rt-fields">
        <div class="rt-field">
          <span class="rt-dot rt-dot--from" aria-hidden="true"></span>
          <input type="text" class="rt-input rt-input--from" data-rt-field="from" placeholder="Start — address or place" autocomplete="off" aria-label="Start">
          <button type="button" class="rt-icon-btn rt-pick-btn" data-rt-pickbtn="from" title="Other matches for the start" aria-label="Other matches for the start" hidden>${SVGICONS.chevronDown ? SVGICONS.chevronDown(14, 14) : '▾'}</button>
          <button type="button" class="rt-icon-btn" data-rt-act="home" title="Start at home (Settings → Dashboard → Map)" aria-label="Start at home">${SVGICONS.home(16, 16)}</button>
          <button type="button" class="rt-icon-btn" data-rt-act="locate" title="Start at my location" aria-label="Start at my location">${SVGICONS.locate(16, 16)}</button>
        </div>
        <div class="rt-pick" data-rt-pick="from" hidden></div>
        <div class="rt-field">
          <span class="rt-dot rt-dot--to" aria-hidden="true"></span>
          <input type="text" class="rt-input rt-input--to" data-rt-field="to" placeholder="Destination — address or place" autocomplete="off" list="${uid}-recent" aria-label="Destination">
          <button type="button" class="rt-icon-btn rt-pick-btn" data-rt-pickbtn="to" title="Other matches for the destination" aria-label="Other matches for the destination" hidden>${SVGICONS.chevronDown ? SVGICONS.chevronDown(14, 14) : '▾'}</button>
          <button type="button" class="rt-icon-btn" data-rt-act="swap" title="Swap start and destination" aria-label="Swap start and destination">${SVGICONS.swap(16, 16)}</button>
        </div>
        <div class="rt-pick" data-rt-pick="to" hidden></div>
        <datalist id="${uid}-recent"></datalist>
        <label class="rt-depart" hidden><span>Departure</span><input type="datetime-local" data-rt-depart aria-label="Departure"></label>
      </div>
      <div class="rt-actions">
        <button type="button" class="btn btn-accent rt-go" data-rt-act="go">${SVGICONS.route(14, 14)} Route</button>
        <button type="button" class="btn" data-rt-act="clear" title="Clear start, destination and route">Clear</button>
      </div>
      <div class="rt-result"></div>
      </div>
      <div class="rt-msg" aria-live="polite"></div>
      <details class="rt-privacy">
        <summary>Data transfer</summary>
        <ul>
          <li><strong>OpenStreetMap</strong> map tiles: the visible map area</li>
          <li><strong>Nominatim</strong> (OSM Foundation): the place text you search for (also the home address when it is set); your location's coordinates for its address</li>
          <li><strong>FOSSGIS OSRM</strong>: start and destination coordinates (car, bike, walk)</li>
          <li><strong>Transitous</strong>: start and destination coordinates and the departure time (public transport)</li>
        </ul>
        Searches and routes go through this server; no name, e-mail or other identifier is sent.
      </details>
    </div>`;
}

let _rtUid = 0;

/** Planner in `container` (kept on re-render). Returns the instance.
 *  startOrder: where a route starts when no start is set — 'home' (home address, then the browser location
 *  when already allowed; Map widget, event locations) or 'here' (browser location first, then home; card locations). */
function _rtCreate(container, { onFs, startOrder = 'home' } = {}) {
  const existing = container.querySelector(':scope > .rt');
  if (existing && _rtInstances.has(existing)) return _rtInstances.get(existing);
  const root = document.createElement('div');
  root.className = 'rt';
  root.innerHTML = _rtHtml(`rt${++_rtUid}`);
  container.replaceChildren(root);
  const $ = sel => root.querySelector(sel);
  const inst = {
    root,
    mode: _rtMode(),
    tab: _rtLs('map-tab', 'place') === 'route' ? 'route' : 'place',
    ends: { from: null, to: null, place: null },   // { text, lat, lon, label, here?, home? } — resolved places
    hits: { from: [], to: [], place: [] },
    result: null,
    run: 0, findRun: 0,
    map: null, layer: null,
    onFs,
    startOrder: startOrder === 'here' ? 'here' : 'home',
    persistTab: startOrder !== 'here',   // card maps don't change the widget's last tab
  };
  _rtInstances.set(root, inst);
  root.classList.toggle('rt--card', inst.startOrder === 'here');   // card maps: compact route result (route.css)

  const input = f => $(`[data-rt-field="${f}"]`);
  inst.input = input;

  const syncModes = () => {
    root.querySelectorAll('[data-rt-mode]').forEach(b => {
      const on = b.dataset.rtMode === inst.mode;
      b.classList.toggle('rt-mode--on', on);
      b.setAttribute('aria-checked', String(on));
    });
    $('.rt-depart').hidden = inst.mode !== 'transit';
    _rtSyncModesBtn(inst);
  };
  const syncRecent = () => {
    $('datalist').innerHTML = _rtLs('route-recent', []).map(t => `<option value="${escHtml(t)}"></option>`).join('');
  };
  syncModes();
  syncRecent();
  _rtHistLoad(inst);
  _rtHistSync(inst);
  _rtSetTab(inst, inst.tab, { draw: false });

  root.addEventListener('click', e => {
    const tab = e.target.closest('[data-rt-tab]');
    if (tab) { _rtSetTab(inst, tab.dataset.rtTab); return; }
    const m = e.target.closest('[data-rt-mode]');
    if (m) { _rtSetMode(inst, m.dataset.rtMode); return; }
    const act = e.target.closest('[data-rt-act]')?.dataset.rtAct;
    if (act === 'go') _rtRouteNow(inst);
    else if (act === 'find') _rtFind(inst);
    else if (act === 'here') _rtFindHere(inst);
    else if (act === 'route-here') _rtRouteHere(inst);
    else if (act === 'home') {
      if (_rtUseHome(inst)) { if (inst.input('to').value.trim()) _rtGo(inst); }
      else _rtMsg(inst, 'No home address set — add one in Settings → Dashboard → Map.', 'err');
    }
    else if (act === 'locate') _rtLocate(inst, { silent: false }).then(ok => { if (ok && inst.input('to').value.trim()) _rtGo(inst); });
    else if (act === 'back') _rtHistGo(inst, -1);
    else if (act === 'fwd') _rtHistGo(inst, 1);
    else if (act === 'fs') _rtFsBorrow(inst);
    else if (act === 'modes') { e.stopPropagation(); _rtModesMenu(inst, e.target.closest('[data-rt-act]')); }
    const pickBtn = e.target.closest('[data-rt-pickbtn]');
    if (pickBtn) { e.stopPropagation(); _rtPickMenu(inst, pickBtn.dataset.rtPickbtn, pickBtn); }
    else if (act === 'swap') _rtSwap(inst);
    else if (act === 'clear') _rtClear(inst);
  });
  root.addEventListener('input', e => {
    const f = e.target.dataset?.rtField;
    if (!f) return;
    inst.ends[f] = null;   // typed text: geocoded again on the next route
    _rtShowPick(inst, f, []);
  });
  root.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    if (e.target.dataset?.rtField === 'place') { e.preventDefault(); _rtFind(inst); }
    else if (e.target.dataset?.rtField || e.target.matches('[data-rt-depart]')) { e.preventDefault(); _rtRouteNow(inst); }
  });
  root.addEventListener('change', e => {
    const sel = e.target.closest('.rt-pick select');
    if (sel) {
      const f = sel.closest('[data-rt-pick]').dataset.rtPick;
      const h = inst.hits[f][Number(sel.value)];
      if (!h) return;
      inst.ends[f] = { text: input(f).value, ...h };
      if (f === 'place') { _rtRenderPlace(inst); _rtDraw(inst, { fit: true }); } else _rtGo(inst);
      return;
    }
    if (e.target.matches('[data-rt-depart]') && inst.mode === 'transit' && inst.ends.from && inst.ends.to) _rtGo(inst);
  });

  _rtInitMap(inst);
  inst.ready = _rtEnsureHome().then(() => _rtDefaultStart(inst));
  return inst;
}

/** Fill an empty start on opening (never asks for the location).
 *  'home': home; without one, the browser location when it is already allowed.
 *  'here': the browser location when already allowed; home when no location can be had;
 *          otherwise left empty — a route asks for the location first (_rtStartAndGo). */
function _rtDefaultStart(inst) {
  const input = f => inst.input(f);
  if (input('from').value.trim()) return;
  if (inst.startOrder === 'here') {
    if (!_rtGeoAvailable()) { _rtUseHome(inst); return; }
    return navigator.permissions?.query?.({ name: 'geolocation' }).then(st => {
      if (input('from').value.trim()) return;
      if (st.state === 'granted') return _rtLocate(inst, { silent: true });
      if (st.state === 'denied') _rtUseHome(inst);
    }).catch(() => {});
  }
  if (_rtUseHome(inst)) return;
  return navigator.permissions?.query?.({ name: 'geolocation' }).then(st => {
    if (st.state === 'granted' && !input('from').value) return _rtLocate(inst, { silent: true });
  }).catch(() => {});
}

async function _rtInitMap(inst) {
  const el = inst.root.querySelector('.rt-map');
  let L;
  try { L = await _rtLoadLeaflet(); } catch (e) { el.innerHTML = `<p class="dashboard-empty">${escHtml(e.message)}</p>`; return; }
  if (!el.isConnected || inst.map) return;
  inst.map = L.map(el, { zoomSnap: 0.25, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
  }).addTo(inst.map);
  inst.layer = L.featureGroup().addTo(inst.map);
  inst.map.fitBounds(_RT_GERMANY);
  if (typeof ResizeObserver === 'function') {
    inst.ro = new ResizeObserver(() => inst.map?.invalidateSize());
    inst.ro.observe(el);
  }
  _rtDraw(inst, { fit: true });
}

/** After a size change (fullscreen, panel opened): re-measure and show the route / places again. */
function _rtInvalidate(inst) {
  setTimeout(() => {
    if (!inst?.map) return;
    inst.map.invalidateSize();
    _rtDraw(inst, { fit: true });
  }, 0);
}

function _rtMsg(inst, text, kind = '') {
  const el = inst.root.querySelector('.rt-msg');
  el.textContent = text || '';
  el.className = `rt-msg${kind ? ` rt-msg--${kind}` : ''}`;
}

/** Place | Route (last one per browser: localStorage map-tab). */
function _rtSetTab(inst, tab, { draw = true } = {}) {
  inst.tab = tab === 'route' ? 'route' : 'place';
  if (inst.persistTab) _rtLsSet('map-tab', inst.tab);
  inst.root.dataset.tab = inst.tab;
  // Card maps: the Place row carries the fullscreen icon (its tab bar is hidden there — overlay.css)
  const fs = inst.root.querySelector('[data-rt-act="fs"]');
  const fsHome = inst.startOrder === 'here' && inst.tab === 'place'
    ? inst.root.querySelector('[data-rt-pane="place"] .rt-field') : inst.root.querySelector('.rt-tabbar');
  if (fs && fsHome && fs.parentElement !== fsHome) fsHome.appendChild(fs);
  inst.root.querySelectorAll('[data-rt-tab]').forEach(b => {
    const on = b.dataset.rtTab === inst.tab;
    b.classList.toggle('rt-tab--on', on);
    b.setAttribute('aria-selected', String(on));
  });
  inst.root.querySelectorAll('[data-rt-pane]').forEach(p => { p.hidden = p.dataset.rtPane !== inst.tab; });
  _rtMsg(inst, '');
  if (draw) _rtDraw(inst, { fit: true });
}

/** Home address as start; false when none is set. */
function _rtUseHome(inst) {
  const h = _rtHome();
  if (!h) return false;
  inst.ends.from = _rtHomeEnd(h);
  const f = inst.input('from');
  f.value = inst.ends.from.text;
  f.title = h.label;
  _rtShowPick(inst, 'from', []);
  _rtMsg(inst, '');
  _rtDraw(inst);
  return true;
}

/** Settings changed: a start that is empty or the (old) home follows the new home. */
function _rtSyncHome(inst) {
  const cur = inst.ends.from, typed = inst.input('from').value.trim();
  if (typed && !cur?.home) return;
  if (inst.startOrder === 'here' && !cur?.home) return;   // left empty on purpose: a route asks for the location first
  const h = _rtHome();
  if (h && cur?.home && cur.lat === h.lat && cur.lon === h.lon && cur.label === h.label) return;
  if (!_rtUseHome(inst) && cur?.home) { inst.ends.from = null; inst.input('from').value = ''; inst.input('from').title = ''; _rtDraw(inst); }
}

/** Place tab: search the typed text, show the first match (others in a select). */
async function _rtFind(inst) {
  const run = ++inst.findRun;
  const text = inst.input('place').value.trim();
  if (!text) { _rtMsg(inst, 'Enter a place or address.', 'err'); inst.input('place').focus(); return; }
  _rtMsg(inst, 'Searching…');
  try {
    await _rtResolve(inst, 'place');
    if (run !== inst.findRun) return;
    _rtLsSet('route-recent', _rtAddRecent(_rtLs('route-recent', []), text));
    inst.root.querySelector('datalist').innerHTML = _rtLs('route-recent', []).map(t => `<option value="${escHtml(t)}"></option>`).join('');
    _rtMsg(inst, '');
    _rtHistRecord(inst);
  } catch (e) {
    if (run !== inst.findRun) return;
    inst.ends.place = null;
    _rtMsg(inst, e.message || 'Search failed', 'err');
  }
  _rtRenderPlace(inst);
  _rtDraw(inst, { fit: true });
}

function _rtRenderPlace(inst) {
  const p = inst.ends.place, box = inst.root.querySelector('.rt-place');
  if (!p) { box.innerHTML = ''; return; }
  const osm = `https://www.openstreetmap.org/?mlat=${p.lat.toFixed(5)}&mlon=${p.lon.toFixed(5)}#map=17/${p.lat.toFixed(5)}/${p.lon.toFixed(5)}`;
  box.innerHTML = `
    <div class="rt-place-label">${p.here ? SVGICONS.locate(14, 14) : SVGICONS.pin(14, 14)}<span>${escHtml(p.label)}</span></div>
    <div class="rt-actions">
      <button type="button" class="btn btn-accent rt-go" data-rt-act="route-here">${SVGICONS.route(14, 14)} Route here</button>
      <a class="rt-osm" href="${escHtml(osm)}" target="_blank" rel="noopener noreferrer">${SVGICONS.openLink(11, 11)} OpenStreetMap</a>
    </div>`;
}

/** Place → destination of a route (start: what is set — home by default). */
function _rtRouteHere(inst) {
  const p = inst.ends.place;
  if (!p) return;
  inst.input('to').value = p.text;
  inst.ends.to = { ...p };
  _rtShowPick(inst, 'to', inst.hits.place, p);
  _rtSetTab(inst, 'route', { draw: false });
  if (inst.startOrder === 'here') _rtStartAndGo(inst);   // card maps: location first, then home
  else _rtGo(inst);   // without a start: just the destination
}

function _rtSetMode(inst, mode) {
  if (!_RT_MODES[mode] || inst.mode === mode) return;
  inst.mode = mode;
  _rtLsSet('route-mode', mode);
  inst.root.querySelectorAll('[data-rt-mode]').forEach(b => {
    const on = b.dataset.rtMode === mode;
    b.classList.toggle('rt-mode--on', on);
    b.setAttribute('aria-checked', String(on));
  });
  inst.root.querySelector('.rt-depart').hidden = mode !== 'transit';
  _rtSyncModesBtn(inst);
  if (inst.ends.from && inst.ends.to) _rtGo(inst);
}

/** Card maps (≥ 640 px, CSS): one button in the tab bar instead of the mode buttons — the current mode's icon. */
function _rtSyncModesBtn(inst) {
  const btn = inst.root.querySelector('[data-rt-act="modes"]');
  const m = _RT_MODES[inst.mode];
  if (!btn || !m) return;
  btn.innerHTML = SVGICONS[m.icon](16, 16);
  btn.title = `Means of transport: ${m.label}`;
  btn.setAttribute('aria-label', btn.title);
}

/** The modes as a menu (icon + label, the current one ticked). */
function _rtModesMenu(inst, btn) {
  if (typeof openContextMenu !== 'function') return;
  const r = btn.getBoundingClientRect();
  openContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, Object.entries(_RT_MODES).map(([id, m]) => ({
    labelHtml: `<span class="rt-pick-check">${id === inst.mode ? '✓' : ''}</span><span class="ctx-icon">${SVGICONS[m.icon](14, 14)}</span>${escHtml(m.label)}`,
    action: () => _rtSetMode(inst, id),
  })));
}

function _rtSwap(inst) {
  const a = inst.input('from'), b = inst.input('to');
  [a.value, b.value] = [b.value, a.value];
  [inst.ends.from, inst.ends.to] = [inst.ends.to, inst.ends.from];
  [inst.hits.from, inst.hits.to] = [inst.hits.to, inst.hits.from];
  _rtShowPick(inst, 'from', inst.hits.from, inst.ends.from);
  _rtShowPick(inst, 'to', inst.hits.to, inst.ends.to);
  if (inst.ends.from && inst.ends.to) _rtGo(inst);
}

function _rtClear(inst) {
  inst.run++;
  for (const f of ['from', 'to']) { inst.input(f).value = ''; inst.ends[f] = null; _rtShowPick(inst, f, []); }
  inst.result = null;
  inst.root.querySelector('.rt-result').innerHTML = '';
  _rtMsg(inst, '');
  if (!_rtUseHome(inst)) { _rtDraw(inst); if (inst.map) inst.map.fitBounds(_RT_GERMANY); }
}

/** Several matches: a select under the field to pick another one.
 *  Card maps (startOrder 'here'): Place shows the select (also for one match) with a red pin in front instead
 *  of the place label; Start / Destination get a picker button after the field instead of the select, and the
 *  field's tooltip is the full label of the chosen place. */
function _rtShowPick(inst, f, hits, chosen) {
  inst.hits[f] = hits;
  const box = inst.root.querySelector(`[data-rt-pick="${f}"]`);
  const card = inst.startOrder === 'here';
  const idx = Math.max(0, hits.findIndex(h => chosen && h.lat === chosen.lat && h.lon === chosen.lon));
  if (card && f !== 'place') {
    box.hidden = true; box.innerHTML = '';
    const btn = inst.root.querySelector(`[data-rt-pickbtn="${f}"]`);
    if (btn) btn.hidden = hits.length < 2;
    inst.input(f).title = (chosen || inst.ends[f])?.label || '';
    return;
  }
  if (hits.length < (card ? 1 : 2)) { box.hidden = true; box.innerHTML = ''; return; }
  const tip = hits.length > 1 ? `${hits.length} matches — choose one` : hits[0].label;
  box.innerHTML = `${card ? `<span class="rt-pick-pin" aria-hidden="true">${SVGICONS.pin(14, 14)}</span>` : ''}<select aria-label="${escHtml(tip)}" title="${escHtml(tip)}">${hits.map((h, i) =>
    `<option value="${i}"${i === idx ? ' selected' : ''}>${escHtml(h.label)}</option>`).join('')}</select>`;
  box.hidden = false;
}

/** Card maps: the picker button after Start / Destination — the matches as a menu, the chosen one ticked. */
function _rtPickMenu(inst, f, btn) {
  const hits = inst.hits[f] || [];
  if (hits.length < 2 || typeof openContextMenu !== 'function') return;
  const cur = inst.ends[f];
  const r = btn.getBoundingClientRect();
  openContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, hits.map(h => {
    const on = cur && h.lat === cur.lat && h.lon === cur.lon;
    return {
      labelHtml: `<span class="rt-pick-check">${on ? '✓' : ''}</span>${escHtml(h.label)}`,
      action: () => {
        inst.ends[f] = { text: inst.input(f).value, ...h };
        inst.input(f).title = h.label;
        _rtGo(inst);
      },
    };
  }));
}

/** Browser location as start. silent: no message when unavailable (auto-fill on open). */
function _rtLocate(inst, opts) {
  if (inst.locating) return inst.locating;   // one lookup at a time (the panel's start-up and an event link share it)
  inst.locating = _rtLocateNow(inst, opts).finally(() => { inst.locating = null; });
  return inst.locating;
}
function _rtLocateNow(inst, { silent }) {
  if (!navigator.geolocation || window.isSecureContext === false) {
    if (!silent) _rtMsg(inst, 'Your location needs a secure (https) connection — type the start instead.', 'err');
    return Promise.resolve(false);
  }
  const field = inst.input('from');
  const before = field.value;
  if (!silent) _rtMsg(inst, 'Finding your location…');
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(async pos => {
      // Automatic lookup that arrives late: a start typed meanwhile wins
      if (silent && field.value.trim() && field.value !== before) { resolve(false); return; }
      const lat = pos.coords.latitude, lon = pos.coords.longitude;
      const here = { text: 'My location', lat, lon, label: 'My location', here: true };
      inst.ends.from = here;
      field.value = 'My location';
      _rtShowPick(inst, 'from', []);
      _rtMsg(inst, '');
      _rtDraw(inst);
      resolve(true);
      try {
        const { label } = await _rtJson(`/api/today/route/reverse?lat=${lat}&lon=${lon}`);
        if (inst.ends.from !== here) return;   // changed meanwhile
        here.label = label;
        here.text = field.value = _rtShortLabel(label) || 'My location';
        field.title = label;
      } catch { /* keep "My location" */ }
    }, err => {
      if (!silent) _rtMsg(inst, err.code === 1 ? 'Location access was not allowed — type the start instead.' : 'Your location is not available — type the start instead.', 'err');
      resolve(false);
    }, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 });
  });
}

/** Current browser position → { lat, lon } or an error { code } (1 = not allowed). */
function _rtPosition() {
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(
      pos => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      err => resolve({ code: err.code || 2 }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 });
  });
}

/** Place tab: the current location on the map, its address as the place (Route here works from it). */
async function _rtFindHere(inst) {
  if (!_rtGeoAvailable()) { _rtMsg(inst, 'Your location is not available in this browser (it needs https and permission).', 'err'); return; }
  const run = ++inst.findRun;
  _rtMsg(inst, 'Finding your location…');
  const pos = await _rtPosition();
  if (run !== inst.findRun) return;
  if (pos.code) {
    _rtMsg(inst, pos.code === 1 ? 'Location access was not allowed.' : 'Your location is not available.', 'err');
    return;
  }
  const place = { text: 'My location', label: 'My location', lat: pos.lat, lon: pos.lon, here: true };
  inst.ends.place = place;
  const field = inst.input('place');
  field.value = 'My location';
  _rtShowPick(inst, 'place', []);
  _rtMsg(inst, '');
  _rtRenderPlace(inst);
  _rtDraw(inst, { fit: true });
  try {
    const { label } = await _rtJson(`/api/today/route/reverse?lat=${pos.lat}&lon=${pos.lon}`);
    if (inst.ends.place !== place) return;   // another search meanwhile
    place.label = label;
    place.text = field.value = _rtShortLabel(label) || 'My location';
    field.title = label;
    _rtRenderPlace(inst);
    _rtDraw(inst);
  } catch { /* keep "My location" */ }
}

async function _rtResolve(inst, f) {
  const text = inst.input(f).value.trim();
  if (inst.ends[f] && inst.ends[f].text === text) return inst.ends[f];
  if (!text) return null;
  const { results } = await _rtJson(`/api/today/route/geocode?q=${encodeURIComponent(text)}&limit=5`);
  if (!results.length) throw Object.assign(new Error(`${{ from: 'Start', to: 'Destination', place: 'Place' }[f]} not found: ${text}`), { field: f });
  inst.ends[f] = { text, ...results[0] };
  _rtShowPick(inst, f, results, results[0]);
  return inst.ends[f];
}

/** Pure: the itinerary of `list` that departs at `iso` (compared as instants), or null. */
function _rtFindConnection(list, iso) {
  const t = new Date(iso).getTime();
  return (list || []).find(it => new Date(it.departure).getTime() === t) || null;
}

/** Selected connections (departure times, e.g. from different requests of the MCP tools): each one is asked for at its own
 *  departure time — the earliest connection from then on is that one — and picked by its departure. Missing ones are counted.
 *  → { result: { …first answer, itineraries: the found ones in the given order }, missing } */
async function _rtSelectedConnections(inst, qs, sel, cancelled) {
  const found = [];
  let base = null;
  for (const t of sel) {   // one after the other: the upstream is slow and shared
    const q = new URLSearchParams(qs);
    q.set('depart', t);
    let r;
    try { r = await _rtJson(`/api/today/route?${q}`); } catch (e) { if (cancelled()) return {}; r = null; }
    if (cancelled()) return {};
    if (!r) continue;
    base = base || r;
    const hit = _rtFindConnection(r.itineraries, t);
    if (hit && !found.some(f => f.departure === hit.departure && f.arrival === hit.arrival)) found.push(hit);
  }
  if (!found.length) throw new Error('The selected connections are no longer available.');
  return { result: { ...base, itineraries: found }, missing: sel.length - found.length };
}

async function _rtGo(inst) {
  const run = ++inst.run;
  const fromText = inst.input('from').value.trim(), toText = inst.input('to').value.trim();
  if (!toText) { _rtMsg(inst, 'Enter a destination.', 'err'); inst.input('to').focus(); return; }
  if (!fromText) { _rtShowDestination(inst, run); return; }
  _rtMsg(inst, 'Searching…');
  inst.root.classList.add('rt--busy');
  try {
    // Nominatim answers one request per second — resolve one after the other
    const a = await _rtResolve(inst, 'from');
    if (run !== inst.run) return;
    const b = await _rtResolve(inst, 'to');
    if (run !== inst.run) return;
    _rtDraw(inst);
    _rtMsg(inst, 'Calculating route…');
    const depart = inst.mode === 'transit' ? _rtDepartIso(inst.root.querySelector('[data-rt-depart]').value) : '';
    const sel = inst.mode === 'transit' ? inst.selDeparts || [] : [];   // selected connections (link / history entry) — once
    inst.selDeparts = null;
    const qs = new URLSearchParams({ from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`, mode: inst.mode });
    if (depart && !sel.length) qs.set('depart', depart);
    let result, missing = 0;
    if (sel.length) {
      const got = await _rtSelectedConnections(inst, qs, sel, () => run !== inst.run);
      if (run !== inst.run) return;
      result = got.result; missing = got.missing;
    } else {
      result = await _rtJson(`/api/today/route?${qs}`);
      if (run !== inst.run) return;
    }
    const pick = inst.pendingPick && inst.pendingPick < (result.itineraries || []).length ? inst.pendingPick : 0;
    inst.pendingPick = 0;
    inst.result = { ...result, a, b, pick, sel: sel.length ? sel : undefined };
    _rtLsSet('route-recent', _rtAddRecent(_rtLs('route-recent', []), toText));
    inst.root.querySelector('datalist').innerHTML = _rtLs('route-recent', []).map(t => `<option value="${escHtml(t)}"></option>`).join('');
    _rtMsg(inst, missing ? `${missing} of ${sel.length} selected connections are no longer available.` : '', missing ? 'err' : '');
    _rtRenderResult(inst);
    _rtDraw(inst, { fit: true });
    _rtHistRecord(inst);
  } catch (e) {
    if (run !== inst.run) return;
    inst.result = null;
    inst.root.querySelector('.rt-result').innerHTML = '';
    _rtMsg(inst, e.message || 'Route failed', 'err');
    _rtDraw(inst, { fit: true });
  } finally {
    if (run === inst.run) inst.root.classList.remove('rt--busy');
  }
}

/** No start yet: find the destination and show just it on the map (no route); ask for a start. */
async function _rtShowDestination(inst, run, { locating = false } = {}) {
  inst.result = null;
  inst.root.querySelector('.rt-result').innerHTML = '';
  _rtMsg(inst, 'Searching…');
  try {
    await _rtResolve(inst, 'to');
  } catch (e) {
    if (run !== inst.run) return;
    _rtMsg(inst, e.message || 'Search failed', 'err');
    _rtDraw(inst, { fit: true });
    return;
  }
  if (run !== inst.run) return;
  _rtDraw(inst, { fit: true });
  if (locating && inst.locating) { _rtMsg(inst, 'Finding your location for the route…'); return; }
  _rtNeedStart(inst);
}

function _rtNeedStart(inst) {
  _rtMsg(inst, 'Enter a start or use your location to get a route.');
  inst.input('from').focus({ preventScroll: true });
}

function _rtRenderResult(inst) {
  const r = inst.result, box = inst.root.querySelector('.rt-result');
  if (!r) { box.innerHTML = ''; return; }
  const mode = _RT_MODES[r.mode];
  const air = `<span class="rt-air" title="Straight-line distance">${_rtFmtKm(r.airKm)} straight</span>`;
  if (r.mode !== 'transit') {
    const osm = _rtOsmUrl(r.mode, r.a, r.b);
    box.innerHTML = `
      <div class="rt-sum">${SVGICONS[mode.icon](16, 16)}<strong>${_rtFmtKm(r.km)} · ${_rtFmtApprox(r.min)}</strong>${air}</div>
      <div class="rt-ends">${escHtml(r.a.label)} → ${escHtml(r.b.label)}</div>
      ${osm ? `<a class="rt-osm" href="${escHtml(osm)}" target="_blank" rel="noopener noreferrer">${SVGICONS.openLink(11, 11)} Directions on OpenStreetMap</a>` : ''}`;
    return;
  }
  const conns = r.itineraries.map((it, i) => {
    const legs = it.legs.map(l => l.mode === 'WALK'
      ? `<li class="rt-leg rt-leg--walk">${SVGICONS.walk(12, 12)} ${escHtml(_rtFmtMin(l.min))} walk${l.to && l.to !== 'Destination' ? ` to ${escHtml(l.to)}` : ''}</li>`
      : `<li class="rt-leg"><span class="rt-leg-time">${escHtml(_rtClock(l.departure))}–${escHtml(_rtTime(l.arrival))}</span>
           <strong>${escHtml(l.line || _RT_LEG_LABELS[l.mode] || l.mode)}</strong>${l.headsign ? ` <span class="rt-muted">→ ${escHtml(l.headsign)}</span>` : ''}
           <div class="rt-leg-stops">${escHtml(l.from)} → ${escHtml(l.to)}</div></li>`).join('');
    const tr = it.transfers === 1 ? '1 transfer' : `${it.transfers} transfers`;
    return `<details class="rt-conn" data-rt-conn="${i}"${i === r.pick ? ' open' : ''}>
      <summary><span class="rt-conn-time">${escHtml(_rtClock(it.departure))} → ${escHtml(_rtTime(it.arrival))}</span>
        <strong>${escHtml(_rtFmtMin(it.min))}</strong><span class="rt-muted">${tr}</span></summary>
      <ul>${legs}</ul></details>`;
  }).join('');
  box.innerHTML = `
    <div class="rt-sum">${SVGICONS.transit(16, 16)}<strong>${r.itineraries.length} connection${r.itineraries.length === 1 ? '' : 's'}</strong>${air}</div>
    <div class="rt-ends">${escHtml(r.a.label)} → ${escHtml(r.b.label)}</div>
    <div class="rt-conns">${conns}</div>`;
  // Opening a connection shows it on the map (one open at a time)
  box.querySelectorAll('.rt-conn').forEach(d => d.addEventListener('toggle', () => {
    if (!d.open) return;
    inst.result.pick = Number(d.dataset.rtConn);
    box.querySelectorAll('.rt-conn').forEach(o => { if (o !== d) o.open = false; });
    _rtDraw(inst, { fit: true });
  }));
}

function _rtDraw(inst, { fit = false } = {}) {
  const L = window.L;
  if (!inst.map || !inst.layer || !L) return;
  inst.layer.clearLayers();
  if (inst.tab === 'place') {
    const p = inst.ends.place, home = _rtHome();
    if (p) {
      L.circleMarker([p.lat, p.lon], { radius: 8, weight: 2, color: '#fff', fillOpacity: 1, fillColor: '#d62828' })
        .bindTooltip(escHtml(p.label)).addTo(inst.layer);
      if (fit) inst.map.setView([p.lat, p.lon], 16);
    } else if (fit && home) inst.map.setView([home.lat, home.lon], 13);
    return;
  }
  const r = inst.result;
  if (r?.geometry) L.geoJSON(r.geometry, { style: _RT_MODES[r.mode].line }).addTo(inst.layer);
  const it = r?.itineraries?.[r.pick];
  if (it?.geometry) {
    L.geoJSON(it.geometry, {
      style: f => (f.properties.mode === 'WALK' ? _RT_WALK_LINE : _RT_MODES.transit.line),
      onEachFeature: (f, layer) => layer.bindTooltip(escHtml(f.properties.line || _RT_LEG_LABELS[f.properties.mode] || f.properties.mode)),
    }).addTo(inst.layer);
  }
  const marker = (p, cls, title) => p && L.circleMarker([p.lat, p.lon], {
    radius: 7, weight: 2, color: '#fff', fillOpacity: 1, fillColor: cls === 'from' ? '#2e8b57' : '#d62828',
  }).bindTooltip(`${title}: ${escHtml(p.label || p.text || '')}`).addTo(inst.layer);
  marker(inst.ends.from, 'from', 'Start');
  marker(inst.ends.to, 'to', 'Destination');
  const pts = [inst.ends.from, inst.ends.to].filter(Boolean);
  if (!fit && pts.length !== 1) return;
  const b = inst.layer.getBounds();
  if (pts.length === 1 && !r) inst.map.setView([pts[0].lat, pts[0].lon], pts[0] === inst.ends.to ? 16 : 13);   // destination alone: street level
  else if (b.isValid()) inst.map.fitBounds(b, { padding: [30, 30], maxZoom: 16 });
}

/** Destination from outside (event location): fill, keep the start, route when a start exists. */
async function _rtRouteTo(inst, text) {
  const to = inst.input('to');
  to.value = String(text || '').replace(/\s+/g, ' ').trim();
  inst.ends.to = null;
  inst.result = null;
  inst.root.querySelector('.rt-result').innerHTML = '';
  _rtShowPick(inst, 'to', []);
  _rtSetTab(inst, 'route', { draw: false });
  await _rtStartAndGo(inst);
}

/** Route to the destination field; an empty start is filled first, in the planner's startOrder:
 *  'home' — home, else the browser location; 'here' — the browser location (may ask), else home.
 *  The destination shows at once while the location is looked up (may take seconds or never come). */
async function _rtStartAndGo(inst) {
  await _rtEnsureHome();
  if (inst.input('from').value.trim()) { _rtGo(inst); return; }
  const here = inst.startOrder === 'here';
  if (!here && _rtUseHome(inst)) { _rtGo(inst); return; }
  if (here && !_rtGeoAvailable()) {
    if (_rtUseHome(inst)) _rtGo(inst);
    else _rtShowDestination(inst, ++inst.run);
    return;
  }
  const run = ++inst.run;
  const locating = _rtLocate(inst, { silent: true });
  _rtShowDestination(inst, run, { locating: true });
  const ok = await locating;
  if (run !== inst.run && !ok) return;   // the user went on meanwhile
  if (ok && inst.ends.from?.here) { _rtGo(inst); return; }
  if (run !== inst.run || inst.input('from').value.trim()) return;
  if (here && _rtUseHome(inst)) _rtGo(inst);   // no location: home as the fallback
  else _rtNeedStart(inst);
}

// ---- Today tile ----

let _rtFs = false;

function _rtTileInst() {
  const body = document.querySelector('.today-tile[data-tile="map"] .today-tile-body');
  const root = body?.querySelector(':scope > .rt');
  return root ? _rtInstances.get(root) : null;
}

function _rtRender(body) {
  body.classList.add('rt-host');
  const inst = _rtCreate(body);   // kept across refreshes: map, fields and result stay
  inst.ready.then(() => _rtSyncHome(inst));   // the home address may have changed in the settings
}

function _rtSetFs(on) {
  const tile = document.querySelector('.today-tile[data-tile="map"]');
  if (!tile) return;
  _rtFs = on;
  tile.classList.toggle('today-tile--fs', on);
  if (on) document.addEventListener('keydown', _rtFsKey, true);
  else document.removeEventListener('keydown', _rtFsKey, true);
  _todaySetTileActions('map');
  _todayScheduleFit();
  _rtInvalidate(_rtTileInst());
}

// Capture phase: an open dialog / picker closes first
function _rtFsKey(e) {
  if (e.key !== 'Escape' || !_rtFs) return;
  if ([...document.querySelectorAll('.modal-backdrop, .mv-picker')].some(el => el.getClientRects().length)) return;
  e.preventDefault();
  _rtSetFs(false);
}

TODAY_TILES.map = {
  alwaysRender: true,   // render has side effects (today.js#_todayLoadTile never skips it)
  title: 'Map',
  desc: 'OpenStreetMap map: search a place, or plan a route by car, on foot, by bike or by public transport — from your home address by default',
  settings: true,
  load: () => Promise.resolve(null),
  render: _rtRender,
  actions: () => [
    { icon: SVGICONS.settings(12, 12), title: 'Widget settings (home address)', run: () => _todayOpenWidgetSettings('map') },
    { icon: SVGICONS.fullscreen(12, 12), title: _rtFs ? 'Exit fullscreen (Esc)' : 'Fullscreen', active: _rtFs, run: () => _rtSetFs(!_rtFs) },
  ],
};

// ---- Full-screen panel (event locations; also on board pages) ----

let _rtViewInst = null;

function _rtViewEl() {
  let el = document.getElementById('routeView');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'modal-backdrop';
  el.id = 'routeView';
  el.style.display = 'none';
  el.innerHTML = `
    <div class="modal modal--fullscreen panel rt-modal" role="dialog" aria-modal="true" aria-labelledby="routeViewTitle">
      <div class="dashboard-detail-titlebar panel-hdr">
        <span class="dashboard-detail-title panel-hdr-title" id="routeViewTitle">Route</span>
        <button class="dashboard-detail-close" id="routeViewClose" title="Close (Esc)" aria-label="Close">${SVGICONS.close(14, 14)}</button>
      </div>
      <div class="rt-modal-body rt-host"></div>
    </div>`;
  el.querySelector('#routeViewClose').addEventListener('click', _rtCloseView);
  document.body.appendChild(el);
  return el;
}

function _rtViewKey(e) {
  if (e.key !== 'Escape') return;
  const view = document.getElementById('routeView');
  if (!view || view.style.display === 'none') return;
  if ([...document.querySelectorAll('.context-menu, .mv-picker')].some(m => m.getClientRects().length)) return;
  e.preventDefault();
  e.stopPropagation();
  _rtCloseView();
}

function _rtCloseView() {
  const view = document.getElementById('routeView');
  if (view) view.style.display = 'none';
  document.removeEventListener('keydown', _rtViewKey, true);
  _rtFsReturn();
}

// A planner shown full screen (card map's fullscreen icon): its own element moves into #routeView and back
// on close, so fields, route and map stay as they are. The panel's own planner is hidden meanwhile.
let _rtBorrowed = null;   // { inst, home, title }

function _rtFsBorrow(inst) {
  if (_rtBorrowed) return;
  const view = _rtViewEl();
  const body = view.querySelector('.rt-modal-body');
  body.querySelectorAll(':scope > .rt').forEach(r => { r.style.display = 'none'; });
  const titleEl = view.querySelector('#routeViewTitle');
  _rtBorrowed = { inst, home: inst.root.parentElement, title: titleEl.textContent };
  titleEl.textContent = 'Map';
  body.appendChild(inst.root);
  document.body.appendChild(view);   // last in <body>: above the dialog the map came from
  view.style.display = '';
  document.addEventListener('keydown', _rtViewKey, true);
  _rtInvalidate(inst);
}

function _rtFsReturn() {
  const b = _rtBorrowed;
  if (!b) return;
  _rtBorrowed = null;
  const view = document.getElementById('routeView');
  view.querySelector('#routeViewTitle').textContent = b.title;
  b.home.appendChild(b.inst.root);
  view.querySelectorAll('.rt-modal-body > .rt').forEach(r => { r.style.display = ''; });
  _rtInvalidate(b.inst);
}

/** Route to `location` (event "Where"): the full-screen route panel above everything. */
/** Event location: a route when a start is available (home / allowed location), else the place on the map. */
async function openRouteTo(location) {
  await _rtEnsureHome();
  const route = _rtCanRoute();
  const view = _rtViewOpen('home');
  view.querySelector('#routeViewTitle').textContent = route ? 'Route' : 'Map';
  if (route) _rtRouteTo(_rtViewInst, location);
  else _rtShowPlace(_rtViewInst, location);
}

/** Show the full-screen panel (shared by event routes and card locations) with the given start order.
 *  A start that was filled automatically (home / location) is refilled when the order changes. */
function _rtViewOpen(startOrder) {
  const view = _rtViewEl();
  document.body.appendChild(view);   // last in <body>: above the dialog / detail panel it was opened from
  view.style.display = '';
  document.addEventListener('keydown', _rtViewKey, true);
  const inst = _rtViewInst = _rtCreate(view.querySelector('.rt-modal-body'), { startOrder });
  if (inst.startOrder !== startOrder) {
    inst.startOrder = startOrder;
    inst.persistTab = startOrder !== 'here';
    inst.root.classList.toggle('rt--card', startOrder === 'here');
    if (inst.ends.from?.home || inst.ends.from?.here) {
      inst.ends.from = null;
      inst.input('from').value = '';
      inst.input('from').title = '';
    }
    inst.ready = inst.ready.then(() => _rtDefaultStart(inst));
  }
  inst.ready.then(() => _rtSyncHome(inst));
  _rtInvalidate(inst);
  return view;
}

/** Card location: the place on the map ("Route here" starts at the browser location, else home) —
 *  full-screen panel (phones, detail panel). Without a location: the empty Place tab to search. */
function openMapAt(location) {
  const view = _rtViewOpen('here');
  view.querySelector('#routeViewTitle').textContent = 'Map';
  const loc = String(location || '').trim();
  if (loc) _rtShowPlace(_rtViewInst, loc, { asDestination: true });
  else { _rtSetTab(_rtViewInst, 'place'); _rtViewInst.input('place').focus({ preventScroll: true }); }
}

/** `#map=route&from=lat,lon&to=lat,lon&mode=car[&fromLabel=&toLabel=]` / `#map=place&q=&lat=&lon=` (pure; MCP tools
 *  `find_place` / `get_route` links) → { kind, … } or null. */
function _rtParseMapHash(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const kind = p.get('map');
  // "lat,lon" (+ label) → resolved point; any other text (≤ 200 chars) → { text } the widget searches itself
  const pt = (v, label) => {
    const s = String(v || '').trim();
    if (!s || s.length > 200) return null;
    const m = /^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(s);
    if (!m) return { text: s, label: s };
    if (Math.abs(m[1]) > 90 || Math.abs(m[2]) > 180) return null;
    const lat = Number(m[1]), lon = Number(m[2]);
    return { text: _rtShortLabel(label) || `${lat}, ${lon}`, label: label || `${lat}, ${lon}`, lat, lon };
  };
  if (kind === 'route') {
    const from = pt(p.get('from'), p.get('fromLabel')), to = pt(p.get('to'), p.get('toLabel'));
    const mode = p.get('mode') || 'car';
    if (!from || !to || !_RT_MODES[mode]) return null;
    const out = { kind, from, to, mode };
    // Transit: the departure the connections were asked for and the connection to open (0-based) — the same ones as in the answer
    const dep = p.get('depart'), conn = Number(p.get('conn'));
    if (mode === 'transit' && dep && _rtDepartLocal(dep)) out.depart = dep;
    if (out.depart && Number.isInteger(conn) && conn > 0 && conn < 3) out.conn = conn;
    // sel: departures of 1–3 selected connections (MCP open_connections, also from several requests): exactly these are listed
    const sel = mode === 'transit' ? (p.get('sel') || '').split(',').filter(t => t && _rtDepartLocal(t)).slice(0, 3) : [];
    if (sel.length) { out.sel = sel; out.depart = sel[0]; delete out.conn; }
    return out;
  }
  if (kind === 'place') {
    const q = (p.get('q') || '').trim().slice(0, 200);
    if (p.get('lat') !== null || p.get('lon') !== null) {
      const at = pt(`${p.get('lat')},${p.get('lon')}`, q);
      return at && at.lat !== undefined ? { kind, place: at } : null;
    }
    return q ? { kind, place: { text: q, label: q } } : null;
  }
  return null;
}

// ---- History: back / forward through the last 10 searches and routes (Map widget; localStorage `map-history`) ----

const _RT_HIST_MAX = 10;
const _rtHistKey = e => e.kind === 'route'
  ? `r|${e.mode}|${e.from.lat.toFixed(5)},${e.from.lon.toFixed(5)}|${e.to.lat.toFixed(5)},${e.to.lon.toFixed(5)}|${(e.sel || []).join(',')}`
  : `p|${e.place.lat.toFixed(5)},${e.place.lon.toFixed(5)}`;
const _rtHistPlain = p => ({ text: p.text, label: p.label, lat: p.lat, lon: p.lon });

/** Pure: history after `e` was shown → { items, idx }. All entries are kept, also after going back; a new one is appended at
 *  the end and shown (idx = last), and when more than `max` are there the oldest ones drop off. One that is already in the list
 *  is not added again — it is just the shown one (`same`). */
function _rtHistAdd(items, e, max = _RT_HIST_MAX) {
  const key = _rtHistKey(e);
  const at = items.findIndex(x => _rtHistKey(x) === key);
  if (at >= 0) return { items: items.slice(), idx: at, same: true };
  const list = items.concat([e]);
  while (list.length > max) list.shift();
  return { items: list, idx: list.length - 1 };
}

function _rtHistLoad(inst) {
  const ok = e => e && ((e.kind === 'route' && e.from && e.to && _RT_MODES[e.mode] && Number.isFinite(e.from.lat) && Number.isFinite(e.to.lat))
    || (e.kind === 'place' && e.place && Number.isFinite(e.place.lat)));
  const stored = inst.persistTab ? _rtLs('map-history', []) : [];
  inst.hist = { items: (Array.isArray(stored) ? stored.filter(ok) : []).slice(-_RT_HIST_MAX), idx: 0 };
  inst.hist.idx = inst.hist.items.length;
}

function _rtHistSync(inst) {
  const h = inst.hist, box = inst.root.querySelector('.rt-hist');
  if (!box) return;
  box.hidden = !h.items.length;
  const [back, fwd] = box.querySelectorAll('button');
  back.disabled = h.idx <= 0;
  fwd.disabled = h.idx >= h.items.length - 1;
  box.querySelector('.rt-hist-pos').textContent = h.idx < h.items.length ? `${h.idx + 1}/${h.items.length}` : `–/${h.items.length}`;
  const label = e => e && (e.kind === 'route' ? `${_rtShortLabel(e.from.label)} → ${_rtShortLabel(e.to.label)}` : _rtShortLabel(e.place.label));
  back.title = `Back${label(h.items[h.idx - 1]) ? ': ' + label(h.items[h.idx - 1]) : ''}`;
  fwd.title = `Forward${label(h.items[h.idx + 1]) ? ': ' + label(h.items[h.idx + 1]) : ''}`;
}

function _rtHistPush(inst, e) {
  const r = _rtHistAdd(inst.hist.items, e);
  inst.hist = { items: r.items, idx: r.idx };
  if (inst.persistTab) _rtLsSet('map-history', inst.hist.items);
  _rtHistSync(inst);
}

/** Search / route just shown → history (a result already at the current position is not added again). */
function _rtHistRecord(inst) {
  if (!inst.hist) return;
  if (inst.tab === 'route' && inst.result?.a && inst.result?.b) {
    const { a, b } = inst.result;
    const e = { kind: 'route', mode: inst.result.mode, from: _rtHistPlain(a), to: _rtHistPlain(b) };
    if (inst.result.sel?.length) e.sel = inst.result.sel;   // the selected connections come back with the entry
    _rtHistPush(inst, e);
  } else if (inst.tab === 'place' && inst.ends.place && Number.isFinite(inst.ends.place.lat)) {
    _rtHistPush(inst, { kind: 'place', place: _rtHistPlain(inst.ends.place) });
  }
}

/** Show history entry `idx` again (no request for places; routes are calculated again). */
function _rtHistShow(inst, idx) {
  const h = inst.hist, e = h.items[idx];
  if (!e) return;
  h.idx = idx;
  _rtHistSync(inst);
  inst.run++; inst.findRun++;
  if (e.kind === 'place') {
    inst.input('place').value = e.place.text;
    inst.ends.place = { ...e.place };
    _rtShowPick(inst, 'place', []);
    _rtSetTab(inst, 'place', { draw: false });
    _rtRenderPlace(inst);
    _rtDraw(inst, { fit: true });
    return;
  }
  inst.ends.from = inst.ends.to = null;
  _rtSetMode(inst, e.mode);   // no request: the ends are empty
  for (const f of ['from', 'to']) {
    inst.input(f).value = e[f].text;
    inst.input(f).title = e[f].label || '';
    inst.ends[f] = { ...e[f] };
    _rtShowPick(inst, f, []);
  }
  _rtSetTab(inst, 'route', { draw: false });
  if (e.sel?.length) {
    inst.root.querySelector('[data-rt-depart]').value = _rtDepartLocal(e.sel[0]);
    inst.selDeparts = e.sel;
  }
  _rtGo(inst);
}

function _rtHistGo(inst, delta) {
  const h = inst.hist;
  const to = h.idx >= h.items.length && delta < 0 ? h.items.length - 1 : h.idx + delta;
  if (to >= 0 && to < h.items.length) _rtHistShow(inst, to);
}

/** Link from the MCP tools / the chat: shows the place or route in the Map widget — the dashboard tile (staying
 *  fullscreen if it is), else the full-screen panel when the tile is not on the dashboard. The hash is removed. */
async function handleMapHash(hash) {
  const fromUrl = hash === undefined;   // else a push from the MCP tool `show_in_map` (no URL involved)
  const req = _rtParseMapHash(fromUrl ? location.hash : hash);
  if (!req) return false;
  if (fromUrl) history.replaceState(history.state, '', location.pathname + location.search);
  let inst = _rtTileInst();
  if (inst) document.querySelector('.today-tile[data-tile="map"]')?.scrollIntoView?.({ block: 'nearest' });
  else {
    await _rtEnsureHome();
    _rtViewOpen('home');
    document.getElementById('routeViewTitle').textContent = req.kind === 'route' ? 'Route' : 'Map';
    inst = _rtViewInst;
  }
  await inst.ready;
  if (req.kind === 'place') {
    inst.input('place').value = req.place.text;
    inst.ends.place = Number.isFinite(req.place.lat) ? { ...req.place } : null;
    _rtSetTab(inst, 'place', { draw: false });
    if (!inst.ends.place) { await _rtFind(inst); return true; }   // text only: searched here (also recorded in the history)
    _rtRenderPlace(inst);
    _rtDraw(inst, { fit: true });
    _rtHistRecord(inst);
    return true;
  }
  inst.ends.from = inst.ends.to = null;
  _rtSetMode(inst, req.mode);
  for (const f of ['from', 'to']) {
    inst.input(f).value = req[f].text;
    inst.input(f).title = req[f].label;
    inst.ends[f] = Number.isFinite(req[f].lat) ? { ...req[f] } : null;   // text only: geocoded by _rtGo
  }
  if (req.depart) inst.root.querySelector('[data-rt-depart]').value = _rtDepartLocal(req.depart);   // fixed time: the same connections as in the answer
  inst.pendingPick = req.conn || 0;
  inst.selDeparts = req.sel || null;
  _rtSetTab(inst, 'route', { draw: false });
  await _rtGo(inst);
  inst.pendingPick = 0;
  inst.selDeparts = null;
  return true;
}
// ---- Loaded directly by the MCP tool `show_in_map`: the open Today page polls the server's latest push ----

const _RT_PUSH_POLL_MS = 4000;
let _rtPushLast = null, _rtPushTimer = null, _rtPushBusy = false;

/** One poll: the first answer only sets the baseline (an old push is not applied on opening); a newer id with a hash is loaded. */
async function _rtPushPoll() {
  if (_rtPushBusy || document.hidden) return;
  _rtPushBusy = true;
  try {
    const r = await _rtJson(`/api/today/map/push${_rtPushLast === null ? '' : `?after=${_rtPushLast}`}`);
    const first = _rtPushLast === null;
    if (Number.isInteger(r.id)) _rtPushLast = r.id;
    if (!first && r.hash) await handleMapHash(`#${r.hash}`);
  } catch { /* offline / server busy: next tick */ }
  finally { _rtPushBusy = false; }
}

function _rtStartPushPoll() {
  if (_rtPushTimer || typeof setInterval !== 'function') return;
  _rtPushPoll();
  _rtPushTimer = setInterval(_rtPushPoll, _RT_PUSH_POLL_MS);
  document.addEventListener?.('visibilitychange', () => { if (!document.hidden) _rtPushPoll(); });
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('hashchange', () => { if (/^#map=/.test(location.hash) && ROUTE === 'today') handleMapHash(); });
}

/** Place tab with `text` searched and shown on the map.
 *  asDestination (card locations): the text is also the Route tab's destination — the place found is
 *  taken over, so routing needs no second search. */
function _rtShowPlace(inst, text, { asDestination = false } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  inst.input('place').value = t;
  inst.ends.place = null;
  _rtShowPick(inst, 'place', []);
  if (asDestination) _rtSetDestination(inst, t);
  _rtSetTab(inst, 'place', { draw: false });
  return _rtFind(inst).then(() => {
    const p = inst.ends.place;
    if (!asDestination || !p || inst.input('to').value.trim() !== t || inst.ends.to) return;
    inst.ends.to = { ...p };
    _rtShowPick(inst, 'to', inst.hits.place, p);
  });
}

/** Destination field set from outside (a route drawn for another one is dropped). */
function _rtSetDestination(inst, text) {
  const to = inst.input('to');
  if (to.value.trim() === text && (inst.ends.to || !text)) return;
  inst.run++;   // a route still being calculated for the old destination is dropped
  to.value = text;
  inst.ends.to = null;
  inst.result = null;
  inst.root.querySelector('.rt-result').innerHTML = '';
  _rtShowPick(inst, 'to', []);
  inst.root.classList.remove('rt--busy');
}

/** Route button / Enter: card maps fill an empty start in their order (location, then home). */
function _rtRouteNow(inst) {
  if (inst.startOrder === 'here') _rtStartAndGo(inst);
  else _rtGo(inst);
}

// Route buttons (agenda rows, event detail panel): [data-route-to="<location>"]
document.addEventListener?.('click', e => {
  const btn = e.target.closest?.('[data-route-to]');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  openRouteTo(btn.dataset.routeTo);
});

// Card location buttons (card detail panel): [data-map-at="<location>"]
document.addEventListener?.('click', e => {
  const btn = e.target.closest?.('[data-map-at]');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  openMapAt(btn.dataset.mapAt);
});

/** Map button after a card location (detail panel): the place on the map, route from there. */
function _rtMapAtBtnHtml(location, size = 14) {
  const loc = String(location || '').trim();
  if (!loc) return '';
  const title = `Show ${loc} on the map`;
  return `<button type="button" class="rt-to-btn rt-to-btn--place" data-map-at="${escHtml(loc)}" title="${escHtml(title)}" aria-label="${escHtml(title)}">${SVGICONS.pin(size, size)}</button>`;
}

/** Online meeting instead of a place (pure): a link anywhere in the text, or a meeting service / "online" named. */
const _RT_ONLINE_RE = /\b(microsoft teams|ms teams|teams[- ]?(meeting|besprechung|call)|google meet|hangouts|zoom|webex|skype|gotomeeting|goto meeting|jitsi|whereby|bigbluebutton|online|virtual|virtuell|remote|video ?(call|conference|konferenz)|videocall)\b/i;
function _rtIsOnline(location) {
  const loc = String(location || '');
  return /[a-z][a-z0-9+.-]*:\/\/|\bwww\.[^\s]+/i.test(loc) || _RT_ONLINE_RE.test(loc);
}

/** Icon + title of an event-location button: route (a start is available) or just the place on the map. */
function _rtBtnLook(loc, size) {
  return _rtCanRoute()
    ? { route: true, icon: SVGICONS.route(size, size), title: `Route to ${loc}` }
    : { route: false, icon: SVGICONS.pin(size, size), title: `Show ${loc} on the map` };
}

/** Home / location permission changed: update the buttons already shown. */
function _rtSyncRouteBtns() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('[data-route-to]').forEach(b => {
    const look = _rtBtnLook(b.dataset.routeTo, Number(b.dataset.rtSize) || 12);
    b.innerHTML = look.icon;
    b.title = look.title;
    b.setAttribute('aria-label', look.title);
    b.classList.toggle('rt-to-btn--place', !look.route);
  });
}

/** Button for an event location — none for empty locations and online meetings (Teams, Meet, Zoom, links …).
 *  Route icon when a start is available (home / allowed location), else the pin: the place on the map. */
function _rtRouteBtnHtml(location, size = 12) {
  const loc = String(location || '').trim();
  if (!loc || _rtIsOnline(loc)) return '';
  if (!_rtHomeKnown()) _rtEnsureHome();   // board pages: the buttons follow once the home address is known
  const look = _rtBtnLook(loc, size);
  return `<button type="button" class="rt-to-btn${look.route ? '' : ' rt-to-btn--place'}" data-route-to="${escHtml(loc)}" data-rt-size="${size}" title="${escHtml(look.title)}" aria-label="${escHtml(look.title)}">${look.icon}</button>`;
}
