'use strict'
/** In-flight sharing of CouchDB reads (backend/shared-reads.js) — SH-1 … SH-3 */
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
