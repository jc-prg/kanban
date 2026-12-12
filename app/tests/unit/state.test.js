'use strict'
/**
 * State mutation unit tests — section 2.1 (S-1 … S-10)
 *
 * We use Node's `vm.runInContext` so that ALL top-level bindings in state.js
 * (var, let, const, function) become accessible as properties of a single
 * context object. This avoids the scoping issues of indirect eval where const/
 * let bindings are unreachable from outside.
 *
 * Environment: node is fine (jsdom is not needed here).
 */

const vm   = require('vm')
const fs   = require('fs')
const path = require('path')

const FRONTEND = path.resolve(__dirname, '../../frontend')

let ctx  // the vm context — holds all of state.js's top-level bindings

beforeAll(() => {
  const renderMock = vi.fn()

  // Provide the browser globals that state.js touches at load time.
  ctx = vm.createContext({
    window: { location: { pathname: '/' }, fetch: undefined },
    document: {
      getElementById: () => ({
        textContent: '', className: '', style: {}, classList: { remove: () => {} },
      }),
      querySelectorAll: () => [],
      createElement:    () => ({
        className: '', dataset: {}, style: {},
        addEventListener: () => {}, appendChild: () => {}, setAttribute: () => {},
      }),
      addEventListener:    () => {},
      removeEventListener: () => {},
    },
    console,
    setTimeout:   () => {},
    setInterval:  () => {},
    clearTimeout: () => {},
    render:       renderMock,   // state.js calls render() as a global
    ICONS:        {},           // referenced by showSaved (only if schedulesSave runs)
    crypto:       globalThis.crypto,
  })

  // Append var-based shim accessors that run in the SAME script execution so
  // they can close over the let/const bindings from state.js.
  const src = fs.readFileSync(path.join(FRONTEND, 'state.js'), 'utf8') + `
;var __state    = function()  { return state; };
;var __setState = function(s) { state = s; baseState = null; };
;var __uid      = function()  { return uid(); };
`
  vm.runInContext(src, ctx)
})

beforeEach(() => {
  ctx.__setState({ columns: [] })
  ctx.render.mockClear()
})

// ---------------------------------------------------------------------------
// uid()
// ---------------------------------------------------------------------------
describe('uid()', () => {
  it('S-10: returns unique values across many calls', () => {
    const ids = Array.from({ length: 1000 }, () => ctx.__uid())
    expect(new Set(ids).size).toBe(1000)
  })

  it('result starts with "id-"', () => {
    expect(ctx.__uid()).toMatch(/^id-/)
  })
})

// ---------------------------------------------------------------------------
// buildPatch()
// ---------------------------------------------------------------------------
describe('buildPatch()', () => {
  it('S-8: unchanged state produces empty patch', () => {
    const s     = { columns: [{ id: 'c1', title: 'T', cards: [] }], settings: {} }
    const patch = ctx.buildPatch(s, JSON.parse(JSON.stringify(s)))
    expect(patch).toEqual({})
  })

  it('S-9: changed card text is captured in updatedColumns', () => {
    const base  = { columns: [{ id: 'c1', title: 'T', cards: [{ id: 'k1', text: 'Old' }] }] }
    const curr  = { columns: [{ id: 'c1', title: 'T', cards: [{ id: 'k1', text: 'New' }] }] }
    const patch = ctx.buildPatch(base, curr)
    expect(patch.updatedColumns[0].cards[0].text).toBe('New')
  })

  it('reordered columns sets columnOrder', () => {
    const base  = { columns: [{ id: 'a', title: 'A', cards: [] }, { id: 'b', title: 'B', cards: [] }] }
    const curr  = { columns: [{ id: 'b', title: 'B', cards: [] }, { id: 'a', title: 'A', cards: [] }] }
    const patch = ctx.buildPatch(base, curr)
    expect(patch.columnOrder).toEqual(['b', 'a'])
  })

  it('removed column is listed in removedColumnIds', () => {
    const base  = { columns: [{ id: 'a', title: 'A', cards: [] }, { id: 'b', title: 'B', cards: [] }] }
    const curr  = { columns: [{ id: 'a', title: 'A', cards: [] }] }
    const patch = ctx.buildPatch(base, curr)
    expect(patch.removedColumnIds).toContain('b')
  })

  it('changed settings captured', () => {
    const base  = { columns: [], settings: { description: 'old' } }
    const curr  = { columns: [], settings: { description: 'new' } }
    const patch = ctx.buildPatch(base, curr)
    expect(patch.settings.description).toBe('new')
  })
})

// ---------------------------------------------------------------------------
// mergeStates()
// ---------------------------------------------------------------------------
describe('mergeStates()', () => {
  it('new local column not in remote is added to merged', () => {
    const merged = ctx.mergeStates(
      { columns: [] },
      { columns: [] },
      { columns: [{ id: 'new', title: 'Local', cards: [] }] }
    )
    expect(merged.columns.some(c => c.id === 'new')).toBe(true)
  })

  it('card locally deleted is removed from merged', () => {
    const col  = { id: 'k1', title: 'T', cards: [{ id: 'card-1', text: 'X' }] }
    const base = { columns: [JSON.parse(JSON.stringify(col))] }
    const remote = { columns: [JSON.parse(JSON.stringify(col))] }
    const local  = { columns: [{ id: 'k1', title: 'T', cards: [] }] }
    const merged = ctx.mergeStates(base, remote, local)
    expect(merged.columns[0].cards).toHaveLength(0)
  })

  it('local card edit propagates when remote did not change that field', () => {
    const base   = { columns: [{ id: 'c', title: 'T', cards: [{ id: 'x', text: 'Base',   lastModified: '2025-01-01T00:00:00Z' }] }] }
    const remote = { columns: [{ id: 'c', title: 'T', cards: [{ id: 'x', text: 'Base',   lastModified: '2025-01-01T00:00:00Z' }] }] }
    const local  = { columns: [{ id: 'c', title: 'T', cards: [{ id: 'x', text: 'Edited', lastModified: '2025-01-02T00:00:00Z' }] }] }
    const merged = ctx.mergeStates(base, remote, local)
    expect(merged.columns[0].cards[0].text).toBe('Edited')
  })
})

// ---------------------------------------------------------------------------
// addColumn()
// ---------------------------------------------------------------------------
describe('addColumn()', () => {
  it('S-1: increments column count and assigns a color', () => {
    ctx.addColumn()
    expect(ctx.__state().columns).toHaveLength(1)
    expect(ctx.__state().columns[0].color).toBeTruthy()
    expect(ctx.render).toHaveBeenCalledTimes(1)
  })

  it('new column has a unique id starting with "id-"', () => {
    ctx.addColumn()
    expect(ctx.__state().columns[0].id).toMatch(/^id-/)
  })
})

// ---------------------------------------------------------------------------
// deleteColumn()
// ---------------------------------------------------------------------------
describe('deleteColumn()', () => {
  it('S-2: removes column, no orphaned columns remain', () => {
    ctx.addColumn()
    const id = ctx.__state().columns[0].id
    ctx.render.mockClear()

    ctx.deleteColumn(id)

    expect(ctx.__state().columns).toHaveLength(0)
    expect(ctx.render).toHaveBeenCalledTimes(1)
  })

  it('deleting unknown id is a no-op', () => {
    ctx.deleteColumn('does-not-exist')
    expect(ctx.__state().columns).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// addCard()
// ---------------------------------------------------------------------------
describe('addCard()', () => {
  beforeEach(() => {
    ctx.addColumn()
    ctx.render.mockClear()
  })

  it('S-3: adds card with created date and unique id', () => {
    const colId = ctx.__state().columns[0].id
    const card  = ctx.addCard(colId, { text: 'Hello' })

    expect(card).toBeTruthy()
    expect(card.text).toBe('Hello')
    expect(card.id).toMatch(/^id-/)
    expect(card.created).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(ctx.__state().columns[0].cards).toHaveLength(1)
    expect(ctx.render).toHaveBeenCalledTimes(1)
  })

  it('S-4: priority is stored as provided', () => {
    const colId = ctx.__state().columns[0].id
    const card  = ctx.addCard(colId, { text: 'Hi', priority: 5 })
    expect(card.priority).toBe(5)
  })

  it('S-23: new cards go on top of the column (never into a separator group)', () => {
    const colId = ctx.__state().columns[0].id
    ctx.addCard(colId, { text: '# Group' })
    ctx.addCard(colId, { text: 'Grouped' })
    // order now: Grouped, # Group — add a card and expect it first
    const card = ctx.addCard(colId, { text: 'Newest' })
    expect(ctx.__state().columns[0].cards[0].id).toBe(card.id)
  })

  it('returns null for unknown column id', () => {
    expect(ctx.addCard('no-such-col', { text: 'X' })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// moveCardToColumn() — S-5, S-6, S-7
// ---------------------------------------------------------------------------
describe('moveCardToColumn()', () => {
  let fromColId, toColId, cardId

  beforeEach(() => {
    ctx.addColumn()
    ctx.addColumn()
    fromColId = ctx.__state().columns[0].id
    toColId   = ctx.__state().columns[1].id
    const card = ctx.addCard(fromColId, { text: 'Moving card' })
    cardId = card.id
    ctx.render.mockClear()
  })

  it('S-5: card moves to target column and records move history', () => {
    ctx.moveCardToColumn(fromColId, cardId, toColId)

    expect(ctx.__state().columns[0].cards.every(c => c.id !== cardId)).toBe(true)
    expect(ctx.__state().columns[1].cards[0].id).toBe(cardId)
    expect(ctx.__state().columns[1].cards[0].moves).toHaveLength(1)
    expect(ctx.render).toHaveBeenCalledTimes(1)
  })

  it('S-6: column with markDone action sets done:true on moved card', () => {
    ctx.__state().columns[1].actions = ['markDone']
    ctx.moveCardToColumn(fromColId, cardId, toColId)
    expect(ctx.__state().columns[1].cards[0].done).toBe(true)
    expect(ctx.__state().columns[1].cards[0].doneAt).toBeTruthy()
  })

  it('S-7: column with markUndone action clears done:false and removes doneAt on moved card', () => {
    // Pre-set the card as done before the move
    const srcCard = ctx.__state().columns[0].cards.find(c => c.id === cardId)
    srcCard.done  = true
    srcCard.doneAt = '2025-01-01T00:00:00.000Z'

    ctx.__state().columns[1].actions = ['markUndone']
    ctx.moveCardToColumn(fromColId, cardId, toColId)

    const moved = ctx.__state().columns[1].cards.find(c => c.id === cardId)
    expect(moved.done).toBe(false)
    expect(moved.doneAt).toBeUndefined()
  })

  it('S-7b: column with setEndDate action sets endDate to today', () => {
    const today = new Date().toISOString().slice(0, 10)
    ctx.__state().columns[1].actions = ['setEndDate']
    ctx.moveCardToColumn(fromColId, cardId, toColId)
    expect(ctx.__state().columns[1].cards[0].endDate).toBe(today)
  })

  it('UR-7: moving an unread card marks it read', () => {
    ctx.__state().columns[0].cards[0].unread = true
    ctx.moveCardToColumn(fromColId, cardId, toColId)
    expect(ctx.__state().columns[1].cards[0].unread).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// applyColumnActions()
// ---------------------------------------------------------------------------
describe('applyColumnActions()', () => {
  it('markUndone clears done flag and removes doneAt', () => {
    const card = { id: 'x', text: 'T', done: true, doneAt: '2025-01-01T00:00:00Z' }
    ctx.applyColumnActions(card, { actions: ['markUndone'] })
    expect(card.done).toBe(false)
    expect(card.doneAt).toBeUndefined()
  })

  it('setStartDate sets startDate to today', () => {
    const today = new Date().toISOString().slice(0, 10)
    const card  = { id: 'x', text: 'T' }
    ctx.applyColumnActions(card, { actions: ['setStartDate'] })
    expect(card.startDate).toBe(today)
  })

  it('no actions → no-op', () => {
    const card = { id: 'x', text: 'T' }
    ctx.applyColumnActions(card, { actions: [] })
    expect(card.done).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// markRead() / unread merge — UR-8 … UR-10
// ---------------------------------------------------------------------------
describe('markRead()', () => {
  it('UR-8: sets unread:false without touching lastModified', () => {
    const card = { id: 'x', text: 'X', unread: true, lastModified: '2025-01-01T00:00:00Z' }
    ctx.markRead(card)
    expect(card.unread).toBe(false)
    expect(card.lastModified).toBe('2025-01-01T00:00:00Z')
  })

  it('UR-9: leaves cards without the flag untouched', () => {
    const card = { id: 'x', text: 'X' }
    ctx.markRead(card)
    expect('unread' in card).toBe(false)
  })

  it('UR-10: mergeStates carries local unread:false over remote unread:true', () => {
    const mk = unread => ({ columns: [{ id: 'c', title: 'T', cards: [{ id: 'x', text: 'X', unread }] }] })
    const merged = ctx.mergeStates(mk(true), mk(true), mk(false))
    expect(merged.columns[0].cards[0].unread).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Separator groups (cards starting with "#")
// ---------------------------------------------------------------------------
describe('separator groups', () => {
  const C = (id, text, extra = {}) => ({ id, text, ...extra })
  const cards = () => [
    C('a0', 'loose'),                          // before the first separator: never in a group
    C('s1', '# One', { collapsed: true }), C('a1', 'x'), C('a2', 'y'),
    C('s2', '#Two'),                           // expanded
    C('b1', 'z'),
    C('s3', '# Three', { collapsed: true }),  // empty collapsed group
    C('s4', '# Four', { collapsed: true }), C('d1', 'w'),
  ]

  it('S-11: separatorGroupEnd stops at the next separator or the column end', () => {
    const cs = cards()
    expect(ctx.separatorGroupEnd(cs, 1)).toBe(4)
    expect(ctx.separatorGroupEnd(cs, 4)).toBe(6)
    expect(ctx.separatorGroupEnd(cs, 6)).toBe(7)
    expect(ctx.separatorGroupEnd(cs, 7)).toBe(9)
  })

  it('S-12: cardGroupInfo hides only cards of collapsed groups and counts every group', () => {
    const { hidden, counts } = ctx.cardGroupInfo(cards())
    expect([...hidden].sort()).toEqual(['a1', 'a2', 'd1'])
    expect(Object.fromEntries(counts)).toEqual({ s1: 2, s2: 1, s3: 0, s4: 1 })
    expect(ctx.cardGroupInfo([C('a', 'x'), C('b', 'y')]).hidden.size).toBe(0)
  })

  it('S-13: dropIndexForCards maps the shown cards to array positions', () => {
    const cs = cards()
    const shown = ['a0', 's1', 's2', 'b1', 's3', 's4']   // a1, a2, d1 hidden
    expect(ctx.dropIndexForCards(cs, shown, 0)).toBe(0)
    expect(ctx.dropIndexForCards(cs, shown, 2)).toBe(4)   // before s2 = after the hidden a1, a2
    expect(ctx.dropIndexForCards(cs, shown, 6)).toBe(9)   // past s4 → after its hidden d1
    expect(ctx.dropIndexForCards(cs, ['a0', 's2'], 2)).toBe(5)        // past an expanded separator
    expect(ctx.dropIndexForCards(cs, ['gone', 's2'], 0)).toBe(4)      // dragged id skipped
    expect(ctx.dropIndexForCards([], [], 0)).toBe(0)
  })

  it('S-14: moveCardGroup moves the group before a card or to the end, recording moves across columns', () => {
    ctx.__setState({ columns: [
      { id: 'c1', title: 'A', cards: [C('s1', '# G', { collapsed: true }), C('a1', 'x'), C('s2', '# H'), C('b1', 'y')] },
      { id: 'c2', title: 'B', actions: ['markDone'], cards: [C('z', 'z')] },
    ] })
    expect(ctx.moveCardGroup('c1', ['s1', 'a1'], 'c1', null)).toBe(true)
    expect(ctx.__state().columns[0].cards.map(c => c.id)).toEqual(['s2', 'b1', 's1', 'a1'])
    expect(ctx.moveCardGroup('c1', ['s1', 'a1'], 'c2', 'z')).toBe(true)
    const [c1, c2] = ctx.__state().columns
    expect(c1.cards.map(c => c.id)).toEqual(['s2', 'b1'])
    expect(c2.cards.map(c => c.id)).toEqual(['s1', 'a1', 'z'])
    expect(c2.cards[1].done).toBe(true)
    expect(c2.cards[1].moves.at(-1)).toMatchObject({ from: 'A', to: 'B' })
    expect(ctx.moveCardGroup('c2', ['s1', 'a1'], 'c2', 'a1')).toBe(false)   // into itself
  })
})

// ---------------------------------------------------------------------------
// Card copies — " (copy)" suffix, old "(copy) " prefix still recognised
// ---------------------------------------------------------------------------
describe('card copies', () => {
  it('S-15: copyCardText appends " (copy)"; separators stay separators', () => {
    expect(ctx.copyCardText('Task')).toBe('Task (copy)')
    expect(ctx.copyCardText('# Group')).toBe('# Group (copy)')
    expect(ctx.isSeparatorCard({ text: ctx.copyCardText('# Group') })).toBe(true)
  })

  it('S-16: copyOriginalText / isDuplicateCard recognise new and old copies', () => {
    expect(ctx.copyOriginalText('Task (copy)')).toBe('Task')
    expect(ctx.copyOriginalText('Task (copy) (copy)')).toBe('Task (copy)')
    expect(ctx.copyOriginalText('(copy) Task')).toBe('Task')
    expect(ctx.copyOriginalText('Task')).toBeNull()
    expect(ctx.copyOriginalText(' (copy)')).toBeNull()
    expect(ctx.isDuplicateCard({ text: 'Task (copy)' })).toBe(true)
    expect(ctx.isDuplicateCard({ text: '(copy) Task' })).toBe(true)
    expect(ctx.isDuplicateCard({ text: 'Task', duplicate: true })).toBe(true)
    expect(ctx.isDuplicateCard({ text: 'Task copy' })).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Paging with separator groups
// ---------------------------------------------------------------------------
describe('pageCardsWithGroups()', () => {
  const C = (id, text = id) => ({ id, text })
  // l0 l1 | #A a0 a1 | #B b0 | #C c0 c1
  const cards = [C('l0'), C('l1'), C('A', '# A'), C('a0'), C('a1'), C('B', '# B'), C('b0'), C('C', '# C'), C('c0'), C('c1')]
  const ids = r => r.visible.map(c => c.id)

  it('S-17: all cards fit → plain slice, nothing paged out', () => {
    const r = ctx.pageCardsWithGroups(cards, 30, true)
    expect(ids(r)).toHaveLength(10)
    expect(r.pagedOut.size).toBe(0)
    expect(r.remaining).toBe(0)
    expect(r.firstBeyondId).toBeNull()
  })

  it('S-18: separators beyond the limit are listed and paged out; their cards are not', () => {
    const r = ctx.pageCardsWithGroups(cards, 4, true)
    expect(ids(r)).toEqual(['l0', 'l1', 'A', 'a0', 'B', 'C'])
    expect([...r.pagedOut]).toEqual(['B', 'C'])
    expect(r.remaining).toBe(4)          // a1, b0, c0, c1
    expect(r.firstBeyondId).toBe('B')
  })

  it('S-19: a loaded group beyond the limit shows its cards', () => {
    const r = ctx.pageCardsWithGroups(cards, 4, true, new Set(['C']))
    expect(ids(r)).toEqual(['l0', 'l1', 'A', 'a0', 'B', 'C', 'c0', 'c1'])
    expect([...r.pagedOut]).toEqual(['B'])
    expect(r.remaining).toBe(2)
  })

  it('S-20: without grouping (Scheduled column) a plain slice', () => {
    const r = ctx.pageCardsWithGroups(cards, 4, false)
    expect(ids(r)).toEqual(['l0', 'l1', 'A', 'a0'])
    expect(r.remaining).toBe(6)
  })
})

describe('cardGroupInfo() overdue', () => {
  it('S-21: counts overdue cards (not done, end date before today) per group', () => {
    const cards = [
      { id: 'x', text: 'loose', endDate: '2020-01-01' },                 // outside any group
      { id: 'A', text: '# A', collapsed: true },
      { id: 'a1', text: 'a1', endDate: '2026-12-08' },                    // overdue
      { id: 'a2', text: 'a2', endDate: '2026-12-01', done: true },        // done
      { id: 'a3', text: 'a3', endDate: '2026-12-09' },                    // due today
      { id: 'a4', text: 'a4', endDate: '2025-05-05' },                    // overdue
      { id: 'B', text: '# B' },
      { id: 'b1', text: 'b1', endDate: '2027-01-01' },
    ]
    const { overdue } = ctx.cardGroupInfo(cards, '2026-12-09')
    expect(Object.fromEntries(overdue)).toEqual({ A: 2 })
    expect(ctx.isCardOverdue({ endDate: '2026-12-08' }, '2026-12-09')).toBe(true)
    expect(ctx.isCardOverdue({ endDate: '2026-12-08', done: true }, '2026-12-09')).toBe(false)
    expect(ctx.isCardOverdue({}, '2026-12-09')).toBe(false)
  })
})

describe('cardGroupInfo() unread', () => {
  it('S-22: counts unread cards (unread === true) per group', () => {
    const cards = [
      { id: 'x', text: 'loose', unread: true },
      { id: 'A', text: '# A' }, { id: 'a1', text: 'a1', unread: true }, { id: 'a2', text: 'a2', unread: false }, { id: 'a3', text: 'a3', unread: true },
      { id: 'B', text: '# B' }, { id: 'b1', text: 'b1' },
    ]
    expect(Object.fromEntries(ctx.cardGroupInfo(cards, '2026-12-09').unread)).toEqual({ A: 2 })
  })
})

describe('column filter predicate', () => {
  it('S-23: columnFilterActive / cardMatchesColumnFilter combine colour, priority and duplicate filters', () => {
    const colId = 'c-filter-test'
    const [colors, prios, dups] = vm.runInContext('[colColorFilter, colPriorityFilter, colDupFilter]', ctx)
    expect(ctx.columnFilterActive(colId)).toBe(false)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'x' })).toBe(true)
    colors[colId] = '#f00'
    prios[colId] = 2
    expect(ctx.columnFilterActive(colId)).toBe(true)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'a', color: '#f00', priority: 2 })).toBe(true)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'b', color: '#f00', priority: 3 })).toBe(false)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'c', color: '#0f0', priority: 2 })).toBe(false)
    dups.add(colId)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'a', color: '#f00', priority: 2 })).toBe(false)
    expect(ctx.cardMatchesColumnFilter(colId, { text: 'a', color: '#f00', priority: 2, duplicate: true })).toBe(true)
    delete colors[colId]; delete prios[colId]; dups.delete(colId)
    expect(ctx.columnFilterActive(colId)).toBe(false)
  })
})
