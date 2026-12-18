'use strict';
// "Today" provider: note page trees (titles only) of all active (non-archived) boards, from the
// CouchDB copy (WebDAV boards: the index of the files, checked against the server first), with a `webdav` flag per board.
const { getCouch }                        = require('../../../backend/db');
const { getWebdavDb, getWebdavAccounts }  = require('../../../backend/global-db');
const { DB_PREFIX, DOC_ID, NOTES_DOC_ID } = require('../../../backend/config');
const { cachedGet, sharedDbList } = require('../../../backend/shared-reads');
const { freshenWebdavNotes }              = require('../../../notes-webdav/backend/webdav-handlers');

const MAX_DEPTH = 8;

/** Reduce a notes item tree to { type, id, title, lastModified?, children? }; counts pages in `stats`. */
function pruneNoteTree(items, stats = { pages: 0 }, depth = 0) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it.id !== 'string') continue;
    if (it.type === 'folder') {
      const children = depth < MAX_DEPTH ? pruneNoteTree(it.children, stats, depth + 1) : [];
      out.push({ type: 'folder', id: it.id, title: it.title || '', children });
    } else if (it.type === 'page') {
      stats.pages++;
      out.push({ type: 'page', id: it.id, title: it.title || '', ...(it.lastModified ? { lastModified: it.lastModified } : {}) });
    }
  }
  return out;
}

/**
 * Whether the board's notes are synced with WebDAV — same rule as notes-adapter.js#resolveWebdavCfg:
 * enabled, and (new format) its account still exists. Errors count as "no".
 */
async function _webdavEnabled(board, accounts) {
  try {
    const doc = await getWebdavDb().get(board);
    if (!doc.enabled) return false;
    return doc.accountId ? (await accounts).some(a => a.id === doc.accountId) : true;
  } catch { return false; }
}

async function fetchNoteTrees({ waitMs = 3000 } = {}) {
  const couch  = getCouch();
  const dbs    = await sharedDbList(couch);
  const names  = dbs.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));
  const boards = [];
  const accounts = getWebdavAccounts().catch(() => []);   // loaded once, only awaited when needed
  await freshenWebdavNotes(names, { waitMs });   // WebDAV boards: notes added / changed in Nextcloud or Obsidian show up here too
  await Promise.allSettled(names.map(async board => {
    const [boardRes, notesRes] = await Promise.allSettled([cachedGet(couch, DB_PREFIX + board, DOC_ID), cachedGet(couch, DB_PREFIX + board, NOTES_DOC_ID)]);
    if (boardRes.status !== 'fulfilled' || boardRes.value.settings?.archived) return;
    if (notesRes.status !== 'fulfilled') return;   // board without notes
    const stats = { pages: 0 };
    const items = pruneNoteTree(notesRes.value.items, stats);
    if (stats.pages) boards.push({ board, pages: stats.pages, webdav: await _webdavEnabled(board, accounts), items });
  }));
  boards.sort((a, b) => a.board.localeCompare(b.board));
  return { boards, total: boards.reduce((n, b) => n + b.pages, 0) };
}

module.exports = { fetchNoteTrees, pruneNoteTree };
