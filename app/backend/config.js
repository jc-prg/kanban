const crypto = require('crypto');
const path   = require('path');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || 'localhost';

// Public URL prefix when served from a subdirectory (e.g. "/folder" for
// https://sub.domain.de/folder). Normalised to "" or "/segment[/segment…]".
const BASE_PATH = ('/' + (process.env.BASE_PATH || '').trim().replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '');
if (!/^[A-Za-z0-9._~\/-]*$/.test(BASE_PATH))
  throw new Error(`Invalid BASE_PATH "${process.env.BASE_PATH}" — only letters, digits and . _ ~ - / are allowed`);

const APP_PASSWORD      = process.env.APP_PASSWORD  || 'kanban-pwd';
const SESSION_SECRET    = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_MAX_AGE_MS = parseInt(process.env.SESSION_MAX_AGE_MS, 10) || 7 * 24 * 60 * 60 * 1000; // 7 days
const API_KEY           = process.env.API_KEY || '';

console.log(`App password source: ${process.env.APP_PASSWORD ? '.env / environment' : 'built-in default'}`);
console.log(`API key: ${API_KEY ? 'set' : 'not set (external API access disabled)'}`);
if (API_KEY && API_KEY.length < 32)
  console.warn('WARNING: API_KEY is shorter than 32 characters — use a strong random key in production');

const COUCHDB_HOST     = process.env.COUCHDB_HOST     || 'localhost';
const COUCHDB_PORT     = process.env.COUCHDB_PORT     || 5984;
const COUCHDB_USER     = process.env.COUCHDB_USER     || 'kanban';
const COUCHDB_PASSWORD = process.env.COUCHDB_PASSWORD || 'kanban-pwd';
const DB_PREFIX        = 'jc-kanban-';
const DOC_ID           = 'board';
const NOTES_DOC_ID     = 'notes';
const PROMPTS_DB_NAME  = 'jc-config-prompts';
const BACKUP_DIR       = path.join(__dirname, '..', process.env.BACKUP_DIR || 'data');
const BACKUP_INTERVAL_MS = parseInt(process.env.BACKUP_INTERVAL_MS, 10) || 600000;
const REVOCATION_FILE  = path.join(BACKUP_DIR, 'session-revocation.json');
const ATTACHMENTS_DIR  = path.join(BACKUP_DIR, 'attachments');
const JSON_BACKUP_DIR  = path.join(BACKUP_DIR, 'json');
const TODAY_ICONS_DIR  = path.join(BACKUP_DIR, 'today-icons');   // Quick access widget icons
const LINK_ICONS_DIR   = path.join(BACKUP_DIR, 'link-icons');    // card link badges: site icons per host
const COUCHDB_DATA_DIR = path.join(BACKUP_DIR, 'couchdb');
const LOG_API_RESPONSES   = process.env.LOG_API_RESPONSES === 'true';
const DB_SIZE_INTERVAL_MS = 15 * 60 * 1000;
const TEST_INSTANCE       = process.env.TEST_INSTANCE === '1';   // shows a "Test" label in the app header

// INSTANCE_NAME: several instances on one host (e.g. ports 88 / 89) — cookies are not separated by port, so each
// instance needs its own cookie names, else a login on one logs the other out. Unset = the plain names.
// Path of mcp/server.js on the machine running the MCP client — only shown in Settings → MCP & API (client config example)
const MCP_SERVER_PATH = (process.env.MCP_SERVER_PATH || '').trim();
// Browser origins allowed to call POST /api/mcp besides the app's own (comma-separated; MCP clients send no Origin)
const MCP_ALLOWED_ORIGINS = (process.env.MCP_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

const INSTANCE_NAME = (process.env.INSTANCE_NAME || '').trim();
if (!/^[A-Za-z0-9_-]*$/.test(INSTANCE_NAME))
  throw new Error(`Invalid INSTANCE_NAME "${process.env.INSTANCE_NAME}" — only letters, digits, _ and - are allowed`);
const cookieName = base => INSTANCE_NAME ? `${base}-${INSTANCE_NAME}` : base;
const SESSION_COOKIE = cookieName('kanban-session');
const TWOFA_COOKIE   = cookieName('kanban-2fa');

// TRUST_PROXY: number of trusted reverse-proxy hops (1, 2, …); anything else (unset, 0, true, *) = off
function trustProxyHops(v) {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 0 && n <= 10 ? n : 0;
}

module.exports = {
  MCP_SERVER_PATH, MCP_ALLOWED_ORIGINS,
  trustProxyHops,
  PORT, HOST, BASE_PATH,
  APP_PASSWORD, SESSION_SECRET, SESSION_MAX_AGE_MS, API_KEY,
  COUCHDB_HOST, COUCHDB_PORT, COUCHDB_USER, COUCHDB_PASSWORD,
  DB_PREFIX, DOC_ID, NOTES_DOC_ID, PROMPTS_DB_NAME,
  BACKUP_DIR, BACKUP_INTERVAL_MS, REVOCATION_FILE, ATTACHMENTS_DIR, JSON_BACKUP_DIR, COUCHDB_DATA_DIR, TODAY_ICONS_DIR, LINK_ICONS_DIR,
  LOG_API_RESPONSES, DB_SIZE_INTERVAL_MS, TEST_INSTANCE,
  INSTANCE_NAME, SESSION_COOKIE, TWOFA_COOKIE,
};
