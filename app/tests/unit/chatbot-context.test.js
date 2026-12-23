'use strict'
/**
 * Chat bot view context (chatbot-host.js viewContext + dashboard.js dashboardOpenItem / mailview.js
 * mailViewContext) on the real Today page in JSDOM — CBH-1 … CBH-5.
 */
const fs   = require('fs')
const path = require('path')
const { loadBoardPage, jsonResponse } = require('../setup/boardDom')

const HOST = fs.readFileSync(path.resolve(__dirname, '../../frontend/chatbot-host.js'), 'utf8')
const plain = v => JSON.parse(JSON.stringify(v))

let page
const ctx = () => plain(page.run('ChatbotHost.viewContext()'))
const tick = () => new Promise(r => setTimeout(r, 0))

beforeEach(() => {
  page = loadBoardPage({
    route: 'today',
    fetch: async url => {
      if (/\/api\/dashboard\/mail\/work\/message\/42/.test(url)) return jsonResponse({ id: '42', subject: 'Offer', messageId: '<m1@x>', from: 'a@x', to: 'b@x', html: '', text: 'hi' })
      if (/\/api\/jobs\/notes$/.test(url)) return jsonResponse({ items: [{ type: 'page', id: 'n1', title: 'Ideas', content: '' }] })
      return jsonResponse({ error: 'not found' }, 404)
    },
  })
  // JSDOM has no layout: "visible" = no display:none on the element or an ancestor
  page.window.Element.prototype.getClientRects = function () {
    for (let el = this; el; el = el.parentElement) if (el.style?.display === 'none') return []
    return [{}]
  }
  page.run(HOST)
  page.run(`
    _mailAccountsMeta = [{ accountId: 'work', label: 'Work', folder: 'INBOX' }];
    _calAccountsMeta  = [{ accountId: 'cal1', label: 'Private' }, { accountId: 'cal2', label: 'Job' }];
  `)
})
afterEach(() => page.close())

test('CBH-1 nothing open — Today, page URL, no record', () => {
  const c = ctx()
  expect(c.area).toBe('Today')
  expect(c.record).toBeUndefined()
  expect(c.details).toBeUndefined()
  expect(c.url).toBe('http://localhost/today')
})

test('CBH-2 Today detail dialog: event (calendar account with several, start), closing clears it; sticky has no item', () => {
  page.run(`_openEventDetail('cal2', 'ev-1', '', { uid: 'ev-1', title: 'Dentist', start: '2026-12-24T09:00:00Z', _accountId: 'cal2' })`)
  const c = ctx()
  expect(c.record).toEqual({ type: 'event', id: 'ev-1', title: 'Dentist' })
  expect(c.details).toEqual(['calendar account Job (id cal2)', 'event start 2026-12-24T09:00:00Z'])
  page.run('_closeDetail()')
  expect(ctx().record).toBeUndefined()
  page.run(`_openEventDetail('cal1', 'ev-2', '', { uid: 'ev-2', title: 'Gym', start: '2026-12-25', _accountId: 'cal1' });
            _setDetailItem(null)`)   // what a sticky opening in the same dialog does
  expect(ctx().record).toBeUndefined()
})

test('CBH-3 Today detail dialog: mail (subject + deep link once loaded; one account → no account part), card, note', async () => {
  page.run(`_openMailDetail('work', '42')`)
  await tick(); await tick()
  let c = ctx()
  expect(c.record).toEqual({ type: 'mail', id: '42', title: 'Offer' })
  expect(c.details).toEqual(['mail folder INBOX'])
  expect(c.url).toBe('http://localhost/today?mail=work&folder=INBOX&mid=%3Cm1%40x%3E')

  page.run(`_openCardDetail('jobs', { id: 'id-0a1b2c3d4e5f', text: 'Call Anna' })`)
  c = ctx()
  expect(c.record).toEqual({ type: 'card', id: 'id-0a1b2c3d4e5f', title: 'Call Anna' })
  expect(c.board).toBe('jobs')
  expect(c.url).toBe('http://localhost/board/jobs#card:id-0a1b2c3d4e5f')

  page.run(`_openNoteDetail('jobs', 'n1')`)
  for (let i = 0; i < 5; i++) await tick()
  c = ctx()
  expect(c.record).toBeUndefined()
  expect(c.note).toBe('Ideas (n1)')
  expect(c.url).toBe('http://localhost/board/jobs#note:n1')
})

test('CBH-4 event edit dialog wins over the detail dialog below it; scope is named', () => {
  page.run(`_openEventDetail('cal1', 'ev-3', '', { uid: 'ev-3', title: 'Standup', start: '2026-12-28T08:00:00Z', _accountId: 'cal1' })`)
  page.run(`_calModalItem = { type: 'event', accountId: 'cal1', id: 'ev-3', title: 'Standup', start: '2026-12-28T08:00:00Z', scope: 'series' };
            document.getElementById('calEventModal').setAttribute('open', '')`)
  const c = ctx()
  expect(c.record).toEqual({ type: 'event', id: 'ev-3', title: 'Standup' })
  expect(c.details).toContain('editing the entire series')
  page.run(`document.getElementById('calEventModal').removeAttribute('open')`)
  expect(ctx().details).not.toContain('editing the entire series')
})

test('CBH-5 calendar view with an event opened: area Calendar + the event', () => {
  page.run(`document.getElementById('dashboard').style.display = ''; document.getElementById('calView').style.display = ''`)   // Today page (no login here) + calendar overlay
  page.run(`_openEventDetail('cal1', 'ev-4', '', { uid: 'ev-4', title: 'Review', start: '2026-12-29T10:00:00Z', _accountId: 'cal1' })`)
  const c = ctx()
  expect(c.area).toBe('Today › Calendar')
  expect(c.record).toEqual({ type: 'event', id: 'ev-4', title: 'Review' })
})
