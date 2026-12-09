'use strict'
/**
 * Security log writer (backend/seclog.js) — SL-1 … SL-6, password classification (pw-class.js) SL-7 / SL-8
 * SecEvent v1 format: dashboard/concepts/security-logging/02-event-schema.md
 */
const fs   = require('fs')
const os   = require('os')
const path = require('path')
const seclog = require('../../backend/seclog')
const { matchAdminAction } = require('../../backend/seclog-admin')
const { classifyPassword, editDistance } = require('../../backend/pw-class')

const dir  = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-unit-'))
const FILE = path.join(dir, 'sub', 'kanban.jsonl')

async function lines() {
  for (let i = 0; i < 50; i++) {
    if (fs.existsSync(FILE) && fs.readFileSync(FILE, 'utf8').trim()) break
    await new Promise(r => setTimeout(r, 10))
  }
  if (!fs.existsSync(FILE)) return []
  return fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
}

const fakeReq = (over = {}) => ({
  ip: '203.0.113.7', hostname: 'kanban.example.org', method: 'POST',
  originalUrl: '/api/auth?token=secret123', get: h => ({ 'user-agent': 'curl/8', 'x-request-id': 'abc123' })[h],
  ...over,
})

beforeEach(() => {
  fs.rmSync(path.join(dir, 'sub'), { recursive: true, force: true })
  seclog._configure({ SECLOG_APP: 'kanban', SECLOG_FILE: FILE, SECLOG_HOST: 'testhost' })
})
afterAll(() => {
  seclog._configure({})
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('seclog', () => {
  it('SL-1: writes one SecEvent v1 line with the required fields and request context', async () => {
    seclog.secEvent('auth.failed', { req: fakeReq(), severity: 'low', user: 'app', status: 401, msg: 'invalid password' })
    const [e] = await lines()
    expect(e).toMatchObject({
      v: 1, source: 'app', host: 'testhost', app: 'kanban', event: 'auth.failed', severity: 'low',
      src_ip: '203.0.113.7', vhost: 'kanban.example.org', method: 'POST', path: '/api/auth',
      ua: 'curl/8', request_id: 'abc123', user: 'app', status: 401, msg: 'invalid password',
    })
    expect(e.ts).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/)
  })

  it('SL-2: drops secret-looking keys from data, never writes the query string', async () => {
    seclog.secEvent('auth.failed', { req: fakeReq(), data: { password: 'x', apiKey: 'y', sessionId: 'z', otp: '1', board: 'b' } })
    const [e] = await lines()
    expect(e.data).toEqual({ board: 'b' })
    expect(JSON.stringify(e)).not.toContain('secret123')
  })

  it('SL-3: limits field lengths and falls back to info for unknown severities', async () => {
    seclog.secEvent('x.y', { req: fakeReq({ originalUrl: '/' + 'p'.repeat(900), get: () => 'u'.repeat(400) }),
      msg: 'm'.repeat(900), severity: 'bogus', data: { s: 'd'.repeat(400) } })
    const [e] = await lines()
    expect(e.path.length).toBe(512)
    expect(e.ua.length).toBe(256)
    expect(e.msg.length).toBe(512)
    expect(e.data.s.length).toBe(256)
    expect(e.severity).toBe('info')
  })

  it('SL-4: SECLOG_APP=off (or a test run without SECLOG_*) — nothing written, response still marked', async () => {
    seclog._configure({ VITEST: 'true' })
    expect(seclog.seclogStatus().enabled).toBe(false)
    seclog._configure({ SECLOG_APP: 'off', SECLOG_FILE: FILE })
    expect(seclog.seclogStatus().enabled).toBe(false)
    const res = { locals: {} }
    seclog.secEvent('auth.failed', { req: fakeReq(), res })
    await new Promise(r => setTimeout(r, 30))
    expect(fs.existsSync(FILE)).toBe(false)
    expect(res.locals.secLogged).toBe(true)
  })

  it('SL-4b: on by default outside tests (app "kanban"); seclogStatus reports an unwritable directory', () => {
    seclog._configure({ SECLOG_FILE: FILE })
    expect(seclog.seclogStatus()).toMatchObject({ enabled: true, ok: true })
    seclog._configure({})
    expect(seclog.seclogStatus().file).toBe('/var/log/seclog/kanban.jsonl')
    const ro = path.join(dir, 'ro')
    fs.mkdirSync(ro, { mode: 0o500 })
    seclog._configure({ SECLOG_FILE: path.join(ro, 'x.jsonl') })
    if (process.getuid?.() !== 0) expect(seclog.seclogStatus().ok).toBe(false)
    fs.chmodSync(ro, 0o700)
  })

  it('SL-5: secEventOnce logs a key once per window', async () => {
    for (let i = 0; i < 5; i++) seclog.secEventOnce('k:1', 60000, 'http.ratelimited', { req: fakeReq() })
    seclog.secEventOnce('k:2', 60000, 'http.ratelimited', { req: fakeReq() })
    expect((await lines()).length).toBe(2)
  })

  it('SL-6: admin action table matches only the intended routes (BASE_PATH independent)', () => {
    expect(matchAdminAction('DELETE', '/api/boards/alpha')?.msg).toBe('board deleted')
    expect(matchAdminAction('DELETE', '/folder/api/boards/alpha')?.msg).toBe('board deleted')
    expect(matchAdminAction('POST', '/api/boards/alpha/rename')?.msg).toBe('board renamed')
    expect(matchAdminAction('POST', '/api/alpha/import')?.msg).toBe('cards imported')
    expect(matchAdminAction('PUT', '/api/dashboard/config')?.msg).toBe('mail / calendar accounts changed')
    expect(matchAdminAction('GET', '/api/boards')).toBeNull()
    expect(matchAdminAction('PATCH', '/api/alpha/board')).toBeNull()
  })

  it('SL-7: classifyPassword — near_miss / common / other / empty, never the attempt itself', () => {
    const real = 'Correct-Horse-42'
    expect(classifyPassword('Correct-Horse-43', real)).toEqual({ pw_class: 'near_miss' })
    expect(classifyPassword('correct-Horse-4', real)).toEqual({ pw_class: 'near_miss' })   // 2 edits
    expect(classifyPassword('Password123', real)).toEqual({ pw_class: 'common', pw_len: 11, pw_common: 'password123' })
    expect(classifyPassword('Xk9!mQ2#zT', real)).toEqual({ pw_class: 'other', pw_len: 10 })
    expect(classifyPassword('', real)).toEqual({ pw_class: 'empty' })
    expect(classifyPassword('   ', real)).toEqual({ pw_class: 'empty' })
    expect(classifyPassword(undefined, real)).toEqual({ pw_class: 'empty' })
    expect(classifyPassword({ a: 1 }, real)).toEqual({ pw_class: 'empty' })
    expect(classifyPassword('x'.repeat(5000), real)).toEqual({ pw_class: 'other', pw_len: 5000 })
    // near_miss wins over common (the real password may itself be a common word)
    expect(classifyPassword('admin12', 'admin123')).toEqual({ pw_class: 'near_miss' })
    for (const a of ['Correct-Horse-43', 'Xk9!mQ2#zT'])
      expect(JSON.stringify(classifyPassword(a, real))).not.toContain(a)
  })

  it('SL-8: editDistance stops at max + 1', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('abc', 'abc')).toBe(0)
    expect(editDistance('abcd', 'abdc')).toBe(2)
    expect(editDistance('a', 'abcdef')).toBe(3)
    expect(editDistance('kitten', 'sitting', 5)).toBe(3)
  })
})
