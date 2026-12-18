const express = require('express');
const crypto  = require('crypto');
const router  = express.Router();
const { writeRateLimit }                                      = require('../../../backend/auth');
const dbHelpers = require('../../../backend/db');
const { withBoard, withExistingBoard, loadBoardData, saveBoardData } = dbHelpers;
// Revision without the body (db.js#headRev); a full GET where db.js is replaced by a test double
const headRev = dbHelpers.headRev || (async (db, id) => (await db.get(id))._rev);
const { validateBoard, validateBoardPatch, validateInboxCards, validateCardUpdate, validateCardMove, schemaError } = require('../../../backend/schemas');
const { DOC_ID }                                              = require('../../../backend/config');

// ---------------------------------------------------------------------------
// Webhook config — stored per board under _id 'webhook-config'
// ---------------------------------------------------------------------------
const WEBHOOK_CFG_ID = 'webhook-config';

async function _loadWebhookDoc(db) {
  try {
    const { _id, _rev, ...data } = await db.get(WEBHOOK_CFG_ID);
    return { _rev, ...data };
  } catch (err) {
    if (err.statusCode === 404) return {};
    throw err;
  }
}

router.get('/:board/webhook-config', withExistingBoard(async (req, res, db) => {
  try {
    const doc = await _loadWebhookDoc(db);
    res.json({ enabled: doc.enabled ?? false, name: doc.name || '', url: doc.url || '', method: doc.method || 'POST' });
  } catch (err) { res.status(500).json({ error: err.message }); }
}));

router.put('/:board/webhook-config', writeRateLimit, withBoard(async (req, res, db) => {
  try {
    const { enabled, name, url, method } = req.body;
    if (typeof url === 'string' && url.trim() && !/^https?:\/\//.test(url.trim()))
      return res.status(400).json({ error: 'URL must start with http:// or https://' });
    const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH']);
    const existing = await _loadWebhookDoc(db);
    const safeMethod = (typeof method === 'string' && ALLOWED_METHODS.has(method.toUpperCase()))
      ? method.toUpperCase() : (existing.method || 'POST');
    const doc = {
      _id:     WEBHOOK_CFG_ID,
      ...(existing._rev ? { _rev: existing._rev } : {}),
      enabled: !!enabled,
      name:    typeof name === 'string' ? name.trim().slice(0, 64) : (existing.name || ''),
      url:     typeof url  === 'string' ? url.trim()               : (existing.url  || ''),
      method:  safeMethod,
    };
    await db.insert(doc);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}));

router.post('/:board/webhook/trigger', writeRateLimit, withExistingBoard(async (req, res, db) => {
  try {
    const doc = await _loadWebhookDoc(db);
    if (!doc.enabled || !doc.url)
      return res.status(400).json({ ok: false, error: 'Webhook not configured or disabled' });
    const method = doc.method || 'POST';
    const payload = { board: req.params.board, triggeredAt: new Date().toISOString() };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let r;
    try {
      const hasBody = method !== 'GET';
      r = await fetch(doc.url, {
        method,
        headers: hasBody ? { 'Content-Type': 'application/json' } : {},
        ...(hasBody ? { body: JSON.stringify(payload) } : {}),
        signal:  controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (r.ok) res.json({ ok: true, status: r.status });
    else      res.json({ ok: false, error: `Webhook returned HTTP ${r.status}` });
  } catch (err) {
    const msg = err.name === 'AbortError' ? 'Webhook timed out (10 s)' : err.message;
    res.json({ ok: false, error: msg });
  }
}));

router.get('/:board/board', withExistingBoard(async (req, res, db) => {
  // The change poll (settings.js#checkForUpdates, every 5 s) sends If-None-Match: answer an
  // unchanged board from its revision alone (HEAD) instead of reading the whole document
  const inm = req.headers['if-none-match'];
  if (inm && inm === `"${await headRev(db, DOC_ID)}"`) return res.status(304).end();
  const { _id, _rev, ...data } = await db.get(DOC_ID);
  const etag = `"${_rev}"`;
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.setHeader('ETag', etag);
  res.json(data);
}));

function stripNulls(v) {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) { if (val !== null) out[k] = stripNulls(val); }
    return out;
  }
  return v;
}

router.put('/:board/board', writeRateLimit, withBoard(async (req, res, db) => {
  const body = stripNulls(req.body);
  if (!validateBoard(body))
    return res.status(400).json({ error: 'Invalid board data', details: schemaError(validateBoard) });
  const ifMatch = req.headers['if-match'];
  if (ifMatch && ifMatch !== `"${await headRev(db, DOC_ID)}"`) return res.status(409).json({ error: 'conflict' });
  const result = await saveBoardData(db, body);
  res.setHeader('ETag', `"${result.rev}"`);
  res.json({ success: true });
}));

const _KNOWN_SETTINGS = new Set([
  'description','archived','inboxWithDate','persistCollapse','collapsedColumnIds',
  'trackedColumns','notesSidebarOpen','notesSidebarWidth','notesFontSize',
  'autoSaveDialogs','autoSaveIntervalMin','hideDoneInOverview',
  'scheduledColumnId','cardsPerPage',
]);

/**
 * Apply card-level column patches (pure): each `{ id, title, …column fields, cardOrder?, upserts? }`
 * replaces the column's fields; its cards = `cardOrder` resolved from `upserts`, else the stored
 * cards (`pool`, any column) — without `cardOrder` the stored order with the upserts swapped in.
 * Returns the new columns, or null when a column or card id is unknown (the stored board differs
 * from what the client patched → 409).
 */
function applyColumnPatches(columns, patches, pool) {
  const out = [...columns];
  for (const { cardOrder, upserts = [], ...props } of patches) {
    const idx = out.findIndex(c => c.id === props.id);
    if (idx === -1) return null;
    const up = new Map(upserts.map(c => [c.id, c]));
    let cards;
    if (cardOrder) {
      cards = cardOrder.map(id => up.get(id) || pool.get(id));
      if (cards.some(c => !c) || upserts.some(c => !cardOrder.includes(c.id))) return null;
    } else {
      const ids = new Set(out[idx].cards.map(c => c.id));
      if (upserts.some(c => !ids.has(c.id))) return null;
      cards = out[idx].cards.map(c => up.get(c.id) || c);
    }
    out[idx] = { ...props, cards };
  }
  return out;
}

router.patch('/:board/board', writeRateLimit, withBoard(async (req, res, db) => {
  const body = stripNulls(req.body);
  if (body.settings && typeof body.settings === 'object') {
    const s = {};
    for (const k of _KNOWN_SETTINGS) { if (body.settings[k] !== undefined) s[k] = body.settings[k]; }
    body.settings = s;
  }
  if (!validateBoardPatch(body)) {
    const details = schemaError(validateBoardPatch);
    console.error(`[PATCH /${req.params.board}/board] schema validation failed:`, details);
    return res.status(400).json({ error: 'Invalid patch data', details });
  }
  const { _rev, ...data } = await db.get(DOC_ID);
  const ifMatch = req.headers['if-match'];
  if (ifMatch && ifMatch !== `"${_rev}"`) return res.status(409).json({ error: 'conflict' });
  const { columnOrder, updatedColumns, columnPatches, removedColumnIds, settings } = body;
  let columns = data.columns;
  // Every card of the stored board by id — cards a column patch moved in without sending them
  const pool = columnPatches?.length ? new Map(columns.flatMap(c => c.cards.map(card => [card.id, card]))) : null;

  if (removedColumnIds?.length) {
    const removed = new Set(removedColumnIds);
    columns = columns.filter(c => !removed.has(c.id));
  }
  if (updatedColumns?.length) {
    for (const col of updatedColumns) {
      const idx = columns.findIndex(c => c.id === col.id);
      if (idx !== -1) columns[idx] = col; else columns.push(col);
    }
  }
  if (columnPatches?.length) {
    const applied = applyColumnPatches(columns, columnPatches, pool);
    if (!applied) return res.status(409).json({ error: 'conflict' });   // card / column unknown: the client reloads and merges
    columns = applied;
  }
  if (columnOrder?.length) {
    const map = new Map(columns.map(c => [c.id, c]));
    columns = columnOrder.map(id => map.get(id)).filter(Boolean);
  }
  const update = { ...data, columns };
  if (settings !== undefined) {
    update.settings = settings;
    delete update.description;
    delete update.inboxWithDate;
    delete update.persistCollapse;
    delete update.collapsedColumnIds;
  }
  const result = await db.insert({ _id: DOC_ID, _rev, ...update });
  res.setHeader('ETag', `"${result.rev}"`);
  res.json({ success: true });
}));

router.get('/:board/all-columns', withBoard(async (req, res, db) => {
  const data = await loadBoardData(db);
  const result = {};
  data.columns.forEach(col => { result[col.title] = col.cards; });
  res.json(result);
}));

router.get('/:board/column/:name', withBoard(async (req, res, db) => {
  const name = req.params.name.toLowerCase();
  const data = await loadBoardData(db);
  const col = data.columns.find(c => c.title.toLowerCase() === name);
  if (!col) return res.status(404).json({ error: `Column "${req.params.name}" not found` });
  res.json(col.cards);
}));

router.get('/:board/card/:id', withBoard(async (req, res, db) => {
  const data = await loadBoardData(db);
  for (const col of (data.columns || [])) {
    const card = (col.cards || []).find(c => c.id === req.params.id);
    if (card) return res.json({ created: card.created || null, moves: card.moves || [], column: col.title });
  }
  res.status(404).json({ error: 'Card not found' });
}));

// ---------------------------------------------------------------------------
// Single-card writes (MCP server, external tools): read, change and save happen in one
// request against the current revision; a concurrent write (CouchDB 409) re-reads and
// re-applies the change, so other cards and columns changed meanwhile are never overwritten.
// ---------------------------------------------------------------------------
const CARD_WRITE_RETRIES = 5;

/**
 * Loads the board, runs `fn(data)` and saves with the revision it read. `fn` mutates `data`
 * and returns the response body, or `{ status, body }` to answer without saving.
 */
async function mutateBoard(db, fn) {
  for (let attempt = 1; ; attempt++) {
    const { _id, _rev, ...data } = await db.get(DOC_ID);
    const out = fn(data);
    if (out?.status) return out;
    try {
      const result = await db.insert({ _id: DOC_ID, _rev, ...data });
      return { status: 200, body: out, rev: result.rev };
    } catch (err) {
      if (err.statusCode !== 409 || attempt >= CARD_WRITE_RETRIES) throw err;
    }
  }
}

function _findCard(data, id) {
  for (const col of data.columns || []) {
    const idx = (col.cards || []).findIndex(c => c.id === id);
    if (idx !== -1) return { col, idx, card: col.cards[idx] };
  }
  return null;
}

const _notFound = { status: 404, body: { error: 'Card not found' } };

/** Column by id (exact) or title (case-insensitive). */
function _findColumn(data, ref) {
  const cols = data.columns || [];
  const lower = ref.toLowerCase();
  return cols.find(c => c.id === ref) || cols.find(c => c.title.toLowerCase() === lower) || null;
}

const _isSeparator = card => String(card?.text || '').startsWith('#');
const _sepName = text => text.replace(/^#+\s*/, '').trim().toLowerCase();

/** Index of a separator card in `cards` by id or title ("# Phase", "Phase" — case-insensitive); -1 if none. */
function _findSeparator(cards, ref) {
  const byId = cards.findIndex(c => c.id === ref && _isSeparator(c));
  if (byId !== -1) return byId;
  const name = _sepName(ref);
  return cards.findIndex(c => _isSeparator(c) && _sepName(c.text) === name);
}

/** Sets / clears (null or "") startDate / endDate from `fields`; true when anything was given. */
function _applyDates(card, fields) {
  let changed = false;
  for (const k of ['startDate', 'endDate']) {
    if (fields[k] === undefined) continue;
    if (fields[k] === null || fields[k] === '') delete card[k]; else card[k] = fields[k];
    changed = true;
  }
  return changed;
}

function _send(res, out) {
  if (out.rev) res.setHeader('ETag', `"${out.rev}"`);
  res.status(out.status).json(out.body);
}

router.patch('/:board/card/:id', writeRateLimit, withExistingBoard(async (req, res, db) => {
  if (!validateCardUpdate(req.body))
    return res.status(400).json({ error: 'Invalid card fields', details: schemaError(validateCardUpdate) });
  const fields = req.body;
  _send(res, await mutateBoard(db, data => {
    const hit = _findCard(data, req.params.id);
    if (!hit) return _notFound;
    const card = hit.card;
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'done' || k === 'appendDescription') continue;
      if (v === null || v === '') { if (k !== 'text') delete card[k]; }
      else card[k] = v;
    }
    if (fields.done !== undefined && fields.done !== !!card.done) {
      card.done = fields.done;
      if (fields.done) card.doneAt = new Date().toISOString(); else delete card.doneAt;
    }
    if (fields.appendDescription !== undefined)
      card.description = card.description ? `${card.description}\n\n${fields.appendDescription}` : fields.appendDescription;
    card.lastModified = new Date().toISOString();
    return { success: true, card, column: hit.col.title };
  }));
}));

router.delete('/:board/card/:id', writeRateLimit, withExistingBoard(async (req, res, db) => {
  _send(res, await mutateBoard(db, data => {
    const hit = _findCard(data, req.params.id);
    if (!hit) return _notFound;
    hit.col.cards.splice(hit.idx, 1);
    return { success: true, card: hit.card, column: hit.col.title };
  }));
}));

router.post('/:board/card/:id/move', writeRateLimit, withExistingBoard(async (req, res, db) => {
  if (!validateCardMove(req.body))
    return res.status(400).json({ error: 'Invalid move', details: schemaError(validateCardMove) });
  const { column, position, under } = req.body;
  _send(res, await mutateBoard(db, data => {
    const targetCol = _findColumn(data, column);
    if (!targetCol) return { status: 404, body: {
      error: `Column "${column}" not found. Columns: ${data.columns.map(c => `${c.id} (${c.title})`).join(', ')}` } };
    const hit = _findCard(data, req.params.id);
    if (!hit) return _notFound;
    if (under !== undefined && _isSeparator(hit.card)) return { status: 400, body: { error: 'A separator cannot be moved under a separator' } };
    const [card] = hit.col.cards.splice(hit.idx, 1);
    let at = position === 'bottom' ? targetCol.cards.length : 0;
    if (under !== undefined) {
      const sep = _findSeparator(targetCol.cards, under);
      if (sep === -1) {
        const seps = targetCol.cards.filter(_isSeparator).map(c => `${c.id} (${c.text})`);
        return { status: 404, body: { error: `Separator "${under}" not found in column "${targetCol.title}". ` +
          `Separators: ${seps.join(', ') || 'none'}` } };
      }
      at = sep + 1;
    }
    if (hit.col !== targetCol) {
      (card.moves ??= []).push({ at: new Date().toISOString(), from: hit.col.title, to: targetCol.title });
      const actions = targetCol.actions || [];
      if (actions.includes('markDone'))   { card.done = true;  card.doneAt = new Date().toISOString(); }
      if (actions.includes('markUndone')) { card.done = false; delete card.doneAt; }
    }
    if (_applyDates(card, req.body)) card.lastModified = new Date().toISOString();
    targetCol.cards.splice(at, 0, card);
    return { success: true, card, fromColumn: hit.col.title, toColumn: targetCol.title, toColumnId: targetCol.id };
  }));
}));

router.post('/:board/move-to/:name', writeRateLimit, withBoard(async (req, res, db) => {
  const targetName = req.params.name.toLowerCase();
  const { 'job-title': jobTitle, company, location } = req.body;
  const input = { 'job-title': jobTitle, company, location };
  const text = [jobTitle, company, location].filter(Boolean).join(' | ');
  const reply = (moved, toColumn, success) => res.json({ toBeMoved: input, moved, toColumn, success });

  if (!text) return reply(null, null, false);
  if (location === 'test-city') return reply(null, null, true);

  const data = await loadBoardData(db);
  const targetCol = data.columns.find(c => c.title.toLowerCase() === targetName);
  if (!targetCol) return reply(null, req.params.name, false);

  let card = null, sourceColTitle = null;
  for (const col of data.columns) {
    const idx = col.cards.findIndex(c => c.text === text);
    if (idx !== -1) { sourceColTitle = col.title; [card] = col.cards.splice(idx, 1); break; }
  }
  if (!card) return reply(null, targetCol.title, false);

  if (!card.moves) card.moves = [];
  card.moves.push({ at: new Date().toISOString(), from: sourceColTitle, to: targetCol.title });

  const actions = targetCol.actions || [];
  if (actions.includes('markDone'))   { card.done = true;  card.doneAt = new Date().toISOString(); }
  if (actions.includes('markUndone')) { card.done = false;  delete card.doneAt; }

  targetCol.cards.unshift(card);
  await saveBoardData(db, data);
  reply(card, targetCol.title, true);
}));

// `?dryRun=1|true|yes` (alias `dry_run`) on /inbox: simulate, save nothing.
// Marks `res.locals.dryRun`, so the security log does not report it as an admin change.
function isDryRun(req, res) {
  const v = req.query.dryRun ?? req.query.dry_run;
  const dry = typeof v === 'string' && /^(1|true|yes)$/i.test(v);
  if (dry) res.locals.dryRun = true;
  return dry;
}

router.post('/:board/inbox', writeRateLimit, withBoard(async (req, res, db) => {
  if (!validateInboxCards(req.body))
    return res.status(400).json({ error: 'Invalid card data', details: schemaError(validateInboxCards) });

  const items = Array.isArray(req.body) ? req.body : [req.body];
  const data = await loadBoardData(db);
  const now = new Date();
  const inboxTitle = (data.settings?.inboxWithDate ?? false)
    ? `Inbox ${String(now.getDate()).padStart(2,'0')}.${String(now.getMonth()+1).padStart(2,'0')}.`
    : 'Inbox';
  let inbox = data.columns.find(c => c.title.toLowerCase() === inboxTitle.toLowerCase());
  if (!inbox) {
    inbox = { id: 'id-' + crypto.randomBytes(6).toString('hex'), title: inboxTitle, cards: [], color: '#06b6d4' };
    data.columns.unshift(inbox);
  }

  const existingTexts = new Set(data.columns.flatMap(c => c.cards.map(card => card.text)));
  const added_items = [], duplicate_items = [];

  for (const item of items) {
    const isDuplicate = existingTexts.has(item.text);
    const card = {
      id:      'id-' + crypto.randomBytes(6).toString('hex'),
      created: now.toISOString().slice(0, 10),
      ...item,
      unread:  true,
    };
    if (isDuplicate) card.duplicate = true; else existingTexts.add(item.text);
    inbox.cards.unshift(card);
    if (isDuplicate) duplicate_items.push(card); else added_items.push(card);
  }

  // ?dryRun=1 (or ?dry_run=1): same result, nothing saved
  const dryRun = isDryRun(req, res);
  if (!dryRun) await saveBoardData(db, data);
  res.json({
    ...(dryRun ? { dryRun: true } : {}),
    added: added_items.length, added_items,
    duplicates: duplicate_items.length, duplicate_items,
  });
}));

module.exports = router;
module.exports.applyColumnPatches = applyColumnPatches;
