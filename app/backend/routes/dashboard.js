'use strict';
/**
 * Accounts config shared by mail and calendar (`/dashboard/config`: mail + calendar accounts, passwords stripped on
 * GET / kept on PUT) and `/dashboard/recent` (recently edited cards / notes). Mail routes: features/mail,
 * calendar routes: features/calendar.
 */
const express = require('express');
const router  = express.Router();
const { writeRateLimit } = require('../auth');
const { getDashboardConfig, saveDashboardConfig } = require('../global-db');
const { getCouch, withHandler } = require('../db');
const { DB_PREFIX, DOC_ID, NOTES_DOC_ID } = require('../config');
const { cachedGet, sharedDbList } = require('../shared-reads');
const { clearCalendarUrlCache, clearCalendarEventCache } = require('../../features/calendar/backend/calendar');
const { invalidateMailSummary, closeMailPool } = require('../../features/mail/backend/mail');
const { validateTz } = require('../account-helpers');

// ---- Password utilities (also exported for unit tests) ----

function stripPasswords(config) {
  return {
    ...config,
    mailAccounts: (config.mailAccounts || []).map(({ password, ...a }) => {
      const out = { ...a, hasPassword: !!password };
      if (a.smtp) {
        const { password: smtpPassword, ...smtp } = a.smtp;
        out.smtp = { ...smtp, hasPassword: !!smtpPassword };
      }
      return out;
    }),
    calendarAccounts: (config.calendarAccounts || []).map(({ password, ...a }) => ({
      ...a,
      hasPassword: !!password,
    })),
  };
}

function mergePasswords(stored, incoming) {
  function mergeList(storedList, incomingList) {
    return (incomingList || []).map(acc => {
      const storedAcc = (storedList || []).find(s => s.id === acc.id);
      let out = acc;
      if (storedAcc && (!('password' in acc) || acc.password === '')) {
        out = { ...out, password: storedAcc.password || '' };
      }
      // Mail accounts: same rule for the nested SMTP password
      if (acc.smtp && storedAcc?.smtp?.password && (!('password' in acc.smtp) || acc.smtp.password === '')) {
        out = { ...out, smtp: { ...acc.smtp, password: storedAcc.smtp.password } };
      }
      if (out.smtp) {
        const { hasPassword, ...smtp } = out.smtp;
        out = { ...out, smtp };
      }
      return out;
    });
  }
  const merged = {
    ...incoming,
    mailAccounts:     mergeList(stored.mailAccounts,     incoming.mailAccounts),
    calendarAccounts: mergeList(stored.calendarAccounts, incoming.calendarAccounts),
  };
  // Preserve defaultTimezone if not explicitly included in the incoming body
  if (!('defaultTimezone' in incoming) && stored.defaultTimezone !== undefined) {
    merged.defaultTimezone = stored.defaultTimezone;
  }
  return merged;
}

// ---- Helpers ----

function _flattenPages(items) {
  const pages = [];
  for (const item of (items || [])) {
    if (item.type === 'page') pages.push(item);
    else if (item.type === 'folder') pages.push(..._flattenPages(item.children));
  }
  return pages;
}

function _cardLastEdited(card) {
  let best = card.created || '';
  if (card.doneAt && card.doneAt > best) best = card.doneAt;
  const moves = card.moves;
  if (moves?.length) { const at = moves[moves.length - 1].at; if (at > best) best = at; }
  return best;
}

// ---- Routes ----

// Settings of the removed Focus view — dropped from stored configs on read and write
const FOCUS_ONLY_KEYS = ['cardSources', 'cardGrouped', 'calendarGrouped', 'autoRefreshMs', 'recentLimit',
  'panelBoards', 'panelCards', 'panelMail', 'panelCalendar'];
function _withoutFocusKeys(config) {
  const out = { ...config };
  for (const k of FOCUS_ONLY_KEYS) delete out[k];
  return out;
}

// GET /api/dashboard/accounts — account ids + labels only (no hosts, users or credentials); open to access keys,
// filtered to the mail / calendar rights of the key (the .env key / session see both)
router.get('/dashboard/accounts', withHandler(async (req, res) => {
  const scopes = req.apiKey ? req.apiKey.scopes || [] : ['mail', 'calendar'];
  const cfg = await getDashboardConfig();
  res.json({
    mail: scopes.includes('mail') ? (cfg.mailAccounts || []).map(a => ({ id: a.id, label: a.label || a.email || a.id })) : [],
    calendar: scopes.includes('calendar') ? (cfg.calendarAccounts || []).map(a => ({ id: a.id, label: a.label || a.id, type: a.type || 'caldav' })) : [],
  });
}));

router.get('/dashboard/config', withHandler(async (req, res) => {
  const config = await getDashboardConfig();
  res.json(stripPasswords(_withoutFocusKeys(config)));
}));

router.get('/dashboard/recent', withHandler(async (req, res) => {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const couch = getCouch();
  const allDbs = await sharedDbList(couch);
  const boardNames = allDbs.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));
  const items = [];
  await Promise.allSettled(boardNames.map(async board => {
    const [boardRes, notesRes] = await Promise.allSettled([cachedGet(couch, DB_PREFIX + board, DOC_ID), cachedGet(couch, DB_PREFIX + board, NOTES_DOC_ID)]);
    if (boardRes.status === 'fulfilled') {
      const doc = boardRes.value;
      if (!doc.settings?.archived) {
        for (const col of doc.columns || []) {
          for (const card of col.cards || []) {
            if ((card.text || '').startsWith('#')) continue;
            items.push({ type: 'card', id: card.id, title: card.text || '', board, context: col.title, at: _cardLastEdited(card), color: card.color || '' });
          }
        }
      }
    }
    if (notesRes.status === 'fulfilled') {
      for (const page of _flattenPages(notesRes.value.items)) {
        if (!page.lastModified) continue;
        items.push({ type: 'note', id: page.id, title: page.title || '', board, context: 'notes', at: page.lastModified });
      }
    }
  }));
  items.sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0));
  res.json(items.slice(0, limit));
}));

router.put('/dashboard/config', writeRateLimit, withHandler(async (req, res) => {
  // Validate defaultTimezone if explicitly provided
  const tz = req.body.defaultTimezone;
  if (tz !== undefined && tz !== '') {
    const tzErr = validateTz(tz);
    if (tzErr) return res.status(400).json({ error: tzErr });
  }

  const stored = await getDashboardConfig();
  const merged = _withoutFocusKeys(mergePasswords(stored, req.body));

  // Clear defaultTimezone if explicitly set to empty string
  if (tz === '') delete merged.defaultTimezone;

  await saveDashboardConfig(merged);
  clearCalendarUrlCache();
  clearCalendarEventCache();
  invalidateMailSummary();
  closeMailPool();
  res.json({ ok: true });
}));

// Attach helpers for unit tests
router.stripPasswords = stripPasswords;
router.mergePasswords  = mergePasswords;

module.exports = router;
