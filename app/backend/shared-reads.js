'use strict';
/**
 * In-flight sharing of read-only CouchDB reads (sharedGet) and an update_seq-validated document
 * cache for the aggregates (cachedGet, below). The Today page asks for its widgets at the same
 * moment (cards, boards, recent, notes, achievements …), and each of them reads every board
 * document — up to several hundred KB each. Concurrent reads of the same document now share one
 * request; every caller gets its own copy, so nothing a caller changes leaks to another.
 * Nothing is kept after the read finishes, so a write is always seen by the next read.
 */

const _inflight = new WeakMap();   // couch → Map(key → Promise)

function _share(couch, key, read) {
  let map = _inflight.get(couch);
  if (!map) { map = new Map(); _inflight.set(couch, map); }
  let entry = map.get(key);
  if (!entry) {
    entry = { promise: read(), callers: 0 };
    map.set(key, entry);
    const done = () => { if (map.get(key) === entry) map.delete(key); };
    entry.promise.then(done, done);
  }
  entry.callers++;
  // A read nobody shared is handed over as is; shared ones give every caller its own copy
  return entry.promise.then(v => entry.callers > 1 ? _clone(v) : v);
}

function _clone(v) {
  try { return structuredClone(v); } catch { return v; }
}

/** `couch.use(dbName).get(id)`, shared with concurrent identical reads (errors too, e.g. 404). */
function sharedGet(couch, dbName, id) {
  return _share(couch, `doc\n${dbName}\n${id}`, () => couch.use(dbName).get(id));
}

/** `couch.db.list()`, shared with concurrent calls. */
function sharedDbList(couch) {
  return _share(couch, 'dbs', () => couch.db.list());
}

// ---------------------------------------------------------------------------------------------
// Cached reads for the aggregates (Today tiles every minute, board list): a document is read in
// full only when its database changed. The databases' `update_seq` comes from ONE
// `POST /_dbs_info` for all documents asked for in the same tick (~4 ms for every board, against
// ~25 ms + ~1.2 MB for the board documents themselves — measured 2026-12-09). Any write to the
// database (board, notes, webhook config …) changes its seq, so a stale copy is never served;
// the seq is read BEFORE the document, so a write in between only causes one extra read later.
// ---------------------------------------------------------------------------------------------

const _docCache = new WeakMap();   // couch → Map("db\nid" → { seq, doc } | { seq, error })
const _seqBatch = new WeakMap();   // couch → { names: Set, promise } (the tick's pending request)

/** update_seq of `dbName` (null = database missing); calls in one tick share one request. */
function _dbSeq(couch, dbName) {
  let batch = _seqBatch.get(couch);
  if (!batch) {
    batch = { names: new Set() };
    batch.promise = new Promise(r => setImmediate(r)).then(async () => {
      _seqBatch.delete(couch);
      const rows = await couch.request({ method: 'POST', path: '_dbs_info', body: { keys: [...batch.names] } });
      return new Map((Array.isArray(rows) ? rows : []).map(r => [r.key, r.info?.update_seq ?? null]));
    });
    _seqBatch.set(couch, batch);
  }
  batch.names.add(dbName);
  return batch.promise.then(m => m.get(dbName) ?? null);
}

function _deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) _deepFreeze(v[k]);
  }
  return v;
}

/**
 * Like `sharedGet`, but kept while the database is unchanged. Returns ONE deep-frozen object
 * shared by all callers — read-only (no per-caller copy; a write to it throws in strict mode).
 * Missing documents (404) are cached the same way. Without `couch.request` (test doubles) or
 * `_dbs_info` (CouchDB < 2.2) it falls back to `sharedGet`.
 */
async function cachedGet(couch, dbName, id) {
  if (typeof couch.request !== 'function') return sharedGet(couch, dbName, id);
  let seq;
  try { seq = await _dbSeq(couch, dbName); }
  catch { return sharedGet(couch, dbName, id); }
  let cache = _docCache.get(couch);
  if (!cache) { cache = new Map(); _docCache.set(couch, cache); }
  const key = `${dbName}\n${id}`;
  if (seq == null) { cache.delete(key); return sharedGet(couch, dbName, id); }   // gone: the GET rejects like before
  const hit = cache.get(key);
  if (hit && hit.seq === seq) {
    if (hit.error) throw hit.error;
    return hit.doc;
  }
  try {
    const doc = _deepFreeze(await sharedGet(couch, dbName, id));
    cache.set(key, { seq, doc });
    return doc;
  } catch (err) {
    if (err?.statusCode === 404) cache.set(key, { seq, error: err });
    else cache.delete(key);
    throw err;
  }
}

/** Forget cached documents (tests). */
function clearDocCache(couch) { _docCache.delete(couch); }

module.exports = { sharedGet, sharedDbList, cachedGet, clearDocCache };
