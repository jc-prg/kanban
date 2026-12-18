'use strict';

/**
 * Singleton CouchDB adapter for the notes-webdav module.
 * Imported by server.js (for router mounting)
 * (for resolveWebdavCfg calls).
 */
const { CouchDbAdapter } = require('.');
const db       = require('../../../backend/db');
const globalDb = require('../../../backend/global-db');

// Pass all DB accessors as functions so that test mocks of global-db / db are respected.
module.exports = new CouchDbAdapter({
  getCouch:             db.getCouch,
  getBoardDb:           (name) => db.getBoardDb(name),
  getWebdavDb:          () => globalDb.getWebdavDb(),
  getWebdavAccountsFn:  () => globalDb.getWebdavAccounts(),
  saveWebdavAccountsFn: (accounts) => globalDb.saveWebdavAccounts(accounts),
});
