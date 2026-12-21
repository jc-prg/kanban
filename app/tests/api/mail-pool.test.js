'use strict'
/**
 * IMAP connection pool + overview cache — MPL-1 … MPL-7 (features/mail/backend/mail.js)
 *
 * imapflow is replaced by a mock that behaves like a real connection: `usable` after connect,
 * a selected mailbox, SELECT / EXAMINE / CLOSE recorded per connection.
 */

vi.spyOn(console, 'log').mockImplementation(() => {})

let connections, server
function _reset() {
  connections = []
  server = { exists: 3, uidNext: 4, modseq: 10n, delay: 0 }
}

class MockImapFlow {
  constructor(opts) { this.opts = opts; this.usable = false; this.mailbox = false; this.log = []; this.connects = 0 }
  on() {}
  async connect() { this.connects++; connections.push(this); this.usable = true }
  async logout() { this.usable = false; this.log.push('LOGOUT') }
  close() { this.usable = false }
  async getMailboxLock(path, opts = {}) {
    // Same fast path as imapflow: no new SELECT when the mailbox is already selected
    if (!(this.mailbox && this.mailbox.path === path && !!this.mailbox.readOnly === !!opts.readOnly)) {
      await this.mailboxOpen(path, opts)
    }
    return { release: () => {} }
  }
  async mailboxOpen(path, opts = {}) {
    this.log.push(`${opts.readOnly ? 'EXAMINE' : 'SELECT'} ${path}`)
    this.mailbox = { path, readOnly: !!opts.readOnly, exists: server.exists, uidNext: server.uidNext, uidValidity: 1, highestModseq: server.modseq }
  }
  async mailboxClose() { this.log.push('CLOSE'); this.mailbox = false }
  async * fetch(range) {
    this.log.push(`FETCH ${range}`)
    if (server.delay) await new Promise(r => setTimeout(r, server.delay))
    if (server.fail) { this.usable = false; throw new Error('socket closed') }
    for (let uid = 1; uid <= server.exists; uid++) {
      yield { uid, envelope: { subject: `S${uid}`, from: [{ address: 'a@x' }], date: new Date(2026, 0, uid) }, flags: new Set(), size: 10 }
    }
  }
  async status(path) {
    this.log.push(`STATUS ${path}`)
    return { path, messages: server.exists, uidNext: server.uidNext, uidValidity: 1, unseen: server.unseen ?? 0, highestModseq: server.modseq }
  }
  async search() { return [] }
  async list() { this.log.push('LIST'); return [] }
}
const IMAPFLOW_MODULE = require.resolve('imapflow')
require.cache[IMAPFLOW_MODULE] = {
  id: IMAPFLOW_MODULE, filename: IMAPFLOW_MODULE, loaded: true, children: [], paths: [],
  exports: { ImapFlow: MockImapFlow },
}

const mail = require('../../features/mail/backend/mail')
const ACC = { id: 'ma-p', host: 'imap.ex', port: 993, user: 'u', password: 'p', folder: 'INBOX' }
const tick = () => new Promise(r => setTimeout(r, 5))

beforeEach(() => { mail.closeMailPool(); mail.invalidateMailSummary(); _reset() })

test('MPL-1 sequential requests reuse one connection', async () => {
  await mail.fetchFolderSize(ACC, 'INBOX')
  await tick()
  await mail.fetchFolderSize(ACC, 'Archive')
  await tick()
  await mail.listMailFolders(ACC)
  expect(connections).toHaveLength(1)
})

test('MPL-2 a returned connection is deselected without expunge (EXAMINE + CLOSE), so the next request SELECTs again', async () => {
  await mail.fetchFolderSize(ACC, 'INBOX')
  await tick()
  const c = connections[0]
  expect(c.log.slice(-2)).toEqual(['EXAMINE INBOX', 'CLOSE'])
  expect(c.log).not.toContain('CLOSE INBOX')
  expect(c.mailbox).toBe(false)
  await mail.fetchFolderSize(ACC, 'INBOX')
  expect(c.log.filter(l => l === 'SELECT INBOX')).toHaveLength(2)
})

test('MPL-3 parallel requests get their own connections, at most 5 per account', async () => {
  server.delay = 20
  await Promise.all(Array.from({ length: 8 }, () => mail.fetchFolderSize(ACC, 'INBOX')))
  expect(connections.length).toBeLessThanOrEqual(5)
  expect(connections.length).toBeGreaterThan(1)
})

test('MPL-4 a broken connection is dropped and replaced', async () => {
  server.fail = true
  await expect(mail.fetchFolderSize(ACC, 'INBOX')).rejects.toThrow('socket closed')
  server.fail = false
  await tick()
  await mail.fetchFolderSize(ACC, 'INBOX')
  expect(connections).toHaveLength(2)
})

test('MPL-5 overview cache: unchanged signature → no FETCH; new mail or flag change (modseq) → fetched again', async () => {
  const a = await mail.fetchMailAccount(ACC)
  expect(a.messages).toHaveLength(3)
  await tick()
  const c = connections[0]
  const fetches = () => c.log.filter(l => l.startsWith('FETCH')).length
  expect(fetches()).toBe(1)

  await mail.fetchMailAccount(ACC); await tick()
  expect(fetches()).toBe(1)                      // cached

  server.modseq = 11n                            // flag changed elsewhere
  await mail.fetchMailAccount(ACC); await tick()
  expect(fetches()).toBe(2)

  server.exists = 4; server.uidNext = 5          // new mail
  const b = await mail.fetchMailAccount(ACC); await tick()
  expect(fetches()).toBe(3)
  expect(b.messages).toHaveLength(4)

  mail.invalidateMailSummary('ma-p')             // change made through the app
  await mail.fetchMailAccount(ACC); await tick()
  expect(fetches()).toBe(4)

  await mail.fetchMailAccount(ACC, { fresh: true })   // manual refresh
  expect(fetches()).toBe(5)
})

test('MPL-6 closeMailPool (settings saved) closes idle connections; changed credentials use a new pool', async () => {
  await mail.fetchFolderSize(ACC, 'INBOX'); await tick()
  mail.closeMailPool(); await tick()
  expect(connections[0].log).toContain('LOGOUT')
  await mail.fetchFolderSize(ACC, 'INBOX'); await tick()
  await mail.fetchFolderSize({ ...ACC, password: 'new' }, 'INBOX')
  expect(connections).toHaveLength(3)
})

test('MPL-7 checkMailAccount: STATUS only (no SELECT / FETCH); signature moves with new mail, read state and flag changes', async () => {
  const s0 = await mail.checkMailAccount(ACC)
  await tick()
  const c = connections[0]
  expect(c.log).toContain('STATUS INBOX')
  expect(c.log.some(l => /^(SELECT|EXAMINE|FETCH)/.test(l))).toBe(false)
  expect(await mail.checkMailAccount(ACC)).toBe(s0)               // unchanged
  server.exists = 4; server.uidNext = 5
  const s1 = await mail.checkMailAccount(ACC)                      // new mail
  expect(s1).not.toBe(s0)
  server.unseen = 1
  const s2 = await mail.checkMailAccount(ACC)                      // read state
  expect(s2).not.toBe(s1)
  server.modseq = 11n
  expect(await mail.checkMailAccount(ACC)).not.toBe(s2)            // flag change
  await mail.checkMailAccount(ACC, 'Archive')
  expect(c.log).toContain('STATUS Archive')                        // explicit folder
})
