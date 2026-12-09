'use strict'
// SecEvent v1 writer — see dashboard/concepts/security-logging/02-event-schema.md and
// 07-anleitung-apps-anbinden.md. One JSON line per security event, appended to SECLOG_FILE
// (container: /var/log/seclog/<app>.jsonl, host: /var/log/seclog/apps/<app>/); the dashboard's
// seclog collector tails it. On by default (app name "kanban"); SECLOG_APP=off disables it, and test
// runs (VITEST / NODE_ENV=test) write nothing unless SECLOG_APP / SECLOG_FILE is set.
// Never throws and never blocks a request; write failures are reported once per minute.
const fs   = require('fs')
const os   = require('os')
const path = require('path')

const LEVELS    = ['info', 'low', 'medium', 'high', 'critical']
const FORBIDDEN = /pass(word)?|token|secret|cookie|authorization|code|otp|session|key/i

let APP, FILE, HOST, ENABLED
let stream = null
let _failedAt = 0   // last write failure (ms) — retried / reported at most once a minute
const RETRY_MS = 60 * 1000

function _configure(env = process.env) {
  if (stream) { try { stream.end() } catch {} }
  stream  = null
  _failedAt = 0
  const off  = /^(off|0|false|no|none)$/i.test(String(env.SECLOG_APP || '').trim())
  const test = !!(env.VITEST || env.NODE_ENV === 'test')
  ENABLED = !off && (!test || !!(env.SECLOG_APP || env.SECLOG_FILE))
  APP     = (!off && env.SECLOG_APP) || 'kanban'
  FILE    = env.SECLOG_FILE || `/var/log/seclog/${APP}.jsonl`
  HOST    = env.SECLOG_HOST || os.hostname()
  _once.clear()
}

function _fail(err) {
  const now = Date.now()
  if (now - _failedAt >= RETRY_MS) console.error(`[seclog] cannot write ${FILE}: ${err.message}`)
  _failedAt = now
}

function out() {
  if (!stream) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.accessSync(path.dirname(FILE), fs.constants.W_OK)
    const s = fs.createWriteStream(FILE, { flags: 'a' })
    s.on('error', (e) => { _fail(e); if (stream === s) stream = null })
    stream = s
  }
  return stream
}

/** Startup check for the log: { enabled, file, ok, error? } — server.js prints it. */
function seclogStatus() {
  if (!ENABLED) return { enabled: false, file: FILE, ok: true }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.accessSync(path.dirname(FILE), fs.constants.W_OK)
    if (fs.existsSync(FILE)) fs.accessSync(FILE, fs.constants.W_OK)
    return { enabled: true, file: FILE, ok: true }
  } catch (err) { return { enabled: true, file: FILE, ok: false, error: err.message } }
}

const cut = (v, n) => (typeof v === 'string' && v.length > n ? v.slice(0, n) : v)

function clean(data) {
  if (!data) return undefined
  const o = {}
  for (const [k, v] of Object.entries(data)) if (!FORBIDDEN.test(k)) o[k] = cut(v, 256)
  return o
}

/** Request context (the real client IP needs app.set('trust proxy', N) — TRUST_PROXY). */
function fromReq(req) {
  if (!req) return {}
  return {
    src_ip:     req.ip,
    vhost:      req.hostname,
    method:     req.method,
    path:       cut((req.originalUrl || req.url || '').split('?')[0], 512),
    ua:         cut(req.get?.('user-agent'), 256),
    request_id: cut(req.get?.('x-request-id'), 128),
  }
}

/** The event as written (pure apart from the clock) — undefined fields are dropped by JSON.stringify. */
function buildEvent(event, { req, severity = 'info', user, status, msg, tags, data } = {}) {
  return {
    v: 1, ts: new Date().toISOString(), source: 'app', host: HOST, app: APP, event,
    severity: LEVELS.includes(severity) ? severity : 'info',
    ...fromReq(req),
    user: cut(user, 128), status, msg: cut(msg, 512), tags, data: clean(data),
  }
}

/**
 * Write one security event.
 * @param {string} event  e.g. 'auth.failed' (event catalog in 02-event-schema.md)
 * @param {object} opts   { req, res?, severity, user, status, msg, tags, data } — `res` marks the
 *                        response as logged, so secHttpLogger does not log it a second time
 */
function secEvent(event, opts = {}) {
  if (opts.res?.locals) opts.res.locals.secLogged = true
  if (!ENABLED) return
  if (!stream && _failedAt && Date.now() - _failedAt < RETRY_MS) return   // still failing — retry later
  try { out().write(JSON.stringify(buildEvent(event, opts)) + '\n') }
  catch (err) { _fail(err) }
}

// secEventOnce: log only the first event per key within windowMs (throttled 429s would
// otherwise produce one event per request). The response is marked as logged either way.
const _once = new Map()   // key → until (ms)
function secEventOnce(key, windowMs, event, opts = {}) {
  if (opts.res?.locals) opts.res.locals.secLogged = true
  const now = Date.now()
  if ((_once.get(key) || 0) > now) return
  if (_once.size > 5000) for (const [k, until] of _once) if (until <= now) _once.delete(k)
  _once.set(key, now + windowMs)
  secEvent(event, opts)
}

/** Mark a 401/403/429 response as expected (no event) — e.g. an expired session's poll. */
function secQuiet(res) { if (res?.locals) res.locals.secLogged = true }

/** Middleware: log 401/403/429 responses that were not logged (or silenced) explicitly. */
function secHttpLogger() {
  const MAP = { 401: ['auth.failed', 'low'], 403: ['authz.denied', 'medium'], 429: ['http.ratelimited', 'low'] }
  return (req, res, next) => {
    res.on('finish', () => {
      const m = MAP[res.statusCode]
      if (m && !res.locals.secLogged) secEvent(m[0], { req, severity: m[1], status: res.statusCode })
    })
    next()
  }
}

_configure()

module.exports = { secEvent, secEventOnce, secQuiet, secHttpLogger, seclogStatus, buildEvent, _configure }
