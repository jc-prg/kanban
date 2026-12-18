'use strict';
// Card link badges: the site icon (app icon / favicon) of a link's host. The server looks it up
// and downloads it once (same discovery as the Quick access widget) and keeps it in
// LINK_ICONS_DIR as li-<sha1(host)/16>.<ext>; a host without icon gets an empty .none marker.
// The browser only ever loads the icon from the app, so linked sites never learn who opens a
// board (security report LOW-02 — the old direct <img src="https://host/favicon.ico"> did).

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { LINK_ICONS_DIR } = require('../../../backend/config');
const { findIcon }       = require('../../today/backend/quickaccess');

const HIT_TTL      = 30 * 24 * 60 * 60 * 1000;   // refetched in the background afterwards
const MISS_TTL     = 24 * 60 * 60 * 1000;        // hosts without icon asked again after a day
const MAX_PARALLEL = 3;                           // a board full of new hosts loads a few at a time
const FILE_RE      = /^(li-[a-f0-9]{16})\.(png|jpg|gif|webp|ico|svg|none)$/;
const LABEL        = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE      = new RegExp(`^${LABEL}(?:\\.${LABEL})*(?::\\d{1,5})?$`);

/** Lower-cased `host[:port]`, or null when it is no plain DNS name / IPv4 (with port). Pure. */
function normaliseHost(host) {
  const h = typeof host === 'string' ? host.trim().toLowerCase().replace(/\.$/, '') : '';
  return h.length <= 260 && HOST_RE.test(h) ? h : null;
}

const _key = host => 'li-' + crypto.createHash('sha1').update(host).digest('hex').slice(0, 16);

// key → { file: name | null (no icon), at: ms }, read from the directory once
let _indexP = null;
function _index() {
  if (!_indexP) _indexP = (async () => {
    const m = new Map();
    let names = [];
    try { names = await fs.promises.readdir(LINK_ICONS_DIR); } catch { /* not created yet */ }
    for (const name of names) {
      const r = FILE_RE.exec(name);
      if (!r) continue;
      let at;
      try { at = (await fs.promises.stat(path.join(LINK_ICONS_DIR, name))).mtimeMs; } catch { continue; }
      const prev = m.get(r[1]);
      if (!prev || prev.at < at) m.set(r[1], { file: r[2] === 'none' ? null : name, at });
    }
    return m;
  })();
  return _indexP;
}

let _active = 0;
const _queue = [];
function _limit(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      _active++;
      fn().then(resolve, reject).finally(() => { _active--; _queue.shift()?.(); });
    };
    if (_active < MAX_PARALLEL) run(); else _queue.push(run);
  });
}

async function _store(key, found) {
  await fs.promises.mkdir(LINK_ICONS_DIR, { recursive: true });
  const name = `${key}.${found ? found.ext : 'none'}`;
  await fs.promises.writeFile(path.join(LINK_ICONS_DIR, name), found ? found.buf : '');
  for (const old of await fs.promises.readdir(LINK_ICONS_DIR)) {   // previous icon / marker of the host
    if (old !== name && old.startsWith(key + '.')) await fs.promises.unlink(path.join(LINK_ICONS_DIR, old)).catch(() => {});
  }
  (await _index()).set(key, { file: found ? name : null, at: Date.now() });
  return found ? name : null;
}

async function _download(host, key) {
  let found = null;
  for (const scheme of ['https', 'http']) {   // intranet sites may serve http only
    found = await findIcon(`${scheme}://${host}/`).catch(() => null);
    if (found) break;
  }
  const old = (await _index()).get(key);
  if (!found && old?.file) {   // site down for the moment — keep the icon it had
    const now = new Date();
    await fs.promises.utimes(path.join(LINK_ICONS_DIR, old.file), now, now).catch(() => {});
    old.at = now.getTime();
    return old.file;
  }
  return _store(key, found);
}

const _pending = new Map();
function _refresh(host, key) {
  if (!_pending.has(key)) {
    _pending.set(key, _limit(() => _download(host, key)).finally(() => _pending.delete(key)));
  }
  return _pending.get(key);
}

/**
 * File name (in LINK_ICONS_DIR) of the host's icon, or null when it has none. Downloads it on the
 * first request (concurrent requests share one lookup); a stale icon is served while it is
 * refetched in the background.
 */
async function linkIcon(host, now = Date.now()) {
  const key = _key(host);
  const e = (await _index()).get(key);
  if (e && now - e.at < (e.file ? HIT_TTL : MISS_TTL)) return e.file;
  if (e?.file) { _refresh(host, key).catch(() => {}); return e.file; }
  return _refresh(host, key);
}

/** Tests: forget the in-memory index. */
function _reset() { _indexP = null; _pending.clear(); }

module.exports = { normaliseHost, linkIcon, _reset, HIT_TTL, MISS_TTL };
