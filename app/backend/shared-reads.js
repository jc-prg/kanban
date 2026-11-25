'use strict';
/**
 * In-flight sharing of read-only CouchDB reads. The Today page asks for its widgets at the same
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

module.exports = { sharedGet, sharedDbList };
