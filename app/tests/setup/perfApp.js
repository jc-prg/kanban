'use strict'
/**
 * Express app for the performance checks: the REAL backend/db.js (withBoard, saveBoardData …)
 * and routes on top of the in-memory CouchDB from fakeCouch.js, so CouchDB requests can be
 * counted end to end. Mounted like server.js: compression first, then the routers the board
 * page and the Today page use (no authentication — not what is measured).
 *
 *   const { app, couch } = await createPerfApp({ latencyMs: 0 })
 */
const fs      = require('fs')
const os      = require('os')
const path    = require('path')
const express = require('express')
const compression = require('compression')
const { createFakeCouch, injectFakeNano } = require('./fakeCouch')
const { seedCouch } = require('../perf/fixtures')

const GLOBAL_DB_MODULE = path.resolve(__dirname, '../../backend/global-db.js')
const BACKUP_MODULE    = path.resolve(__dirname, '../../backend/backup.js')

function _stub(file, exports) {
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] }
}

/**
 * @param {object} [o]
 * @param {number} [o.latencyMs]  simulated CouchDB latency per request
 * @param {number} [o.msPerKb]    extra latency per KB of document body
 * @param {object} [o.set]        boards to seed (default: fixtures.makeBoardSet())
 */
async function createPerfApp({ latencyMs = 0, msPerKb = 0, set } = {}) {
  process.env.APP_PASSWORD   ??= 'perf-password'
  process.env.SESSION_SECRET ??= 'perf-session-secret-32-chars-ok!!'

  const couch = createFakeCouch({ latencyMs, msPerKb })
  injectFakeNano(couch)

  // Attachment files in a temp dir (routes destructure config at require time → patch it first)
  const cfg = require('../../backend/config')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-perf-'))
  cfg.ATTACHMENTS_DIR = path.join(tmp, 'attachments')
  fs.mkdirSync(cfg.ATTACHMENTS_DIR, { recursive: true })

  const webdavDb = { get: async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }) }, insert: async d => ({ ok: true, id: d._id, rev: '1-x' }) }
  _stub(GLOBAL_DB_MODULE, {
    initGlobalDb:        async () => {},
    getGlobalDb:         () => webdavDb,
    getWebdavDb:         () => webdavDb,
    getWebdavAccounts:   async () => [],
    saveWebdavAccounts:  async () => ({ ok: true }),
    getDashboardConfig:  async () => ({ mailAccounts: [], calendarAccounts: [] }),
    saveDashboardConfig: async () => ({ ok: true }),
    getTodayConfig:      async () => null,
    saveTodayConfig:     async () => ({ ok: true }),
    getMailAccount:      async () => null,
    getCalAccount:       async () => null,
    getRecentFolders:    async () => ({}),
    addRecentFolder:     async () => {},
  })
  _stub(BACKUP_MODULE, {
    getDbSizeBytes: () => 0, runBackup: async () => {}, checkDataDirectories: () => {}, refreshDbSize: () => {},
  })

  const db = require('../../backend/db')
  await db.initDb()
  const seeded = seedCouch(couch, set)
  couch.resetStats()

  const { writeRateLimit } = require('../../backend/auth')
  const { createNotesRouter } = require('../../features/notes/backend')
  const notesAdapter = require('../../features/notes/backend/notes-adapter')

  const app = express()
  app.use(compression())
  app.use(express.json({ limit: '10mb' }))
  app.use('/api', require('../../features/boards/backend/boards-router'))
  app.use('/api', require('../../features/boards/backend/board-router'))
  app.use('/api', createNotesRouter({ adapter: notesAdapter, withBoard: db.withBoard, withExistingBoard: db.withExistingBoard, writeRateLimit }))
  app.use('/api', require('../../features/boards/backend/attachments-router'))
  app.use('/api', require('../../backend/routes/dashboard'))
  app.use('/api', require('../../features/mail/backend/router'))
  app.use('/api', require('../../features/calendar/backend/router'))
  app.use('/api', require('../../features/today/backend/router'))

  return { app, couch, set: seeded, attachmentsDir: cfg.ATTACHMENTS_DIR, tmp }
}

/** The data requests of one Today refresh (tiles Boards, Achievements, Agenda / Needs attention, Notes). */
function todayRefreshUrls(date = '2026-12-09') {
  return [
    '/api/boards',
    '/api/dashboard/recent?limit=8',
    `/api/achievements/today?date=${date}`,
    `/api/today/widgets/cards?date=${date}`,
    '/api/today/widgets/notes?quiet=1',
  ]
}

module.exports = { createPerfApp, todayRefreshUrls }
