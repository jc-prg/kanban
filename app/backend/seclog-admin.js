'use strict'
// Security log: admin actions (admin.change) — board management, imports / exports and changes of
// stored credentials / integrations. Logged after a successful response (status < 400), so a rejected
// or failed request is not reported as a change. `msg` is a fixed text; the board name goes into
// `data.board` — never card / note content or file names (07-anleitung-apps-anbinden.md §10).
const { secEvent } = require('./seclog')

const BOARD = '([a-z0-9-]{1,64})'
// [method, path regex (matched against the end of the URL path, so BASE_PATH does not matter), msg, severity, data(match, req)]
const ADMIN_ACTIONS = [
  ['POST',   new RegExp(`/api/boards/${BOARD}$`),         'board created',  'medium', m => ({ board: m[1] })],
  ['POST',   new RegExp(`/api/boards/${BOARD}/rename$`),  'board renamed',  'medium', (m, req) => ({ board: m[1], new_board: String(req.body?.newName || '').slice(0, 64) })],
  ['DELETE', new RegExp(`/api/boards/${BOARD}$`),         'board deleted',  'medium', m => ({ board: m[1] })],
  ['POST',   new RegExp(`/api/${BOARD}/inbox$`),          'cards imported', 'info',   m => ({ board: m[1] })],
  ['GET',    new RegExp(`/api/${BOARD}/notes/export$`),   'notes exported', 'medium', m => ({ board: m[1] })],
  ['PUT',    new RegExp(`/api/${BOARD}/webhook-config$`), 'webhook config changed', 'medium', m => ({ board: m[1] })],
  ['POST',   new RegExp(`/api/${BOARD}/webhook/trigger$`), 'webhook triggered', 'info', m => ({ board: m[1] })],
  ['PUT',    new RegExp(`/api/${BOARD}/webdav-config$`),  'webdav config changed', 'medium', m => ({ board: m[1] })],
  ['POST',   /\/api\/webdav-accounts$/,                   'webdav account created', 'medium'],
  ['PUT',    /\/api\/webdav-accounts\/[^/]+$/,            'webdav account changed', 'medium'],
  ['DELETE', /\/api\/webdav-accounts\/[^/]+$/,            'webdav account deleted', 'medium'],
  ['PUT',    /\/api\/dashboard\/config$/,                 'mail / calendar accounts changed', 'medium'],
  ['PUT',    /\/api\/dashboard\/mail-trusted-senders$/,   'trusted mail senders changed', 'info'],
  ['PUT',    /\/api\/prompts$/,                           'prompts changed', 'info'],
  ['GET',    /\/api\/stickies\/export$/,                  'stickies exported', 'medium'],
  ['POST',   /\/api\/stickies\/import$/,                  'stickies imported', 'info'],
]

function matchAdminAction(method, urlPath) {
  for (const [m, re, msg, severity, data] of ADMIN_ACTIONS) {
    if (m !== method) continue
    const hit = re.exec(urlPath)
    if (hit) return { msg, severity, hit, data }
  }
  return null
}

/** Middleware: logs the matching admin action once its response succeeded. */
function secAdminLogger() {
  return (req, res, next) => {
    const urlPath = (req.originalUrl || req.url || '').split('?')[0]
    const a = matchAdminAction(req.method, urlPath)
    if (a) {
      res.on('finish', () => {
        if (res.statusCode >= 400 || res.locals.dryRun) return   // dry runs (?dryRun=1) change nothing
        secEvent('admin.change', {
          req, severity: a.severity, msg: a.msg, tags: ['admin'],
          user: req.authedByApiKey ? 'api-key' : 'app',
          data: a.data ? a.data(a.hit, req) : undefined,
        })
      })
    }
    next()
  }
}

module.exports = { secAdminLogger, matchAdminAction, ADMIN_ACTIONS }
