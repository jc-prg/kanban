require('dotenv').config();
const express = require('express');
const helmet  = require('helmet');
const compression = require('compression');
const path    = require('path');

const { trustProxyHops } = require('./config');
const { createSpa } = require('./spa');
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

const APP_VERSION = require('../package.json').version;
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const NOTES_FRONTEND_DIR = path.join(__dirname, '..', 'features', 'notes', 'frontend');   // served as /notes-webdav/
// index.html with ?v= asset hashes, base path, test label and build id (backend/spa.js)
const { sendSpa, sendBuild, staticOpts: STATIC_OPTS } = createSpa({
  frontendDir: FRONTEND_DIR, notesFrontendDir: NOTES_FRONTEND_DIR, basePath: BASE_PATH, testInstance: TEST_INSTANCE, appVersion: APP_VERSION,
});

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
site.get('/app-build.json', sendBuild);   // frontend app-update.js: reload after an update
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
