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
/** Transit: `depart` (the exact time the connections were asked for) and `conn` (0-based connection to open) make the widget
 *  load the same connections as the tool answered — without them it would ask from "now". */
function routeLink(a, b, mode, { depart, conn } = {}) {
  const pt = p => `${p.lat},${p.lon}`;
  const q = { map: 'route', from: pt(a), to: pt(b), mode, fromLabel: a.label || '', toLabel: b.label || '' };
  if (mode === 'transit' && depart) { q.depart = depart; if (conn) q.conn = String(conn); }
  return `today#${new URLSearchParams(q)}`;
}

const BAHN_URL = 'https://www.bahn.de/buchung/fahrplan/suche';
const BAHN_ALL_PRODUCTS = '00,01,02,03,04,05,06,07,08,09';   // vm= "Verkehrsmittel": all (as in a search without filters)

/** "YYYY-MM-DDTHH:MM:SS" in German local time (what bahn.de's `hd` expects) from a Date. */
function berlinLocal(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** German wall-clock time "YYYY-MM-DDTHH:MM[:SS]" → Date (summer / winter time handled; iterated once for the offset). */
function germanLocalToDate(s) {
  const wall = Date.parse(`${s}Z`);
  if (Number.isNaN(wall)) return NaN;
  let t = wall;
  for (let i = 0; i < 2; i++) t = wall - (Date.parse(`${berlinLocal(new Date(t))}Z`) - t);
  return t;
}

/** Search link of bahn.de (same parameters as a search made on the site) from station names — no station IDs: the site
 *  looks the names up itself. `at` = Date, `byArrival` = the time is the arrival, `cls` 1 | 2. */
function bahnLink(from, to, at, { byArrival = false, cls = 2 } = {}) {
  const e = encodeURIComponent;
  return `${BAHN_URL}#sts=true&so=${e(from)}&zo=${e(to)}&kl=${cls}&r=13:16:KLASSENLOS:1&sot=ST&zot=ST` +
    `&hd=${berlinLocal(at)}&hza=${byArrival ? 'A' : 'D'}&hz=%5B%5D&ar=false&s=true&d=false&vm=${BAHN_ALL_PRODUCTS}&fm=false&bp=false&dlt=false&nfv=false&dltv=false`;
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
        connection: z.number().int().min(1).max(3).optional().describe('Transit: which connection (1–3) the link opens, default the first'),
      },
      run: async ({ from, to, mode = 'car', depart, connection }) => {
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        // Transit: one fixed time for the answer and the link, so the widget shows exactly these connections
        let when;
        if (mode === 'transit') {
          const d = depart ? new Date(depart) : new Date();
          if (Number.isNaN(d.getTime())) throw new Error('depart must be an ISO date / time');
          d.setSeconds(0, 0);   // the widget's time field has minute resolution — same request on both sides
          when = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
        }
        const r = await calc(a, b, mode, when);
        if (connection && r.connections && connection > r.connections.length) throw new Error(`Only ${r.connections.length} connection(s) found`);
        // Transit between named stations: also a bahn.de search link for the same time (booking / current timetable)
        const named = !POINT.test(from) && !POINT.test(to);
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), ...r,
          link: routeLink(a, b, mode, { depart: when, conn: connection ? connection - 1 : 0 }),
          bahn_link: mode === 'transit' && named ? bahnLink(from.trim(), to.trim(), new Date(when)) : undefined });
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
      name: 'get_bahn_link', scope: 'map', write: false,
      description:
        'Search link for bahn.de (Deutsche Bahn timetable / booking) for a connection between two stations — opens the search ' +
        'with start, destination and time filled in; the site then shows its own connections and prices. No lookup here ' +
        '(the names are used as given, so write them as DB knows them, e.g. "München Hbf", "Leiden Centraal"). ' +
        'Give the link to the user. For connections inside this app use get_route / open_connections.',
      input: {
        from: z.string().min(2).max(120).describe('Start station / place, e.g. "München Hbf"'),
        to: z.string().min(2).max(120).describe('Destination station / place, e.g. "Leiden Centraal"'),
        time: z.string().max(40).optional().describe('ISO date / time (with offset or Z, else read as German local time), default now'),
        by: z.enum(['departure', 'arrival']).optional().describe('Is `time` the departure (default) or the arrival?'),
        travel_class: z.union([z.literal(1), z.literal(2)]).optional().describe('1st or 2nd class, default 2'),
      },
      run: async ({ from, to, time, by = 'departure', travel_class = 2 }) => {
        let at = new Date();
        if (time) {
          // no offset → German local time (the site's own); a Z / ±hh:mm is honoured
          const local = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?$/.test(time.trim());
          at = new Date(local ? germanLocalToDate(time.trim().replace(' ', 'T')) : time);
          if (Number.isNaN(at.getTime())) throw new Error('time must be an ISO date / time');
        }
        return ok({ link: bahnLink(from.trim(), to.trim(), at, { byArrival: by === 'arrival', cls: travel_class }), time: berlinLocal(at), by });
      },
    },
    {
      name: 'show_in_map', scope: 'map', write: true,
      description:
        'Loads a Map widget link directly into the Map widget of the open Today page — no click needed (the page picks it up ' +
        'within a few seconds; the search / route is also added to the widget\'s back / forward history). Pass the `link` ' +
        'returned by find_place, get_route, compare_modes, get_distance, open_connections or open_in_map. Use it when the user ' +
        'asks to show / open / load something on the map; still tell the user what was loaded. Needs a read-write key.',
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
        'Link that shows exactly the public-transport connections you selected (1–3, also from different get_route requests) ' +
        'in the Map widget: pass the `departure` (ISO, as returned by get_route) of each chosen connection. The widget fetches ' +
        'each one by its departure time, lists only these, and opens the first on the map. Give the link to the user as the app ' +
        'URL + link — use it for the final selection you present, instead of the link of a single get_route request.',
      input: {
        from: z.string().min(2).max(200).describe('Start: place name / address or "lat,lon" (as in get_route)'),
        to: z.string().min(2).max(200).describe('Destination: place name / address or "lat,lon" (as in get_route)'),
        departures: z.array(z.string().max(40)).min(1).max(3).describe('`departure` of each selected connection (ISO), in the order to show'),
      },
      run: async ({ from, to, departures }) => {
        const times = [];
        for (const t of departures) {
          const d = new Date(t);
          if (Number.isNaN(d.getTime())) throw new Error(`Invalid departure "${t}" — use the ISO \`departure\` from get_route`);
          const iso = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
          if (!times.includes(iso)) times.push(iso);
        }
        const a = await resolve(from, 'from'), b = await resolve(to, 'to');
        const q = { map: 'route', from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`, mode: 'transit', fromLabel: a.label || '', toLabel: b.label || '', sel: times.join(',') };
        return ok({ from: place(a, { ambiguous: a.ambiguous }), to: place(b, { ambiguous: b.ambiguous }), connections: times.length, link: `today#${new URLSearchParams(q)}` });
      },
    },
    {
      name: 'open_in_map', scope: 'map', write: false,
      description:
        'Link that loads a place search or a route directly in the Map widget — no lookup here, the widget searches the ' +
        'texts itself and calculates the route (also added to the widget\'s back / forward history of the last 10). Use it ' +
        'when the user only wants to see it on the map; use find_place / get_route when you need coordinates, distance or ' +
        'duration. Give the link to the user as the app URL + link.',
      input: {
        place: z.string().min(2).max(200).optional().describe('Place / address to search (instead of from + to)'),
        from: z.string().min(2).max(200).optional().describe('Route start: place name / address or "lat,lon"'),
        to: z.string().min(2).max(200).optional().describe('Route destination: place name / address or "lat,lon"'),
        mode: z.enum(MODES).optional().describe('Default car'),
        depart: z.string().max(40).optional().describe('Transit: ISO date / time of departure, default now (when the link is opened)'),
      },
      run: async ({ place: q, from, to, mode = 'car', depart }) => {
        if (q && (from || to)) throw new Error('Give either place or from + to');
        if (q) return ok({ link: `today#${new URLSearchParams({ map: 'place', q })}` });
        if (!from || !to) throw new Error('Give place, or from and to');
        const p = { map: 'route', from, to, mode };
        if (mode === 'transit' && depart) {
          const d = new Date(depart);
          if (Number.isNaN(d.getTime())) throw new Error('depart must be an ISO date / time');
          d.setSeconds(0, 0);
          p.depart = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
        }
        return ok({ link: `today#${new URLSearchParams(p)}` });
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
