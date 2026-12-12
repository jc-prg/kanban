'use strict'
/**
 * Security log API tests — SL-API-1 … SL-API-10
 * The app writes SecEvents (backend/seclog.js) for logins, lockouts, invalid API keys,
 * rate limits, admin actions (seclog-admin.js) and rejected attachment ids.
 */
const fs   = require('fs')
const os   = require('os')
const path = require('path')

const DIR  = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-api-'))
const FILE = path.join(DIR, 'kanban.jsonl')
process.env.APP_PASSWORD   = 'test-password-correct'
process.env.API_KEY        = 'test-api-key-that-is-32chars-long!'
process.env.SESSION_SECRET = 'test-session-secret-32-chars-ok!'
process.env.SECLOG_APP     = 'kanban'
process.env.SECLOG_FILE    = FILE

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

const request = require('supertest')
const { createApp } = require('../setup/createApp')
const { secHttpLogger } = require('../../backend/seclog')
const { secAdminLogger } = require('../../backend/seclog-admin')

const mockCouch = {
  db: { list: async () => [], create: async () => ({ ok: true }), destroy: async () => ({ ok: true }) },
  use: () => ({ get: async () => ({ _id: 'board', columns: [] }), insert: async () => ({ ok: true }) }),
}
const dbMock = {
  getCouch: () => mockCouch,
  validBoardName: n => typeof n === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(n) && n.length <= 64 && n !== 'inbox',
  getBoardDb: async () => ({}),
  loadBoardData: async () => ({ columns: [], settings: {} }),
  saveBoardData: async () => ({ ok: true }),
  withBoard: h => async (req, res) => h(req, res, {}),
  withExistingBoard: h => async (req, res) => h(req, res, {}),
  initDb: async () => {},
}

const app = createApp(dbMock, {
  before: [a => { a.set('trust proxy', 1); a.use(secHttpLogger()); a.use('/api', secAdminLogger()) }],
})
const AUTH = { 'x-api-key': 'test-api-key-that-is-32chars-long!' }

let ipSeq = 10
const nextIp = () => `198.51.100.${ipSeq++}`   // own IP per test — rate-limit state is per IP

async function events() {
  await new Promise(r => setTimeout(r, 40))   // stream write + res 'finish'
  if (!fs.existsSync(FILE)) return []
  return fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
}

beforeEach(async () => {
  await new Promise(r => setTimeout(r, 20))
  if (fs.existsSync(FILE)) fs.truncateSync(FILE, 0)
})
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

describe('security log', () => {
  it('SL-API-1: wrong password → auth.failed with the client IP, no password in the line', async () => {
    const ip = nextIp()
    const res = await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'hunter2-wrong' })
    expect(res.status).toBe(401)
    const ev = await events()
    expect(ev).toHaveLength(1)   // not a second time by the 401 fallback
    expect(ev[0]).toMatchObject({ event: 'auth.failed', severity: 'low', src_ip: ip, status: 401, path: '/api/auth', app: 'kanban' })
    expect(ev[0].data).toMatchObject({ pw_class: 'other', pw_len: 13 })
    expect(ev[0].data.pw_common).toBeUndefined()
    expect(fs.readFileSync(FILE, 'utf8')).not.toContain('hunter2-wrong')
  })

  it('SL-API-10: typo of the real password → near_miss without length; wordlist password → common', async () => {
    const ip = nextIp()
    await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'test-password-corect' })
    await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'Admin123' })
    const ev = await events()
    expect(ev.map(e => e.data)).toEqual([
      { consecutive: 1, pw_class: 'near_miss' },
      { consecutive: 2, pw_class: 'common', pw_len: 8, pw_common: 'admin123' },
    ])
    const raw = fs.readFileSync(FILE, 'utf8')
    expect(raw).not.toContain('test-password-corect')
    expect(raw).not.toContain('test-password-correct')
    expect(raw).not.toContain('Admin123')
  })

  it('SL-API-2: 5 failures → auth.locked; further attempts → one more auth.locked', async () => {
    const ip = nextIp()
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'nope' })
    for (let i = 0; i < 3; i++) await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'nope' })
    const ev = await events()
    expect(ev.filter(e => e.event === 'auth.failed')).toHaveLength(5)
    const locked = ev.filter(e => e.event === 'auth.locked')
    expect(locked).toHaveLength(2)
    expect(locked.every(e => e.severity === 'medium')).toBe(true)
  })

  it('SL-API-3: correct password → auth.success; logout → auth.logout', async () => {
    const ip = nextIp()
    await request(app).post('/api/auth').set('X-Forwarded-For', ip).send({ password: 'test-password-correct' })
    await request(app).post('/api/auth/logout').set('X-Forwarded-For', ip)
    expect((await events()).map(e => e.event)).toEqual(['auth.success', 'auth.logout'])
  })

  it('SL-API-4: wrong API key → auth.failed (no key in the line)', async () => {
    const res = await request(app).get('/api/boards').set('X-Forwarded-For', nextIp()).set('x-api-key', 'wrong-key-123')
    expect(res.status).toBe(401)
    const ev = await events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event: 'auth.failed', msg: 'invalid api key' })
    expect(fs.readFileSync(FILE, 'utf8')).not.toContain('wrong-key-123')
  })

  it('SL-API-5: no credentials / expired session → 401 without an event', async () => {
    const ip = nextIp()
    await request(app).get('/api/boards').set('X-Forwarded-For', ip)
    await request(app).get('/api/boards').set('X-Forwarded-For', ip).set('Cookie', 'kanban-session=garbage.sig')
    expect(await events()).toHaveLength(0)
  })

  it('SL-API-6: unauthorized-request limit → exactly one http.ratelimited', async () => {
    const ip = nextIp()
    let last
    for (let i = 0; i < 24; i++) last = await request(app).get('/api/boards').set('X-Forwarded-For', ip)
    expect(last.status).toBe(429)
    const ev = await events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event: 'http.ratelimited', status: 429 })
  })

  it('SL-API-7: board delete → admin.change with data.board; failed delete → nothing', async () => {
    await request(app).delete('/api/boards/alpha').set(AUTH).set('X-Forwarded-For', nextIp())
    let ev = await events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event: 'admin.change', msg: 'board deleted', data: { board: 'alpha' }, user: 'api-key' })

    fs.truncateSync(FILE, 0)
    mockCouch.db.destroy = async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }) }
    await request(app).delete('/api/boards/beta').set(AUTH).set('X-Forwarded-For', nextIp())
    mockCouch.db.destroy = async () => ({ ok: true })
    ev = await events()
    expect(ev).toHaveLength(0)
  })

  it('SL-API-11: /inbox card import → admin.change "cards imported"; ?dryRun=1 → nothing', async () => {
    await request(app).post('/api/alpha/inbox?dryRun=1').set(AUTH).set('X-Forwarded-For', nextIp()).send([{ text: 'A' }]).expect(200)
    expect(await events()).toHaveLength(0)
    await request(app).post('/api/alpha/inbox').set(AUTH).set('X-Forwarded-For', nextIp()).send([{ text: 'A' }]).expect(200)
    const ev = await events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event: 'admin.change', msg: 'cards imported', data: { board: 'alpha' } })
  })

  it('SL-API-8: path traversal in an attachment file name → input.rejected', async () => {
    const res = await request(app).get('/api/alpha/cards/attachments/id-abc/..%2F..%2Fetc%2Fpasswd').set(AUTH).set('X-Forwarded-For', nextIp())
    expect(res.status).toBe(400)
    const ev = await events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ event: 'input.rejected', severity: 'medium', data: { field: 'filename' } })
  })

  it('SL-API-9: trust proxy 1 uses only the last X-Forwarded-For hop (no spoofing)', async () => {
    const real = nextIp()
    await request(app).post('/api/auth').set('X-Forwarded-For', `1.2.3.4, ${real}`).send({ password: 'nope' })
    const [e] = await events()
    expect(e.src_ip).toBe(real)
  })
})
