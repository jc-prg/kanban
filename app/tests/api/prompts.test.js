'use strict'
/**
 * Prompts API tests — PR-1 … PR-7
 *
 * routes/prompts.js is mounted on its own; db.js, auth.js, config.js and build-info.js
 * are replaced via require.cache (the prompts doc lives in an in-memory store).
 */

const path    = require('path')
const express = require('express')
const request = require('supertest')

function mock(rel, exports) {
  const file = path.resolve(__dirname, '../../backend', rel)
  require.cache[file] = { id: file, filename: file, loaded: true, children: [], paths: [], exports }
}

const store = { doc: null }
mock('db.js', {
  getPromptsDb: () => ({
    get: async () => {
      if (!store.doc) { const e = new Error('missing'); e.statusCode = 404; throw e }
      return { _id: 'prompts', _rev: '1-x', ...JSON.parse(JSON.stringify(store.doc)) }
    },
  }),
  upsertDoc: async (_db, _id, data) => { store.doc = JSON.parse(JSON.stringify(data)); return { ok: true } },
})
mock('auth.js', { writeRateLimit: (req, res, next) => next() })
mock('config.js', { API_KEY: '' })
mock('build-info.js', { detectBranch: () => 'test' })

const app = express()
app.use(express.json())
app.use('/api', require('../../backend/routes/prompts'))

beforeEach(() => { store.doc = null })

describe('Prompts API', () => {
  it('PR-1: nothing stored → the four default fields, flat and as a list', async () => {
    const flat = await request(app).get('/api/prompts')
    expect(flat.status).toBe(200)
    expect(flat.body).toEqual({ searchProfile: '', criteriaInclude: '', criteriaExclude: '', searchRadius: '' })
    const list = await request(app).get('/api/prompts?fields=1')
    expect(list.body.fields.map(f => f.label)).toEqual(['Search Profile', 'Include', 'Exclude', 'Radius'])
  })

  it('PR-2: an old flat doc is read as fields (extra string keys kept)', async () => {
    store.doc = { searchProfile: 'dev', criteriaInclude: 'remote', criteriaExclude: '', searchRadius: '50 km', custom: 'x' }
    const res = await request(app).get('/api/prompts?fields=1')
    expect(res.body.fields).toEqual([
      { key: 'searchProfile', label: 'Search Profile', value: 'dev' },
      { key: 'criteriaInclude', label: 'Include', value: 'remote' },
      { key: 'criteriaExclude', label: 'Exclude', value: '' },
      { key: 'searchRadius', label: 'Radius', value: '50 km' },
      { key: 'custom', label: 'custom', value: 'x' },
    ])
  })

  it('PR-3: PUT { fields } replaces the list — added and deleted fields, order kept', async () => {
    const fields = [{ key: 'tone', label: 'Tone', value: 'friendly' }, { key: 'searchProfile', label: 'Profile', value: 'dev' }]
    const put = await request(app).put('/api/prompts').send({ fields })
    expect(put.status).toBe(200)
    expect(put.body.fields).toEqual(fields)
    const flat = await request(app).get('/api/prompts')
    expect(flat.body).toEqual({ tone: 'friendly', searchProfile: 'dev' })
  })

  it('PR-4: GET /prompts/:key returns one prompt, ?format=text the plain value; unknown key 404', async () => {
    await request(app).put('/api/prompts').send({ fields: [{ key: 'tone', label: 'Tone', value: 'Be "friendly"' }] })
    const one = await request(app).get('/api/prompts/tone')
    expect(one.status).toBe(200)
    expect(one.body).toEqual({ key: 'tone', label: 'Tone', value: 'Be "friendly"' })
    const txt = await request(app).get('/api/prompts/tone?format=text')
    expect(txt.headers['content-type']).toMatch(/^text\/plain/)
    expect(txt.text).toBe('Be "friendly"')
    expect((await request(app).get('/api/prompts/nope')).status).toBe(404)
  })

  it('PR-5: invalid keys, duplicates (case-insensitive) and non-strings → 400, nothing stored', async () => {
    const bad = [
      { fields: [{ key: '1abc' }] },
      { fields: [{ key: 'has space' }] },
      { fields: [{ key: 'a/b' }] },
      { fields: [{ key: 'tone' }, { key: 'Tone' }] },
      { fields: [{ key: 'tone', value: 42 }] },
      { fields: [{ key: 'tone', label: 'x'.repeat(81) }] },
      { fields: Array.from({ length: 51 }, (_, i) => ({ key: 'k' + i })) },
      { tone: 42 },
    ]
    for (const body of bad) {
      const res = await request(app).put('/api/prompts').send(body)
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400)
    }
    expect(store.doc).toBeNull()
  })

  it('PR-6: an empty label falls back to the key; an empty list is allowed', async () => {
    const put = await request(app).put('/api/prompts').send({ fields: [{ key: 'tone', label: '  ' }] })
    expect(put.body.fields).toEqual([{ key: 'tone', label: 'tone', value: '' }])
    const empty = await request(app).put('/api/prompts').send({ fields: [] })
    expect(empty.status).toBe(200)
    expect((await request(app).get('/api/prompts')).body).toEqual({})
  })

  it('PR-7: old flat PUT body updates / adds keys and keeps the other fields', async () => {
    await request(app).put('/api/prompts').send({ fields: [{ key: 'tone', label: 'Tone', value: 'a' }, { key: 'goal', label: 'Goal', value: 'b' }] })
    const put = await request(app).put('/api/prompts').send({ tone: 'c', extra: 'd' })
    expect(put.status).toBe(200)
    expect((await request(app).get('/api/prompts')).body).toEqual({ tone: 'c', goal: 'b', extra: 'd' })
  })
})
