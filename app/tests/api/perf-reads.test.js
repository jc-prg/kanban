'use strict'
/**
 * Data-loading checks (PF-1 … PF-7) — deterministic: CouchDB requests and bytes, not time.
 * The real routes and db.js run on the in-memory CouchDB of tests/setup/fakeCouch.js, seeded
 * with the board set of tests/perf/fixtures.js (~1.2 MB of board documents, like the real one).
 * Timings: tests/perf (`npm run test:perf`).
 */
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

const fs      = require('fs')
const path    = require('path')
const request = require('supertest')
const { createPerfApp, todayRefreshUrls } = require('../setup/perfApp')
const { invalidateAttachStats } = require('../../features/boards/backend/attach-stats')

let app, couch, attachmentsDir

beforeAll(async () => {
  ({ app, couch, attachmentsDir } = await createPerfApp({ latencyMs: 2 }))
})

const DATE = '2026-12-09'
const refresh = () => Promise.all(todayRefreshUrls(DATE).map(u => request(app).get(u).expect(200)))
const BOARD_DOCS = 10   // 5 boards × (board + notes)

test('PF-1 a Today refresh reads every board / notes document at most once', async () => {
  couch.resetStats()
  await refresh()
  expect(couch.stats.get).toBeLessThanOrEqual(BOARD_DOCS)
  for (const n of Object.values(couch.stats.byDoc)) expect(n).toBe(1)
})

test('PF-2 refreshes without changes read no document again — one update_seq check instead', async () => {
  await refresh()
  couch.resetStats()
  await refresh()
  expect(couch.stats.get).toBe(0)
  expect(couch.stats.bytes).toBe(0)
  expect(couch.stats.dbsInfo).toBeGreaterThan(0)
  expect(couch.stats.dbsInfo).toBeLessThanOrEqual(todayRefreshUrls().length)
})

test('PF-3 a change is seen by the next refresh: app writes and writes from elsewhere', async () => {
  await refresh()
  // through the app
  await request(app).patch('/api/todo/board').send({ settings: { description: 'changed via PATCH' } }).expect(200)
  let boards = (await request(app).get('/api/boards').expect(200)).body
  expect(boards.find(b => b.name === 'todo').description).toBe('changed via PATCH')
  // another client (Fauxton, a second server) — only the changed board is read again
  couch.externalWrite('jc-kanban-test', 'board', doc => { doc.settings = { ...doc.settings, description: 'changed elsewhere' } })
  couch.resetStats()
  boards = (await request(app).get('/api/boards').expect(200)).body
  expect(boards.find(b => b.name === 'test').description).toBe('changed elsewhere')
  expect(Object.keys(couch.stats.byDoc)).toEqual(['jc-kanban-test/board'])
})

test('PF-4 the change poll (If-None-Match) answers 304 from the revision, without reading the board', async () => {
  const first = await request(app).get('/api/jobs/board').expect(200)
  couch.resetStats()
  const res = await request(app).get('/api/jobs/board').set('If-None-Match', first.headers.etag).expect(304)
  expect(res.text).toBe('')
  expect(couch.stats.get).toBe(0)
  expect(couch.stats.head).toBe(1)
  // stale ETag → the full board
  couch.resetStats()
  const full = await request(app).get('/api/jobs/board').set('If-None-Match', '"0-old"').expect(200)
  expect(full.body.columns).toHaveLength(7)
  expect(couch.stats.get).toBe(1)
})

test('PF-5 a save reads the board once (existence / revision via HEAD)', async () => {
  const { body } = await request(app).get('/api/org-culture/board').expect(200)
  const [card] = body.columns[1].cards.splice(0, 1)
  body.columns[0].cards.unshift(card)
  couch.resetStats()
  await request(app).patch('/api/org-culture/board').send({ updatedColumns: [body.columns[0], body.columns[1]] }).expect(200)
  expect(couch.stats.byDoc['jc-kanban-org-culture/board']).toBe(1)   // the PATCH merge itself
  expect(couch.stats.insert).toBe(1)
  // import / inbox: load + save = one full read
  couch.resetStats()
  await request(app).post('/api/org-culture/inbox').send({ text: 'perf inbox card' }).expect(200)
  expect(couch.stats.byDoc['jc-kanban-org-culture/board']).toBe(1)
})

test('PF-6 cached documents are shared read-only copies — a mutation never reaches the next caller', async () => {
  const { cachedGet } = require('../../backend/shared-reads')
  const a = await cachedGet(couch, 'jc-kanban-jobs', 'board')
  expect(Object.isFrozen(a.columns[0].cards[0])).toBe(true)
  expect(() => { 'use strict'; a.columns[0].cards[0].text = 'x' }).toThrow(TypeError)
  const b = await cachedGet(couch, 'jc-kanban-jobs', 'board')
  expect(b.columns[0].cards[0].text).not.toBe('x')
})

test('PF-7 attachment stats of the board list are cached and dropped on invalidation', async () => {
  const dir = path.join(attachmentsDir, 'jobs', 'id-000000000001')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello')
  invalidateAttachStats()
  const readdir = vi.spyOn(fs.promises, 'readdir')
  const stats = async () => (await request(app).get('/api/boards').expect(200)).body.find(b => b.name === 'jobs')
  expect((await stats()).attachCount).toBe(1)
  const walks = readdir.mock.calls.length
  fs.writeFileSync(path.join(dir, 'b.txt'), 'world')
  expect((await stats()).attachCount).toBe(1)           // cached: no directory walk
  expect(readdir.mock.calls.length).toBe(walks)
  invalidateAttachStats('jobs')                         // upload / delete (server.js middleware)
  expect((await stats()).attachCount).toBe(2)
  readdir.mockRestore()
})

test('PF-8 card-level column patches: move between large columns, edit in place — the stored board matches a full save', async () => {
  const { body: before } = await request(app).get('/api/jobs/board').expect(200)
  // the client's view after moving a card from the 1300-card column to the top of the first, and editing one in place
  const local = JSON.parse(JSON.stringify(before))
  const [moved] = local.columns[1].cards.splice(5, 1)
  moved.moves = [...(moved.moves || []), { at: '2026-12-09T10:00:00.000Z', from: local.columns[1].title, to: local.columns[0].title }]
  local.columns[0].cards.unshift(moved)
  local.columns[1].cards[100].text = 'edited in place'
  const patch = {
    columnPatches: [
      { ...without(local.columns[0], 'cards'), cardOrder: local.columns[0].cards.map(c => c.id), upserts: [moved] },
      { ...without(local.columns[1], 'cards'), cardOrder: local.columns[1].cards.map(c => c.id), upserts: [local.columns[1].cards[100]] },
    ],
  }
  expect(JSON.stringify(patch).length).toBeLessThan(40_000)   // the full two columns: ~430 KB
  await request(app).patch('/api/jobs/board').send(patch).expect(200)
  const { body: after } = await request(app).get('/api/jobs/board').expect(200)
  expect(after.columns).toEqual(local.columns)
  // without cardOrder: the stored order, upserts swapped in
  local.columns[2].cards[3].priority = 1
  await request(app).patch('/api/jobs/board').send({ columnPatches: [{ ...without(local.columns[2], 'cards'), upserts: [local.columns[2].cards[3]] }] }).expect(200)
  expect((await request(app).get('/api/jobs/board')).body.columns[2]).toEqual(local.columns[2])
})

test('PF-9 column patches naming an unknown card / column answer 409 and change nothing (the client reloads and merges)', async () => {
  const { body: before, headers } = await request(app).get('/api/todo/board').expect(200)
  const col = before.columns[1]
  await request(app).patch('/api/todo/board').send({ columnPatches: [{ ...without(col, 'cards'), cardOrder: ['id-gone', ...col.cards.map(c => c.id)] }] }).expect(409)
  await request(app).patch('/api/todo/board').send({ columnPatches: [{ ...without(col, 'cards'), upserts: [{ id: 'id-elsewhere', text: 'x' }] }] }).expect(409)
  await request(app).patch('/api/todo/board').send({ columnPatches: [{ id: 'col-unknown', title: 'X' }] }).expect(409)
  await request(app).patch('/api/todo/board').send({ columnPatches: [{ id: col.id, title: 'X', cards: [] }] }).expect(400)   // schema: no cards here
  const now = await request(app).get('/api/todo/board').expect(200)
  expect(now.headers.etag).toBe(headers.etag)
})

function without(obj, key) { const { [key]: _, ...rest } = obj; return rest }
