require('dotenv').config();
const express = require('express');
const helmet  = require('helmet');
const compression = require('compression');
const crypto  = require('crypto');
const path    = require('path');
const fs      = require('fs');

const { trustProxyHops } = require('./config');
const { PORT, HOST, BASE_PATH, BACKUP_INTERVAL_MS, DB_SIZE_INTERVAL_MS, LOG_API_RESPONSES, ATTACHMENTS_DIR, TEST_INSTANCE, TWOFA_COOKIE } = require('./config');
const { initDb, getCouch, withBoard, withExistingBoard } = require('./db');
const { initGlobalDb }                    = require('./global-db');
const { authenticate, parseCookies, writeRateLimit, uploadRateLimit } = require('./auth');
const { secHttpLogger, secQuiet, seclogStatus } = require('./seclog');
const { secAdminLogger } = require('./seclog-admin');
const { isTwoFactorEnabled, isIntranet, isDeviceTokenValid, isAutoSend } = require('./twoFactor');
const { runBackup, runPromptsBackup, runStickiesBackup, checkDataDirectories, refreshDbSize, runOrphanAttachmentCleanup } = require('./backup');
const { initRecurring } = require('../features/boards/backend/recurring');
const { invalidateAttachStats } = require('../features/boards/backend/attach-stats');

const { createNotesRouter, createAccountsRouter } = require('../features/notes/backend');
const notesAdapter = require('../features/notes/backend/notes-adapter');

async function resolveCards(boardName) {
  try {
    const db = getCouch().use('jc-kanban-' + boardName);
    const { columns } = await db.get('board');
    const map = new Map();
    for (const col of columns || [])
      for (const card of col.cards || [])
        map.set(card.id, card.text);
    return map;
  } catch { return new Map(); }
}

const app = express();

// Trust exactly N upstream reverse proxies (nginx/caddy) so req.ip reflects
// the real client IP from X-Forwarded-For rather than the proxy's IP (rate limits,
// 2FA intranet bypass, security log src_ip). TRUST_PROXY = hop count (1 = proxy → app).
// Only enable this when the app is behind trusted proxies — without it,
// all clients share one rate-limit bucket; with it in a direct-exposure
// setup, clients could spoof X-Forwarded-For to bypass rate limits.
// Never "true": every client could then choose its own IP.
const TRUST_HOPS = trustProxyHops(process.env.TRUST_PROXY);
if (TRUST_HOPS) app.set('trust proxy', TRUST_HOPS);

// Security log (seclog.js): 401 / 403 / 429 responses not logged explicitly by a route
app.use(secHttpLogger());

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:     ["'self'"],
      scriptSrc:      ["'self'"],
      scriptSrcAttr:  ["'none'"],
      styleSrc:       ["'self'", "'unsafe-inline'"],
      imgSrc:         ["'self'", "data:", "blob:", "https:"],
      connectSrc:     ["'self'"],
      frameSrc:       ["'self'", "blob:"],   // blob: needed for the PDF iframe viewer
      fontSrc:        ["'self'"],
      objectSrc:      ["'none'"],
      baseUri:        ["'self'"],
      formAction:     ["'self'"],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// gzip / deflate JSON, HTML, JS and CSS (the frontend is ~2 MB uncompressed)
app.use(compression());

app.use(express.json({ limit: '10mb' }));
// Everything below lives on a router so it can be mounted under BASE_PATH
// (proxy forwards the prefix) and at "/" (proxy strips the prefix).
const site = express.Router();

const SPA_HTML = path.join(__dirname, '..', 'frontend', 'index.html');
const APP_VERSION = require('../package.json').version;
// index.html references assets with root-absolute URLs; prefix them with
// BASE_PATH and expose it to the frontend via <meta name="base-path">.
// TEST_INSTANCE=1 adds a "Test" label (with the app version, hidden on small screens) to the header and "[TEST] " to the page title
// (<meta name="test-instance"> — state.js keeps the prefix when the frontend changes the title).
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const NOTES_FRONTEND_DIR = path.join(__dirname, '..', 'features', 'notes', 'frontend');   // served as /notes-webdav/

// Cache busting: every local .js / .css / image URL in index.html gets `?v=<content hash>`, and
// such versioned requests are served `immutable` for a year — a changed file gets a new URL.
// Hashes are kept per file and recomputed when its mtime / size change (local runs edit files live).
const _assetHashes = new Map();   // file → { key, hash }
async function _assetVersion(urlPath) {
  const rel  = urlPath.split('?')[0];
  const file = rel.startsWith('/notes-webdav/')
    ? path.join(NOTES_FRONTEND_DIR, rel.slice('/notes-webdav/'.length))
    : path.join(FRONTEND_DIR, rel);
  if (!file.startsWith(FRONTEND_DIR) && !file.startsWith(NOTES_FRONTEND_DIR)) return null;
  try {
    const st  = await fs.promises.stat(file);
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = _assetHashes.get(file);
    if (hit?.key === key) return hit.hash;
    const hash = crypto.createHash('sha1').update(await fs.promises.readFile(file)).digest('hex').slice(0, 10);
    _assetHashes.set(file, { key, hash });
    return hash;
  } catch { return null; }
}

let _spaCache = null;   // { key, html } — rewritten index.html, rebuilt when it or an asset changes
async function _spaHtml() {
  const st  = await fs.promises.stat(SPA_HTML);
  let html  = await fs.promises.readFile(SPA_HTML, 'utf8');
  const urls = [...new Set([...html.matchAll(/\s(?:href|src)="(\/(?!\/)[^"?#]+\.(?:js|css|png|svg|ico|json))"/g)].map(m => m[1]))];
  const versions = await Promise.all(urls.map(_assetVersion));
  const key = `${st.mtimeMs}:${st.size}:${versions.join(',')}`;
  if (_spaCache?.key === key) return _spaCache.html;
  const ver = new Map(urls.map((u, i) => [u, versions[i]]));
  html = html
    .replace(/(\s(?:href|src))="(\/(?!\/)[^"]*)"/g, (m, attr, u) => {
      const v = ver.get(u);
      return `${attr}="${BASE_PATH}${u}${v ? `?v=${v}` : ''}"`;
    })
    .replace('<head>', `<head>\n<meta name="base-path" content="${BASE_PATH}">`);
  if (TEST_INSTANCE)
    html = html.replace('<header>', `<header>\n  <span class="test-instance-label" title="Test instance (TEST_INSTANCE=1), v${APP_VERSION}">Test<span class="test-instance-version"> v${APP_VERSION}</span></span>`)
      .replace('<head>', '<head>\n<meta name="test-instance" content="1">')
      .replace('<title>', '<title>[TEST] ');
  _spaCache = { key, html };
  return html;
}

async function sendSpa(req, res, next) {
  try {
    res.set('Cache-Control', 'no-cache');   // always revalidate the page itself; assets carry ?v=
    res.type('html').send(await _spaHtml());
  } catch (err) { next(err); }
}

// Versioned asset URLs (?v=…) never change their content; unversioned ones are revalidated (ETag)
const STATIC_OPTS = {
  index: false,
  setHeaders(res) {
    if (res.req?.query?.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  },
};

// Today is the entry point; the old overview (/), Focus (/focus, /dashboard) and quick-add (/inbox)
// URLs redirect there and keep their query (?cal= / ?mail= deep links, ?board= for the inbox modal).
function toToday(extra = '') {
  return (req, res) => {
    const i  = req.originalUrl.indexOf('?');
    const qs = i >= 0 ? req.originalUrl.slice(i + 1) : '';
    const q  = [extra, qs].filter(Boolean).join('&');
    res.redirect(302, `${BASE_PATH}/today${q ? '?' + q : ''}`);
  };
}
site.get(['/', '/index.html'], toToday());
site.use(express.static(FRONTEND_DIR, STATIC_OPTS));
site.use('/notes-webdav', express.static(NOTES_FRONTEND_DIR, STATIC_OPTS));

if (LOG_API_RESPONSES) {
  const REDACT_REQ_KEYS = new Set(['password']);
  const REDACT_RES_KEYS = new Set(['token', 'apiKey']);
  function redact(obj, keys) {
    if (!obj || typeof obj !== 'object') return obj;
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, keys.has(k) ? '[redacted]' : v]));
  }
  site.use('/api', (req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      console.log(`[API] ${req.method} ${req.originalUrl}`);
      if (req.body && Object.keys(req.body).length) console.log('  req :', JSON.stringify(redact(req.body, REDACT_REQ_KEYS)));
      // Access key create / regenerate return the plain key as `key` — never log it
      const resKeys = req.path.startsWith('/api-keys') ? new Set([...REDACT_RES_KEYS, 'key']) : REDACT_RES_KEYS;
      console.log('  res :', JSON.stringify(redact(body, resKeys)));
      return originalJson(body);
    };
    next();
  });
}

// Chat bot widget code + stylesheet (features/chatbot) — static, no data, needed before login too
site.use('/api', require('../features/chatbot/backend/router').widgetRouter);

site.use('/api', authenticate);

// 2FA middleware — skips auth routes; enforces device-token cookie for external IPs.
// Completely inactive when TWO_FA_EMAIL / SMTP_HOST are not configured.
site.use('/api', (req, res, next) => {
  if (!isTwoFactorEnabled()) return next();
  if (req.path === '/auth' || req.path.startsWith('/auth/')) return next();
  if (req.authedByApiKey) return next();
  if (isIntranet(req.ip)) return next();
  const cookies = parseCookies(req);
  if (isDeviceTokenValid(cookies[TWOFA_COOKIE])) return next();
  secQuiet(res);   // normal login flow (asks for the code), not an authorization failure
  return res.status(403).json({ error: '2FA_REQUIRED', autoSend: isAutoSend() });
});

// Security log: admin actions (board management, imports / exports, credentials) — seclog-admin.js
site.use('/api', secAdminLogger());

site.use('/api', require('./routes/auth'));
site.use('/api', require('./routes/prompts'));
site.use('/api', require('../features/boards/backend/link-icons-router'));
// Attachment uploads / deletes (cards, notes, WebDAV notes): the board list caches attachment counts (attach-stats.js)
site.use('/api/:board', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.path.includes('/attachments')) invalidateAttachStats(req.params.board);
  next();
});
site.use('/api', require('../features/boards/backend/boards-router'));
site.use('/api', require('../features/boards/backend/board-router'));
site.use('/api', createNotesRouter({ adapter: notesAdapter, withBoard, withExistingBoard, writeRateLimit, attachmentsDir: ATTACHMENTS_DIR, resolveCards,
  baseUrl: req => `${req.protocol}://${req.get('host')}${BASE_PATH}/board` }));
site.use('/api', require('../features/boards/backend/attachments-router'));
site.use('/api', require('./routes/dashboard'));   // accounts config shared by mail + calendar
site.use('/api', require('../features/mail/backend/router'));
site.use('/api', require('../features/calendar/backend/router'));
site.use('/api', require('./routes/appearance'));
site.use('/api', require('../features/today/backend/router'));
site.use('/api', require('../features/stickies/backend/router'));
site.use('/api', createAccountsRouter({ adapter: notesAdapter, writeRateLimit }));
site.use('/api', require('../features/boards/backend/recurring-router'));
site.use('/api', require('../features/boards/backend/templates-router'));
site.use('/api', require('./routes/api-keys'));
site.use('/api', require('./routes/mcp'));   // MCP over HTTP (Streamable HTTP, POST /api/mcp)
site.use('/api', require('../features/chatbot/backend/router').chatRouter);   // /api/chat/* → chatbot service

site.get('/today',              sendSpa);
site.get(['/focus', '/dashboard'], toToday());
site.get('/inbox',              toToday('inbox'));
site.get('/board/:board',       sendSpa);
site.get('/board/:board/*path', sendSpa);

if (BASE_PATH) app.use(BASE_PATH, site);
app.use(site);

initDb()
  .then(() => initGlobalDb())
  .then(() => require('./api-keys').reloadApiKeys())
  .then(() => {
    checkDataDirectories();
    app.listen(PORT, () => console.log(`Kanban server running at http://${HOST}:${PORT}${BASE_PATH}/`));
    const sl = seclogStatus();
    if (!sl.enabled)  console.log('Security log: off (SECLOG_APP=off)');
    else if (sl.ok)   console.log(`Security log: ${sl.file}`);
    else              console.error(`Security log: cannot write ${sl.file} — ${sl.error}. Make the mounted directory writable for uid ${process.getuid?.()} (or group seclog), or set SECLOG_APP=off.`);
    runBackup();                    setInterval(runBackup,                    BACKUP_INTERVAL_MS);
    runPromptsBackup();             setInterval(runPromptsBackup,             BACKUP_INTERVAL_MS);
    runStickiesBackup();            setInterval(runStickiesBackup,            BACKUP_INTERVAL_MS);
    refreshDbSize();                setInterval(refreshDbSize,                DB_SIZE_INTERVAL_MS);
    runOrphanAttachmentCleanup();   setInterval(runOrphanAttachmentCleanup,   60 * 60 * 1000);
    initRecurring();
  })
  .catch(err => { console.error('Failed to initialize:', err.message); process.exit(1); });
