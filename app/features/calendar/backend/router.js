'use strict';
/** Calendar routes `/api/dashboard/calendar*` (CalDAV / iCal via calendar.js). Non-GET routes clear the event cache. */
const express = require('express');
const router  = express.Router();
const { writeRateLimit } = require('../../../backend/auth');
const { getDashboardConfig, getCalAccount } = require('../../../backend/global-db');
const { withHandler } = require('../../../backend/db');
const { fetchCalendarAccount, fetchRawEvents, testCalendarAccount, clearCalendarEventCache, buildIcs, fetchRawIcs, patchMasterIcs, buildOccurrenceOverrideIcs, buildDeleteOccurrenceIcs, addCardRefIcs, resolveEventUrl, hrefToUrl } = require('./calendar');
const { validateCalendarEvent, validateCalendarCardLink, schemaError } = require('../../../backend/schemas');
const { withTimeout, validateTz } = require('../../../backend/account-helpers');

/** Build CalDAV Authorization header from account credentials. */
function _calHeaders(account) {
  const headers = {};
  if (account.user && account.password) {
    headers['Authorization'] = 'Basic ' + Buffer.from(`${account.user}:${account.password}`).toString('base64');
  }
  return headers;
}

// ---- Calendar routes ----

// Writes through the app drop the account's cached events (the change tag would catch them too,
// but not on servers that update it lazily)
router.use('/dashboard/calendar/:accountId', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') clearCalendarEventCache(req.params.accountId);
  next();
});

// GET /api/dashboard/calendar — fetch all configured calendar accounts (aggregated)
router.get('/dashboard/calendar', withHandler(async (req, res) => {
  const config   = await getDashboardConfig();
  const accounts = config.calendarAccounts || [];

  const settled = await Promise.allSettled(
    accounts.map(acc => withTimeout(fetchCalendarAccount(acc)))
  );

  const result = accounts.map((acc, i) => {
    const r = settled[i];
    const base = { accountId: acc.id, label: acc.label, type: acc.type || 'caldav', color: acc.color || null, webInterfaceUrl: acc.webInterfaceUrl || null };
    if (r.status === 'fulfilled') return { ...base, ...r.value };
    return { ...base, events: [], error: r.reason?.message || 'Unknown error' };
  });

  res.json(result);
}));

// GET /api/dashboard/calendar/:accountId — fetch one account's events
// Supports ?days=n (lookahead from today) or ?from=YYYY-MM-DD&to=YYYY-MM-DD (explicit range, `to` exclusive)
const CAL_RANGE_MAX_DAYS = 62;
const _ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
router.get('/dashboard/calendar/:accountId', withHandler(async (req, res) => {
  const account = await getCalAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  let opts = {};
  const { from, to } = req.query;
  if (from !== undefined || to !== undefined) {
    if (typeof from !== 'string' || typeof to !== 'string' || !_ISO_DAY.test(from) || !_ISO_DAY.test(to)) {
      return res.status(400).json({ error: 'from and to must both be YYYY-MM-DD' });
    }
    const rangeStart = new Date(`${from}T00:00:00Z`);
    const rangeEnd   = new Date(`${to}T00:00:00Z`);
    if (isNaN(rangeStart) || isNaN(rangeEnd) || rangeEnd <= rangeStart) {
      return res.status(400).json({ error: 'to must be after from' });
    }
    if (rangeEnd - rangeStart > CAL_RANGE_MAX_DAYS * 86_400_000) {
      return res.status(400).json({ error: `Range must not exceed ${CAL_RANGE_MAX_DAYS} days` });
    }
    opts = { rangeStart, rangeEnd, fresh: req.query.fresh === '1' };   // fresh: manual refresh, skip the 60 s window
    const result = await fetchCalendarAccount(account, opts);
    return res.json({ type: account.type || 'caldav', ...result });
  }

  // Optional ?days=n override — clamped to [1, 365]; non-numeric → use account default
  const daysParam = parseInt(req.query.days, 10);
  opts.fresh = req.query.fresh === '1';
  if (!isNaN(daysParam)) opts.lookaheadDays = Math.min(365, Math.max(1, daysParam));

  const result = await fetchCalendarAccount(account, opts);
  res.json({ type: account.type || 'caldav', ...result });
}));

// GET /api/dashboard/calendar/:accountId/event/:uid — fetch one event's full fields
router.get('/dashboard/calendar/:accountId/event/:uid', withHandler(async (req, res) => {
  const account = await getCalAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  const uid = req.params.uid;
  // CalDAV: ask for this UID only; whole calendar only for iCal URLs or servers that ignore the filter
  let event = null;
  if ((account.type || 'caldav') !== 'ical-url') {
    const r = await fetchRawEvents(account, undefined, { uid }).catch(() => null);
    event = r?.events.find(e => e.uid === uid) || null;
  }
  if (!event) {
    const { events, error } = await fetchRawEvents(account).catch(err => ({ events: [], error: err.message }));
    if (error) return res.status(502).json({ error });
    event = events.find(e => e.uid === uid);
  }
  if (!event) return res.status(404).json({ error: 'Event not found' });
  res.json(event);
}));

// POST /api/dashboard/calendar/:accountId/events — create a new event
router.post('/dashboard/calendar/:accountId/events', writeRateLimit, async (req, res) => {
  try {
    const account = await getCalAccount(req.params.accountId);
    if (!account) return res.status(404).json({ error: 'Account not found' });
    if (account.type === 'ical-url') return res.status(400).json({ error: 'iCal-URL accounts are read-only' });

    if (!validateCalendarEvent(req.body)) {
      return res.status(400).json({ error: schemaError(validateCalendarEvent) });
    }
    const { start, end, timezone, allDay } = req.body;
    if (new Date(end) < new Date(start)) return res.status(400).json({ error: 'end must be >= start' });
    if (!allDay && timezone) {
      const tzErr = validateTz(timezone);
      if (tzErr) return res.status(400).json({ error: tzErr });
    }

    const { ics, uid } = buildIcs(req.body);
    const headers = _calHeaders(account);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const eventUrl = await resolveEventUrl(account, uid, headers, controller.signal);
      const r = await fetch(eventUrl, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*' },
        body:   ics,
        signal: controller.signal,
      });
      if (r.status === 201 || r.status === 204) return res.json({ ok: true, uid });
      const detail = await r.text().catch(() => '');
      return res.status(502).json({ error: `CalDAV error (HTTP ${r.status})`, detail });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err.name === 'AbortError') return res.status(502).json({ error: 'CalDAV request timed out' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/dashboard/calendar/:accountId/event/:uid — update an existing event
// Body may include editScope: 'occurrence'|'series' for recurring event editing.
// For 'occurrence': occurrenceDate (ISO) is required — fetches raw ICS and injects an exception VEVENT.
// For 'series': fetches raw ICS and patches master VEVENT fields.
// Without editScope: rebuilds from scratch (existing behaviour for non-recurring events).
router.put('/dashboard/calendar/:accountId/event/:uid', writeRateLimit, async (req, res) => {
  try {
    const account = await getCalAccount(req.params.accountId);
    if (!account) return res.status(404).json({ error: 'Account not found' });
    if (account.type === 'ical-url') return res.status(400).json({ error: 'iCal-URL accounts are read-only' });

    if (!validateCalendarEvent(req.body)) {
      return res.status(400).json({ error: schemaError(validateCalendarEvent) });
    }
    const { start, end, timezone, allDay, etag, href, editScope, occurrenceDate } = req.body;
    if (new Date(end) < new Date(start)) return res.status(400).json({ error: 'end must be >= start' });
    if (!allDay && timezone) {
      const tzErr = validateTz(timezone);
      if (tzErr) return res.status(400).json({ error: tzErr });
    }

    const uid     = req.params.uid;
    const headers = _calHeaders(account);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      let ics, eventUrl;

      if (editScope === 'occurrence' || editScope === 'series') {
        // Fetch current raw ICS, then build modified version
        if (editScope === 'occurrence' && !occurrenceDate) {
          return res.status(400).json({ error: 'occurrenceDate is required for occurrence edits' });
        }
        const raw = await fetchRawIcs(account, uid, href, 10_000);
        eventUrl = raw.url;
        ics = editScope === 'occurrence'
          ? buildOccurrenceOverrideIcs(raw.ics, occurrenceDate, req.body)
          : patchMasterIcs(raw.ics, req.body);
      } else {
        // Rebuild from scratch (non-recurring event)
        ({ ics } = buildIcs(req.body, uid));
        eventUrl = hrefToUrl(account, href) || await resolveEventUrl(account, uid, headers, controller.signal);
      }

      const putHeaders = { ...headers, 'Content-Type': 'text/calendar; charset=utf-8' };
      if (etag) putHeaders['If-Match'] = etag;
      const r = await fetch(eventUrl, { method: 'PUT', headers: putHeaders, body: ics, signal: controller.signal });
      if (r.status === 204 || r.status === 201) return res.json({ ok: true });
      if (r.status === 412) return res.status(409).json({ error: 'Event was modified by someone else — please reload.' });
      const detail = await r.text().catch(() => '');
      return res.status(502).json({ error: `CalDAV error (HTTP ${r.status})`, detail });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err.name === 'AbortError') return res.status(502).json({ error: 'CalDAV request timed out' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/dashboard/calendar/:accountId/event/:uid/cards — link a kanban card to the event.
// Body: { board, cardId, href? }. Adds a hidden X-JC-KANBAN-CARD property to the stored ICS
// (all other properties kept). Retries once when the event changed in between (HTTP 412).
router.post('/dashboard/calendar/:accountId/event/:uid/cards', writeRateLimit, async (req, res) => {
  try {
    const account = await getCalAccount(req.params.accountId);
    if (!account) return res.status(404).json({ error: 'Account not found' });
    if (account.type === 'ical-url') return res.status(400).json({ error: 'iCal-URL accounts are read-only' });
    if (!validateCalendarCardLink(req.body)) {
      return res.status(400).json({ error: schemaError(validateCalendarCardLink) });
    }
    const { board, cardId, href } = req.body;
    const headers = _calHeaders(account);

    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await fetchRawIcs(account, req.params.uid, href || null, 10_000);
      const ics = addCardRefIcs(raw.ics, board, cardId);
      if (!ics) return res.json({ ok: true, unchanged: true });
      const putHeaders = { ...headers, 'Content-Type': 'text/calendar; charset=utf-8' };
      if (raw.etag) putHeaders['If-Match'] = raw.etag;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const r = await fetch(raw.url, { method: 'PUT', headers: putHeaders, body: ics, signal: controller.signal });
        if (r.status === 204 || r.status === 201 || r.status === 200) return res.json({ ok: true });
        if (r.status === 412 && attempt === 0) continue;
        if (r.status === 412) return res.status(409).json({ error: 'Event was modified by someone else — please reload.' });
        const detail = await r.text().catch(() => '');
        return res.status(502).json({ error: `CalDAV error (HTTP ${r.status})`, detail });
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return res.status(502).json({ error: 'CalDAV request timed out' });
    res.status(502).json({ error: err.message });
  }
});

// DELETE /api/dashboard/calendar/:accountId/event/:uid — delete an event
// ?editScope=occurrence&occurrenceDate=<ISO> → adds EXDATE to master (removes one occurrence).
// Without editScope → deletes the entire event resource.
router.delete('/dashboard/calendar/:accountId/event/:uid', writeRateLimit, async (req, res) => {
  try {
    const account = await getCalAccount(req.params.accountId);
    if (!account) return res.status(404).json({ error: 'Account not found' });
    if (account.type === 'ical-url') return res.status(400).json({ error: 'iCal-URL accounts are read-only' });

    const uid            = req.params.uid;
    const etag           = req.headers['if-match'] || null;
    const href           = req.query.href || null;
    const editScope      = req.query.editScope || null;
    const occurrenceDate = req.query.occurrenceDate || null;
    const headers        = _calHeaders(account);
    const controller     = new AbortController();
    const timer          = setTimeout(() => controller.abort(), 10_000);
    try {
      if (editScope === 'occurrence') {
        if (!occurrenceDate) return res.status(400).json({ error: 'occurrenceDate is required' });
        // Fetch current ICS, add EXDATE, PUT back
        const raw = await fetchRawIcs(account, uid, href, 10_000);
        const newIcs = buildDeleteOccurrenceIcs(raw.ics, occurrenceDate);
        const putHeaders = { ...headers, 'Content-Type': 'text/calendar; charset=utf-8' };
        if (etag) putHeaders['If-Match'] = etag;
        const r = await fetch(raw.url, { method: 'PUT', headers: putHeaders, body: newIcs, signal: controller.signal });
        if (r.status === 204 || r.status === 201) return res.json({ ok: true });
        if (r.status === 412) return res.status(409).json({ error: 'Event was modified — please reload.' });
        const detail = await r.text().catch(() => '');
        return res.status(502).json({ error: `CalDAV error (HTTP ${r.status})`, detail });
      }

      // Delete entire event resource
      const eventUrl = hrefToUrl(account, href) || await resolveEventUrl(account, uid, headers, controller.signal);
      const delHeaders = { ...headers };
      if (etag) delHeaders['If-Match'] = etag;
      const r = await fetch(eventUrl, { method: 'DELETE', headers: delHeaders, signal: controller.signal });
      if (r.status === 204 || r.status === 200) return res.json({ ok: true });
      if (r.status === 404) return res.status(404).json({ error: 'Event not found (already deleted?)' });
      if (r.status === 412) return res.status(409).json({ error: 'Event was modified — please reload.' });
      const detail = await r.text().catch(() => '');
      return res.status(502).json({ error: `CalDAV error (HTTP ${r.status})`, detail });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err.name === 'AbortError') return res.status(502).json({ error: 'CalDAV request timed out' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/dashboard/calendar/:accountId/test — test connectivity
router.post('/dashboard/calendar/:accountId/test', withHandler(async (req, res) => {
  const account = await getCalAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  const result = await testCalendarAccount(account);
  res.json(result);
}));

module.exports = router;
