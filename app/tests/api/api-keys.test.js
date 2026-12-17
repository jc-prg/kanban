'use strict'
/**
 * Scoped access keys — Settings → MCP & API (AK-1 … AK-14)
 *
 * global-db.js is replaced by an in-memory key store, db.js by a board mock (boards "alpha" and "beta").
 * The keys are created through the API (POST /api/api-keys) with the .env key, then used as x-api-key.
 */

process.env.APP_PASSWORD   = 'test-password'
process.env.API_KEY        = 'test-api-key-that-is-32chars-long!'
process.env.SESSION_SECRET = 'test-session-secret-32-chars-ok!'

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const path    = require('path')
const request = require('supertest')
const { createApp } = require('../setup/createApp')

// ---- in-memory key store (global-db.js) -------------------------------------
const store = new Map()
const GLOBAL_DB_MODULE = path.resolve(__dirname, '../../backend/global-db.js')
require.cache[GLOBAL_DB_MODULE] = {
  id: GLOBAL_DB_MODULE, filename: GLOBAL_DB_MODULE, loaded: true, children: [], paths: [],
  exports: {
    listApiKeys:  async () => [...store.values()].map(k => structuredClone(k)),
    getApiKey:    async id => (store.has(id) ? structuredClone(store.get(id)) : null),
    saveApiKey:   async k => { store.set(k.id, structuredClone(k)); return { ok: true } },
    deleteApiKey: async id => store.delete(id),
    getWebdavAccounts: async () => [], saveWebdavAccounts: async () => ({ ok: true }),
    getDashboardConfig: async () => ({ mailAccounts: [], calendarAccounts: [], cardSources: [] }),
    getWebdavDb: () => ({ get: async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }) }, insert: async () => ({ ok: true }) }),
  },
}

// ---- boards ------------------------------------------------------------------
const BOARD_DOC = () => ({ _id: 'board', _rev: '1-a', columns: [{ id: 'c1', title: 'Inbox', cards: [{ id: 'k1', text: 'One' }] }] })
const boardDb = () => ({
  get:    vi.fn(async () => BOARD_DOC()),
  insert: vi.fn(async () => ({ ok: true, rev: '2-b' })),
})
const dbs = { alpha: boardDb(), beta: boardDb() }
const mockCouch = {
  db: { list: async () => ['jc-kanban-alpha', 'jc-kanban-beta'], create: async () => ({ ok: true }), destroy: async () => ({ ok: true }) },
  use: full => ({ ...(dbs[full.replace('jc-kanban-', '')] || boardDb()), _name: full }),
}
const wrap = handler => async (req, res) => {
  const db = dbs[req.params.board]
  if (!db) return res.status(404).json({ error: 'Board not found' })
  try { await handler(req, res, db) } catch (e) { res.status(500).json({ error: e.message }) }
}
const dbMock = {
  getCouch: () => mockCouch,
  validBoardName: n => typeof n === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(n) && n.length <= 64 && n !== 'inbox',
  getBoardDb: async () => ({}),
  loadBoardData: async db => { const { _id, _rev, ...d } = await db.get('board'); return d },
  saveBoardData: async (db, d) => db.insert({ _id: 'board', ...d }),
  withBoard: wrap, withExistingBoard: wrap,
  initDb: async () => {},
}

const app = createApp(dbMock)
app.use('/api', require('../../backend/routes/api-keys'))
const ENV = { 'x-api-key': process.env.API_KEY }

async function createKey(body) {
  const res = await request(app).post('/api/api-keys').set(ENV).send(body)
  expect(res.status).toBe(200)
  return res.body
}
const as = key => ({ 'x-api-key': key })

beforeEach(async () => {
  store.clear()
  await require('../../backend/api-keys').reloadApiKeys()
  for (const db of Object.values(dbs)) { db.get.mockClear(); db.insert.mockClear() }
})

describe('access key management', () => {
  it('AK-1: create returns the plain key once; list never contains key or hash', async () => {
    const k = await createKey({ label: 'Claude', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    expect(k.key).toMatch(/^jck_[A-Za-z0-9_-]{40,}$/)
    expect(k.prefix).toBe(k.key.slice(0, 10))
    expect(k.hash).toBeUndefined()
    expect(store.get(k.id).hash).toHaveLength(64)
    expect(JSON.stringify([...store.values()])).not.toContain(k.key)

    const list = await request(app).get('/api/api-keys').set(ENV)
    expect(list.status).toBe(200)
    expect(list.body.scopes).toEqual(['cards', 'notes'])
    expect(list.body.keys).toHaveLength(1)
    expect(list.body.keys[0]).toMatchObject({ id: k.id, label: 'Claude', boards: ['alpha'], access: 'read', scopes: ['cards'], enabled: true })
    expect(list.body.keys[0].key).toBeUndefined()
    expect(list.body.keys[0].hash).toBeUndefined()
  })

  it('AK-2: invalid input → 400 (no label, no scopes, unknown scope, bad board name, extra field)', async () => {
    const bad = [
      { boards: '*', scopes: ['cards'] },
      { label: 'x', boards: '*', scopes: [] },
      { label: 'x', boards: '*', scopes: ['mail'] },
      { label: 'x', boards: ['Alpha!'], scopes: ['cards'] },
      { label: 'x', boards: '*', scopes: ['cards'], hash: 'abc' },
    ]
    for (const body of bad) expect((await request(app).post('/api/api-keys').set(ENV).send(body)).status).toBe(400)
    expect(store.size).toBe(0)
  })

  it('AK-3: update changes the rights at once; regenerate invalidates the old key; delete', async () => {
    const k = await createKey({ label: 'K', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    expect((await request(app).patch('/api/alpha/card/k1').set(as(k.key)).send({ text: 'x' })).status).toBe(403)

    const upd = await request(app).put(`/api/api-keys/${k.id}`).set(ENV).send({ access: 'readwrite' })
    expect(upd.status).toBe(200)
    expect(upd.body.access).toBe('readwrite')
    expect((await request(app).patch('/api/alpha/card/k1').set(as(k.key)).send({ text: 'x' })).status).toBe(200)

    const regen = await request(app).post(`/api/api-keys/${k.id}/regenerate`).set(ENV)
    expect(regen.body.key).toBeTruthy()
    expect(regen.body.key).not.toBe(k.key)
    expect((await request(app).get('/api/alpha/board').set(as(k.key))).status).toBe(401)
    expect((await request(app).get('/api/alpha/board').set(as(regen.body.key))).status).toBe(200)

    expect((await request(app).delete(`/api/api-keys/${k.id}`).set(ENV)).status).toBe(200)
    expect((await request(app).get('/api/alpha/board').set(as(regen.body.key))).status).toBe(401)
    expect((await request(app).delete(`/api/api-keys/${k.id}`).set(ENV)).status).toBe(404)
  })

  it('AK-4: a scoped key cannot manage access keys', async () => {
    const k = await createKey({ label: 'K', boards: '*', access: 'readwrite', scopes: ['cards', 'notes'] })
    expect((await request(app).get('/api/api-keys').set(as(k.key))).status).toBe(403)
    expect((await request(app).post('/api/api-keys').set(as(k.key)).send({ label: 'y', boards: '*', scopes: ['cards'] })).status).toBe(403)
  })
})

describe('scoped key permissions', () => {
  it('AK-5: board allowlist — own board 200, other board 403', async () => {
    const k = await createKey({ label: 'K', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    expect((await request(app).get('/api/alpha/board').set(as(k.key))).status).toBe(200)
    const res = await request(app).get('/api/beta/board').set(as(k.key))
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/board "beta"/)
  })

  it('AK-6: read-only key → every write 403, nothing saved; Bearer works the same', async () => {
    const k = await createKey({ label: 'K', boards: '*', access: 'read', scopes: ['cards', 'notes'] })
    const h = as(k.key)
    expect((await request(app).patch('/api/alpha/card/k1').set(h).send({ text: 'x' })).status).toBe(403)
    expect((await request(app).delete('/api/alpha/card/k1').set(h)).status).toBe(403)
    expect((await request(app).post('/api/alpha/inbox').set(h).send([{ text: 'x' }])).status).toBe(403)
    expect((await request(app).post('/api/alpha/notes/pages').set(h).send({ page: { id: 'n-1', title: 'x' } })).status).toBe(403)
    expect(dbs.alpha.insert).not.toHaveBeenCalled()
    expect((await request(app).get('/api/alpha/board').set('Authorization', `Bearer ${k.key}`)).status).toBe(200)
  })

  it('AK-7: data kind — a cards-only key gets 403 on notes, a notes-only key on cards', async () => {
    const c = await createKey({ label: 'C', boards: '*', access: 'readwrite', scopes: ['cards'] })
    const n = await createKey({ label: 'N', boards: '*', access: 'readwrite', scopes: ['notes'] })
    const r1 = await request(app).get('/api/alpha/notes').set(as(c.key))
    expect(r1.status).toBe(403)
    expect(r1.body.error).toMatch(/notes/)
    expect((await request(app).get('/api/alpha/board').set(as(n.key))).status).toBe(403)
    expect((await request(app).patch('/api/alpha/card/k1').set(as(c.key)).send({ text: 'y' })).status).toBe(200)
  })

  it('AK-8: routes outside the allowlist → 403 even with full rights', async () => {
    const k = await createKey({ label: 'K', boards: '*', access: 'readwrite', scopes: ['cards', 'notes'] })
    for (const [m, p] of [
      ['get', '/api/dashboard/mail'], ['get', '/api/dashboard/config'], ['get', '/api/today/config'],
      ['get', '/api/alpha/notes/export'], ['post', '/api/alpha/notes/migrate'], ['get', '/api/alpha/webdav-config'],
      ['put', '/api/alpha/webdav-config'], ['get', '/api/webdav-accounts'], ['post', '/api/boards/gamma'],
      ['delete', '/api/boards/alpha'], ['get', '/api/alpha/webhook-config'], ['get', '/api/settings'],
    ]) {
      const res = await request(app)[m](p).set(as(k.key)).send({})
      expect(res.status, `${m} ${p}`).toBe(403)
    }
  })

  it('AK-9: GET /boards lists only the key\'s boards', async () => {
    const k = await createKey({ label: 'K', boards: ['beta'], access: 'read', scopes: ['cards'] })
    const res = await request(app).get('/api/boards').set(as(k.key))
    expect(res.status).toBe(200)
    expect(res.body.map(b => b.name)).toEqual(['beta'])
    const all = await request(app).get('/api/boards').set(ENV)
    expect(all.body.map(b => b.name)).toEqual(['alpha', 'beta'])
  })

  it('AK-10: disabled or unknown key → 401', async () => {
    const k = await createKey({ label: 'K', boards: '*', access: 'read', scopes: ['cards'], enabled: false })
    expect((await request(app).get('/api/alpha/board').set(as(k.key))).status).toBe(401)
    expect((await request(app).get('/api/alpha/board').set(as('jck_nope'))).status).toBe(401)
  })

  it('AK-11: the .env API_KEY keeps full access', async () => {
    await createKey({ label: 'K', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    expect((await request(app).get('/api/beta/board').set(ENV)).status).toBe(200)
    expect((await request(app).patch('/api/beta/card/k1').set(ENV).send({ text: 'x' })).status).toBe(200)
  })

  it('AK-12: GET /auth/key-info — scoped key gets its rights, .env key full rights', async () => {
    const k = await createKey({ label: 'Claude', boards: ['alpha'], access: 'read', scopes: ['notes'] })
    const s = await request(app).get('/api/auth/key-info').set(as(k.key))
    expect(s.status).toBe(200)
    expect(s.body).toEqual({ type: 'scoped', id: k.id, label: 'Claude', boards: ['alpha'], access: 'read', scopes: ['notes'] })
    const e = await request(app).get('/api/auth/key-info').set(ENV)
    expect(e.body).toEqual({ type: 'env', boards: '*', access: 'readwrite', scopes: ['cards', 'notes'] })
  })

  it('AK-13: board rename / delete update the keys\' board lists', async () => {
    const k = await createKey({ label: 'K', boards: ['alpha', 'beta'], access: 'read', scopes: ['cards'] })
    expect((await request(app).post('/api/boards/alpha/rename').set(ENV).send({ newName: 'gamma' })).status).toBe(200)
    expect(store.get(k.id).boards).toEqual(['beta', 'gamma'])
    expect((await request(app).delete('/api/boards/beta').set(ENV)).status).toBe(200)
    expect(store.get(k.id).boards).toEqual(['gamma'])
  })

  it('AK-14: notes/sync counts as read (a read-only notes key may trigger the WebDAV check)', () => {
    const { authorize } = require('../../backend/api-keys')
    const key = { boards: '*', access: 'read', scopes: ['notes'] }
    expect(authorize(key, { method: 'POST', path: '/alpha/notes/sync' })).toBeNull()
    expect(authorize(key, { method: 'POST', path: '/alpha/notes/pages' })).toMatchObject({ reason: 'read-only key' })
  })
})
