'use strict'
/**
 * Today "Map" widget (place search + routes) — RT-1 … RT-8
 *
 * features/today/backend/route.js (Nominatim geocoding / reverse, FOSSGIS OSRM, Transitous) through the
 * routes of features/today/backend/router.js, with a stubbed global fetch. db.js / global-db.js mocked as in
 * quickaccess.test.js.
 */

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const path    = require('path')
const express = require('express')
const request = require('supertest')

const DB_MODULE        = path.resolve(__dirname, '../../backend/db.js')
const GLOBAL_DB_MODULE = path.resolve(__dirname, '../../backend/global-db.js')

require.cache[DB_MODULE] = {
  id: DB_MODULE, filename: DB_MODULE, loaded: true, children: [], paths: [],
  exports: {
    getCouch: () => ({ db: { list: async () => [] }, use: () => ({}) }),
    withHandler: h => async (req, res) => { try { await h(req, res) } catch (e) { res.status(500).json({ error: e.message }) } },
  },
}
require.cache[GLOBAL_DB_MODULE] = {
  id: GLOBAL_DB_MODULE, filename: GLOBAL_DB_MODULE, loaded: true, children: [], paths: [],
  exports: {
    getTodayConfig: async () => null,
    saveTodayConfig: async () => ({ ok: true }),
    getWebdavDb: () => ({ get: async () => { throw Object.assign(new Error('not_found'), { statusCode: 404 }) } }),
    getWebdavAccounts: async () => [],
  },
}

const app = express()
app.use(express.json())
app.use('/api', require('../../features/today/backend/router'))
const rt = require('../../features/today/backend/route')

/** Stub fetch: handler(url) → { status?, body }; records URL + headers. */
function stubFetch(handler) {
  const calls = []
  vi.stubGlobal('fetch', async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} })
    const r = handler(String(url))
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status || 200, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

// Polyline of [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]] (Google's documentation example)
const POLY = '_p~iF~ps|U_ulLnnqC_mqNvxq`@'

beforeEach(() => { rt._clearCache(); rt._setGap(0) })
afterEach(() => { vi.unstubAllGlobals() })

describe('Route widget API', () => {
  it('RT-1: geocode → Nominatim search with a generic User-Agent, cached', async () => {
    const calls = stubFetch(() => ({ body: [{ display_name: 'Marienplatz 1, München', lat: '48.137', lon: '11.575' }] }))
    const res = await request(app).get('/api/today/route/geocode').query({ q: 'Marienplatz 1 · München' })
    expect(res.status).toBe(200)
    expect(res.body.results).toEqual([{ label: 'Marienplatz 1, München', lat: 48.137, lon: 11.575 }])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toMatch(/^https:\/\/nominatim\.openstreetmap\.org\/search\?/)
    expect(new URL(calls[0].url).searchParams.get('q')).toBe('Marienplatz 1, München')
    expect(calls[0].headers['User-Agent']).toBe('kanban-app/1.0 (self-hosted)')
    await request(app).get('/api/today/route/geocode').query({ q: 'marienplatz 1, münchen' })
    expect(calls).toHaveLength(1)   // cache hit
  })

  it('RT-2: geocode / reverse / route validation → 400', async () => {
    const calls = stubFetch(() => ({ body: [] }))
    expect((await request(app).get('/api/today/route/geocode').query({ q: 'a' })).status).toBe(400)
    expect((await request(app).get('/api/today/route/reverse').query({ lat: '95', lon: '1' })).status).toBe(400)
    expect((await request(app).get('/api/today/route').query({ from: '48,11', to: 'x' })).status).toBe(400)
    expect((await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode: 'plane' })).status).toBe(400)
    expect((await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode: 'transit', depart: 'soon' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('RT-3: reverse → display_name label', async () => {
    const calls = stubFetch(() => ({ body: { display_name: 'Karlsplatz, München' } }))
    const res = await request(app).get('/api/today/route/reverse').query({ lat: '48.139', lon: '11.566' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ label: 'Karlsplatz, München' })
    expect(calls[0].url).toMatch(/\/reverse\?.*lat=48\.139/)
  })

  it('RT-4: car / bike / foot use the matching FOSSGIS OSRM profile', async () => {
    const calls = stubFetch(() => ({ body: { code: 'Ok', routes: [{ distance: 12345, duration: 1500, geometry: { type: 'LineString', coordinates: [[11, 48], [12, 49]] } }] } }))
    for (const [mode, profile] of [['car', 'routed-car'], ['bike', 'routed-bike'], ['foot', 'routed-foot']]) {
      const res = await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ mode, km: 12.3, min: 25, geometry: { type: 'LineString' } })
      expect(res.body.airKm).toBeGreaterThan(100)
      expect(calls.at(-1).url).toBe(`https://routing.openstreetmap.de/${profile}/route/v1/driving/11,48;12,49?overview=full&geometries=geojson`)
    }
  })

  it('RT-5: transit → itineraries with legs and GeoJSON, sorted by departure', async () => {
    const leg = (mode, from, to, start, end, extra = {}) => ({
      mode, from: { name: from }, to: { name: to }, startTime: start, endTime: end, duration: 600,
      legGeometry: { points: POLY, precision: 5 }, ...extra,
    })
    const calls = stubFetch(() => ({ body: { itineraries: [
      { duration: 2400, transfers: 1, startTime: '2026-11-27T09:10:00Z', endTime: '2026-11-27T09:50:00Z',
        legs: [leg('WALK', 'START', 'Hbf', '2026-11-27T09:10:00Z', '2026-11-27T09:20:00Z'),
               leg('SUBURBAN', 'Hbf', 'END', '2026-11-27T09:20:00Z', '2026-11-27T09:50:00Z', { displayName: 'S1', headsign: 'Freising' })] },
      { duration: 1800, transfers: 0, startTime: '2026-11-27T09:00:00Z', endTime: '2026-11-27T09:30:00Z', legs: [] },
    ] } }))
    const res = await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode: 'transit', depart: '2026-11-27T10:00:00+01:00' })
    expect(res.status).toBe(200)
    expect(new URL(calls[0].url).searchParams.get('time')).toBe('2026-11-27T09:00:00Z')
    const [first, second] = res.body.itineraries
    expect(first.departure).toBe('2026-11-27T09:00:00Z')
    expect(second).toMatchObject({ min: 40, transfers: 1 })
    expect(second.legs[0]).toMatchObject({ mode: 'WALK', from: 'Start', to: 'Hbf', min: 10 })
    expect(second.legs[1]).toMatchObject({ mode: 'SUBURBAN', line: 'S1', headsign: 'Freising', to: 'Destination' })
    expect(second.geometry.features[1].geometry.coordinates[0]).toEqual([-120.2, 38.5])
  })

  it('RT-6: upstream error → 502, no route → 404', async () => {
    stubFetch(() => ({ status: 503 }))
    expect((await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12' })).status).toBe(502)
    expect((await request(app).get('/api/today/route/geocode').query({ q: 'Berlin' })).status).toBe(502)
    stubFetch(() => ({ body: { code: 'NoRoute', message: 'Impossible route' } }))
    const res = await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode: 'foot' })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('Impossible route')
    stubFetch(() => ({ body: { itineraries: [] } }))
    expect((await request(app).get('/api/today/route').query({ from: '48,11', to: '49,12', mode: 'transit' })).status).toBe(404)
  })

  it('RT-7: pure helpers — polyline, haversine, query normalisation', () => {
    expect(rt.decodePolyline(POLY)).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
    expect(rt.haversineKm({ lat: 52.52, lon: 13.405 }, { lat: 48.137, lon: 11.575 })).toBeCloseTo(504, 0)
    expect(rt.normaliseQuery('  Straße 1 ·  80331 München ,, ')).toBe('Straße 1, 80331 München')
  })

  it('RT-8: Today config accepts widgets.map.home (label + lat + lon), rejects partial / invalid ones', () => {
    const { validateTodayConfig } = require('../../backend/schemas')
    expect(validateTodayConfig({ widgets: { map: { home: { label: 'Marienplatz 1, München', lat: 48.137, lon: 11.575 } } } })).toBe(true)
    expect(validateTodayConfig({ widgets: { map: {} } })).toBe(true)
    expect(validateTodayConfig({ widgets: { map: { home: { label: 'x', lat: 48 } } } })).toBe(false)
    expect(validateTodayConfig({ widgets: { map: { home: { label: '', lat: 48, lon: 11 } } } })).toBe(false)
    expect(validateTodayConfig({ widgets: { map: { home: { label: 'x', lat: 99, lon: 11 } } } })).toBe(false)
    expect(validateTodayConfig({ widgets: { map: { other: 1 } } })).toBe(false)
  })
})


describe('Map widget push (MCP show_in_map)', () => {
  beforeEach(() => require('../../features/today/backend/router')._resetMapPush())

  it('RT-9: POST stores the link hash, GET ?after= returns it once; without after only the id (no old push on opening)', async () => {
    const link = 'today#map=route&from=1%2C2&to=3%2C4&mode=transit&sel=2026-06-23T08%3A20%3A00Z'
    expect((await request(app).get('/api/today/map/push')).body).toEqual({ id: 0 })
    const post = await request(app).post('/api/today/map/push').send({ link })
    expect(post.status).toBe(200)
    expect(post.body.id).toBe(1)
    expect((await request(app).get('/api/today/map/push')).body).toEqual({ id: 1 })   // opened later: baseline only
    const got = await request(app).get('/api/today/map/push').query({ after: 0 })
    expect(got.body).toEqual({ id: 1, hash: link.slice('today#'.length) })
    expect((await request(app).get('/api/today/map/push').query({ after: 1 })).body).toEqual({ id: 1 })   // already seen
    await request(app).post('/api/today/map/push').send({ link: '#map=place&q=Leiden' })
    expect((await request(app).get('/api/today/map/push').query({ after: 1 })).body).toEqual({ id: 2, hash: 'map=place&q=Leiden' })
  })

  it('RT-10: only Map widget links are accepted; an old push is not delivered', async () => {
    for (const link of [undefined, '', 'https://evil.example/', 'today#card:id-1', 'today#map=<script>', 'today#map=' + 'a'.repeat(2000)])
      expect((await request(app).post('/api/today/map/push').send({ link })).status).toBe(400)
    await request(app).post('/api/today/map/push').send({ link: 'today#map=place&q=x' })
    const now = Date.now
    Date.now = () => now() + 11 * 60 * 1000
    try { expect((await request(app).get('/api/today/map/push').query({ after: 0 })).body).toEqual({ id: 1 }) } finally { Date.now = now }
  })
})
