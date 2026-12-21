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
// Data files (attachments for AK-20) in a temp folder — config.js joins BACKUP_DIR to the app folder
const TMP_DATA = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'kanban-ak-'))
process.env.BACKUP_DIR = require('path').relative(require('path').resolve(__dirname, '../..'), TMP_DATA)
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const path    = require('path')
const request = require('supertest')
const { createApp } = require('../setup/createApp')

// ---- in-memory key store (global-db.js) -------------------------------------
const store = new Map()
const stickies = new Map()
const GLOBAL_DB_MODULE = path.resolve(__dirname, '../../backend/global-db.js')
require.cache[GLOBAL_DB_MODULE] = {
  id: GLOBAL_DB_MODULE, filename: GLOBAL_DB_MODULE, loaded: true, children: [], paths: [],
  exports: {
    listApiKeys:  async () => [...store.values()].map(k => structuredClone(k)),
    getApiKey:    async id => (store.has(id) ? structuredClone(store.get(id)) : null),
    saveApiKey:   async k => { store.set(k.id, structuredClone(k)); return { ok: true } },
    deleteApiKey: async id => store.delete(id),
    getWebdavAccounts: async () => [], saveWebdavAccounts: async () => ({ ok: true }),
    getDashboardConfig: async () => ({ cardSources: [], mailAccounts: [{ id: 'm1', label: 'Work', email: 'a@b.c', host: 'imap.secret', password: 'pw' }], calendarAccounts: [{ id: 'c1', label: 'Cal', type: 'caldav', url: 'https://secret', password: 'pw' }] }),
    getWebdavDb: () => ({ get: async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }) }, insert: async () => ({ ok: true }) }),
    // stickies (AK-21 …)
    listStickies: async () => [...stickies.values()].map(s => structuredClone(s)),
    getSticky:    async id => (stickies.has(id) ? structuredClone(stickies.get(id)) : null),
    saveSticky:   async s => { stickies.set(s.id, structuredClone(s)); return structuredClone(s) },
    deleteSticky: async id => stickies.delete(id),
    getStickyCategories:  async () => null,
    getTodayConfig: async () => null, saveTodayConfig: async () => ({ ok: true }),
    saveStickyCategories: async l => l,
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
app.use('/api', require('../../backend/routes/prompts'))
app.use('/api', require('../../backend/routes/mcp'))
app.use('/api', require('../../features/stickies/backend/router'))
app.use('/api', require('../../features/today/backend/router'))
app.use('/api', require('../../backend/routes/dashboard'))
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
    expect(list.body.scopes).toEqual(['cards', 'notes', 'stickies', 'weather', 'mail', 'calendar', 'map'])
    expect(list.body.keys).toHaveLength(1)
    expect(list.body.keys[0]).toMatchObject({ id: k.id, label: 'Claude', boards: ['alpha'], access: 'read', scopes: ['cards'], enabled: true })
    expect(list.body.keys[0].key).toBeUndefined()
    expect(list.body.keys[0].hash).toBeUndefined()
  })

  it('AK-2: invalid input → 400 (no label, no scopes, unknown scope, bad board name, extra field)', async () => {
    const bad = [
      { boards: '*', scopes: ['cards'] },
      { label: 'x', boards: '*', scopes: [] },
      { label: 'x', boards: '*', scopes: ['sms'] },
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
    expect(e.body).toEqual({ type: 'env', boards: '*', access: 'readwrite', scopes: ['cards', 'notes', 'stickies', 'weather', 'mail', 'calendar', 'map'] })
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

  it('AK-15: GET /api/settings carries no MCP server path (the local stdio server was removed)', async () => {
    const res = await request(app).get('/api/settings').set(ENV)
    expect(res.status).toBe(200)
    expect(res.body).not.toHaveProperty('mcpServerPath')
    expect(res.body.apiKeyConfigured).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Global data kinds: stickies, weather (AK-21 … AK-23) — not tied to the key's boards
// ---------------------------------------------------------------------------
describe('global data kinds', () => {
  it('AK-21: stickies key without boards → list / add / change / delete; categories, import, export refused', async () => {
    const k = await createKey({ label: 'S', boards: [], access: 'readwrite', scopes: ['stickies'] })
    const h = as(k.key)
    expect((await request(app).get('/api/stickies').set(h)).status).toBe(200)
    const add = await request(app).post('/api/stickies').set(h).send({ text: 'Hello' })
    expect(add.status).toBe(201)
    const id = add.body.item.id
    expect((await request(app).put(`/api/stickies/${id}`).set(h).send({ text: 'Hi' })).status).toBe(200)
    expect((await request(app).delete(`/api/stickies/${id}`).set(h)).status).toBe(200)
    expect((await request(app).post('/api/stickies/categories').set(h).send({ label: 'X' })).status).toBe(403)
    expect((await request(app).post('/api/stickies/import').set(h).send({ markdown: '# x' })).status).toBe(403)
    expect((await request(app).get('/api/stickies/export').set(h)).status).toBe(403)
    expect((await request(app).get('/api/alpha/board').set(h)).status).toBe(403)   // no cards scope
  })

  it('AK-22: read-only stickies key → list only; cards key → stickies and weather refused', async () => {
    const r = await createKey({ label: 'R', boards: [], access: 'read', scopes: ['stickies'] })
    expect((await request(app).get('/api/stickies').set(as(r.key))).status).toBe(200)
    expect((await request(app).post('/api/stickies').set(as(r.key)).send({ text: 'x' })).status).toBe(403)
    const c = await createKey({ label: 'C', boards: '*', access: 'readwrite', scopes: ['cards'] })
    expect((await request(app).get('/api/stickies').set(as(c.key))).status).toBe(403)
    expect((await request(app).get('/api/today/weather').set(as(c.key))).status).toBe(403)
  })

  it('AK-23: weather key → GET /today/weather only (read even for a read-write key); other Today routes refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ current: { temperature_2m: 1, weather_code: 0 }, hourly: { time: [] }, daily: { time: [] } }) })))
    try {
      const k = await createKey({ label: 'W', boards: [], access: 'readwrite', scopes: ['weather'] })
      const res = await request(app).get('/api/today/weather?lat=1&lon=2').set(as(k.key))
      expect(res.status).toBe(200)
      expect(res.body.current.temp).toBe(1)
      expect((await request(app).get('/api/today/config').set(as(k.key))).status).toBe(403)
      expect((await request(app).get('/api/today/widgets/weather').set(as(k.key))).status).toBe(403)
      expect((await request(app).put('/api/today/config').set(as(k.key)).send({})).status).toBe(403)
    } finally { vi.unstubAllGlobals() }
  })

  it('AK-24b: map key → the three Map widget routes, GET only (even readwrite); other kinds / Today routes refused', () => {
    const { authorize } = require('../../backend/api-keys')
    const k = { boards: [], access: 'readwrite', scopes: ['map'] }
    for (const p of ['/today/route', '/today/route/geocode', '/today/route/reverse'])
      expect(authorize(k, { method: 'GET', path: p })).toBeNull()
    expect(authorize(k, { method: 'POST', path: '/today/route' })).not.toBeNull()
    expect(authorize(k, { method: 'GET', path: '/today/config' })).not.toBeNull()
    expect(authorize({ boards: [], access: 'readwrite', scopes: ['weather'] }, { method: 'GET', path: '/today/route' })).not.toBeNull()
    // show_in_map: POST /today/map/push is a write — read-write map keys only
    expect(authorize(k, { method: 'POST', path: '/today/map/push' })).toBeNull()
    expect(authorize({ ...k, access: 'read' }, { method: 'POST', path: '/today/map/push' })).not.toBeNull()
    expect(authorize({ boards: [], access: 'readwrite', scopes: ['weather'] }, { method: 'POST', path: '/today/map/push' })).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Mail / calendar (AK-25 … AK-28): account kinds, allowlist per route
// ---------------------------------------------------------------------------
describe('mail and calendar keys', () => {
  const { authorize } = require('../../backend/api-keys')
  const mk = (scopes, access = 'readwrite') => ({ boards: [], access, scopes })
  const req = (method, path) => ({ method, path })

  it('AK-25: mail key → read / mark / move / delete / draft open; send, source, folder admin, card links, calendar closed', () => {
    const k = mk(['mail'])
    for (const [m, p] of [
      ['GET', '/dashboard/mail/m1/messages'], ['GET', '/dashboard/mail/m1/message/12'], ['GET', '/dashboard/mail/m1/thread/12'],
      ['GET', '/dashboard/mail/m1/folders'], ['PATCH', '/dashboard/mail/m1/message/12,13'], ['DELETE', '/dashboard/mail/m1/message/12'],
      ['POST', '/dashboard/mail/m1/message/12/move'], ['POST', '/dashboard/mail/m1/draft'], ['DELETE', '/dashboard/mail/m1/draft/5'],
    ]) expect(authorize(k, req(m, p)), `${m} ${p}`).toBeNull()
    for (const [m, p] of [
      ['POST', '/dashboard/mail/m1/send'], ['GET', '/dashboard/mail/m1/message/12/source'], ['POST', '/dashboard/mail/m1/message/12/cards'],
      ['POST', '/dashboard/mail/m1/folders'], ['GET', '/dashboard/mail/m1/test'], ['GET', '/dashboard/mail'], ['GET', '/dashboard/config'],
      ['GET', '/dashboard/calendar/c1'], ['GET', '/dashboard/mail/m1/message/12/attachment/1'],
    ]) expect(authorize(k, req(m, p)), `${m} ${p}`).not.toBeNull()
  })

  it('AK-26: calendar key → events read / create / change / delete open; test, card links, mail closed; iCal GET only via the account route', () => {
    const k = mk(['calendar'])
    for (const [m, p] of [
      ['GET', '/dashboard/calendar/c1'], ['GET', '/dashboard/calendar/c1/event/u1'], ['POST', '/dashboard/calendar/c1/events'],
      ['PUT', '/dashboard/calendar/c1/event/u1'], ['DELETE', '/dashboard/calendar/c1/event/u1'],
    ]) expect(authorize(k, req(m, p)), `${m} ${p}`).toBeNull()
    for (const [m, p] of [
      ['POST', '/dashboard/calendar/c1/test'], ['POST', '/dashboard/calendar/c1/event/u1/cards'], ['GET', '/dashboard/mail/m1/messages'],
    ]) expect(authorize(k, req(m, p)), `${m} ${p}`).not.toBeNull()
  })

  it('AK-27: read-only mail / calendar key → writes refused; cards-only key → refused', () => {
    expect(authorize(mk(['mail'], 'read'), req('PATCH', '/dashboard/mail/m1/message/1'))).toMatchObject({ reason: 'read-only key' })
    expect(authorize(mk(['mail'], 'read'), req('POST', '/dashboard/mail/m1/draft'))).toMatchObject({ reason: 'read-only key' })
    expect(authorize(mk(['calendar'], 'read'), req('POST', '/dashboard/calendar/c1/events'))).toMatchObject({ reason: 'read-only key' })
    expect(authorize(mk(['cards']), req('GET', '/dashboard/mail/m1/messages'))).toMatchObject({ reason: 'no access to mail' })
    expect(authorize(mk(['cards']), req('GET', '/dashboard/calendar/c1'))).toMatchObject({ reason: 'no access to calendar' })
  })

  it('AK-28: GET /dashboard/accounts → ids + labels only, filtered to the key\'s scopes; no hosts or passwords', async () => {
    const m = await createKey({ label: 'M', boards: [], access: 'read', scopes: ['mail'] })
    const r = await request(app).get('/api/dashboard/accounts').set(as(m.key))
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ mail: [{ id: 'm1', label: 'Work' }], calendar: [] })
    const c = await createKey({ label: 'C', boards: [], access: 'read', scopes: ['calendar'] })
    expect((await request(app).get('/api/dashboard/accounts').set(as(c.key))).body).toEqual({ mail: [], calendar: [{ id: 'c1', label: 'Cal', type: 'caldav' }] })
    const e = await request(app).get('/api/dashboard/accounts').set(ENV)
    expect(e.body.mail).toHaveLength(1); expect(e.body.calendar).toHaveLength(1)
    expect(JSON.stringify(e.body)).not.toMatch(/secret|pw|a@b\.c/)
    const x = await createKey({ label: 'X', boards: '*', access: 'read', scopes: ['cards'] })
    expect((await request(app).get('/api/dashboard/accounts').set(as(x.key))).body).toEqual({ mail: [], calendar: [] })
    expect((await request(app).get('/api/dashboard/config').set(as(m.key))).status).toBe(403)
  })
})

// ---------------------------------------------------------------------------
// MCP over HTTP: POST /api/mcp (AK-16 … AK-20) — real MCP client against a listening server, since the
// tools call the REST API over loopback
// ---------------------------------------------------------------------------
describe('MCP over HTTP (/api/mcp)', () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
  let srv, url
  beforeAll(async () => {
    srv = app.listen(0, '127.0.0.1')
    await new Promise(r => srv.once('listening', r))
    url = `http://127.0.0.1:${srv.address().port}/api/mcp`
  })
  afterAll(() => new Promise(r => srv.close(r)))

  async function connect(key) {
    const client = new Client({ name: 'test', version: '1.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }))
    return client
  }
  const names = async c => (await c.listTools()).tools.map(t => t.name).sort()

  it('AK-16: .env key → all 51 tools + token-saving instructions; a tool call reaches the board data', async () => {
    const c = await connect(process.env.API_KEY)
    expect(await names(c)).toHaveLength(51)
    expect(c.getInstructions()).toMatch(/search_cards/)
    const r = await c.callTool({ name: 'get_board', arguments: { board: 'alpha' } })
    expect(r.isError).toBeFalsy()
    expect(JSON.parse(r.content[0].text).columns[0].cards[0].text).toBe('One')
    await c.close()
  })

  it('AK-17: access key → only the tools its rights allow; other boards refused inside the tool call', async () => {
    const k = await createKey({ label: 'K', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    const c = await connect(k.key)
    expect(await names(c)).toEqual(['get_board', 'get_card', 'get_card_attachments', 'list_boards', 'search_cards'])
    const boards = JSON.parse((await c.callTool({ name: 'list_boards', arguments: {} })).content[0].text)
    expect(boards.map(b => b.name)).toEqual(['alpha'])
    const denied = await c.callTool({ name: 'get_board', arguments: { board: 'beta' } })
    expect(denied.isError).toBe(true)
    expect(denied.content[0].text).toMatch(/board "beta"/)
    await c.close()
  })

  it('AK-18: read-write notes key → note tools, no card tools; writes go through the REST API', async () => {
    const k = await createKey({ label: 'N', boards: '*', access: 'readwrite', scopes: ['notes'] })
    const c = await connect(k.key)
    const n = await names(c)
    expect(n).toContain('add_note')
    expect(n).not.toContain('add_card')
    await c.close()
  })

  it('AK-20: get_card_attachments over HTTP — lists files, reads a text file, a binary file only by type', async () => {
    const fs = require('fs')
    const { ATTACHMENTS_DIR } = require('../../backend/config')
    expect(ATTACHMENTS_DIR.startsWith(TMP_DATA)).toBe(true)
    const dir = path.join(ATTACHMENTS_DIR, 'alpha', 'id-k1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello attachment')
    fs.writeFileSync(path.join(dir, 'scan.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]))
    const k = await createKey({ label: 'A', boards: ['alpha'], access: 'read', scopes: ['cards'] })
    const c = await connect(k.key)
    const call = async a => JSON.parse((await c.callTool({ name: 'get_card_attachments', arguments: { board: 'alpha', card_id: 'id-k1', ...a } })).content[0].text)
    expect((await call({})).attachments.map(f => f.name).sort()).toEqual(['notes.txt', 'scan.pdf'])
    expect(await call({ name: 'notes.txt' })).toMatchObject({ content: 'hello attachment', total_chars: 16 })
    expect(await call({ name: 'scan.pdf' })).toMatchObject({ binary: true, type: 'application/pdf' })
    await c.close()
    fs.rmSync(TMP_DATA, { recursive: true, force: true })
  })

  it('AK-24: stickies + weather key over MCP → only those 5 tools; add_sticky and get_stickies work end to end', async () => {
    const k = await createKey({ label: 'SW', boards: [], access: 'readwrite', scopes: ['stickies', 'weather'] })
    const c = await connect(k.key)
    expect(await names(c)).toEqual(['add_sticky', 'delete_sticky', 'get_stickies', 'get_weather', 'update_sticky'])
    const add = await c.callTool({ name: 'add_sticky', arguments: { text: 'Remember the milk' } })
    expect(add.isError).toBeFalsy()
    const got = JSON.parse((await c.callTool({ name: 'get_stickies', arguments: { query: 'milk' } })).content[0].text)
    expect(got.hits.map(s => s.text)).toEqual(['Remember the milk'])
    await c.close()
  })

  it('AK-19: no key / browser session only → 401; foreign Origin → 403; GET → 405; invalid key → 401', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }
    const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
    const post = (headers) => fetch(url, { method: 'POST', headers: { ...H, ...headers }, body: JSON.stringify(init) })
    expect((await post({})).status).toBe(401)
    const { issueSessionToken } = require('../../backend/auth')
    const { SESSION_COOKIE } = require('../../backend/config')
    const s = await post({ Cookie: `${SESSION_COOKIE}=${encodeURIComponent(issueSessionToken())}` })
    expect(s.status).toBe(401)
    expect((await s.json()).error.message).toMatch(/API key/)
    expect((await post({ Authorization: 'Bearer jck_nope' })).status).toBe(401)
    expect((await post({ Authorization: `Bearer ${process.env.API_KEY}`, Origin: 'https://evil.example' })).status).toBe(403)
    const own = new URL(url).origin
    expect((await post({ Authorization: `Bearer ${process.env.API_KEY}`, Origin: own })).status).toBe(200)
    expect((await fetch(url, { headers: { Authorization: `Bearer ${process.env.API_KEY}` } })).status).toBe(405)
  })
})

