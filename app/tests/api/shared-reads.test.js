'use strict'
/** In-flight sharing (SH-1 … SH-3) and the update_seq-validated cache (SH-4 … SH-7) of backend/shared-reads.js */
const { sharedGet, sharedDbList } = require('../../backend/shared-reads')

function _couch() {
  const calls = []
  return {
    calls,
    db: { list: async () => { calls.push('list'); return ['jc-kanban-a'] } },
    use: name => ({ get: async id => { calls.push(`${name}/${id}`); await new Promise(r => setTimeout(r, 5)); return { _id: id, columns: [{ cards: [] }] } } }),
  }
}

test('SH-1 concurrent reads of one document share a request; every caller gets its own copy', async () => {
  const couch = _couch()
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => sharedGet(couch, 'jc-kanban-a', 'board')))
  expect(couch.calls).toEqual(['jc-kanban-a/board'])
  a.columns.push('x')
  expect(b.columns).toHaveLength(1)
  expect(c).not.toBe(b)
})

test('SH-2 nothing is kept after a read: the next read asks CouchDB again (writes are always seen)', async () => {
  const couch = _couch()
  await sharedGet(couch, 'jc-kanban-a', 'board')
  await sharedGet(couch, 'jc-kanban-a', 'board')
  expect(couch.calls).toHaveLength(2)
  await Promise.all([sharedDbList(couch), sharedDbList(couch)])
  expect(couch.calls.filter(c => c === 'list')).toHaveLength(1)
})

test('SH-3 errors (404) are shared too and not cached', async () => {
  let n = 0
  const couch = { use: () => ({ get: async () => { n++; throw Object.assign(new Error('missing'), { statusCode: 404 }) } }) }
  const res = await Promise.allSettled([sharedGet(couch, 'd', 'notes'), sharedGet(couch, 'd', 'notes')])
  expect(res.every(r => r.status === 'rejected' && r.reason.statusCode === 404)).toBe(true)
  await sharedGet(couch, 'd', 'notes').catch(() => {})
  expect(n).toBe(2)
})

// ---- cachedGet: update_seq-validated cache (SH-4 … SH-7) ----
const { cachedGet } = require('../../backend/shared-reads')
const { createFakeCouch } = require('../setup/fakeCouch')

function _seeded() {
  const couch = createFakeCouch()
  couch.seed('jc-kanban-a', { board: { columns: [{ id: 'c', cards: [{ id: 'x', text: 'one' }] }] } })
  couch.seed('jc-kanban-b', { board: { columns: [] } })
  couch.resetStats()
  return couch
}

test('SH-4 cachedGet: reads of the same tick share ONE _dbs_info; unchanged databases are not read again', async () => {
  const couch = _seeded()
  await Promise.all([cachedGet(couch, 'jc-kanban-a', 'board'), cachedGet(couch, 'jc-kanban-b', 'board')])
  expect(couch.stats).toMatchObject({ dbsInfo: 1, get: 2 })
  const [a, b] = await Promise.all([cachedGet(couch, 'jc-kanban-a', 'board'), cachedGet(couch, 'jc-kanban-b', 'board')])
  expect(couch.stats).toMatchObject({ dbsInfo: 2, get: 2 })
  expect(a.columns[0].cards[0].text).toBe('one')
  expect(b.columns).toEqual([])
})

test('SH-5 cachedGet: a write to the database (any document) is seen at once', async () => {
  const couch = _seeded()
  await cachedGet(couch, 'jc-kanban-a', 'board')
  couch.externalWrite('jc-kanban-a', 'board', d => { d.columns[0].cards[0].text = 'two' })
  expect((await cachedGet(couch, 'jc-kanban-a', 'board')).columns[0].cards[0].text).toBe('two')
  couch.seed('jc-kanban-a', { notes: { items: [] } })   // another document → new update_seq → read again
  couch.resetStats()
  await cachedGet(couch, 'jc-kanban-a', 'board')
  expect(couch.stats.get).toBe(1)
})

test('SH-6 cachedGet: 404 is cached per update_seq; a deleted database rejects like a plain read', async () => {
  const couch = _seeded()
  await expect(cachedGet(couch, 'jc-kanban-a', 'notes')).rejects.toMatchObject({ statusCode: 404 })
  await expect(cachedGet(couch, 'jc-kanban-a', 'notes')).rejects.toMatchObject({ statusCode: 404 })
  expect(couch.stats.get).toBe(1)
  await couch.db.destroy('jc-kanban-b')
  await expect(cachedGet(couch, 'jc-kanban-b', 'board')).rejects.toMatchObject({ statusCode: 404 })
})

test('SH-7 cachedGet falls back to sharedGet without couch.request (test doubles) or when _dbs_info fails', async () => {
  const plain = _couch()
  await cachedGet(plain, 'jc-kanban-a', 'board')
  await cachedGet(plain, 'jc-kanban-a', 'board')
  expect(plain.calls).toEqual(['jc-kanban-a/board', 'jc-kanban-a/board'])
  const couch = _seeded()
  couch.request = async () => { throw Object.assign(new Error('not supported'), { statusCode: 400 }) }
  await cachedGet(couch, 'jc-kanban-a', 'board')
  await cachedGet(couch, 'jc-kanban-a', 'board')
  expect(couch.stats.get).toBe(2)
})
