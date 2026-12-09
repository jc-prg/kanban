'use strict'
/**
 * Deterministic synthetic boards for the performance checks and benchmarks. The presets mirror
 * the real data measured on 2026-12-09:
 *   jobs         517 KB — 7 columns, 1433 cards, 1300 of them in one column
 *   org-culture  632 KB — 32 columns, 1133 cards, ~420 KB of descriptions
 * Same seed → same board, so numbers are comparable between runs.
 */

function prng(seed = 1) {
  let s = seed >>> 0 || 1
  return () => {   // mulberry32
    s = (s + 0x6D2B79F5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore ' +
  'et dolore magna aliqua team culture process review meeting senior engineer product manager remote hybrid ' +
  'berlin munich hamburg application interview offer research').split(' ')
const COLORS = ['#7c6af7', '#f59e0b', '#10b981', '#ec4899', '#3b82f6', '#f97316', '#14b8a6', '#ef4444']

function _words(rnd, n) {
  const out = []
  for (let i = 0; i < n; i++) out.push(WORDS[Math.floor(rnd() * WORDS.length)])
  return out.join(' ')
}

function _day(base, offset) {
  const d = new Date(base + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

/**
 * @param {object} o
 * @param {number[]} o.columns   cards per column
 * @param {number} [o.descLen]   average description length (chars)
 * @param {number} [o.moves]     max moves per card
 * @param {number} [o.separatorEvery]  a "# group" card every n cards (0 = none)
 * @param {string} [o.today]     reference day for created / due dates
 */
function makeBoard({ columns, descLen = 80, moves = 2, separatorEvery = 0, seed = 1, today = '2026-12-09', titles } = {}) {
  const rnd = prng(seed)
  let n = 0
  const cols = columns.map((count, ci) => {
    const title = titles?.[ci] || (ci === 0 ? 'INBOX' : ci === 1 ? 'TODO' : ci === columns.length - 1 ? 'DONE' : `COLUMN ${ci}`)
    const cards = []
    for (let i = 0; i < count; i++) {
      n++
      const id = 'id-' + n.toString(16).padStart(12, '0')
      if (separatorEvery && i % separatorEvery === 0) {
        cards.push({ id, text: `# Group ${i / separatorEvery + 1}`, created: _day(today, -400) })
        continue
      }
      const card = {
        id,
        text: `${_words(rnd, 3)} | ${_words(rnd, 2)} | ${_words(rnd, 1)}`,
        color: COLORS[Math.floor(rnd() * COLORS.length)],
        created: _day(today, -Math.floor(rnd() * 400)),
      }
      const dl = Math.floor(descLen * (0.5 + rnd()))
      if (dl > 0) card.description = _words(rnd, Math.max(1, Math.round(dl / 7)))
      if (rnd() < 0.3) card.priority = 1 + Math.floor(rnd() * 5)
      if (rnd() < 0.3) card.link = `https://example.com/jobs/${n}`
      if (rnd() < 0.15) card.endDate = _day(today, Math.floor(rnd() * 20) - 8)
      if (rnd() < 0.1) card.startDate = _day(today, Math.floor(rnd() * 10) - 3)
      if (rnd() < 0.05) card.unread = true
      const m = Math.floor(rnd() * (moves + 1))
      if (m) {
        card.moves = []
        for (let k = 0; k < m; k++) card.moves.push({ at: _day(today, -Math.floor(rnd() * 300)) + 'T10:00:00.000Z', from: 'INBOX', to: title })
      }
      if (ci === columns.length - 1) { card.done = true; card.doneAt = _day(today, -Math.floor(rnd() * 30)) + 'T12:00:00.000Z' }
      cards.push(card)
    }
    return { id: 'col-' + ci.toString(16).padStart(8, '0'), title, color: COLORS[ci % COLORS.length], cards }
  })
  return { columns: cols, settings: { description: 'synthetic board' } }
}

function makeNotes(pages = 20, { seed = 7, descLen = 300 } = {}) {
  const rnd = prng(seed)
  const page = i => ({ type: 'page', id: 'n-' + i.toString(16).padStart(8, '0'), title: _words(rnd, 3), description: _words(rnd, Math.round(descLen / 7)), lastModified: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T08:00:00.000Z` })
  const items = []
  for (let i = 0; i < pages; i++) {
    if (i % 5 === 0) items.push({ type: 'folder', id: 'f-' + i, title: `Folder ${i}`, children: [page(i)] })
    else items.push(page(i))
  }
  return { schemaVersion: 2, items }
}

const PRESETS = {
  // 7 columns, 1300 cards in one, ~500 KB
  JOBS_LIKE: () => makeBoard({ columns: [40, 1300, 30, 25, 20, 10, 8], descLen: 90, moves: 2, seed: 11 }),
  // 32 columns × ~35 cards, long descriptions, ~600 KB
  ORG_LIKE: () => makeBoard({ columns: Array.from({ length: 32 }, (_, i) => 25 + (i * 7) % 20), descLen: 370, moves: 1, separatorEvery: 12, seed: 22 }),
  SMALL: (seed = 3) => makeBoard({ columns: [12, 30, 20, 8, 10], descLen: 60, seed }),
}

/** The five boards of the measured installation (sizes approximated). */
function makeBoardSet() {
  return {
    cards:         { board: makeBoard({ columns: [20, 148, 10, 5, 3, 2, 1, 1, 0, 0], descLen: 50, seed: 31 }), notes: makeNotes(25) },
    jobs:          { board: PRESETS.JOBS_LIKE(), notes: makeNotes(2) },
    'org-culture': { board: PRESETS.ORG_LIKE(), notes: makeNotes(0) },
    test:          { board: PRESETS.SMALL(4), notes: makeNotes(40) },
    todo:          { board: PRESETS.SMALL(5), notes: makeNotes(15) },
  }
}

/** Seed a fake couch (tests/setup/fakeCouch.js) with `makeBoardSet()` or a given set. */
function seedCouch(couch, set = makeBoardSet()) {
  for (const [name, { board, notes }] of Object.entries(set)) {
    couch.seed('jc-kanban-' + name, { board, ...(notes ? { notes } : {}) })
  }
  couch.seed('jc-config-prompts', {})
  return set
}

module.exports = { prng, makeBoard, makeNotes, makeBoardSet, seedCouch, PRESETS }
