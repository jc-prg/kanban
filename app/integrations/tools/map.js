'use strict';
/** Map tools (data kind `map`, global): find places, routes, distances and durations (Map widget backend). Every result also
 *  carries a `link` and — by default — is loaded into the Map widget of the open Today page (`show`, POST /api/today/map/push). */
const { ok } = require('./answer');

const MODES = ['car', 'bike', 'foot', 'transit'];
const POINT = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** "h min" from minutes. */
const fmtMin = m => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** App-relative link (like mail's `today?mail=…`) that opens the Map widget on Today — handled by today-route.js `handleMapHash`. */
function placeLink(p) {
  return `today#${new URLSearchParams({ map: 'place', q: p.label || '', lat: String(p.lat), lon: String(p.lon) })}`;
}
/** Transit: `depart` (the exact time the connections were asked for) and `conn` (0-based connection to open) make the widget
 *  load the same connections as the tool answered — without them it would ask from "now". */
function routeLink(a, b, mode, { depart, conn } = {}) {
  const pt = p => `${p.lat},${p.lon}`;
  const q = { map: 'route', from: pt(a), to: pt(b), mode, fromLabel: a.label || '', toLabel: b.label || '' };
  if (mode === 'transit' && depart) { q.depart = depart; if (conn) q.conn = String(conn); }
  return `today#${new URLSearchParams(q)}`;
}

// Times for the user: the upstream answers in UTC ("…Z") — shown as plain clock times they are an hour (or two) off.
// Local time of the app's region (`MAP_TZ`, default Europe/Berlin), like the Map widget shows it in the browser.
const TZ = (() => {
  const tz = process.env.MAP_TZ || 'Europe/Berlin';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { return 'Europe/Berlin'; }
})();
const _fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function localParts(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(_fmt.formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** Time argument → Date. With a zone ("…Z", "+01:00") as given; without ("2026-12-24T12:00") as local time of `MAP_TZ` —
 *  not the server's zone (UTC in a container), which would shift it by an hour or two. Invalid → Invalid Date. */
function parseTime(s) {
  const t = String(s || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?$/.test(t)) return new Date(t);
  const wall = Date.parse(`${t.replace(' ', 'T')}${t.length === 16 ? ':00' : ''}Z`);
  if (Number.isNaN(wall)) return new Date(NaN);
  let at = wall;
  for (let i = 0; i < 2; i++) {   // the zone's offset at that moment (summer / winter), found by iterating
    const p = localParts(new Date(at));
    at = wall - (Date.parse(`${p.date}T${p.time}:00Z`) - at);
  }
  return new Date(at);
}
/** "HH:MM" local, undefined for an invalid time. */
const hm = iso => localParts(iso)?.time;
/** "YYYY-MM-DD HH:MM" local. */
const dt = iso => { const p = localParts(iso); return p ? `${p.date} ${p.time}` : undefined; };

const SHOWN ='Default: also loaded into the Map widget of the open Today page (shown: true) — still give the user the link. false = link only';

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => {
  const geocode = async (q, limit) =>
    (await api('GET', `/api/today/route/geocode?${new URLSearchParams({ q, limit: String(limit) })}`)).results || [];

  /** Loads `link` into the Map widget of the open Today page (best effort: a read-only key, no open page … → false). */
  async function push(link, show) {
    if (show === false || !link) return false;
    try { await api('POST', '/api/today/map/push', { link }); return true; } catch { return false; }
  }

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

  // Legs: local clock times only (departs / arrives) — the ISO UTC times stay on the connection (open_connections needs them there)
  const briefLeg = l => ({ mode: l.mode, line: l.line || undefined, from: l.from, to: l.to, minutes: l.min, km: l.km, departs: hm(l.departure), arrives: hm(l.arrival) });

  /** One transit itinerary → local times: door to door as the widget lists it (incl. walks to / from the stops) and the train
   *  times (first / last leg that is not a walk), which is what a timetable or the user's ticket shows. */
  function briefConnection(i) {
    const rides = (i.legs || []).filter(l => l.mode !== 'WALK');
    return {
      departure: i.departure,   // ISO UTC — only to pass to open_connections
      departure_local: dt(i.departure), arrival_local: dt(i.arrival),
      train_departs: rides.length ? hm(rides[0].departure) : undefined,
      train_arrives: rides.length ? hm(rides[rides.length - 1].arrival) : undefined,
      duration: fmtMin(i.min), minutes: i.min, transfers: i.transfers, km: i.km,
      legs: (i.legs || []).map(briefLeg),
    };
  }

  /** One REST route call → compact answer (no geometry). */
  async function calc(a, b, mode, depart) {
    const qs = new URLSearchParams({ from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`, mode });
    if (depart) qs.set('depart', depart);
    const r = await api('GET', `/api/today/route?${qs}`);
    if (mode === 'transit') {
      return { mode, air_km: r.airKm, timezone: TZ, connections: (r.itineraries || []).map(briefConnection) };
    }
    return { mode, km: r.km, duration: fmtMin(r.min), minutes: r.min, air_km: r.airKm };
  }

  const place = (p, extra) => ({ label: p.label, lat: p.lat, lon: p.lon, ...extra });
  const show = z.boolean().optional().describe(SHOWN);

  return [
    {
      name: 'find_place', scope: 'map', write: false,
      description:
        'Search places / addresses (OpenStreetMap Nominatim) → label, lat, lon and a `link` per hit. The first hit is also ' +
        'loaded into the Map widget of the open Today page (`shown`); give the user the link of the hit as well (app URL + link).',
      input: {
        query: z.string().min(2).max(200).describe('Name or address, e.g. "Marienplatz München"'),
        limit: z.number().int().min(1).max(10).optional().describe('Default 5'),
        show,
      },
      run: async ({ query, limit = 5, show }) => {
        const places = (await geocode(query, limit)).map(p => ({ ...p, link: placeLink(p) }));
        return ok({ places, shown: await push(places[0]?.link, show) });
      },
    },
    {
      name: 'get_route', scope: 'map', write: false,
      description:
        'Route between two places: distance (km) and duration by car, bike, foot or public transport (transit: up to 3 ' +
        'connections with lines and transfers, from `depart`, default now). from / to = place name or "lat,lon". ' +
        'Times: tell the user the *_local / train_* / departs / arrives values (local time, `timezone`) — never the ISO ' +
        '`departure` (UTC, only for open_connections). `departure_local` / `arrival_local` are door to door, as the map lists them ' +
        '(incl. walking to / from the stations); `train_departs` / `train_arrives` are the trains\' own times — name which you give. ' +
        'The route is also loaded into the Map widget of the open Today page (`shown`); the answer carries the `link` as well — ' +
        'give it to the user (app URL + link). If a name was ambiguous, `from` / `to` list `ambiguous` alternatives.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon"'),
        mode: z.enum(MODES).optional().describe('Default car'),
        depart: z.string().max(40).optional().describe('ISO date / time of departure (transit), default now'),
        connection: z.number().int().min(1).max(3).optional().describe('Transit: which connection (1–3) is opened on the map, default the first'),
        show,
      },
      run: async ({ from, to, mode = 'car', depart, connection, show }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        // Transit: one fixed time for the answer and the link, so the widget shows exactly these connections
        let when;
        if (mode === 'transit') {
          const d = depart ? parseTime(depart) : new Date();
          if (Number.isNaN(d.getTime())) throw new Error('depart must be an ISO date / time');
          d.setSeconds(0, 0);   // the widget's time field has minute resolution — same request on both sides
          when = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
        }
        const r = await calc(a, b, mode, when);
        if (connection && r.connections && connection > r.connections.length) throw new Error(`Only ${r.connections.length} connection(s) found`);
        const link = routeLink(a, b, mode, { depart: when, conn: connection ? connection - 1 : 0 });
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), ...r, link, shown: await push(link, show) });
      },
    },
    {
      name: 'compare_modes', scope: 'map', write: false,
      description:
        'Distance and duration between two places for car, bike, foot and public transport at once (a mode without a ' +
        'result is marked unavailable). The car route is also loaded into the Map widget of the open Today page (`shown`, modes ' +
        'can be switched there); `link` is the same — give it to the user.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon"'),
        depart: z.string().max(40).optional().describe('ISO date / time of departure (transit), default now'),
        show,
      },
      run: async ({ from, to, depart, show }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        let when;
        if (depart) {
          const d = parseTime(depart);
          if (Number.isNaN(d.getTime())) throw new Error('depart must be an ISO date / time');
          when = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
        }
        const modes = await Promise.all(MODES.map(m =>
          calc(a, b, m, when).then(r => r.connections ? { ...r, connections: r.connections.slice(0, 1).map(({ legs, ...c }) => c) } : r,
            e => ({ mode: m, unavailable: e.message }))));
        const link = routeLink(a, b, 'car');
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), modes, link, shown: await push(link, show) });
      },
    },
    {
      name: 'show_in_map', scope: 'map', write: true,
      description:
        'Loads a Map widget link into the Map widget of the open Today page again — the other map tools already do this by ' +
        'default (`shown`), so this is only for re-loading an earlier link or after `show: false`. Pass the `link` of one of ' +
        'the map tools. Needs a read-write key.',
      input: { link: z.string().min(8).max(2000).describe('`link` of one of the map tools (today#map=…; a full app URL with it also works)') },
      run: async ({ link }) => {
        const i = link.indexOf('#map=');
        if (i < 0) throw new Error('link must be a Map widget link (today#map=…) from a map tool');
        await api('POST', '/api/today/map/push', { link: `today${link.slice(i)}` });
        return ok({ shown: true, note: 'Loaded into the Map widget of the open Today page; nothing happens when no Today page is open.' });
      },
    },
    {
      name: 'open_connections', scope: 'map', write: false,
      description:
        'Shows exactly the public-transport connections you selected (1–3, also from different get_route requests) in the Map ' +
        'widget: pass the `departure` (ISO, as returned by get_route) of each chosen connection. The widget fetches each one by ' +
        'its departure time, lists only these, and opens the first on the map; it is loaded into the open Today page (`shown`) ' +
        'and returned as `link` — use it for the final selection you present, and give the user the link.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon" (as in get_route)'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon" (as in get_route)'),
        departures: z.array(z.string().max(40)).min(1).max(3).describe('`departure` (the ISO value, not the local time) of each selected connection, in the order to show'),
        show,
      },
      run: async ({ from, to, departures, show }) => {
        const times = [];
        for (const t of departures) {
          const d = parseTime(t);
          if (Number.isNaN(d.getTime())) throw new Error(`Invalid departure "${t}" — use the ISO \`departure\` from get_route`);
          const iso = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
          if (!times.includes(iso)) times.push(iso);
        }
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const q = { map: 'route', from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`, mode: 'transit', fromLabel: a.label || '', toLabel: b.label || '', sel: times.join(',') };
        const link = `today#${new URLSearchParams(q)}`;
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), connections: times.length, link, shown: await push(link, show) });
      },
    },
    {
      name: 'open_in_map', scope: 'map', write: false,
      description:
        'Loads a place search or a route into the Map widget without any lookup here — the widget searches the texts itself ' +
        'and calculates the route (also added to its back / forward history of the last 10). Loaded into the open Today page ' +
        '(`shown`) and returned as `link`. Use it when the user only wants to see it on the map; use find_place / get_route ' +
        'when you need coordinates, distance or duration. Give the user the link.',
      input: {
        place: z.string().min(2).max(200).optional().describe('Place / address to search (instead of from + to)'),
        from: z.string().min(2).max(200).optional().describe('Route start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).optional().describe('Route destination: place name / address or "lat,lon"'),
        mode: z.enum(MODES).optional().describe('Default car'),
        depart: z.string().max(40).optional().describe('Transit: ISO date / time of departure, default now (when the link is opened)'),
        show,
      },
      run: async ({ place: q, from, to, mode = 'car', depart, show }) => {
        if (q && (from || to)) throw new Error('Give either place or from + to');
        let link;
        if (q) link = `today#${new URLSearchParams({ map: 'place', q })}`;
        else {
          if (!from || !to) throw new Error('Give place, or from and to');
          const p = { map: 'route', from, to, mode };
          if (mode === 'transit' && depart) {
            const d = parseTime(depart);
            if (Number.isNaN(d.getTime())) throw new Error('depart must be an ISO date / time');
            d.setSeconds(0, 0);
            p.depart = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
          }
          link = `today#${new URLSearchParams(p)}`;
        }
        return ok({ link, shown: await push(link, show) });
      },
    },
    {
      name: 'get_distance', scope: 'map', write: false,
      description:
        'Distance between two places: straight-line (air_km) and by car (km, duration). from / to = place name or "lat,lon". ' +
        'The car route is also loaded into the Map widget of the open Today page (`shown`); give the user the `link`.',
      input: {
        from: z.string().min(2).max(200).describe('Place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).describe('Place name / address or "lat,lon"'),
        show,
      },
      run: async ({ from, to, show }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const r = await calc(a, b, 'car');
        const link = routeLink(a, b, 'car');
        return ok({ from: place(a), to: place(b), air_km: r.air_km, car_km: r.km, car_duration: r.duration, link, shown: await push(link, show) });
      },
    },
  ];
};
