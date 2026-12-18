'use strict'
const path    = require('path')
const express = require('express')

const DB_MODULE          = path.resolve(__dirname, '../../backend/db.js')
const BACKUP_MODULE      = path.resolve(__dirname, '../../backend/backup.js')
const GLOBAL_DB_MODULE   = path.resolve(__dirname, '../../backend/global-db.js')
const NOTES_ADAPTER_MODULE = path.resolve(__dirname, '../../features/notes/features/notes/backend/notes-adapter.js')
const DASHBOARD_ROUTE    = path.resolve(__dirname, '../../backend/routes/dashboard.js')
const MAIL_ROUTE         = path.resolve(__dirname, '../../features/mail/backend/router.js')
const CALENDAR_ROUTE     = path.resolve(__dirname, '../../features/calendar/backend/router.js')
const CALENDAR_MODULE    = path.resolve(__dirname, '../../features/calendar/backend/calendar.js')
const MAIL_MODULE        = path.resolve(__dirname, '../../features/mail/backend/mail.js')
const RECURRING_MODULE   = path.resolve(__dirname, '../../features/boards/features/boards/backend/recurring.js')
const RECURRING_ROUTE    = path.resolve(__dirname, '../../features/boards/backend/recurring-router.js')

/**
 * Creates a test Express app.
 *
 * @param {object} [dbMock]  Optional plain object to inject as the db module.
 *   Pass this before any route modules are loaded — the function pokes it into
 *   require.cache so subsequent require('../db') calls inside routes get the
 *   mock instead of the real CouchDB client.
 */
// Minimal withHandler for tests — mirrors the real implementation in db.js
function _withHandler(handler) {
  return async (req, res) => {
    try { await handler(req, res); }
    catch (err) { res.status(500).json({ error: err.message }); }
  };
}

// opts.before: functions (app) => void run before the routes are mounted (trust proxy, seclog middleware)
function createApp(dbMock, opts = {}) {
  if (dbMock) {
    require.cache[DB_MODULE] = {
      id:       DB_MODULE,
      filename: DB_MODULE,
      loaded:   true,
      exports:  { withHandler: _withHandler, ...dbMock },
      children: [],
      paths:    [],
    }
  }

  // Stub global-db if the test hasn't already injected its own mock.
  const _defaultWdDb = {
    get:    async () => { throw Object.assign(new Error('missing'), { statusCode: 404 }) },
    insert: async (doc) => ({ ok: true, id: doc._id, rev: '1-abc' }),
  };
  if (!require.cache[GLOBAL_DB_MODULE]) {
    require.cache[GLOBAL_DB_MODULE] = {
      id: GLOBAL_DB_MODULE, filename: GLOBAL_DB_MODULE, loaded: true,
      exports: {
        getDashboardConfig:  async () => ({ mailAccounts: [], cardSources: [], calendarAccounts: [], autoRefreshMs: 0 }),
        saveDashboardConfig: async () => ({ ok: true }),
        getMailAccount:      async () => null,
        getCalAccount:       async () => null,
        initGlobalDb:        async () => {},
        getGlobalDb:         () => ({}),
        getWebdavDb:         () => _defaultWdDb,
        getWebdavAccounts:   async () => [],
        saveWebdavAccounts:  async () => ({ ok: true }),
        getRecentFolders:    async () => ({}),
        addRecentFolder:     async () => {},
      },
      children: [], paths: [],
    }
  }

  // Always stub backup.js — tests never need real CouchDB backup logic.
  if (!require.cache[BACKUP_MODULE]) {
    require.cache[BACKUP_MODULE] = {
      id: BACKUP_MODULE, filename: BACKUP_MODULE, loaded: true,
      exports: {
        getDbSizeBytes:      () => 0,
        runBackup:           async () => {},
        checkDataDirectories: () => {},
        refreshDbSize:       () => {},
      },
      children: [], paths: [],
    }
  }

  const app = express()
  app.use(express.json({ limit: '10mb' }))
  for (const fn of opts.before || []) fn(app)

  const { authenticate, writeRateLimit } = require('../../backend/auth')
  const { withBoard, withExistingBoard }  = require('../../backend/db')
  const { createNotesRouter, createAccountsRouter } = require('../../features/notes/backend')
  const notesAdapter = require('../../features/notes/backend/notes-adapter')

  app.use('/api', require('../../features/chatbot/backend/router').widgetRouter)
  app.use('/api', authenticate)
  app.use('/api', require('../../backend/routes/auth'))
  app.use('/api', require('../../features/boards/backend/boards-router'))
  app.use('/api', require('../../features/boards/backend/board-router'))
  app.use('/api', createNotesRouter({ adapter: notesAdapter, withBoard, withExistingBoard, writeRateLimit }))
  app.use('/api', createAccountsRouter({ adapter: notesAdapter, writeRateLimit }))
  app.use('/api', require('../../features/boards/backend/attachments-router'))
  app.use('/api', require('../../backend/routes/dashboard'))
  app.use('/api', require('../../features/mail/backend/router'))
  app.use('/api', require('../../features/calendar/backend/router'))
  app.use('/api', require('../../features/boards/backend/recurring-router'))
  app.use('/api', require('../../features/chatbot/backend/router').chatRouter)

  return app
}

/**
 * Remove all route + db modules from require.cache so that the next
 * createApp() call loads fresh instances (useful between test files).
 */
function clearAppCache() {
  const toDelete = [
    DB_MODULE,
    BACKUP_MODULE,
    NOTES_ADAPTER_MODULE,
    path.resolve(__dirname, '../../backend/auth.js'),
    path.resolve(__dirname, '../../backend/twoFactor.js'),
    path.resolve(__dirname, '../../backend/config.js'),
    path.resolve(__dirname, '../../backend/schemas.js'),
    path.resolve(__dirname, '../../backend/routes/auth.js'),
    path.resolve(__dirname, '../../features/boards/backend/boards-router.js'),
    path.resolve(__dirname, '../../features/boards/backend/board-router.js'),
    path.resolve(__dirname, '../../features/boards/backend/attachments-router.js'),
    path.resolve(__dirname, '../../backend/seclog.js'),
    path.resolve(__dirname, '../../backend/seclog-admin.js'),
    GLOBAL_DB_MODULE,
    DASHBOARD_ROUTE,
    MAIL_ROUTE,
    CALENDAR_ROUTE,
    CALENDAR_MODULE,
    MAIL_MODULE,
    RECURRING_MODULE,
    RECURRING_ROUTE,
  ]
  toDelete.forEach(p => { delete require.cache[p] })
}

module.exports = { createApp, clearAppCache, NOTES_ADAPTER_MODULE }
