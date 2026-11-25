const express = require('express');
const router  = express.Router();
const fs      = require('fs');
const path    = require('path');
const { writeRateLimit }                          = require('../auth');
const { getCouch, validBoardName, getBoardDb, loadBoardData } = require('../db');
const { sharedGet, sharedDbList } = require('../shared-reads');
const { DB_PREFIX, DOC_ID, ATTACHMENTS_DIR }      = require('../config');

/** Board document without CouchDB's `_id` / `_rev` (what loadBoardData returns). */
function _stripMeta({ _id, _rev, ...data }) { return data; }

/** Count / size of a board's attachment files (async — this runs for every board on each GET /boards). */
async function getBoardAttachStats(name) {
  const boardDir = path.join(ATTACHMENTS_DIR, name);
  let count = 0, size = 0;
  let subs;
  try { subs = await fs.promises.readdir(boardDir, { withFileTypes: true }); } catch { return { count, size }; }
  await Promise.all(subs.filter(d => d.isDirectory()).map(async d => {
    const subDir = path.join(boardDir, d.name);
    try {
      const files = (await fs.promises.readdir(subDir)).filter(n => !n.startsWith('.'));
      const stats = await Promise.all(files.map(f => fs.promises.stat(path.join(subDir, f)).catch(() => null)));
      for (const st of stats) if (st) { count++; size += st.size; }
    } catch {}
  }));
  return { count, size };
}

router.get('/boards', async (req, res) => {
  try {
    const couch = getCouch();
    const all = await sharedDbList(couch);
    const names = all.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length)).sort();
    const boards = await Promise.all(names.map(async name => {
      try {
        const data = _stripMeta(await sharedGet(couch, DB_PREFIX + name, DOC_ID));
        const hideDone        = data.settings?.hideDoneInOverview !== false;
        const visibleCards    = col => col.cards.filter(c => !c.text?.startsWith('#'));
        const trackedCards    = col => col.cards.filter(c => !c.text?.startsWith('#') && !(hideDone && c.done));
        const totalCards      = data.columns.reduce((s, c) => s + visibleCards(c).length, 0);
        const trackedSet      = new Set(data.settings?.trackedColumns || []);
        // Build badge entries in column order, tracking first position of each aggregate type
        const inboxRe = /^inbox/i, todoRe = /^todo/i, inProgressRe = /^in.?progress/i, doingRe = /^doing$/i;
        let inboxCount = 0, todoCount = 0, inProgressCount = 0;
        let inboxPos = Infinity, todoPos = Infinity, inProgressPos = Infinity;
        const inboxCols = [], todoCols = [], inProgressCols = [];   // titles of the columns behind each aggregate (tooltips)
        const trackedEntries = [];
        data.columns.forEach((col, i) => {
          const cnt = trackedCards(col).length;
          if (trackedSet.has(col.title)) {
            trackedEntries.push({ pos: i, type: 'tracked', title: col.title, count: cnt, color: col.color || null });
          } else if (inboxRe.test(col.title)) {
            inboxCount += cnt; if (i < inboxPos) inboxPos = i; if (cnt) inboxCols.push(col.title);
          } else if (todoRe.test(col.title)) {
            todoCount += cnt; if (i < todoPos) todoPos = i; if (cnt) todoCols.push(col.title);
          } else if (inProgressRe.test(col.title) || doingRe.test(col.title)) {
            inProgressCount += cnt; if (i < inProgressPos) inProgressPos = i; if (cnt) inProgressCols.push(col.title);
          }
        });
        const columnBadges = [
          ...(inboxCount      > 0 ? [{ pos: inboxPos,      type: 'inbox',      count: inboxCount,      columns: inboxCols }]      : []),
          ...(todoCount       > 0 ? [{ pos: todoPos,       type: 'todo',       count: todoCount,       columns: todoCols }]       : []),
          ...(inProgressCount > 0 ? [{ pos: inProgressPos, type: 'inprogress', count: inProgressCount, columns: inProgressCols }] : []),
          ...trackedEntries,
        ].sort((a, b) => a.pos - b.pos).map(({ pos, ...rest }) => rest);
        const { count: attachCount, size: attachSize } = await getBoardAttachStats(name);
        return { name, description: data.settings?.description || '', archived: data.settings?.archived || false, totalCards, columnBadges, attachCount, attachSize };
      } catch (e) {
        return { name, description: '', totalCards: 0, columnBadges: [], attachCount: 0, attachSize: 0 };
      }
    }));
    res.json(boards);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/achievements/range', async (req, res) => {
  try {
    const to   = req.query.to || new Date().toISOString().slice(0, 10);
    const fromD = new Date(to + 'T00:00:00Z');
    fromD.setUTCDate(fromD.getUTCDate() - 27);
    const from = req.query.from || fromD.toISOString().slice(0, 10);

    const couch = getCouch();
    const all   = await sharedDbList(couch);
    const names = all.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));

    // Build per-day buckets for the requested range
    const days = {};
    const cur = new Date(from + 'T00:00:00Z');
    const end = new Date(to   + 'T00:00:00Z');
    while (cur <= end) {
      days[cur.toISOString().slice(0, 10)] = { created: 0, inboxCreated: 0, moved: 0, done: 0 };
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    let hasBefore = false;

    await Promise.all(names.map(async name => {
      try {
        const data = _stripMeta(await sharedGet(couch, DB_PREFIX + name, DOC_ID));
        if (data.settings?.archived) return;
        for (const col of data.columns) {
          for (const card of col.cards) {
            if (card.created) {
              const cDate = card.created.slice(0, 10);
              if (cDate < from) hasBefore = true;
              if (days[cDate]) {
                days[cDate].created++;
                const isInbox = /^inbox/i.test(col.title) || card.moves?.some(m => /^inbox/i.test(m.from));
                if (isInbox) days[cDate].inboxCreated++;
              }
            }
            for (const m of (card.moves || [])) {
              if (!m.at) continue;
              const mDate = m.at.slice(0, 10);
              if (mDate < from) hasBefore = true;
              if (days[mDate]) days[mDate].moved++;
            }
            const doneAt = card.doneAt;
            const doneMoves = !doneAt ? (card.moves || []).filter(m => m.at && /^done/i.test(m.to)) : [];
            const doneDate = doneAt
              ? doneAt.slice(0, 10)
              : doneMoves.length ? doneMoves[doneMoves.length - 1].at.slice(0, 10) : null;
            if (doneDate) {
              if (doneDate < from) hasBefore = true;
              if (days[doneDate]) days[doneDate].done++;
            }
          }
        }
      } catch (e) { /* skip broken boards */ }
    }));

    const result = Object.entries(days)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, c]) => ({ date, ...c }));

    res.json({ days: result, hasBefore });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/achievements/today', async (req, res) => {
  try {
    const today = req.query.date || new Date().toISOString().slice(0, 10);
    const couch = getCouch();
    const all   = await sharedDbList(couch);
    const names = all.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));
    let created = 0, moved = 0, done = 0, inboxCreated = 0, hasPast = false;
    const createdBoards = {}, movedBoards = {}, doneBoards = {}, inboxCreatedBoards = {};
    const createdCards = [], movedCards = [], doneCards = [], inboxCreatedCards = [];
    await Promise.all(names.map(async name => {
      try {
        const data = _stripMeta(await sharedGet(couch, DB_PREFIX + name, DOC_ID));
        if (data.settings?.archived) return;
        for (const col of data.columns) {
          for (const card of col.cards) {
            if (card.created?.startsWith(today)) {
              created++;
              createdBoards[name] = (createdBoards[name] || 0) + 1;
              const isInbox = /^inbox/i.test(col.title) || card.moves?.some(m => /^inbox/i.test(m.from));
              if (isInbox) {
                inboxCreated++;
                inboxCreatedBoards[name] = (inboxCreatedBoards[name] || 0) + 1;
                inboxCreatedCards.push({ board: name, text: card.text || '' });
              } else {
                createdCards.push({ board: name, text: card.text || '' });
              }
            }
            if (card.moves?.some(m => m.at?.startsWith(today))) {
              moved++;
              movedBoards[name] = (movedBoards[name] || 0) + 1;
              movedCards.push({ board: name, text: card.text || '' });
            }
            const donByFlag = card.doneAt?.startsWith(today);
            const doneByMove = !card.doneAt && card.moves?.some(m => m.at?.startsWith(today) && /^done/i.test(m.to));
            if (donByFlag || doneByMove) {
              done++;
              doneBoards[name] = (doneBoards[name] || 0) + 1;
              doneCards.push({ board: name, text: card.text || '' });
            }
            if (!hasPast) {
              if (card.created && card.created < today) hasPast = true;
              else if (card.moves?.some(m => m.at?.slice(0, 10) < today)) hasPast = true;
              else if (card.doneAt && card.doneAt.slice(0, 10) < today) hasPast = true;
              else if (card.moves?.some(m => /^done/i.test(m.to) && m.at?.slice(0, 10) < today)) hasPast = true;
            }
          }
        }
      } catch (e) { /* skip broken boards */ }
    }));
    res.json({ created, moved, done, inboxCreated, createdBoards, movedBoards, doneBoards, inboxCreatedBoards, createdCards, movedCards, doneCards, inboxCreatedCards, hasPast });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/boards/:name', writeRateLimit, async (req, res) => {
  const { name } = req.params;
  if (!validBoardName(name)) return res.status(400).json({ error: 'Invalid board name. Use lowercase letters, digits and hyphens only.' });
  try {
    await getBoardDb(name);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/boards/:name/rename', writeRateLimit, async (req, res) => {
  const { name } = req.params;
  const { newName } = req.body;
  if (!validBoardName(name)) return res.status(400).json({ error: 'Invalid board name' });
  if (!validBoardName(newName) || newName.length > 12)
    return res.status(400).json({ error: 'Invalid new name. Use up to 12 lowercase letters, digits and hyphens.' });
  if (name === newName) return res.status(400).json({ error: 'New name is identical to current name' });
  try {
    const couch = getCouch();
    try {
      await couch.db.create(DB_PREFIX + newName);
    } catch (err) {
      if (err.statusCode === 412) return res.status(409).json({ error: 'A board with that name already exists' });
      throw err;
    }
    const data = _stripMeta(await sharedGet(couch, DB_PREFIX + name, DOC_ID));
    await couch.use(DB_PREFIX + newName).insert({ _id: DOC_ID, ...data });
    await couch.db.destroy(DB_PREFIX + name);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/boards/:name', writeRateLimit, async (req, res) => {
  const { name } = req.params;
  if (!validBoardName(name)) return res.status(400).json({ error: 'Invalid board name' });
  try {
    await getCouch().db.destroy(DB_PREFIX + name);
    res.json({ ok: true });
  } catch (err) {
    res.status(err.statusCode === 404 ? 404 : 500).json({ error: err.message });
  }
});

module.exports = router;
