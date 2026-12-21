'use strict';
/**
 * Scoped access keys (Settings → MCP & API). The API_KEY from .env keeps full access; keys created
 * here are limited to boards, data kinds (`SCOPES`) and read / read-write.
 *
 * - Stored in `jc-config-apikeys` (global-db.js) as a SHA-256 hash only; the plain key is returned once
 *   (create / regenerate). Lookups go through an in-memory map hash → key (`reloadApiKeys` after writes).
 * - `authorize(key, req)` is an allowlist: only the board-data routes in `ROUTES` (plus `GET /boards` and
 *   `GET /auth/key-info`) are open to scoped keys — every other route (mail, calendar, Today, settings,
 *   WebDAV config, notes export, key management …) is refused. A new board-data route must be added here.
 * - Global data kinds (stickies, weather, mail, calendar — `GLOBAL_ROUTES`) are not tied to boards: the key's board list does
 *   not apply to them, only the data kind and read / read-write.
 */
const crypto = require('crypto');
const gdb    = require('./global-db');

/** Data kinds a key can be granted — defined in schemas.js (API_KEY_SCOPES); a new kind also needs ROUTES. */
const SCOPES = require('./schemas').API_KEY_SCOPES;
const ACCESS = ['read', 'readwrite'];
const KEY_PREFIX = 'jck_';
const LAST_USED_EVERY_MS = 10 * 60 * 1000;

const B = '([^/]+)';
// [regex on req.path below /api (group 1 = board), scope, write override (undefined = by method)]
const ROUTES = [
  [new RegExp(`^/${B}/board$`),                    'cards'],
  [new RegExp(`^/${B}/card/[^/]+$`),               'cards'],
  [new RegExp(`^/${B}/card/[^/]+/move$`),          'cards'],
  [new RegExp(`^/${B}/move-to/[^/]+$`),            'cards'],
  [new RegExp(`^/${B}/inbox$`),                    'cards'],
  [new RegExp(`^/${B}/all-columns$`),              'cards'],
  [new RegExp(`^/${B}/column/[^/]+$`),             'cards'],
  [new RegExp(`^/${B}/cards/attachments(?:/.*)?$`), 'cards'],
  [new RegExp(`^/${B}/notes$`),                    'notes'],
  [new RegExp(`^/${B}/notes/sync$`),               'notes', false],   // checks the WebDAV server, changes nothing
  [new RegExp(`^/${B}/notes/(?:pages|folders|attachments)(?:/.*)?$`), 'notes'],
];
// Global data kinds: [regex on req.path, scope, write override ('get' = GET only)]. Sticky categories, import and export stay closed.
const GLOBAL_ROUTES = [
  [/^\/stickies$/,                    'stickies'],          // list, create
  [/^\/stickies\/s-[0-9a-f]{12}$/,      'stickies'],          // update, delete
  [/^\/today\/weather$/,              'weather', false],    // forecast (widget location / any place) — read only
  [/^\/today\/route(?:\/geocode|\/reverse)?$/, 'map', 'get'],   // Map widget: place search, reverse lookup, routes — GET only
  [/^\/today\/map\/push$/,            'map'],               // load a link into the open Map widget (POST = write; the page's poll is a session request)
  // Mail accounts (account ids as in /dashboard/accounts). Closed: send, source, test, folder admin, card links,
  // trusted senders, hidden folders, attachment downloads.
  [/^\/dashboard\/mail\/[^/]+\/(?:messages|folders|locate|drafts)$/, 'mail', 'get'],
  [/^\/dashboard\/mail\/[^/]+\/(?:message|thread)\/[0-9,]{1,3000}$/, 'mail'],   // GET read, PATCH mark, DELETE → trash
  [/^\/dashboard\/mail\/[^/]+\/message\/[0-9,]{1,3000}\/move$/,       'mail', true],
  [/^\/dashboard\/mail\/[^/]+\/draft$/,                                'mail', true],    // POST: save draft
  [/^\/dashboard\/mail\/[^/]+\/draft\/[0-9]{1,10}$/,                   'mail', true],
  // Calendar accounts
  [/^\/dashboard\/calendar\/[^/]+$/,                                   'calendar', 'get'],  // events of a range
  [/^\/dashboard\/calendar\/[^/]+\/events$/,                           'calendar', true],
  [/^\/dashboard\/calendar\/[^/]+\/event\/[^/]+$/,                     'calendar'],         // GET / PUT / DELETE
];

const validBoardName = n => typeof n === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(n) && n.length <= 64 && n !== 'inbox';
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

let _byHash = new Map();   // hash → key (without hash)

// Internal key of the chat bot (features/chatbot): Claude calls POST /api/mcp with it. Minted on first use, all
// boards / data kinds / read-write, only its hash kept in memory — never stored, listed or logged; a server
// restart mints a new one. Separate from _byHash, so reloadApiKeys() keeps it.
let _internal = null;   // { plain, hash, key }
function internalKey() {
  if (!_internal) {
    const { plain, hash, prefix } = generateKey();
    _internal = { plain, hash, key: {
      id: 'internal-chatbot', label: 'Chat bot (internal)', prefix, boards: '*', scopes: [...SCOPES],
      access: 'readwrite', enabled: true, internal: true,
    } };
  }
  return _internal.plain;
}

/** Public form of a stored key: never the hash. */
function publicKey({ hash, ...k }) { return k; }

async function reloadApiKeys() {
  const list = typeof gdb.listApiKeys === 'function' ? await gdb.listApiKeys() : [];
  _byHash = new Map(list.filter(k => k.hash).map(k => [k.hash, publicKey(k)]));
  return list;
}

/** Active key for a presented plain key, or null. */
function findKey(plain) {
  if (!plain || !String(plain).startsWith(KEY_PREFIX)) return null;
  const h = sha256(plain);
  if (_internal && h === _internal.hash) return _internal.key;
  const k = _byHash.get(h);
  if (!k || k.enabled === false) return null;
  _touch(k);
  return k;
}

/** Writes lastUsedAt at most every 10 min per key (re-read first, so a concurrent edit is kept). */
function _touch(k) {
  const now = Date.now();
  if (k.lastUsedAt && now - Date.parse(k.lastUsedAt) < LAST_USED_EVERY_MS) return;
  k.lastUsedAt = new Date(now).toISOString();
  if (typeof gdb.getApiKey !== 'function') return;
  (async () => {
    const cur = await gdb.getApiKey(k.id);
    if (cur) await gdb.saveApiKey({ ...cur, lastUsedAt: k.lastUsedAt });
  })().catch(() => {});
}

/** New plain key, its hash and display prefix. */
function generateKey() {
  const plain = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  return { plain, hash: sha256(plain), prefix: plain.slice(0, KEY_PREFIX.length + 6) };
}

/** What a request touches: { global } for the open global routes, { board?, scope, write } (no board = global data kind), or null. */
function classify(req) {
  const p = req.path;
  const write = req.method !== 'GET' && req.method !== 'HEAD';
  if (p === '/boards' && !write)       return { global: 'boards' };
  if (p === '/auth/key-info' && !write) return { global: 'key-info' };
  if (p === '/dashboard/accounts' && !write) return { global: 'accounts' };   // ids + labels only, filtered to the key's scopes
  if (p === '/mcp') return { global: 'mcp' };   // tools re-call the REST API with the same key — checked there
  for (const [re, scope, w] of GLOBAL_ROUTES) {
    if (!re.test(p)) continue;
    if (w === 'get') return write ? null : { scope, write: false };   // GET only — other methods are not open
    return { scope, write: w === undefined ? write : w };
  }
  for (const [re, scope, w] of ROUTES) {
    const m = re.exec(p);
    if (m && validBoardName(m[1])) return { board: m[1], scope, write: w === undefined ? write : w };
  }
  return null;
}

function allowsBoard(key, board) {
  return key.boards === '*' || (Array.isArray(key.boards) && key.boards.includes(board));
}

/** null if the key may make this request, else the reason (403). */
function authorize(key, req) {
  const c = classify(req);
  if (!c) return { reason: 'route not available to access keys' };
  if (c.global) return null;
  if (c.board && !allowsBoard(key, c.board)) return { reason: `no access to board "${c.board}"`, ...c };
  if (!(key.scopes || []).includes(c.scope)) return { reason: `no access to ${c.scope}`, ...c };
  if (c.write && key.access !== 'readwrite') return { reason: 'read-only key', ...c };
  return null;
}

/** Board rename / delete: keep the keys' board lists in line. `newName` null = board deleted. */
async function renameBoardInKeys(oldName, newName) {
  if (typeof gdb.listApiKeys !== 'function') return;
  const list = await gdb.listApiKeys();
  let changed = false;
  for (const k of list) {
    if (!Array.isArray(k.boards) || !k.boards.includes(oldName)) continue;
    const boards = k.boards.filter(b => b !== oldName);
    if (newName && !boards.includes(newName)) boards.push(newName);
    await gdb.saveApiKey({ ...k, boards });
    changed = true;
  }
  if (changed) await reloadApiKeys();
}

module.exports = {
  SCOPES, ACCESS, KEY_PREFIX, ROUTES, GLOBAL_ROUTES,
  reloadApiKeys, findKey, generateKey, classify, authorize, allowsBoard, publicKey, renameBoardInKeys, sha256,
  internalKey,
};
