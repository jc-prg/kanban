'use strict'
/**
 * INSTANCE_NAME — several instances on one host (A-11 … A-14).
 *
 * Browsers do not separate cookies by port, so two instances (e.g. :88 and :89) must use their own cookie
 * names; otherwise a login on one overwrites the other's session.
 */

process.env.APP_PASSWORD   = 'test-password-correct'
process.env.SESSION_SECRET = 'test-session-secret-32-chars-ok!'
process.env.INSTANCE_NAME  = 'b'

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})

const path       = require('path')
const request    = require('supertest')
const { createApp } = require('../setup/createApp')

const app = createApp()

afterAll(() => { delete process.env.INSTANCE_NAME })

const login = () => request(app).post('/api/auth').send({ password: 'test-password-correct' })

describe('INSTANCE_NAME cookie names', () => {
  it('A-11: login sets kanban-session-<name>, not the plain kanban-session', async () => {
    const res = await login()
    expect(res.status).toBe(200)
    const cookies = res.headers['set-cookie'] ?? []
    expect(cookies.some(c => c.startsWith('kanban-session-b='))).toBe(true)
    expect(cookies.some(c => c.startsWith('kanban-session='))).toBe(false)
  })

  it('A-12: verify / protected routes read the instance cookie; the other instance\'s cookie name is ignored', async () => {
    const res = await login()
    const token = (res.headers['set-cookie'] ?? []).find(c => c.startsWith('kanban-session-b=')).split(';')[0].split('=')[1]
    const own   = await request(app).get('/api/auth/verify').set('Cookie', `kanban-session-b=${token}`)
    expect(own.body.ok).toBe(true)
    const other = await request(app).get('/api/auth/verify').set('Cookie', `kanban-session=${token}`)
    expect(other.body.ok).toBe(false)
    expect((await request(app).get('/api/boards').set('Cookie', `kanban-session=${token}`)).status).toBe(401)
    expect((await request(app).get('/api/boards').set('Cookie', `kanban-session-b=${token}`)).status).not.toBe(401)
  })

  it('A-13: logout clears only the instance cookies', async () => {
    const res = await request(app).post('/api/auth/logout')
    const cookies = res.headers['set-cookie'] ?? []
    expect(cookies.some(c => c.startsWith('kanban-session-b=;'))).toBe(true)
    expect(cookies.some(c => c.startsWith('kanban-2fa-b=;'))).toBe(true)
    expect(cookies.some(c => c.startsWith('kanban-session=;'))).toBe(false)
  })

  it('A-14: an INSTANCE_NAME with other characters is rejected at startup', () => {
    const cfg = path.resolve(__dirname, '../../backend/config.js')
    const saved = require.cache[cfg]
    delete require.cache[cfg]
    process.env.INSTANCE_NAME = 'b; Path=/'
    try {
      expect(() => require(cfg)).toThrow(/Invalid INSTANCE_NAME/)
    } finally {
      process.env.INSTANCE_NAME = 'b'
      require.cache[cfg] = saved
    }
  })
})
