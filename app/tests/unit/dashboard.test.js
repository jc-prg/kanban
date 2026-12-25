'use strict'
/**
 * Dashboard unit tests — DU-1 … DU-13
 *
 * Tests the pure password-utility functions exported from routes/dashboard.js
 * without starting the HTTP server or touching CouchDB, plus the pure frontend
 * helper _calSeriesDates (DU-11 … DU-13) and the invitation helpers _mailIsIcs / _mailIcsPrefill (DU-14, DU-15), extracted from frontend/dashboard.js.
 */

vi.spyOn(console, 'log').mockImplementation(() => {})

const path = require('path')

// Stub global-db and db before requiring the route so no real connections fire
const GLOBAL_DB_MODULE = path.resolve(__dirname, '../../backend/global-db.js')
if (!require.cache[GLOBAL_DB_MODULE]) {
  require.cache[GLOBAL_DB_MODULE] = {
    id: GLOBAL_DB_MODULE, filename: GLOBAL_DB_MODULE, loaded: true,
    exports: {
      getDashboardConfig:  async () => ({ mailAccounts: [], cardSources: [], calendarAccounts: [], autoRefreshMs: 0 }),
      saveDashboardConfig: async () => {},
      initGlobalDb:        async () => {},
      getGlobalDb:         () => ({}),
    },
    children: [], paths: [],
  }
}

const { stripPasswords, mergePasswords } = require('../../backend/routes/dashboard')
const { filterEvents } = require('../../features/calendar/backend/calendar')

// ---------------------------------------------------------------------------
// stripPasswords
// ---------------------------------------------------------------------------

test('DU-1 stripPasswords — mail password removed; hasPassword:true added', () => {
  const cfg = {
    mailAccounts:     [{ id: 'ma-1', label: 'work', password: 'secret' }],
    calendarAccounts: [],
    cardSources:      [],
    autoRefreshMs:    0,
  }
  const result = stripPasswords(cfg)
  expect(result.mailAccounts[0].password).toBeUndefined()
  expect(result.mailAccounts[0].hasPassword).toBe(true)
  expect(result.mailAccounts[0].label).toBe('work')
})

test('DU-2 stripPasswords — account with no password; hasPassword:false', () => {
  const cfg = {
    mailAccounts:     [{ id: 'ma-1', label: 'work' }],
    calendarAccounts: [{ id: 'ca-1', label: 'cal' }],
    cardSources:      [],
    autoRefreshMs:    0,
  }
  const result = stripPasswords(cfg)
  expect(result.mailAccounts[0].hasPassword).toBe(false)
  expect(result.calendarAccounts[0].hasPassword).toBe(false)
})

// ---------------------------------------------------------------------------
// mergePasswords
// ---------------------------------------------------------------------------

test('DU-3 mergePasswords — incoming account missing password field → keeps stored password', () => {
  const stored   = { mailAccounts: [{ id: 'ma-1', password: 'original' }], calendarAccounts: [], cardSources: [], autoRefreshMs: 0 }
  const incoming = { mailAccounts: [{ id: 'ma-1', label: 'updated' }],     calendarAccounts: [], cardSources: [], autoRefreshMs: 0 }
  const result   = mergePasswords(stored, incoming)
  expect(result.mailAccounts[0].password).toBe('original')
  expect(result.mailAccounts[0].label).toBe('updated')
})

test('DU-4 mergePasswords — incoming account has new non-empty password → new password used', () => {
  const stored   = { mailAccounts: [{ id: 'ma-1', password: 'old' }], calendarAccounts: [], cardSources: [], autoRefreshMs: 0 }
  const incoming = { mailAccounts: [{ id: 'ma-1', password: 'new' }], calendarAccounts: [], cardSources: [], autoRefreshMs: 0 }
  const result   = mergePasswords(stored, incoming)
  expect(result.mailAccounts[0].password).toBe('new')
})

// ---------------------------------------------------------------------------
// filterEvents — DU-5 … DU-10
// ---------------------------------------------------------------------------

// Fixed reference date: 2026-07-01 UTC (avoids flakiness)
const REF = new Date('2026-07-01T00:00:00Z')

function ev(uid, startIso, endIso, allDay = false) {
  return { uid, title: uid, start: startIso, end: endIso, allDay }
}

test('DU-5 filterEvents — event starts tomorrow, lookahead 7 → included', () => {
  const e = ev('e1', '2026-07-02T09:00:00Z', '2026-07-02T10:00:00Z')
  expect(filterEvents([e], 7, REF)).toHaveLength(1)
})

test('DU-6 filterEvents — event starts 8 days from now, lookahead 7 → excluded', () => {
  const e = ev('e2', '2026-07-09T09:00:00Z', '2026-07-09T10:00:00Z')
  expect(filterEvents([e], 7, REF)).toHaveLength(0)
})

test('DU-7 filterEvents — all-day event (DATE) within window → included', () => {
  // All-day on 2026-07-03; DTEND (exclusive) = 2026-07-04
  const e = ev('e3', '2026-07-03', '2026-07-04', true)
  expect(filterEvents([e], 7, REF)).toHaveLength(1)
})

test('DU-8 filterEvents — multi-day event starts before today, ends within window → included', () => {
  const e = ev('e4', '2026-06-30T08:00:00Z', '2026-07-04T18:00:00Z')
  expect(filterEvents([e], 7, REF)).toHaveLength(1)
})

test('DU-9 filterEvents — event started yesterday, ended yesterday → excluded', () => {
  const e = ev('e5', '2026-06-30T09:00:00Z', '2026-06-30T10:00:00Z')
  expect(filterEvents([e], 7, REF)).toHaveLength(0)
})

test('DU-10 filterEvents — empty events array → returns []', () => {
  expect(filterEvents([], 7, REF)).toEqual([])
})

// ---------------------------------------------------------------------------
// _calSeriesDates (frontend dashboard.js) — "Edit entire series" prefills the series start
// ---------------------------------------------------------------------------

const _dashSrc = require('fs').readFileSync(path.resolve(__dirname, '../../frontend/dashboard.js'), 'utf8')
const _calSeriesDates = new Function(`${_dashSrc.match(/function _calSeriesDates\(ev\) \{[\s\S]*?\n\}/)[0]}; return _calSeriesDates;`)()

test('DU-11 _calSeriesDates — timed occurrence → series start with the occurrence duration', () => {
  const r = _calSeriesDates({
    start: '2026-11-12T08:00:00.000Z', end: '2026-11-12T09:30:00.000Z',
    seriesStart: '2026-10-01T08:00:00.000Z', allDay: false,
  })
  expect(r).toEqual({ start: '2026-10-01T08:00:00.000Z', end: '2026-10-01T09:30:00.000Z' })
})

test('DU-12 _calSeriesDates — all-day occurrence → series start date, same day span', () => {
  const r = _calSeriesDates({ start: '2026-11-12', end: '2026-11-14', seriesStart: '2026-10-01', allDay: true })
  expect(r).toEqual({ start: '2026-10-01', end: '2026-10-03' })
})

test('DU-13 _calSeriesDates — no seriesStart → occurrence dates unchanged', () => {
  const ev = { start: '2026-11-12T08:00:00.000Z', end: '2026-11-12T09:00:00.000Z' }
  expect(_calSeriesDates(ev)).toEqual({ start: ev.start, end: ev.end })
})

// All-day end dates in the event dialog (frontend dashboard.js): stored exclusive, shown as the last day
const _adEnd = new Function(`${_dashSrc.match(/function _calYmdAddDays\(ymd, n\) \{[\s\S]*?\n\}/)[0]};
  ${_dashSrc.match(/function _calAllDayEndShown\(startYmd, endYmd\) \{[\s\S]*?\n\}/)[0]};
  ${_dashSrc.match(/function _calAllDayEndStored\(shownEndYmd\) \{.*\}/)[0]}; return { _calYmdAddDays, _calAllDayEndShown, _calAllDayEndStored };`)()

test('DU-18 all-day end — dialog shows end − 1 day (never before the start), saves shown end + 1 day; month / year / DST edges', () => {
  expect(_adEnd._calAllDayEndShown('2026-12-27', '2026-12-30')).toBe('2026-12-29')
  expect(_adEnd._calAllDayEndStored('2026-12-29')).toBe('2026-12-30')
  expect(_adEnd._calAllDayEndShown('2026-12-27', '2026-12-28')).toBe('2026-12-27')   // one day
  expect(_adEnd._calAllDayEndShown('2026-12-27', '2026-12-27')).toBe('2026-12-27')   // zero-length (old dialog saves)
  expect(_adEnd._calAllDayEndShown('2026-12-27', null)).toBe('2026-12-27')
  expect(_adEnd._calAllDayEndShown('2026-12-31', '2027-01-01')).toBe('2026-12-31')
  expect(_adEnd._calAllDayEndStored('2026-12-31')).toBe('2027-01-01')
  expect(_adEnd._calAllDayEndStored('2028-02-28')).toBe('2028-02-29')
  expect(_adEnd._calYmdAddDays('2026-03-29', -1)).toBe('2026-03-28')   // DST change in Europe
  expect(_adEnd._calYmdAddDays('2026-10-25T00:00:00', 1)).toBe('2026-10-26')
  // round trip: shown → stored → shown
  expect(_adEnd._calAllDayEndShown('2026-12-27', _adEnd._calAllDayEndStored('2026-12-29'))).toBe('2026-12-29')
})

// _mailIcsPrefill / _mailIsIcs (frontend dashboard.js) — "Add to calendar" for invitations
const _ics = new Function(`${_dashSrc.match(/function _mailIsIcs\(att\) \{[\s\S]*?\n\}/)[0]};
  ${_dashSrc.match(/function _mailIcsPrefill\(ev\) \{[\s\S]*?\n\}/)[0]}; return { _mailIsIcs, _mailIcsPrefill };`)()

test('DU-14 _mailIsIcs — calendar MIME types or .ics-like names', () => {
  expect(_ics._mailIsIcs({ type: 'text/calendar', name: 'invite.ics' })).toBe(true)
  expect(_ics._mailIsIcs({ type: 'application/octet-stream', name: 'Meeting.ICS' })).toBe(true)
  expect(_ics._mailIsIcs({ type: 'application/ics', name: 'x' })).toBe(true)
  expect(_ics._mailIsIcs({ type: 'application/pdf', name: 'ics.pdf' })).toBe(false)
})

test('DU-15 _mailIcsPrefill — timed → local Dates, all-day keeps days (end exclusive), defaults for a missing end, organizer appended', () => {
  const t = _ics._mailIcsPrefill({ title: 'Kick-off', start: '2026-11-20T09:00:00.000Z', end: '2026-11-20T10:30:00.000Z', allDay: false,
    location: 'Room 4', description: 'Agenda', organizer: 'jane@ex.com', rruleStr: 'FREQ=WEEKLY;COUNT=3' })
  expect(t.start.toISOString()).toBe('2026-11-20T09:00:00.000Z')
  expect(t.end.toISOString()).toBe('2026-11-20T10:30:00.000Z')
  expect(t).toMatchObject({ title: 'Kick-off', allDay: false, location: 'Room 4', description: 'Agenda\n\nOrganizer: jane@ex.com',
    rrule: 'FREQ=WEEKLY;COUNT=3', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })

  const a = _ics._mailIcsPrefill({ title: 'Fair', start: '2026-12-01', end: '2026-12-03', allDay: true })
  expect([a.start, a.end].map(d => [d.getFullYear(), d.getMonth() + 1, d.getDate()])).toEqual([[2026, 12, 1], [2026, 12, 3]])
  expect(a.description).toBe('')

  expect(_ics._mailIcsPrefill({ start: '2026-12-01', allDay: true }).end.getDate()).toBe(2)
  const noEnd = _ics._mailIcsPrefill({ start: '2026-11-20T09:00:00.000Z', end: null })
  expect(noEnd.end.getTime() - noEnd.start.getTime()).toBe(3600000)
})

const _mailBgKeep = new Function(`${_dashSrc.match(/function _mailBgKeep\(css, share = 0\) \{[\s\S]*?\n\}/)[0]}; return _mailBgKeep;`)()

test('DU-16 _mailBgKeep — dark mail body keeps every non-white background of boxes (light tints too), not page backgrounds (≥ half the mail)', () => {
  for (const c of ['rgb(37, 99, 235)', 'rgb(254, 243, 199)', 'rgb(0, 0, 0)', 'rgb(51, 51, 51)', 'rgba(220, 38, 38, 0.5)', 'rgb(16 185 129 / 80%)',
                   'rgb(230, 230, 230)', 'rgb(230, 220, 220)', 'rgb(204, 204, 204)']) expect([c, _mailBgKeep(c, 0.1)]).toEqual([c, true])
  for (const c of ['rgb(255, 255, 255)', 'rgb(245, 245, 245)', 'rgba(0, 0, 0, 0)', 'transparent', '', 'rgba(37, 99, 235, 0.05)']) expect([c, _mailBgKeep(c, 0.1)]).toEqual([c, false])
  // Page background: a grey frame around the whole mail turns dark
  expect(_mailBgKeep('rgb(238, 238, 238)', 0.5)).toBe(false)
  expect(_mailBgKeep('rgb(37, 99, 235)', 0.9)).toBe(false)
  expect(_mailBgKeep('rgb(238, 238, 238)')).toBe(true)
})

const _calEventCardPrefill = new Function(`
  const _calEventWhen = () => 'when';
  const _ymdLocal = d => d.toISOString().slice(0, 10);
  const safeLink = u => /^https?:\\/\\//i.test(u) ? u : '';
  ${require('fs').readFileSync(path.resolve(__dirname, '../../frontend/today-route.js'), 'utf8').match(/const _RT_ONLINE_RE = [^\n]+\nfunction _rtIsOnline\(location\) \{[\s\S]*?\n\}/)[0]}
  ${_dashSrc.match(/function _calEventCardPrefill\(accountId, ev\) \{[\s\S]*?\n\}/)[0]}
  return _calEventCardPrefill;`)()

test('DU-17 _calEventCardPrefill — a place becomes the card location; links / online meetings do not', () => {
  const ev = { uid: 'u1', title: 'Visit', allDay: true, start: '2026-12-08', end: '2026-12-09' }
  expect(_calEventCardPrefill('ca-1', { ...ev, location: 'Domkloster 4,\n Köln' })).toMatchObject({ location: 'Domkloster 4, Köln', link: '' })
  expect(_calEventCardPrefill('ca-1', { ...ev, location: 'https://teams.microsoft.com/l/x' })).toMatchObject({ location: '', link: 'https://teams.microsoft.com/l/x' })
  expect(_calEventCardPrefill('ca-1', { ...ev, location: 'Microsoft Teams Meeting' }).location).toBe('')
  expect(_calEventCardPrefill('ca-1', ev).location).toBe('')
})
