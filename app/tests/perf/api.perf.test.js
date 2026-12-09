'use strict'
/**
 * Backend benchmarks (`npm run test:perf`) — the real routes and db.js on the in-memory CouchDB
 * (tests/setup/fakeCouch.js) with the board set of tests/perf/fixtures.js (~1.2 MB of board docs).
 * The fake adds 15 ms per request plus 0.02 ms per KB (measured on the local CouchDB, 2026-12-09:
 * GET of a 500 KB board doc 20–30 ms). Records timings, CouchDB requests / bytes and response sizes.
 */
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

const zlib    = require('zlib')
const request = require('supertest')
const { createPerfApp, todayRefreshUrls } = require('../setup/perfApp')
const { bench, record, expectWithinBudget, expectMax } = require('./bench')

let app, couch

beforeAll(async () => {
  ({ app, couch } = await createPerfApp({ latencyMs: 15, msPerKb: 0.02 }))
})

const DATE = '2026-12-09'

function couchCost(fn) {
  return async () => {
    couch.resetStats()
    await fn()
    return { get: couch.stats.get, head: couch.stats.head, dbsInfo: couch.stats.dbsInfo, list: couch.stats.list, bytes: couch.stats.bytes }
  }
}

test('PF-B-1 one Today refresh (the board aggregates in parallel)', async () => {
  const urls = todayRefreshUrls(DATE)
  const refresh = () => Promise.all(urls.map(u => request(app).get(u).expect(200)))
  await refresh()   // first one fills any cache
  const cost = await couchCost(refresh)()
  const r = await bench('api today refresh (parallel)', refresh, { runs: 10, warmup: 1 })
  record('api', { todayRefreshCouch: cost })
  expectWithinBudget(r)
  expectMax('api today refresh couch bytes', cost.bytes)
})

test('PF-B-2 each Today endpoint alone', async () => {
  const sizes = {}
  for (const url of todayRefreshUrls(DATE)) {
    const name = url.replace(/\?.*$/, '')
    const res = await request(app).get(url).expect(200)
    sizes[name] = { json: res.text.length, gzip: zlib.gzipSync(res.text).length }
    const r = await bench(`api ${name}`, () => request(app).get(url).expect(200), { runs: 8, warmup: 1 })
    expectWithinBudget(r)
  }
  record('api', { todayResponseSizes: sizes })
})

test('PF-B-3 board page: GET, 304 poll, PATCH of one moved card', async () => {
  for (const board of ['jobs', 'org-culture']) {
    const first = await request(app).get(`/api/${board}/board`).set('Accept-Encoding', 'gzip').expect(200)
    const etag = first.headers.etag
    const full = await bench(`api GET board ${board}`, () => request(app).get(`/api/${board}/board`).expect(200), { runs: 8 })
    expectWithinBudget(full)

    const pollCost = await couchCost(() => request(app).get(`/api/${board}/board`).set('If-None-Match', etag).expect(304))()
    const poll = await bench(`api poll 304 ${board}`, () => request(app).get(`/api/${board}/board`).set('If-None-Match', etag).expect(304), { runs: 10 })
    expectWithinBudget(poll)
    expectMax(`api poll couch bytes ${board}`, pollCost.bytes)

    // PATCH as the browser sends it: the two touched columns
    const data = JSON.parse(first.text)
    const [card] = data.columns[1].cards.splice(0, 1)
    data.columns[0].cards.unshift(card)
    const body = { updatedColumns: [data.columns[0], data.columns[1]] }
    const patch = await bench(`api PATCH board ${board}`, () => request(app).patch(`/api/${board}/board`).send(body).expect(200), { runs: 5 })
    expectWithinBudget(patch)
    record('api', { [`board ${board}`]: {
      json: first.text.length, gzip: zlib.gzipSync(first.text).length, patchBody: JSON.stringify(body).length, poll: pollCost,
    } })
  }
})
