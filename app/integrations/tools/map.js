'use strict';
/** Map tools (data kind `map`, global, read only): find places, routes, distances and durations (Map widget backend). */
const { ok } = require('./answer');

const MODES = ['car', 'bike', 'foot', 'transit'];
const POINT = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** "h min" from minutes. */
const fmtMin = m => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** App-relative link (like mail's `today?mail=…`) that opens the Map widget on Today — handled by today-route.js `handleMapHash`. */
function placeLink(p) {
  return `today#${new URLSearchParams({ map: 'place', q: p.label || '', lat: String(p.lat), lon: String(p.lon) })}`;
}
function routeLink(a, b, mode) {
  const pt = p => `${p.lat},${p.lon}`;
  return `today#${new URLSearchParams({ map: 'route', from: pt(a), to: pt(b), mode, fromLabel: a.label || '', toLabel: b.label || '' })}`;
}

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => {
  const geocode = async (q, limit) =>
    (await api('GET', `/api/today/route/geocode?${new URLSearchParams({ q, limit: String(limit) })}`)).results || [];

  /** "lat,lon" or a place name (first hit; `ambiguous` when there are more) → { lat, lon, label, ambiguous? }. */
  async function resolve(text, what) {
    const m = POINT.exec(text);
    if (m) {
      const lat = Number(m[1]), lon = Number(m[2]);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error(`${what}: coordinates out of range`);
      return { lat, lon, label: `${lat},${lon}` };
    }
    const hits = await geocode(text, 3);
    if (!hits.length) throw new Error(`${what}: no place found for "${text}"`);
    return { ...hits[0], ambiguous: hits.length > 1 ? hits.slice(1).map(h => h.label) : undefined };
  }

  const briefLeg = l => ({ mode: l.mode, line: l.line || undefined, from: l.from, to: l.to, minutes: l.min, km: l.km, departure: l.departure, arrival: l.arrival });

  /** One REST route call → compact answer (no geometry). */
  async function calc(a, b, mode, depart) {
    const qs = new URLSearchParams({ from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`, mode });
    if (depart) qs.set('depart', depart);
    const r = await api('GET', `/api/today/route?${qs}`);
    if (mode === 'transit') {
      return {
        mode, air_km: r.airKm,
        connections: (r.itineraries || []).map(i => ({
          departure: i.departure, arrival: i.arrival, duration: fmtMin(i.min), minutes: i.min,
          transfers: i.transfers, km: i.km, legs: (i.legs || []).map(briefLeg),
        })),
      };
    }
    return { mode, km: r.km, duration: fmtMin(r.min), minutes: r.min, air_km: r.airKm };
  }

  const place = (p, extra) => ({ label: p.label, lat: p.lat, lon: p.lon, ...extra });

  return [
    {
      name: 'find_place', scope: 'map', write: false,
      description:
        'Search places / addresses (OpenStreetMap Nominatim) → label, lat, lon and a `link` that shows the place in the ' +
        'Map widget (give it to the user as the app URL + link).',
      input: {
        query: z.string().min(2).max(200).describe('Name or address, e.g. "Marienplatz München"'),
        limit: z.number().int().min(1).max(10).optional().describe('Default 5'),
      },
      run: async ({ query, limit = 5 }) =>
        ok({ places: (await geocode(query, limit)).map(p => ({ ...p, link: placeLink(p) })) }),
    },
    {
      name: 'get_route', scope: 'map', write: false,
      description:
        'Route between two places: distance (km) and duration by car, bike, foot or public transport (transit: up to 3 ' +
        'connections with lines and transfers, from `depart`, default now). from / to = place name or "lat,lon". ' +
        'Answer carries a `link` that shows the route in the Map widget (dashboard tile, or fullscreen if open) — ' +
        'give it to the user as the app URL + link. If a name was ambiguous, `from` / `to` list `ambiguous` alternatives.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon"'),
        mode: z.enum(MODES).optional().describe('Default car'),
        depart: z.string().max(40).optional().describe('ISO date / time of departure (transit), default now'),
      },
      run: async ({ from, to, mode = 'car', depart }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const r = await calc(a, b, mode, depart);
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), ...r, link: routeLink(a, b, mode) });
      },
    },
    {
      name: 'compare_modes', scope: 'map', write: false,
      description:
        'Distance and duration between two places for car, bike, foot and public transport at once (a mode without a ' +
        'result is marked unavailable). `link` shows the car route in the Map widget; modes can be switched there.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon"'),
        depart: z.string().max(40).optional().describe('ISO date / time of departure (transit), default now'),
      },
      run: async ({ from, to, depart }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const modes = await Promise.all(MODES.map(m =>
          calc(a, b, m, depart).then(r => r.connections ? { ...r, connections: r.connections.slice(0, 1).map(({ legs, ...c }) => c) } : r,
            e => ({ mode: m, unavailable: e.message }))));
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), modes, link: routeLink(a, b, 'car') });
      },
    },
    {
      name: 'get_distance', scope: 'map', write: false,
      description: 'Distance between two places: straight-line (air_km) and by car (km, duration). from / to = place name or "lat,lon".',
      input: {
        from: z.string().min(2).max(200).describe('Place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Place name / address or "lat,lon"'),
      },
      run: async ({ from, to }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const r = await calc(a, b, 'car');
        return ok({ from: place(a), to: place(b), air_km: r.air_km, car_km: r.km, car_duration: r.duration, link: routeLink(a, b, 'car') });
      },
    },
  ];
};
