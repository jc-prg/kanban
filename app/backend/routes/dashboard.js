'use strict';
const express = require('express');
const multer  = require('multer');
const router  = express.Router();
const { writeRateLimit, mailDraftRateLimit, mailSendRateLimit } = require('../auth');
const { getDashboardConfig, saveDashboardConfig, getMailAccount, getCalAccount, getRecentFolders, addRecentFolder,
        getMailCardLinks, addMailCardLink, getTrustedSenders, setTrustedSender,
        getHiddenFolders, setHiddenFolders } = require('../global-db');
const { getCouch, withHandler }                   = require('../db');
const { DB_PREFIX, DOC_ID, NOTES_DOC_ID }         = require('../config');
const { cachedGet, sharedDbList } = require('../shared-reads');
const { fetchCalendarAccount, fetchRawEvents, testCalendarAccount, clearCalendarUrlCache, clearCalendarEventCache,
        buildIcs, fetchRawIcs, patchMasterIcs, buildOccurrenceOverrideIcs, buildDeleteOccurrenceIcs,
        addCardRefIcs, resolveEventUrl, hrefToUrl, parseEvents } = require('../dashboard/calendar');
const { decodeText } = require('../charset');
const { validateCalendarEvent, validateCalendarCardLink, validateMailCardLink, validateMailSend, validateMailDraft, validMailFolderPath, schemaError } = require('../schemas');
const { fetchMailAccount, invalidateMailSummary, closeMailPool, fetchMailMessage, fetchMessageId, findMailByMessageId, fetchMailSource, fetchMailAttachment, fetchMailAttachments, fetchFolderMessages, fetchFolderSize, fetchMailboxSize, fetchThread, MAIL_SORTS, testMailAccount,
        listMailFolders, createMailFolder, deleteMailFolder, renameMailFolder, emptyMailFolder,
        markMailMessage, flagMailMessage, MAIL_FLAG_COLORS, markFolderRead, findDuplicateMessages, moveMailMessage, deleteMailMessage, sendMail, saveDraft, deleteDraft, findDrafts } = require('../dashboard/mail');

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

/** Build CalDAV Authorization header from account credentials. */
function _calHeaders(account) {
  const headers = {};
  if (account.user && account.password) {
    headers['Authorization'] = 'Basic ' + Buffer.from(`${account.user}:${account.password}`).toString('base64');
  }
  return headers;
}

/** Validate an IANA timezone string using Intl (Node 18+). Returns error message or null. */
function _validateTz(tz) {
  if (!tz) return null;
  try {
    const valid = Intl.supportedValuesOf('timeZone');
    return valid.includes(tz) ? null : `Unknown timezone: ${tz}`;
  } catch {
    return null; // Node version without Intl.supportedValuesOf — skip validation
  }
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

/**
 * Reject after `ms` so one hanging account doesn't hold up an aggregate response
 * (the others are answered; that account shows the error).
 */
const ACCOUNT_TIMEOUT_MS = 20_000;
function _withTimeout(promise, ms = ACCOUNT_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
    const tzErr = _validateTz(tz);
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

// ---- Mail recent folders ----

// GET /api/dashboard/mail-recent-folders — returns { [accountId]: [path, ...] }
router.get('/dashboard/mail-recent-folders', withHandler(async (req, res) => {
  res.json(await getRecentFolders());
}));

// POST /api/dashboard/mail/:accountId/recent-folders — record a used folder
router.post('/dashboard/mail/:accountId/recent-folders', writeRateLimit, withHandler(async (req, res) => {
  const { folder } = req.body;
  if (!folder || typeof folder !== 'string') return res.status(400).json({ error: 'folder is required' });
  await addRecentFolder(req.params.accountId, folder);
  res.json({ ok: true });
}));

// ---- Mail routes ----

// Any change made through the app (flags, moves, deletes, sends, folder actions) drops the
// account's cached overview, so Needs attention never shows a state the user just changed.
router.use('/dashboard/mail/:accountId', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') invalidateMailSummary(req.params.accountId);
  next();
});

/** Optional ?folder= query param; undefined when absent, null when invalid. */
function _folderParam(req) {
  const f = req.query.folder;
  if (f === undefined || f === '') return undefined;
  return validMailFolderPath(f) ? f : null;
}

// One UID, or with { multi } a comma-separated UID set (≤ 500) for bulk actions
const _UID_RE       = /^\d{1,10}$/;
const _UID_SET_RE   = /^\d{1,10}(,\d{1,10}){0,499}$/;

/** Load the account and the optional folder param; sends 404/400 itself and returns null. */
async function _mailCtx(req, res, { multi = false } = {}) {
  const account = await getMailAccount(req.params.accountId);
  if (!account) { res.status(404).json({ error: 'Account not found' }); return null; }
  const folder = _folderParam(req);
  if (folder === null) { res.status(400).json({ error: 'Invalid folder' }); return null; }
  if (!(multi ? _UID_SET_RE : _UID_RE).test(req.params.uid ?? '0')) { res.status(400).json({ error: 'Invalid uid' }); return null; }
  return { account, folder };
}

/**
 * Add `cardRefs` ([{ board, cardId }]) to messages that a kanban card was created from.
 * Links are keyed by Message-ID; lookup failures never break the mail listing.
 */
async function _withCardRefs(accountId, messages) {
  let links;
  try { links = await getMailCardLinks(accountId); } catch { return messages; }
  if (!links || !Object.keys(links).length) return messages;
  for (const m of messages) {
    const refs = m?.messageId && links[m.messageId];
    if (Array.isArray(refs) && refs.length) m.cardRefs = refs;
  }
  return messages;
}

const _SEND_MAX_BYTES = 50 * 1024 * 1024;   // all attachments of one message together

const _sendUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 25 * 1024 * 1024, files: 10, fields: 5, fieldSize: 6 * 1024 * 1024 },
}).array('files', 10);

// GET /api/dashboard/mail — aggregate all mail accounts
router.get('/dashboard/mail', withHandler(async (req, res) => {
  const config   = await getDashboardConfig();
  const accounts = config.mailAccounts || [];

  const fresh    = req.query.fresh === '1';   // manual refresh: skip the overview cache
  const settled = await Promise.allSettled(accounts.map(acc => _withTimeout(fetchMailAccount(acc, { withFlagged: true, fresh }))));

  const result = accounts.map((acc, i) => {
    const r = settled[i];
    const base = { accountId: acc.id, label: acc.label, color: acc.color || null, webInterfaceUrl: acc.webInterfaceUrl || null, folder: acc.folder || 'INBOX' };
    if (r.status === 'fulfilled') return { ...base, ...r.value, error: null };
    return { ...base, messages: [], flagged: [], flaggedTotal: 0, error: r.reason?.message || 'Unknown error' };
  });
  await Promise.all(result.flatMap(acc => [_withCardRefs(acc.accountId, acc.messages), _withCardRefs(acc.accountId, acc.flagged)]));

  res.json(result);
}));

// GET /api/dashboard/mail/:accountId — fetch one account's messages
router.get('/dashboard/mail/:accountId', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  try {
    const { messages } = await fetchMailAccount(account);
    res.json({ messages: await _withCardRefs(account.id, messages), error: null });
  } catch (err) {
    res.json({ messages: [], error: err.message });
  }
}));

// GET /api/dashboard/mail/:accountId/message/:uid — fetch one full message
router.get('/dashboard/mail/:accountId/message/:uid', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;

  let msg;
  try {
    msg = await fetchMailMessage(ctx.account, req.params.uid, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  await _withCardRefs(ctx.account.id, [msg]);
  res.json(msg);
}));

// GET /api/dashboard/mail/:accountId/message/:uid/source — raw RFC 822 source (shown as plain text)
router.get('/dashboard/mail/:accountId/message/:uid/source', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;

  let source;
  try {
    source = await fetchMailSource(ctx.account, req.params.uid, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!source) return res.status(404).json({ error: 'Message not found' });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(source);
}));

// POST /api/dashboard/mail/:accountId/message/:uid/cards?folder= — link a kanban card to the mail.
// Body: { board, cardId }. Stored server-side under the message's Message-ID (mails are immutable).
router.post('/dashboard/mail/:accountId/message/:uid/cards', writeRateLimit, withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;
  if (!validateMailCardLink(req.body)) return res.status(400).json({ error: schemaError(validateMailCardLink) });

  let messageId;
  try {
    messageId = await fetchMessageId(ctx.account, req.params.uid, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (messageId === null) return res.status(404).json({ error: 'Message not found' });
  if (!messageId) return res.status(422).json({ error: 'The message has no Message-ID header' });

  const added = await addMailCardLink(ctx.account.id, messageId, req.body.board, req.body.cardId);
  res.json({ ok: true, messageId, ...(added ? {} : { unchanged: true }) });
}));

// GET /api/dashboard/mail/:accountId/locate?messageId=&folder=&scope= — find a message by Message-ID
// (folder = hint searched first; scope=hint searches only the hint folder). Returns { folder, uid }.
router.get('/dashboard/mail/:accountId/locate', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { messageId } = req.query;
  if (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 998 || /[\r\n]/.test(messageId)) {
    return res.status(400).json({ error: 'Invalid messageId' });
  }
  const folder = _folderParam(req);
  if (folder === null) return res.status(400).json({ error: 'Invalid folder' });

  let found;
  try {
    found = await findMailByMessageId(account, messageId, folder, { hintOnly: req.query.scope === 'hint' });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!found) return res.status(404).json({ error: 'Message not found (deleted?)' });
  res.json(found);
}));

// GET /api/dashboard/mail/:accountId/message/:uid/attachment/:part — download attachment
router.get('/dashboard/mail/:accountId/message/:uid/attachment/:part', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;

  const { part } = req.params;
  if (!/^[\d.]+$/.test(part)) return res.status(400).json({ error: 'Invalid part' });

  let att;
  try {
    att = await fetchMailAttachment(ctx.account, req.params.uid, part, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!att) return res.status(404).json({ error: 'Attachment not found' });

  res.setHeader('Content-Type', att.type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(att.name)}`);
  res.send(att.data);
}));

const _ICS_MAX_BYTES = 1024 * 1024;

/** Calendar attachment (text/calendar, application/ics, *.ics). */
function _isIcsAttachment(att) {
  return /^(text\/calendar|application\/(ics|x-ics|calendar))$/i.test(att.type || '') || /\.(ics|ical|ifb|vcs)$/i.test(att.name || '');
}

// GET /api/dashboard/mail/:accountId/message/:uid/attachment/:part/event — the events of an ICS attachment
// (mail view / detail panel "Add to calendar") → { method, events: [{ uid, title, start, end, allDay, location,
// description, organizer, timezone, rruleStr }] }; 422 when the attachment is no (readable) calendar file
router.get('/dashboard/mail/:accountId/message/:uid/attachment/:part/event', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;
  const { part } = req.params;
  if (!/^[\d.]+$/.test(part)) return res.status(400).json({ error: 'Invalid part' });

  let att;
  try {
    att = await fetchMailAttachment(ctx.account, req.params.uid, part, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  if (!_isIcsAttachment(att)) return res.status(422).json({ error: 'Not a calendar file' });
  if (att.data.length > _ICS_MAX_BYTES) return res.status(422).json({ error: 'Calendar file too large' });

  const ics = decodeText(att.data);
  let events;
  try {
    events = parseEvents(ics);
  } catch {
    return res.status(422).json({ error: 'The calendar file could not be read' });
  }
  if (!events.length) return res.status(422).json({ error: 'The calendar file contains no event' });
  const method = (ics.match(/^METHOD:([^\r\n]*)/mi)?.[1] || '').trim().toUpperCase() || null;
  res.json({
    method,
    events: events.map(e => ({
      uid: e.uid, title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location,
      description: e.description, organizer: String(e.organizer || '').replace(/^mailto:/i, ''),
      timezone: e.timezone, rruleStr: e.rruleStr || null,
    })),
  });
}));

// POST /api/dashboard/mail/:accountId/test — test IMAP connectivity
router.post('/dashboard/mail/:accountId/test', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  const result = await testMailAccount(account);
  res.json(result);
}));

// GET /api/dashboard/mail/:accountId/folders — list IMAP folders
router.get('/dashboard/mail/:accountId/folders', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });

  try {
    const folders = await listMailFolders(account, { status: req.query.status === '1' });
    res.json({ folders });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// POST /api/dashboard/mail/:accountId/folders — create folder; body: { path }
router.post('/dashboard/mail/:accountId/folders', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { path } = req.body || {};
  if (!validMailFolderPath(path)) return res.status(400).json({ error: 'Invalid folder path' });

  try {
    await createMailFolder(account, path);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// DELETE /api/dashboard/mail/:accountId/folders?path= — delete folder
router.delete('/dashboard/mail/:accountId/folders', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { path } = req.query;
  if (!validMailFolderPath(path)) return res.status(400).json({ error: 'Invalid folder path' });
  if (path.toUpperCase() === 'INBOX') return res.status(400).json({ error: 'The inbox cannot be deleted' });

  try {
    await deleteMailFolder(account, path);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// POST /api/dashboard/mail/:accountId/folders/rename — rename or move; body: { from, to }
router.post('/dashboard/mail/:accountId/folders/rename', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { from, to } = req.body || {};
  if (!validMailFolderPath(from) || !validMailFolderPath(to)) return res.status(400).json({ error: 'Invalid folder path' });
  if (from.toUpperCase() === 'INBOX') return res.status(400).json({ error: 'The inbox cannot be renamed' });

  try {
    await renameMailFolder(account, from, to);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// POST /api/dashboard/mail/:accountId/folders/mark-read — mark all messages of a folder read; body: { path }
router.post('/dashboard/mail/:accountId/folders/mark-read', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { path } = req.body || {};
  if (!validMailFolderPath(path)) return res.status(400).json({ error: 'Invalid folder path' });

  try {
    res.json({ ok: true, ...(await markFolderRead(account, path)) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// POST /api/dashboard/mail/:accountId/folders/empty — delete all messages of a trash / spam folder; body: { path }
router.post('/dashboard/mail/:accountId/folders/empty', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const { path } = req.body || {};
  if (!validMailFolderPath(path)) return res.status(400).json({ error: 'Invalid folder path' });

  try {
    const { deleted } = await emptyMailFolder(account, path);
    res.json({ ok: true, deleted });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
}));

/** ISO 8601 date / date-time query value → ms; '' / absent → null; invalid → NaN. */
function _timeParam(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) return NaN;
  return new Date(v).getTime();
}

// GET /api/dashboard/mail/:accountId/messages?folder=&page=&q=&sort=&since=&before=&attachments=1&duplicates=1&all=1&threads=1
// — one page of a folder (all = every message from `page` on; threads = conversations, paged by thread)
router.get('/dashboard/mail/:accountId/messages', withHandler(async (req, res) => {
  const page  = Math.max(0, Math.min(10_000, parseInt(req.query.page, 10) || 0));
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  const sort  = req.query.sort || 'date';
  const since = _timeParam(req.query.since), before = _timeParam(req.query.before);
  if (!MAIL_SORTS.includes(sort)) return res.status(400).json({ error: `sort must be one of ${MAIL_SORTS.join(', ')}` });
  if (Number.isNaN(since) || Number.isNaN(before)) return res.status(400).json({ error: 'since / before must be ISO 8601 dates' });
  if (since != null && before != null && since >= before) return res.status(400).json({ error: 'since must be earlier than before' });
  const attachments = req.query.attachments === '1', duplicates = req.query.duplicates === '1', all = req.query.all === '1';
  const threads = req.query.threads === '1';
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;

  try {
    const data = await fetchFolderMessages(ctx.account, ctx.folder || 'INBOX', { page, query, sort, since, before, attachments, duplicates, all, threads });
    await _withCardRefs(ctx.account.id, threads ? data.threads.flatMap(t => t.messages) : data.messages);
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// GET /api/dashboard/mail/:accountId/thread/:uid?folder= — { id, messages }: the message's conversation from every
// folder except trash / spam, in tree order (fetchThread); 404 when the message is not in the folder
router.get('/dashboard/mail/:accountId/thread/:uid', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;
  let data;
  try {
    data = await fetchThread(ctx.account, req.params.uid, ctx.folder);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  if (!data) return res.status(404).json({ error: 'Message not found' });
  await _withCardRefs(ctx.account.id, data.messages);
  res.json(data);
}));

// GET /api/dashboard/mail/:accountId/duplicates?folder= — { messages, uids }: duplicate copies in the folder
// (same sender, To, subject, date / time and Message-ID — size without one; the largest copy is kept — findDuplicateUids)
router.get('/dashboard/mail/:accountId/duplicates', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;
  try {
    res.json(await findDuplicateMessages(ctx.account, ctx.folder || 'INBOX'));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// GET /api/dashboard/mail/:accountId/folder-size?folder= — { size (bytes), messages }
router.get('/dashboard/mail/:accountId/folder-size', withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res);
  if (!ctx) return;
  try {
    res.json(await fetchFolderSize(ctx.account, ctx.folder || 'INBOX'));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// GET /api/dashboard/mail/:accountId/mailbox-size — whole mailbox: { folders, size (bytes), limit, source: 'quota' | 'sum' }
router.get('/dashboard/mail/:accountId/mailbox-size', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  try {
    res.json(await fetchMailboxSize(account, { fresh: req.query.fresh === '1' }));
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// GET /api/dashboard/mail-hidden-folders — folders hidden in the mail view's tree: { folders: { [accountId]: [path] } }
router.get('/dashboard/mail-hidden-folders', withHandler(async (req, res) => {
  res.json({ folders: await getHiddenFolders() });
}));

// PUT /api/dashboard/mail-hidden-folders — body { accountId, folders: [path] } replaces that account's list
router.put('/dashboard/mail-hidden-folders', writeRateLimit, withHandler(async (req, res) => {
  const { accountId, folders } = req.body || {};
  if (typeof accountId !== 'string' || !(await getMailAccount(accountId))) return res.status(404).json({ error: 'Account not found' });
  if (!Array.isArray(folders) || folders.length > 500 || !folders.every(validMailFolderPath)) {
    return res.status(400).json({ error: 'folders must be a list of folder paths' });
  }
  res.json({ ok: true, folders: await setHiddenFolders(accountId, [...new Set(folders)]) });
}));

// GET /api/dashboard/mail-trusted-senders — senders whose remote images the mail views load
router.get('/dashboard/mail-trusted-senders', withHandler(async (req, res) => {
  res.json({ senders: await getTrustedSenders() });
}));

// PUT /api/dashboard/mail-trusted-senders — body { address, trusted }
router.put('/dashboard/mail-trusted-senders', writeRateLimit, withHandler(async (req, res) => {
  const { address, trusted } = req.body || {};
  if (typeof address !== 'string' || address.length > 320 || !/^[^\s@<>]+@[^\s@<>]+$/.test(address.trim())) {
    return res.status(400).json({ error: 'address must be an e-mail address' });
  }
  if (typeof trusted !== 'boolean') return res.status(400).json({ error: 'trusted must be a boolean' });
  res.json({ ok: true, senders: await setTrustedSender(address.trim().toLowerCase(), trusted) });
}));

/**
 * Multipart body of /send and /draft: `payload` (JSON, checked by `validate`) + `files`; attachments of the
 * forwarded original (`forwardParts`) and of the continued draft (`draftParts`) are fetched server-side.
 * Sends the error response itself and returns null; else { account, payload, attachments }.
 */
async function _mailUpload(req, res, validate) {
  const account = await getMailAccount(req.params.accountId);
  if (!account) { res.status(404).json({ error: 'Account not found' }); return null; }
  try {
    await new Promise((resolve, reject) => _sendUpload(req, res, err => err ? reject(err) : resolve()));
  } catch (err) {
    res.status(400).json({ error: err.message }); return null;
  }
  let payload;
  try { payload = JSON.parse(req.body?.payload || 'null'); } catch { payload = null; }
  if (!payload || typeof payload !== 'object') { res.status(400).json({ error: 'payload is required' }); return null; }
  if (!validate(payload)) { res.status(400).json({ error: schemaError(validate) }); return null; }

  const attachments = (req.files || []).map(f => ({
    filename:    Buffer.from(f.originalname, 'latin1').toString('utf8'),
    content:     f.buffer,
    contentType: f.mimetype || 'application/octet-stream',
  }));
  // The original's attachments (forward) and the draft's own (continued draft), from the same or another account
  const sources = [
    ['forward', payload.forwardParts, payload.forwardUid, payload.forwardFolder, payload.forwardAccount],
    ['draft',   payload.draftParts,   payload.draftUid,   payload.draftFolder,   payload.draftAccount],
  ];
  for (const [kind, parts, uid, folder, accountId] of sources) {
    if (!parts?.length) continue;
    if (!uid || !validMailFolderPath(folder)) { res.status(400).json({ error: `${kind}Uid and ${kind}Folder are required with ${kind}Parts` }); return null; }
    const source = accountId ? await getMailAccount(accountId) : account;
    if (!source) { res.status(404).json({ error: `${kind === 'draft' ? 'Draft' : 'Forward'} source account not found` }); return null; }
    let fetched;
    try {
      fetched = await fetchMailAttachments(source, uid, parts, folder);
    } catch (err) {
      res.status(502).json({ error: err.message }); return null;
    }
    if (!fetched) { res.status(404).json({ error: `${kind === 'draft' ? 'Draft' : 'Forwarded'} attachment not found` }); return null; }
    attachments.push(...fetched.map(a => ({ filename: a.name, content: a.data, contentType: a.type })));
  }
  const totalSize = attachments.reduce((n, a) => n + a.content.length, 0);
  if (totalSize > _SEND_MAX_BYTES) { res.status(413).json({ error: 'Attachments exceed 50 MB in total' }); return null; }
  return { account, payload, attachments };
}

// POST /api/dashboard/mail/:accountId/send — multipart: `payload` (JSON) + `files`; a continued draft
// (`draftUid`) is deleted once the message is sent
router.post('/dashboard/mail/:accountId/send', mailSendRateLimit, withHandler(async (req, res) => {
  const up = await _mailUpload(req, res, validateMailSend);
  if (!up) return;
  const { account, payload, attachments } = up;
  let result;
  try {
    result = await sendMail(account, { ...payload, attachments });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message });
  }
  if (payload.draftUid) {
    const owner = payload.draftAccount ? await getMailAccount(payload.draftAccount) : account;
    try { if (owner) await deleteDraft(owner, payload.draftUid); }
    catch (err) { result.warning = result.warning || `Sent, but deleting the draft failed: ${err.message}`; }
  }
  res.json(result);
}));

// POST /api/dashboard/mail/:accountId/draft — the message being written as a draft (multipart like /send;
// recipients optional). `draftUid` = the previous version: its attachments listed in `draftParts` are taken
// over, then it is replaced. Returns { ok, uid, folder, messageId, attachments } (the new draft's attachments).
router.post('/dashboard/mail/:accountId/draft', mailDraftRateLimit, withHandler(async (req, res) => {
  const up = await _mailUpload(req, res, validateMailDraft);
  if (!up) return;
  const { account, payload, attachments } = up;
  const sameAccount = !payload.draftAccount || payload.draftAccount === req.params.accountId;
  let result;
  try {
    result = await saveDraft(account, { ...payload, attachments, replaceUid: sameAccount ? payload.draftUid : undefined });
  } catch (err) {
    return res.status(err.status || 502).json({ error: err.message });
  }
  // Written under another account before (From changed): the old version goes from there
  if (!sameAccount && payload.draftUid) {
    const old = await getMailAccount(payload.draftAccount);
    if (old) await deleteDraft(old, payload.draftUid).catch(() => {});
  }
  let saved = null;
  if (result.uid) { try { saved = await fetchMailMessage(account, result.uid, result.folder); } catch { /* list stays empty */ } }
  res.json({ ...result, attachments: saved?.attachments || [] });
}));

// DELETE /api/dashboard/mail/:accountId/draft/:uid — discard a draft (only messages flagged \Draft in the drafts folder)
router.delete('/dashboard/mail/:accountId/draft/:uid', writeRateLimit, withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  if (!/^[0-9]{1,10}$/.test(req.params.uid)) return res.status(400).json({ error: 'Invalid uid' });
  try { res.json(await deleteDraft(account, req.params.uid)); }
  catch (err) { res.status(502).json({ error: err.message }); }
}));

// GET /api/dashboard/mail/:accountId/drafts?inReplyTo=<Message-ID> — draft replies to that message
router.get('/dashboard/mail/:accountId/drafts', withHandler(async (req, res) => {
  const account = await getMailAccount(req.params.accountId);
  if (!account) return res.status(404).json({ error: 'Account not found' });
  const id = String(req.query.inReplyTo || '');
  if (!/^<[^<>\s]{1,995}>$/.test(id)) return res.status(400).json({ error: 'inReplyTo must be a Message-ID' });
  try { res.json(await findDrafts(account, id)); }
  catch (err) { res.status(502).json({ error: err.message }); }
}));

// PATCH /api/dashboard/mail/:accountId/message/:uid — mark read/unread and / or flag (:uid may be a set "3,7,9")
// body: { seen?: bool, flag?: colour (Apple Mail: red … gray) | null (clear) }
router.patch('/dashboard/mail/:accountId/message/:uid', writeRateLimit, withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res, { multi: true });
  if (!ctx) return;

  const { seen, flag } = req.body || {};
  const hasSeen = seen !== undefined, hasFlag = flag !== undefined;
  if (!hasSeen && !hasFlag) return res.status(400).json({ error: 'seen or flag is required' });
  if (hasSeen && typeof seen !== 'boolean') return res.status(400).json({ error: 'seen must be boolean' });
  if (hasFlag && flag !== null && !MAIL_FLAG_COLORS.includes(flag)) {
    return res.status(400).json({ error: `flag must be null or one of ${MAIL_FLAG_COLORS.join(', ')}` });
  }

  try {
    if (hasSeen) await markMailMessage(ctx.account, req.params.uid, seen, ctx.folder);
    if (hasFlag) await flagMailMessage(ctx.account, req.params.uid, flag, ctx.folder);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// POST /api/dashboard/mail/:accountId/message/:uid/move — move to folder (:uid may be a set)
router.post('/dashboard/mail/:accountId/message/:uid/move', writeRateLimit, withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res, { multi: true });
  if (!ctx) return;

  const { folder } = req.body;
  if (!folder || typeof folder !== 'string') return res.status(400).json({ error: 'folder is required' });

  try {
    const moved = await moveMailMessage(ctx.account, req.params.uid, folder, ctx.folder);
    res.json({ ok: true, folder, uids: moved?.uids || null });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

// DELETE /api/dashboard/mail/:accountId/message/:uid — move to trash (:uid may be a set)
router.delete('/dashboard/mail/:accountId/message/:uid', writeRateLimit, withHandler(async (req, res) => {
  const ctx = await _mailCtx(req, res, { multi: true });
  if (!ctx) return;

  try {
    const { permanent, folder, uids } = await deleteMailMessage(ctx.account, req.params.uid, ctx.folder);
    res.json({ ok: true, permanent, ...(permanent ? {} : { folder, uids: uids || null }) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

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
    accounts.map(acc => _withTimeout(fetchCalendarAccount(acc)))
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
      const tzErr = _validateTz(timezone);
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
      const tzErr = _validateTz(timezone);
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

// Attach helpers for unit tests
router.stripPasswords = stripPasswords;
router.mergePasswords  = mergePasswords;

module.exports = router;
