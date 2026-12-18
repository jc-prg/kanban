'use strict';
/**
 * Text matching shared by the Today search (features/today/backend/search.js) and the MCP search tools (integrations/tools/):
 * all query words must occur, case- and accent-insensitive. Title mode looks at the title + subtitle of an
 * element (card text / column, note title / folders); full text adds the text fields. Pure — no DB imports.
 */

const MAX_DEPTH = 8;   // notes folders walked at most this deep

/** Lower-case, accents removed (same rule as frontend/search.js). */
function fold(str) {
  return String(str ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Search words of a query (folded, deduplicated, empty dropped). */
function queryWords(q) {
  return [...new Set(fold(q).split(/\s+/).filter(Boolean))];
}

/** True when every word occurs in at least one of `fields`. */
function matchesAll(fields, words) {
  const hay = fields.map(fold).join('\n');
  return words.every(w => hay.includes(w));
}

/** Position in `text` (original, unfolded) where the folded `word` starts, or -1. */
function foldIndex(text, word) {
  const s = String(text ?? '');
  let folded = '';
  const at = [];   // folded char → index in s
  for (let i = 0; i < s.length; i++) {
    const f = fold(s[i]);
    for (let k = 0; k < f.length; k++) at.push(i);
    folded += f;
  }
  const idx = folded.indexOf(word);
  return idx === -1 ? -1 : at[idx];
}

/** Separator cards ("# Section") — not real cards, left out of searches. */
const isSectionHeader = card => String(card?.text || '').startsWith('#');

/** Fields a card search looks at: title + column; full text adds description, link, location. */
function cardFields(card, col, full) {
  const fields = [card.text, col?.title];
  if (full) fields.push(card.description, card.link, card.location);
  return fields;
}

/** Fields a notes search looks at: title + folder titles; full text adds the text and the link. */
function noteFields(page, path, full) {
  const fields = [page.title, ...path];
  if (full) fields.push(page.description, page.link);
  return fields;
}

/** Calls fn(page, path, folderIds) for every page of a notes tree (path = folder titles above it). */
function walkNotes(items, fn, path = [], ids = [], depth = 0) {
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it.id !== 'string') continue;
    if (it.type === 'folder' && depth < MAX_DEPTH) walkNotes(it.children, fn, [...path, it.title || ''], [...ids, it.id], depth + 1);
    else if (it.type === 'page') fn(it, path, ids);
  }
}

module.exports = { fold, queryWords, matchesAll, foldIndex, isSectionHeader, cardFields, noteFields, walkNotes, MAX_DEPTH };
