'use strict'
/**
 * In-memory CouchDB with the subset of the nano API the backend uses — for the performance
 * checks (tests/api/perf-reads.test.js) and benchmarks (tests/perf/*.perf.test.js).
 *
 * Documents are kept as JSON text, so every read parses a fresh copy like a real server.
 * Every call is counted (`stats`), returned bytes summed, and an optional latency per request
 * (`latencyMs`, plus `msPerKb` for document bodies) simulates the network / CouchDB.
 *
 *   const couch = createFakeCouch({ latencyMs: 2 })
 *   couch.seed('jc-kanban-jobs', { board: {...}, notes: {...} })
 *   injectFakeNano(couch)   // before backend/db.js is loaded → initDb() uses it
 */
const path = require('path')

function _err(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function createFakeCouch({ latencyMs = 0, msPerKb = 0 } = {}) {
  const dbs = new Map()   // name → { seq, docs: Map(id → { rev, json }) }
  const stats = { get: 0, head: 0, insert: 0, list: 0, dbsInfo: 0, bytes: 0, byDoc: {} }
  const opts = { latencyMs, msPerKb }

  const wait = (bytes = 0) => {
    const ms = opts.latencyMs + opts.msPerKb * bytes / 1024
    return ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve()
  }
  const dbOf = name => {
    const db = dbs.get(name)
    if (!db) throw _err(404, 'Database does not exist.')
    return db
  }
  const bump = (name, id) => { stats.byDoc[`${name}/${id}`] = (stats.byDoc[`${name}/${id}`] || 0) + 1 }

  function put(name, id, doc) {
    const db = dbOf(name)
    const cur = db.docs.get(id)
    if (cur && doc._rev !== cur.rev) throw _err(409, 'Document update conflict.')
    if (!cur && doc._rev) throw _err(409, 'Document update conflict.')
    const n = cur ? parseInt(cur.rev, 10) + 1 : 1
    const rev = `${n}-${Math.random().toString(16).slice(2, 10)}`
    const { _id, _rev, ...body } = doc
    db.docs.set(id, { rev, json: JSON.stringify({ _id: id, _rev: rev, ...body }) })
    db.seq++
    return { ok: true, id, rev }
  }

  const couch = {
    stats,
    opts,
    resetStats() {
      for (const k of Object.keys(stats)) stats[k] = k === 'byDoc' ? {} : 0
    },
    /** Create `name` with docs `{ id: body }` (no latency, not counted). */
    seed(name, docs = {}) {
      if (!dbs.has(name)) dbs.set(name, { seq: 0, docs: new Map() })
      for (const [id, body] of Object.entries(docs)) {
        const cur = dbs.get(name).docs.get(id)
        put(name, id, { ...body, _rev: cur?.rev })
      }
    },
    /** Write outside the app (another client / Fauxton): new rev + update_seq. */
    externalWrite(name, id, mutate) {
      const db = dbOf(name)
      const doc = JSON.parse(db.docs.get(id).json)
      mutate(doc)
      return put(name, id, doc)
    },
    db: {
      async list() { stats.list++; await wait(); return [...dbs.keys()].sort() },
      async create(name) {
        await wait()
        if (dbs.has(name)) throw _err(412, 'The database could not be created, the file already exists.')
        dbs.set(name, { seq: 0, docs: new Map() })
        return { ok: true }
      },
      async destroy(name) { await wait(); dbOf(name); dbs.delete(name); return { ok: true } },
    },
    use(name) {
      return {
        async get(id) {
          stats.get++; bump(name, id)
          const db = dbOf(name)
          const d = db.docs.get(id)
          if (!d) { await wait(); throw _err(404, 'missing') }
          stats.bytes += d.json.length
          await wait(d.json.length)
          return JSON.parse(d.json)
        },
        async head(id) {
          stats.head++
          await wait()
          const d = dbOf(name).docs.get(id)
          if (!d) throw _err(404, 'missing')
          return { etag: `"${d.rev}"` }
        },
        async insert(doc) {
          stats.insert++
          await wait(JSON.stringify(doc).length)
          return put(name, doc._id, doc)
        },
      }
    },
    /** nano's generic request — only POST /_dbs_info is supported. */
    async request({ method, path: p, body }) {
      if (String(method).toUpperCase() === 'POST' && p === '_dbs_info') {
        stats.dbsInfo++
        await wait()
        return (body?.keys || []).map(key => {
          const db = dbs.get(key)
          return db ? { key, info: { db_name: key, update_seq: `${db.seq}-fake` } } : { key, error: 'not_found' }
        })
      }
      throw _err(400, `fake couch: unsupported request ${method} ${p}`)
    },
  }
  return couch
}

/** Make `require('nano')` return `couch` (call before backend/db.js is loaded). */
function injectFakeNano(couch) {
  const id = require.resolve('nano')
  require.cache[id] = { id, filename: id, loaded: true, exports: () => couch, children: [], paths: [] }
}

module.exports = { createFakeCouch, injectFakeNano, NANO_PATH: path.dirname(require.resolve('nano')) }
