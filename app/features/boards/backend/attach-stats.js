'use strict';
/**
 * Count / size of a board's attachment files (Today Boards tile, `GET /api/boards`).
 * Walking every board's attachment folders with a stat per file ran on each board list request
 * (Today refreshes it every minute) — the result is now kept for `TTL_MS`. Non-GET attachment
 * requests drop the board's entry at once (server.js); other writers (orphan cleanup, mail →
 * card copies) show up after the TTL at the latest — the numbers are informational only.
 */
const fs   = require('fs');
const path = require('path');
const config = require('../../../backend/config');

const TTL_MS = 60_000;
const _cache = new Map();   // board → { at, promise }

async function _walk(name) {
  const boardDir = path.join(config.ATTACHMENTS_DIR, name);
  let count = 0, size = 0;
  let subs;
  try { subs = await fs.promises.readdir(boardDir, { withFileTypes: true }); } catch { return { count, size }; }
  await Promise.all(subs.filter(d => d.isDirectory()).map(async d => {
    const subDir = path.join(boardDir, d.name);
    try {
      const files = (await fs.promises.readdir(subDir)).filter(n => !n.startsWith('.'));
      const stats = await Promise.all(files.map(f => fs.promises.stat(path.join(subDir, f)).catch(() => null)));
      for (const st of stats) if (st) { count++; size += st.size; }
    } catch {}
  }));
  return { count, size };
}

/** `{ count, size }` of the board's attachments — cached for TTL_MS, concurrent calls share one walk. */
function getBoardAttachStats(name) {
  const hit = _cache.get(name);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = _walk(name);
  _cache.set(name, { at: Date.now(), promise });
  promise.catch(() => _cache.delete(name));
  return promise;
}

/** Drop the cached stats of `board` (all boards without an argument). */
function invalidateAttachStats(board) {
  if (board === undefined) _cache.clear();
  else _cache.delete(board);
}

module.exports = { getBoardAttachStats, invalidateAttachStats, TTL_MS };
