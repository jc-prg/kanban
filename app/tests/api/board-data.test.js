'use strict'
/**
 * Board data API tests — section 1.3 (D-1 … D-14)
 *
 * withBoard / withExistingBoard are thin stubs that inject a configurable
 * mock CouchDB document object. The mock is injected into require.cache so
 * that route modules receive it on require('../db').
 */

process.env.APP_PASSWORD   = 'test-password'
process.env.API_KEY        = 'test-api-key-that-is-32chars-long!'
process.env.SESSION_SECRET = 'test-session-secret-32-chars-ok!'

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const request       = require('supertest')
const { createApp } = require('../setup/createApp')

// ---- Shared mock db context -----------------------------------------------
// mockDbCtx.db is swapped in beforeEach/individual tests.
const mockDbCtx = { db: null }

function makeMockDb(boardDoc) {
  const doc = Object.assign({ _id: 'board', _rev: '1-abc', columns: [] }, boardDoc)
  return {
    get:    vi.fn().mockResolvedValue(doc),
    insert: vi.fn().mockResolvedValue({ ok: true, id: 'board', rev: '2-abc' }),
  }
}

const dbMock = {
  getCouch:      () => ({}),
  validBoardName: (name) =>
    typeof name === 'string' &&
    /^[a-z0-9][a-z0-9-]*$/.test(name) &&
    name.length <= 64 &&
    name !== 'inbox',
  getBoardDb:    async () => mockDbCtx.db,
  loadBoardData: async (db) => {
    const { _id, _rev, ...data } = await db.get('board')
    return data
  },
  saveBoardData: async (db, data) => {
    const { _rev } = await db.get('board')
    return db.insert({ _id: 'board', _rev, ...data })
  },
  withBoard: (handler) => async (req, res) => {
    const name = req.params.board
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64 || name === 'inbox')
      return res.status(400).json({ error: 'Invalid board name' })
    if (!mockDbCtx.db) return res.status(500).json({ error: 'No mock db configured' })
    try { await handler(req, res, mockDbCtx.db) }
    catch (e) { res.status(500).json({ error: e.message }) }
  },
  withExistingBoard: (handler) => async (req, res) => {
    const name = req.params.board
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64 || name === 'inbox')
      return res.status(400).json({ error: 'Invalid board name' })
    if (!mockDbCtx.db) return res.status(404).json({ error: 'Board not found' })
    try { await handler(req, res, mockDbCtx.db) }
    catch (e) { res.status(500).json({ error: e.message }) }
  },
  initDb: async () => {},
}

const app  = createApp(dbMock)
const AUTH  = { 'x-api-key': 'test-api-key-that-is-32chars-long!' }
const BOARD = 'test-board'

// ---------------------------------------------------------------------------
// GET /:board/board
// ---------------------------------------------------------------------------
describe('GET /:board/board', () => {
  beforeEach(() => {
    mockDbCtx.db = makeMockDb({ columns: [{ id: 'c1', title: 'Todo', cards: [] }] })
  })

  it('D-1: returns board data with columns array', async () => {
    const res = await request(app).get(`/api/${BOARD}/board`).set(AUTH)

    expect(res.status).toBe(200)
    expect(Array.isArray(res.body.columns)).toBe(true)
    expect(res.body.columns[0].title).toBe('Todo')
  })

  it('returns 404 when board does not exist', async () => {
    mockDbCtx.db = null
    const res = await request(app).get(`/api/${BOARD}/board`).set(AUTH)
    expect(res.status).toBe(404)
  })
})

// ---------------------------------------------------------------------------
// PUT /:board/board
// ---------------------------------------------------------------------------
describe('PUT /:board/board', () => {
  beforeEach(() => {
    mockDbCtx.db = makeMockDb()
  })

  it('D-2: valid full board replacement → 200 success', async () => {
    const res = await request(app)
      .put(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ columns: [] })

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
  })

  it('D-3: missing columns field → 400', async () => {
    const res = await request(app)
      .put(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ settings: {} })

    expect(res.status).toBe(400)
  })

  it('D-4: card with priority outside 1–5 → 400', async () => {
    const res = await request(app)
      .put(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({
        columns: [{
          id: 'c1', title: 'Todo',
          cards: [{ id: 'card-1', text: 'Card', priority: 6 }],
        }],
      })

    expect(res.status).toBe(400)
  })

  it('D-5: card missing required id field → 400', async () => {
    const res = await request(app)
      .put(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({
        columns: [{
          id: 'c1', title: 'Todo',
          cards: [{ text: 'No id here' }],
        }],
      })

    expect(res.status).toBe(400)
  })
})

// ---------------------------------------------------------------------------
// PATCH /:board/board
// ---------------------------------------------------------------------------
describe('PATCH /:board/board', () => {
  beforeEach(() => {
    mockDbCtx.db = makeMockDb({
      columns: [
        { id: 'col-a', title: 'Alpha', cards: [{ id: 'card-x', text: 'Original' }] },
        { id: 'col-b', title: 'Beta',  cards: [] },
      ],
    })
  })

  it('D-6: add column via updatedColumns → 200, column present in saved doc', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ updatedColumns: [{ id: 'col-new', title: 'New', cards: [] }] })

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.columns.some(c => c.id === 'col-new')).toBe(true)
  })

  it('D-7: remove column via removedColumnIds → 200, column absent in saved doc', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ removedColumnIds: ['col-b'] })

    expect(res.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.columns.every(c => c.id !== 'col-b')).toBe(true)
  })

  it('D-8: update card text via updatedColumns → 200, new text in saved doc', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({
        updatedColumns: [{
          id: 'col-a', title: 'Alpha',
          cards: [{ id: 'card-x', text: 'Updated text' }],
        }],
      })

    expect(res.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    const card  = saved.columns.find(c => c.id === 'col-a').cards[0]
    expect(card.text).toBe('Updated text')
  })

  it('D-15: card location accepted and persisted; longer than 500 chars → 400', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ updatedColumns: [{ id: 'col-a', title: 'Alpha', cards: [{ id: 'card-x', text: 'Visit', location: 'Domkloster 4, Köln' }] }] })
    expect(res.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.columns.find(c => c.id === 'col-a').cards[0].location).toBe('Domkloster 4, Köln')

    const tooLong = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ updatedColumns: [{ id: 'col-a', title: 'Alpha', cards: [{ id: 'card-x', text: 'Visit', location: 'x'.repeat(501) }] }] })
    expect(tooLong.status).toBe(400)
  })

  it('D-9: update settings → 200, settings persisted in saved doc', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ settings: { description: 'Test board' } })

    expect(res.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.settings?.description).toBe('Test board')
  })

  it('D-16: settings.cardsPerPage accepts 30 / 50 / 100 / 200 / 500 only', async () => {
    const ok = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ settings: { cardsPerPage: 100 } })
    expect(ok.status).toBe(200)
    expect(mockDbCtx.db.insert.mock.calls[0][0].settings?.cardsPerPage).toBe(100)

    for (const bad of [40, 0, '50', 1000]) {
      const res = await request(app)
        .patch(`/api/${BOARD}/board`)
        .set(AUTH)
        .send({ settings: { cardsPerPage: bad } })
      expect(res.status).toBe(400)
    }
  })

  it('D-17: separator card collapsed flag accepted and persisted; non-boolean → 400', async () => {
    const ok = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ updatedColumns: [{ id: 'col-a', title: 'Alpha', cards: [{ id: 'card-s', text: '# Group', collapsed: true }] }] })
    expect(ok.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.columns.find(c => c.id === 'col-a').cards[0].collapsed).toBe(true)

    const bad = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ updatedColumns: [{ id: 'col-a', title: 'Alpha', cards: [{ id: 'card-s', text: '# Group', collapsed: 'yes' }] }] })
    expect(bad.status).toBe(400)
  })

  it('UR-1: card unread flag accepted and persisted', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({
        updatedColumns: [{
          id: 'col-a', title: 'Alpha',
          cards: [{ id: 'card-x', text: 'Original', unread: false }],
        }],
      })

    expect(res.status).toBe(200)
    const saved = mockDbCtx.db.insert.mock.calls[0][0]
    expect(saved.columns.find(c => c.id === 'col-a').cards[0].unread).toBe(false)
  })

  it('invalid patch body (unknown field) → 400', async () => {
    const res = await request(app)
      .patch(`/api/${BOARD}/board`)
      .set(AUTH)
      .send({ unknownField: true })

    expect(res.status).toBe(400)
  })
})

// ---------------------------------------------------------------------------
// GET /:board/all-columns
// ---------------------------------------------------------------------------
describe('GET /:board/all-columns', () => {
  it('D-10: returns object keyed by column title', async () => {
    mockDbCtx.db = makeMockDb({
      columns: [
        { id: 'c1', title: 'Inbox', cards: [{ id: 'card-1', text: 'Test' }] },
        { id: 'c2', title: 'Done',  cards: [] },
      ],
    })

    const res = await request(app).get(`/api/${BOARD}/all-columns`).set(AUTH)

    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('Inbox')
    expect(res.body).toHaveProperty('Done')
    expect(res.body.Inbox[0].text).toBe('Test')
  })
})

// ---------------------------------------------------------------------------
// GET /:board/column/:name
// ---------------------------------------------------------------------------
describe('GET /:board/column/:name', () => {
  beforeEach(() => {
    mockDbCtx.db = makeMockDb({
      columns: [{ id: 'c1', title: 'Done', cards: [{ id: 'card-1', text: 'Done card' }] }],
    })
  })

  it('D-11: case-insensitive match → 200 with cards array', async () => {
    const res = await request(app).get(`/api/${BOARD}/column/done`).set(AUTH)

    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
    expect(res.body[0].text).toBe('Done card')
  })

  it('D-12: non-existent column → 404', async () => {
    const res = await request(app).get(`/api/${BOARD}/column/missing`).set(AUTH)
    expect(res.status).toBe(404)
  })
})

// ---------------------------------------------------------------------------
// GET /:board/card/:id
// ---------------------------------------------------------------------------
describe('GET /:board/card/:id', () => {
  it('D-13: known card with move history → 200 with created, moves, column', async () => {
    mockDbCtx.db = makeMockDb({
      columns: [{
        id: 'c1', title: 'Done',
        cards: [{
          id: 'card-42',
          text: 'Some card',
          created: '2025-01-01',
          moves: [{ at: '2025-03-01T10:00:00Z', from: 'Inbox', to: 'Done' }],
        }],
      }],
    })

    const res = await request(app).get(`/api/${BOARD}/card/card-42`).set(AUTH)

    expect(res.status).toBe(200)
    expect(res.body.created).toBe('2025-01-01')
    expect(res.body.moves).toHaveLength(1)
    expect(res.body.column).toBe('Done')
  })

  it('D-14: unknown card id → 404', async () => {
    mockDbCtx.db = makeMockDb({ columns: [{ id: 'c1', title: 'Inbox', cards: [] }] })
    const res = await request(app).get(`/api/${BOARD}/card/no-such-card`).set(AUTH)
    expect(res.status).toBe(404)
  })
})

// ---------------------------------------------------------------------------
// Single-card writes: PATCH / DELETE /:board/card/:id, POST /:board/card/:id/move
// ---------------------------------------------------------------------------
describe('single-card writes', () => {
  const twoCols = () => makeMockDb({
    columns: [
      { id: 'c1', title: 'Inbox', cards: [
        { id: 'k1', text: 'One', priority: 2, color: '#ef4444' },
        { id: 'k2', text: 'Two' },
      ] },
      { id: 'c2', title: 'Done', actions: ['markDone'], cards: [{ id: 'k3', text: 'Three' }] },
    ],
  })
  const saved = () => mockDbCtx.db.insert.mock.calls.at(-1)[0]

  it('D-18: PATCH card changes only the given fields; null removes; other cards untouched', async () => {
    mockDbCtx.db = twoCols()
    const res = await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH)
      .send({ text: 'One!', priority: null, description: 'desc' })
    expect(res.status).toBe(200)
    expect(res.body.card).toMatchObject({ id: 'k1', text: 'One!', description: 'desc', color: '#ef4444' })
    expect(res.body.card.priority).toBeUndefined()
    expect(res.body.card.lastModified).toBeTruthy()
    expect(res.body.column).toBe('Inbox')
    const doc = saved()
    expect(doc._rev).toBe('1-abc')
    expect(doc.columns[0].cards[1]).toEqual({ id: 'k2', text: 'Two' })
    expect(doc.columns[1].cards).toEqual([{ id: 'k3', text: 'Three' }])
  })

  it('D-19: PATCH card done → doneAt set; done false → doneAt removed', async () => {
    mockDbCtx.db = twoCols()
    let res = await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ done: true })
    expect(res.body.card.done).toBe(true)
    expect(res.body.card.doneAt).toBeTruthy()
    res = await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ done: false })
    expect(res.body.card.done).toBe(false)
    expect(res.body.card.doneAt).toBeUndefined()
  })

  it('D-25: PATCH card unread false → stored as false (key kept, never removed); non-boolean → 400', async () => {
    mockDbCtx.db = twoCols()
    let res = await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ unread: true })
    expect(res.body.card.unread).toBe(true)
    res = await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ unread: false })
    expect(res.status).toBe(200)
    expect(saved().columns[0].cards[1]).toHaveProperty('unread', false)
    expect((await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ unread: 'no' })).status).toBe(400)
  })

  it('D-20: PATCH card — unknown id → 404, invalid / empty body → 400, nothing saved', async () => {
    mockDbCtx.db = twoCols()
    expect((await request(app).patch(`/api/${BOARD}/card/nope`).set(AUTH).send({ text: 'x' })).status).toBe(404)
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({})).status).toBe(400)
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ priority: 9 })).status).toBe(400)
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ id: 'other' })).status).toBe(400)
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ text: null })).status).toBe(400)
    expect(mockDbCtx.db.insert).not.toHaveBeenCalled()
  })

  it('D-21: concurrent write (CouchDB 409) → re-read and re-applied; the other change survives', async () => {
    let stored = { _id: 'board', _rev: '1-a', columns: [{ id: 'c1', title: 'Inbox', cards: [{ id: 'k1', text: 'One' }, { id: 'k2', text: 'Two' }] }] }
    let first = true
    mockDbCtx.db = {
      get: vi.fn(async () => structuredClone(stored)),
      insert: vi.fn(async doc => {
        if (first) {
          first = false
          // someone else changed k2 between our read and our write
          stored = structuredClone(stored); stored._rev = '2-b'; stored.columns[0].cards[1].text = 'Two (edited elsewhere)'
          throw Object.assign(new Error('Document update conflict.'), { statusCode: 409 })
        }
        if (doc._rev !== stored._rev) throw Object.assign(new Error('conflict'), { statusCode: 409 })
        stored = { ...structuredClone(doc), _rev: '3-c' }
        return { ok: true, rev: '3-c' }
      }),
    }
    const res = await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ text: 'One!' })
    expect(res.status).toBe(200)
    expect(mockDbCtx.db.insert).toHaveBeenCalledTimes(2)
    expect(stored.columns[0].cards.map(c => c.text)).toEqual(['One!', 'Two (edited elsewhere)'])
  })

  it('D-22: DELETE card removes only that card; unknown id → 404', async () => {
    mockDbCtx.db = twoCols()
    const res = await request(app).delete(`/api/${BOARD}/card/k1`).set(AUTH)
    expect(res.status).toBe(200)
    expect(res.body.card.id).toBe('k1')
    expect(saved().columns[0].cards).toEqual([{ id: 'k2', text: 'Two' }])
    expect((await request(app).delete(`/api/${BOARD}/card/nope`).set(AUTH)).status).toBe(404)
  })

  it('D-23: POST card move → target column (top / bottom), move history, column actions', async () => {
    mockDbCtx.db = twoCols()
    const res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'done', position: 'bottom' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ success: true, fromColumn: 'Inbox', toColumn: 'Done' })
    const doc = saved()
    expect(doc.columns[0].cards.map(c => c.id)).toEqual(['k2'])
    expect(doc.columns[1].cards.map(c => c.id)).toEqual(['k3', 'k1'])
    const moved = doc.columns[1].cards[1]
    expect(moved.moves).toEqual([expect.objectContaining({ from: 'Inbox', to: 'Done' })])
    expect(moved.done).toBe(true)
  })

  it('D-24: POST card move — unknown column / card → 404, missing column → 400', async () => {
    mockDbCtx.db = twoCols()
    expect((await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'Nowhere' })).status).toBe(404)
    expect((await request(app).post(`/api/${BOARD}/card/nope/move`).set(AUTH).send({ column: 'Done' })).status).toBe(404)
    expect((await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({})).status).toBe(400)
    expect(mockDbCtx.db.insert).not.toHaveBeenCalled()
  })

  // Column with separators (cards whose text starts with "#") — the CV-App phases
  const phases = () => makeMockDb({
    columns: [
      { id: 'c1', title: 'Inbox', cards: [{ id: 'k1', text: 'Job', startDate: '2026-01-01' }] },
      { id: 'id-5mrtvkk', title: 'Jobs', cards: [
        { id: 's1', text: '# Open' }, { id: 'k2', text: 'A' },
        { id: 's2', text: '## Interview' }, { id: 'k3', text: 'B' },
      ] },
    ],
  })
  const ids = col => saved().columns[col].cards.map(c => c.id)

  it('D-26: POST card move — column by id; under a separator by id or title (with / without #, any case)', async () => {
    mockDbCtx.db = phases()
    let res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'id-5mrtvkk', under: 's2' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ toColumn: 'Jobs', toColumnId: 'id-5mrtvkk' })
    expect(ids(1)).toEqual(['s1', 'k2', 's2', 'k1', 'k3'])
    for (const under of ['# interview', 'Interview']) {
      mockDbCtx.db = phases()
      res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'jobs', under })
      expect(res.status).toBe(200)
      expect(ids(1)).toEqual(['s1', 'k2', 's2', 'k1', 'k3'])
    }
  })

  it('D-27: POST card move under — within the same column; no move history entry', async () => {
    mockDbCtx.db = phases()
    const res = await request(app).post(`/api/${BOARD}/card/k3/move`).set(AUTH).send({ column: 'Jobs', under: 's1' })
    expect(res.status).toBe(200)
    expect(ids(1)).toEqual(['s1', 'k3', 'k2', 's2'])
    expect(saved().columns[1].cards[1].moves).toBeUndefined()
  })

  it('D-28: POST card move under — unknown separator → 404 listing the separators; under + position / non-separator id → 4xx', async () => {
    mockDbCtx.db = phases()
    let res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'Jobs', under: 'Offer' })
    expect(res.status).toBe(404)
    expect(res.body.error).toContain('s1 (# Open), s2 (## Interview)')
    res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'Jobs', under: 'k2' })
    expect(res.status).toBe(404)
    res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'Jobs', under: 's1', position: 'top' })
    expect(res.status).toBe(400)
    res = await request(app).post(`/api/${BOARD}/card/s2/move`).set(AUTH).send({ column: 'Jobs', under: 's1' })
    expect(res.status).toBe(400)
    expect(mockDbCtx.db.insert).not.toHaveBeenCalled()
  })

  it('D-29: POST card move sets / clears dates in the same write; bad date → 400', async () => {
    mockDbCtx.db = phases()
    const res = await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH)
      .send({ column: 'Jobs', under: 's1', startDate: null, endDate: '2027-01-15' })
    expect(res.status).toBe(200)
    const moved = saved().columns[1].cards[1]
    expect(moved).toMatchObject({ id: 'k1', endDate: '2027-01-15' })
    expect(moved.startDate).toBeUndefined()
    expect(moved.lastModified).toBeTruthy()
    expect((await request(app).post(`/api/${BOARD}/card/k1/move`).set(AUTH).send({ column: 'Jobs', endDate: '15.01.2027' })).status).toBe(400)
  })

  it('D-30: PATCH card appendDescription — appended after a blank line, or set when empty; with description → 400', async () => {
    mockDbCtx.db = twoCols()
    let res = await request(app).patch(`/api/${BOARD}/card/k2`).set(AUTH).send({ appendDescription: 'first' })
    expect(res.body.card.description).toBe('first')
    mockDbCtx.db = makeMockDb({ columns: [{ id: 'c1', title: 'Inbox', cards: [{ id: 'k1', text: 'One', description: 'old' }] }] })
    res = await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ appendDescription: '- new line' })
    expect(res.status).toBe(200)
    expect(saved().columns[0].cards[0].description).toBe('old\n\n- new line')
    expect(saved().columns[0].cards[0]).not.toHaveProperty('appendDescription')
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ description: 'a', appendDescription: 'b' })).status).toBe(400)
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ appendDescription: '' })).status).toBe(400)
  })

  it('D-31: PATCH card dates — YYYY-MM-DD set, "" / null clear, other formats → 400', async () => {
    mockDbCtx.db = twoCols()
    let res = await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ startDate: '2026-12-01', endDate: '2026-12-24' })
    expect(res.body.card).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-24' })
    mockDbCtx.db = makeMockDb({ columns: [{ id: 'c1', title: 'Inbox', cards: [{ id: 'k1', text: 'One', startDate: '2026-12-01', endDate: '2026-12-24' }] }] })
    res = await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ startDate: '', endDate: null })
    expect(res.body.card.startDate).toBeUndefined()
    expect(res.body.card.endDate).toBeUndefined()
    expect((await request(app).patch(`/api/${BOARD}/card/k1`).set(AUTH).send({ endDate: 'tomorrow' })).status).toBe(400)
  })
})
