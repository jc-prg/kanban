'use strict'
/**
 * Card link badge icons — LI-1 … LI-5
 *
 * GET /api/link-icon/:host (features/boards/backend/link-icons-router.js → features/boards/backend/link-icons.js): the server finds the
 * host's app icon / favicon (Quick access discovery, global fetch stubbed), caches it per host in
 * LINK_ICONS_DIR (temp dir, config.js replaced via require.cache) and serves it; hosts without
 * an icon get a cached 404.
 */

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const fs      = require('fs')
const os      = require('os')
const path    = require('path')
const express = require('express')
const request = require('supertest')

const ICON_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-link-icons-'))

const CONFIG_MODULE = path.resolve(__dirname, '../../backend/config.js')
const realConfig = require(CONFIG_MODULE)
require.cache[CONFIG_MODULE].exports = { ...realConfig, LINK_ICONS_DIR: ICON_DIR }

const app = express()
app.use('/api', require('../../features/boards/backend/link-icons-router'))
const li = require('../../features/boards/backend/link-icons')

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const ICO = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16])

function stubFetch(routes) {
  const calls = []
  vi.stubGlobal('fetch', async url => {
    calls.push(url)
    const r = routes[url]
    if (!r) return new Response('not found', { status: 404 })
    return new Response(r.body, { status: r.status || 200, headers: { 'content-type': r.type || 'application/octet-stream' } })
  })
  return calls
}

const files = () => fs.readdirSync(ICON_DIR).sort()

beforeEach(() => {
  for (const f of fs.readdirSync(ICON_DIR)) fs.unlinkSync(path.join(ICON_DIR, f))
  li._reset()
  vi.unstubAllGlobals()
})
afterAll(() => fs.rmSync(ICON_DIR, { recursive: true, force: true }))

test('LI-1 first request finds and stores the icon; later requests serve it without asking the site', async () => {
  const calls = stubFetch({
    'https://jobs.example/': { type: 'text/html', body: '<link rel="apple-touch-icon" href="/touch.png">' },
    'https://jobs.example/touch.png': { type: 'image/png', body: PNG },
  })
  const res = await request(app).get('/api/link-icon/jobs.example')
  expect(res.status).toBe(200)
  expect(Buffer.from(res.body)).toEqual(PNG)
  expect(res.headers['cache-control']).toContain('max-age=86400')
  expect(res.headers['x-content-type-options']).toBe('nosniff')
  expect(res.headers['content-security-policy']).toContain('sandbox')
  expect(files()).toEqual([expect.stringMatching(/^li-[a-f0-9]{16}\.png$/)])

  const n = calls.length
  const again = await request(app).get('/api/link-icon/JOBS.example')   // case-insensitive
  expect(again.status).toBe(200)
  expect(calls.length).toBe(n)

  li._reset()   // server restart: index read back from the directory
  expect((await request(app).get('/api/link-icon/jobs.example')).status).toBe(200)
  expect(calls.length).toBe(n)
})

test('LI-2 no icon → 404 (cached an hour in the browser), marker stored, site not asked again', async () => {
  const calls = stubFetch({})
  const res = await request(app).get('/api/link-icon/none.example')
  expect(res.status).toBe(404)
  expect(res.headers['cache-control']).toContain('max-age=3600')
  expect(files()).toEqual([expect.stringMatching(/^li-[a-f0-9]{16}\.none$/)])
  const n = calls.length
  expect((await request(app).get('/api/link-icon/none.example')).status).toBe(404)
  expect(calls.length).toBe(n)
})

test('LI-3 https without icon → http tried (intranet sites); concurrent requests share one lookup', async () => {
  const calls = stubFetch({ 'http://nas.local:5000/favicon.ico': { type: 'image/x-icon', body: ICO } })
  const [a, b] = await Promise.all([
    request(app).get('/api/link-icon/nas.local:5000'),
    request(app).get('/api/link-icon/nas.local:5000'),
  ])
  expect(a.status).toBe(200)
  expect(b.status).toBe(200)
  expect(calls.filter(u => u === 'http://nas.local:5000/favicon.ico')).toHaveLength(1)
})

test('LI-4 stale icon served while refetched; a failing refetch keeps the old icon', async () => {
  stubFetch({ 'https://old.example/favicon.ico': { type: 'image/x-icon', body: ICO } })
  expect((await request(app).get('/api/link-icon/old.example')).status).toBe(200)
  const [file] = files()
  const old = new Date(Date.now() - li.HIT_TTL - 60_000)
  fs.utimesSync(path.join(ICON_DIR, file), old, old)
  li._reset()

  const calls = stubFetch({})   // site gone
  const res = await request(app).get('/api/link-icon/old.example')
  expect(res.status).toBe(200)
  await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0))
  await vi.waitFor(() => expect(fs.statSync(path.join(ICON_DIR, file)).mtimeMs).toBeGreaterThan(old.getTime() + 1000))
  expect(files()).toEqual([file])
})

test('LI-5 invalid hosts 400 (no fetch)', async () => {
  const calls = stubFetch({})
  for (const h of ['..%2Fconfig.js', 'a%20b', 'host_with_underscore', '-bad.example', 'x'.repeat(300), '%5B%3A%3A1%5D']) {
    expect((await request(app).get(`/api/link-icon/${h}`)).status, h).toBe(400)
  }
  expect(calls).toEqual([])
  expect(li.normaliseHost('Example.COM.')).toBe('example.com')
  expect(li.normaliseHost('10.0.0.1:8080')).toBe('10.0.0.1:8080')
})
