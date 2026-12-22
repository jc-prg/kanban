'use strict'
/**
 * Chat bot — Express as the auth bridge to the shared chatbot service (features/chatbot, CB-1 … CB-13).
 *
 * A small HTTP server plays the chatbot service (records what it receives); CHATBOT_URL points at it.
 * The internal access key (api-keys.js internalKey) is what Claude uses for POST /api/mcp.
 */

process.env.APP_PASSWORD    = 'test-password'
process.env.API_KEY         = 'test-api-key-that-is-32chars-long!'
process.env.SESSION_SECRET  = 'test-session-secret-32-chars-ok!'
process.env.CHATBOT_API_KEY = 'service-secret-for-the-chatbot'
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

const http    = require('http')
const request = require('supertest')
const { createApp } = require('../setup/createApp')
const apiKeys = require('../../backend/api-keys')
const { matchAdminAction } = require('../../backend/seclog-admin')

const APP_KEY = process.env.API_KEY

// ---- fake chatbot service ---------------------------------------------------
let seen = []
let reply = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
const service = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c })
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body })
    const r = reply(req)
    res.writeHead(r.status, r.headers)
    res.end(r.body)
  })
})
let serviceUrl

beforeAll(async () => {
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve))
  serviceUrl = `http://127.0.0.1:${service.address().port}`
})
afterAll(() => new Promise(resolve => service.close(resolve)))
beforeEach(() => {
  seen = []
  process.env.CHATBOT_URL = serviceUrl
  reply = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
})

const app = createApp()

describe('chat bot proxy (/api/chat/*)', () => {
  it('CB-1: without CHATBOT_URL the widget files are 404 and the chat API 503 (feature off)', async () => {
    delete process.env.CHATBOT_URL
    await request(app).get('/api/chat/widget.js').expect(404)
    await request(app).get('/api/chat/settings.js').expect(404)
    const r = await request(app).get('/api/chat/config').set('x-api-key', APP_KEY).expect(503)
    expect(r.body.detail).toMatch(/CHATBOT_URL/)
    expect(seen).toHaveLength(0)
  })

  it('CB-2: widget files need no login and carry no service or MCP key; ETag / 304 pass through', async () => {
    reply = req => req.headers['if-none-match'] === '"abc"'
      ? { status: 304, headers: { etag: '"abc"' }, body: '' }
      : { status: 200, headers: { 'content-type': 'text/javascript', etag: '"abc"', 'cache-control': 'no-cache' }, body: 'console.log(1)' }
    const r = await request(app).get('/api/chat/widget.js').expect(200)
    expect(r.text).toBe('console.log(1)')
    expect(r.headers.etag).toBe('"abc"')
    expect(r.headers['cache-control']).toBe('no-cache')
    expect(seen[0].url).toBe('/api/chat/widget.js')
    expect(seen[0].headers['x-api-key']).toBeUndefined()
    expect(seen[0].headers['x-chat-mcp-key']).toBeUndefined()
    await request(app).get('/api/chat/widget.js').set('If-None-Match', '"abc"').expect(304)
    // the settings form (window.cvChatSettings) is public like the widget, without keys
    await request(app).get('/api/chat/settings.js').expect(200)
    expect(seen.at(-1).url).toBe('/api/chat/settings.js')
    expect(seen.at(-1).headers['x-api-key']).toBeUndefined()
    // only the widget files are public
    await request(app).get('/api/chat/history').expect(401)
  })

  it('CB-3: chat requests get the service key and the internal MCP key — never the browser\'s headers', async () => {
    await request(app).get('/api/chat/history?rev=4')
      .set('x-api-key', APP_KEY).set('X-Chat-Mcp-Key', 'jck_forged').set('Authorization', 'Bearer x').expect(200)
    const h = seen[0].headers
    expect(seen[0].url).toBe('/api/chat/history?rev=4')
    expect(h['x-api-key']).toBe('service-secret-for-the-chatbot')
    expect(h['x-chat-mcp-key']).toBe(apiKeys.internalKey())
    expect(h['x-chat-mcp-key']).not.toBe('jck_forged')
    expect(h.authorization).toBeUndefined()
    expect(h.cookie).toBeUndefined()
  })

  it('CB-4: POST body is forwarded as JSON; the service\'s status and JSON answer pass through (409)', async () => {
    reply = () => ({ status: 409, headers: { 'content-type': 'application/json' }, body: '{"detail":"busy"}' })
    const r = await request(app).post('/api/chat/message').set('x-api-key', APP_KEY)
      .send({ message: 'hi', context: { view: 'board', board: 'jobs' } }).expect(409)
    expect(r.body).toEqual({ detail: 'busy' })
    expect(seen[0].method).toBe('POST')
    expect(JSON.parse(seen[0].body)).toEqual({ message: 'hi', context: { view: 'board', board: 'jobs' } })
    expect(seen[0].headers['content-type']).toBe('application/json')
  })

  it('CB-5: DELETE / PUT reach the service with their path', async () => {
    await request(app).delete('/api/chat/job/abc-123').set('x-api-key', APP_KEY).expect(200)
    await request(app).put('/api/chat/config').set('x-api-key', APP_KEY).send({ timeout: 200 }).expect(200)
    expect(seen.map(s => `${s.method} ${s.url}`)).toEqual(['DELETE /api/chat/job/abc-123', 'PUT /api/chat/config'])
    expect(seen[0].body).toBe('')
  })

  it('CB-6: not logged in → 401 and nothing reaches the service', async () => {
    await request(app).get('/api/chat/history').expect(401)
    await request(app).post('/api/chat/message').send({ message: 'x' }).expect(401)
    expect(seen).toHaveLength(0)
  })

  it('CB-7: access keys (also the internal one) cannot use the chat API → 403', async () => {
    const r = await request(app).get('/api/chat/history').set('x-api-key', apiKeys.internalKey()).expect(403)
    expect(r.body.error).toMatch(/route not available/)
    expect(seen).toHaveLength(0)
  })

  it('CB-8: service down → 502 (the widget shows "container not running")', async () => {
    process.env.CHATBOT_URL = 'http://127.0.0.1:1'
    const r = await request(app).get('/api/chat/status').set('x-api-key', APP_KEY).expect(502)
    expect(r.body.detail).toMatch(/not reachable/)
  })
})

describe('chat bot files (Ollama backend)', () => {
  it('CB-11: file downloads keep Content-Disposition / nosniff / CSP', async () => {
    reply = () => ({ status: 200, headers: { 'content-type': 'image/png', 'content-disposition': 'attachment; filename="a.png"',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" }, body: 'PNG' })
    const r = await request(app).get('/api/chat/file?path=out/a.png').set('x-api-key', APP_KEY).expect(200)
    expect(r.headers['content-disposition']).toBe('attachment; filename="a.png"')
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['content-security-policy']).toBe("default-src 'none'")
    expect(seen[0].url).toBe('/api/chat/file?path=out/a.png')
  })

  it('CB-12: upload is forwarded raw with its content type and name; too large → 413', async () => {
    const buf = Buffer.from([0, 1, 2, 250, 255])
    reply = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"path":"in/x.bin","name":"x.bin","size":5}' })
    const r = await request(app).post('/api/chat/upload?name=x.bin').set('x-api-key', APP_KEY)
      .set('X-Chat-Mcp-Key', 'jck_forged').set('Content-Type', 'application/octet-stream').send(buf).expect(200)
    expect(r.body.size).toBe(5)
    expect(seen[0].url).toBe('/api/chat/upload?name=x.bin')
    expect(seen[0].headers['content-type']).toBe('application/octet-stream')
    expect(seen[0].headers['x-chat-mcp-key']).toBe(apiKeys.internalKey())
    expect(seen[0].headers['x-api-key']).toBe('service-secret-for-the-chatbot')
    process.env.CHATBOT_UPLOAD_MAX_BYTES = '4'
    try {
      seen = []
      await request(app).post('/api/chat/upload?name=x.bin').set('x-api-key', APP_KEY)
        .set('Content-Type', 'application/octet-stream').send(buf).expect(413)
      expect(seen).toHaveLength(0)
    } finally { delete process.env.CHATBOT_UPLOAD_MAX_BYTES }
  })

  it('CB-13: changing the session archive is a logged admin action', () => {
    expect(matchAdminAction('PATCH', '/api/chat/sessions/abc-1')).toMatchObject({ msg: 'chat bot session changed' })
    expect(matchAdminAction('DELETE', '/api/chat/sessions/abc-1')).toMatchObject({ msg: 'chat bot session deleted' })
    expect(matchAdminAction('GET', '/api/chat/sessions')).toBeNull()
  })
})

describe('internal MCP key', () => {
  it('CB-9: full rights, stable per process, memory only — survives reloadApiKeys, never listed', async () => {
    const plain = apiKeys.internalKey()
    expect(plain).toMatch(/^jck_/)
    expect(apiKeys.internalKey()).toBe(plain)
    const k = apiKeys.findKey(plain)
    expect(k).toMatchObject({ id: 'internal-chatbot', boards: '*', access: 'readwrite', internal: true })
    expect(k.scopes).toEqual(apiKeys.SCOPES)
    const list = await apiKeys.reloadApiKeys()
    expect(list.some(x => x.id === 'internal-chatbot')).toBe(false)
    expect(apiKeys.findKey(plain)).toBe(k)
    expect(JSON.stringify(k)).not.toContain(plain)
    // it may use the MCP endpoint and the board routes, like a full access key
    expect(apiKeys.authorize(k, { path: '/mcp', method: 'POST' })).toBeNull()
    expect(apiKeys.authorize(k, { path: '/jobs/card/id-1', method: 'PUT' })).toBeNull()
  })

  it('CB-10: changing the chat bot config is a logged admin action', () => {
    expect(matchAdminAction('PUT', '/api/chat/config')).toMatchObject({ msg: 'chat bot config changed' })
    expect(matchAdminAction('GET', '/api/chat/config')).toBeNull()
  })
})
