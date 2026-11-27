'use strict';
// "Today" Route widget: place search (Nominatim), routes by car / bike / foot (FOSSGIS OSRM)
// and public transport (Transitous / MOTIS). Port of the CV-App's api/geo.py.
// Only coordinates (routes) and the typed place text (search) leave the server — no
// identifying data; the User-Agent required by the Nominatim usage policy is generic.

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const OSRM_URL      = 'https://routing.openstreetmap.de';   // routed-car / routed-bike / routed-foot
const TRANSIT_URL   = 'https://api.transitous.org/api/v1/plan';
const HEADERS       = { 'User-Agent': 'kanban-app/1.0 (self-hosted)', 'Accept-Language': 'de' };
const TIMEOUT_MS    = 10_000;
const TRANSIT_TIMEOUT_MS = 20_000;
let NOMINATIM_GAP_MS     = 1100;   // policy: at most 1 request per second
const CACHE_MAX     = 500;

const ROUTE_MODES = ['car', 'bike', 'foot', 'transit'];

const _cache = new Map();   // key → results (geocode / reverse), insertion order = age
let _queue = Promise.resolve();
let _lastNominatim = 0;

function _clearCache() { _cache.clear(); _lastNominatim = 0; }
function _setGap(ms) { NOMINATIM_GAP_MS = ms; }   // tests

function _remember(key, value) {
  _cache.set(key, value);
  if (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);
  return value;
}

function _httpError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

async function _getJson(url, timeout = TIMEOUT_MS) {
  let res;
  try {
    res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw _httpError(`Service not reachable: ${e.message}`, 502);
  }
  if (!res.ok) throw _httpError(`Service error: HTTP ${res.status}`, 502);
  return res.json();
}

/** Nominatim calls one after another, ≥ 1.1 s apart. */
function _nominatim(url) {
  const run = _queue.then(async () => {
    const wait = _lastNominatim + NOMINATIM_GAP_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    _lastNominatim = Date.now();
    return _getJson(url);
  });
  _queue = run.catch(() => {});
  return run;
}

/** "Straße · PLZ Ort" / line breaks / repeated spaces → one comma-separated line. */
function normaliseQuery(q) {
  return String(q || '').replace(/[·\n\r]+/g, ',').replace(/\s+/g, ' ').replace(/\s*,[\s,]*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
}

async function geocode(q, limit = 5) {
  const query = normaliseQuery(q);
  if (!query) return [];
  const key = `g|${query.toLowerCase()}|${limit}`;
  if (_cache.has(key)) return _cache.get(key);
  const qs = new URLSearchParams({ q: query, format: 'jsonv2', limit: String(limit), addressdetails: '0' });
  const data = await _nominatim(`${NOMINATIM_URL}/search?${qs}`);
  const results = (Array.isArray(data) ? data : []).map(d => ({
    label: d.display_name || query, lat: Number(d.lat), lon: Number(d.lon),
  })).filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lon));
  return _remember(key, results);
}

async function reverse(lat, lon) {
  // ~10 m grid: a moving phone doesn't create a new request for every metre
  const key = `r|${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (_cache.has(key)) return _cache.get(key);
  const qs = new URLSearchParams({ lat: String(lat), lon: String(lon), format: 'jsonv2', zoom: '18' });
  const data = await _nominatim(`${NOMINATIM_URL}/reverse?${qs}`);
  const label = data?.display_name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  return _remember(key, { label });
}

function haversineKm(a, b) {
  const r = 6371.0088, rad = x => x * Math.PI / 180;
  const p1 = rad(a.lat), p2 = rad(b.lat);
  const dp = p2 - p1, dl = rad(b.lon - a.lon);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

/** Google-encoded polyline → [[lat, lon], …]. */
function decodePolyline(points, precision = 5) {
  const coords = [], factor = 10 ** precision;
  let idx = 0, lat = 0, lon = 0;
  while (idx < points.length) {
    for (let which = 0; which < 2; which++) {
      let shift = 0, result = 0, b;
      do {
        b = points.charCodeAt(idx++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20 && idx < points.length);
      const delta = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += delta; else lon += delta;
    }
    coords.push([lat / factor, lon / factor]);
  }
  return coords;
}

const _round1 = x => Math.round(x * 10) / 10;

function _stopName(place, fallback) {
  const name = place?.name || '';
  return !name || name === 'START' || name === 'END' ? fallback : name;
}

/** One MOTIS itinerary → { min, transfers, departure, arrival, km, legs, geometry }. */
function normaliseItinerary(it) {
  const legs = [], features = [];
  let totalKm = 0;
  for (const leg of it.legs || []) {
    const g = leg.legGeometry || {};
    const pts = g.points ? decodePolyline(g.points, g.precision || 5) : [];
    let km = 0;
    for (let i = 1; i < pts.length; i++) km += haversineKm({ lat: pts[i - 1][0], lon: pts[i - 1][1] }, { lat: pts[i][0], lon: pts[i][1] });
    totalKm += km;
    const line = leg.displayName || leg.routeShortName || '';
    legs.push({
      mode: leg.mode, line, headsign: leg.headsign || '',
      from: _stopName(leg.from, 'Start'), to: _stopName(leg.to, 'Destination'),
      departure: leg.startTime, arrival: leg.endTime,
      min: Math.round((leg.duration || 0) / 60), km: _round1(km),
    });
    if (pts.length) features.push({
      type: 'Feature', properties: { mode: leg.mode, line },
      geometry: { type: 'LineString', coordinates: pts.map(p => [p[1], p[0]]) },
    });
  }
  return {
    min: Math.round((it.duration || 0) / 60), transfers: it.transfers || 0,
    departure: it.startTime, arrival: it.endTime, km: _round1(totalKm), legs,
    geometry: { type: 'FeatureCollection', features },
  };
}

function normaliseTransit(raw) {
  const its = Array.isArray(raw?.itineraries) ? raw.itineraries : [];
  return its.map(normaliseItinerary).sort((a, b) => a.departure < b.departure ? -1 : a.departure > b.departure ? 1 : 0);
}

function osrmUrl(mode, a, b) {
  const profile = mode === 'foot' ? 'foot' : mode === 'bike' ? 'bike' : 'car';
  return `${OSRM_URL}/routed-${profile}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
}

/** Route from a to b ({ lat, lon }) → { mode, airKm, km?, min?, geometry?, itineraries? }. */
async function route(a, b, mode, depart = new Date()) {
  const base = { mode, airKm: _round1(haversineKm(a, b)) };
  if (mode === 'transit') {
    const qs = new URLSearchParams({
      fromPlace: `${a.lat},${a.lon}`, toPlace: `${b.lat},${b.lon}`,
      time: depart.toISOString().replace(/\.\d{3}Z$/, 'Z'), numItineraries: '3',
    });
    const itineraries = normaliseTransit(await _getJson(`${TRANSIT_URL}?${qs}`, TRANSIT_TIMEOUT_MS));
    if (!itineraries.length) throw _httpError('No connection found', 404);
    return { ...base, itineraries };
  }
  const data = await _getJson(osrmUrl(mode, a, b));
  const r = data?.routes?.[0];
  if (data?.code !== 'Ok' || !r) throw _httpError(data?.message || 'No route found', 404);
  return { ...base, km: _round1(r.distance / 1000), min: Math.round(r.duration / 60), geometry: r.geometry };
}

module.exports = {
  geocode, reverse, route, ROUTE_MODES,
  normaliseQuery, haversineKm, decodePolyline, normaliseTransit, osrmUrl, _clearCache, _setGap,
};
