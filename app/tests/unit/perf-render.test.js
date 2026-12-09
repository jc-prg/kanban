'use strict'
/**
 * Rendering work checks (PFU-1 … PFU-6) — deterministic: DOM size, patch size, how often the
 * board / Today tiles are rebuilt. The real frontend scripts run in JSDOM (tests/setup/boardDom.js)
 * on the synthetic boards of tests/perf/fixtures.js. Timings: tests/perf (`npm run test:perf`).
 */
const { loadBoardPage, jsonResponse } = require('../setup/boardDom')
const { PRESETS } = require('../perf/fixtures')

let page
afterEach(() => { page?.close(); page = null })

function boardPage(board, fetch) {
  page = loadBoardPage({ route: 'board', fetch })
  page.window.__board = board
  page.run('state = __board; baseState = JSON.parse(JSON.stringify(state)); colCollapsed.clear()')
  // count full board rebuilds
  page.run('window.__renders = 0; { const orig = render; render = function () { window.__renders++; return orig.apply(this, arguments) } }')
  return page
}

test('PFU-1 render() builds only one page of cards per column (32 columns × ~35 cards)', () => {
  const board = PRESETS.ORG_LIKE()
  boardPage(board)
  page.run('render()')
  const doc = page.document
  const limit = page.run('cardsPerPage()')
  for (const col of board.columns) {
    const el = doc.querySelector(`.column[data-col-id="${col.id}"]`)
    const separators = col.cards.filter(c => c.text.startsWith('#')).length
    // the loaded page + separators beyond it (shown collapsed)
    expect(el.querySelectorAll('.card').length).toBeLessThanOrEqual(limit + separators)
  }
  // DOM budget: 10 772 elements at the time of writing (2026-12-09) — +15 % headroom
  expect(doc.querySelectorAll('#board *').length).toBeLessThanOrEqual(12_400)
})

test('PFU-2 buildPatch: nothing changed → empty; one card moved → just the two columns (1300-card board)', () => {
  boardPage(PRESETS.JOBS_LIKE())
  expect(page.run('JSON.stringify(buildPatch(baseState, state))')).toBe('{}')
  page.run('{ const [c] = state.columns[2].cards.splice(0, 1); state.columns[3].cards.unshift(c) }')
  const patch = JSON.parse(page.run('JSON.stringify(buildPatch(baseState, state))'))
  expect(Object.keys(patch)).toEqual(['updatedColumns'])
  expect(patch.updatedColumns.map(c => c.id)).toEqual(['col-00000002', 'col-00000003'])
})

test('PFU-3 the notes render hook rebuilds the board only when the set of linked cards changed', () => {
  boardPage(PRESETS.SMALL())
  page.run('render()')
  expect(page.run('_noteLinkedKey() === _renderedNoteLinkedKey')).toBe(true)   // notes loaded, nothing linked
  page.run(`window._notesModule = { getNotesState: () => ({ items: [{ type: 'folder', children: [{ type: 'page', linkedCards: ['${PRESETS.SMALL().columns[1].cards[0].id}'] }] }] }) }`)
  expect(page.run('_noteLinkedKey() === _renderedNoteLinkedKey')).toBe(false)
  page.run('render()')
  expect(page.run('_noteLinkedKey() === _renderedNoteLinkedKey')).toBe(true)
})

test('PFU-4 the attachment set re-renders the board only when it changed', async () => {
  let entries = []
  boardPage(PRESETS.SMALL(), async () => jsonResponse(entries))
  page.run("CARD_ATTACH_API = '/api/perf/cards/attachments'")
  await page.run('loadCardAttachSet()')
  expect(page.run('__renders')).toBe(0)        // empty before, empty now
  entries = [{ id: 'id-000000000002', count: 2 }]
  await page.run('loadCardAttachSet()')
  expect(page.run('__renders')).toBe(1)
  await page.run('loadCardAttachSet()')
  expect(page.run('__renders')).toBe(1)        // same set again
  expect(page.run("sameAttachMap(new Map([['a', 1]]), new Map([['a', 2]]))")).toBe(false)
})

test('PFU-5 _todaySameRender (pure): same key and untouched DOM only', () => {
  page = loadBoardPage({ route: 'today' })
  const same = (prev, key, nodes) => page.run(`_todaySameRender(${JSON.stringify(prev)}, ${JSON.stringify(key)}, ${nodes})`)
  expect(same({ key: 'k', nodes: 5 }, 'k', 5)).toBe(true)
  expect(same({ key: 'k', nodes: 5 }, 'k2', 5)).toBe(false)   // data / day / settings changed
  expect(same({ key: 'k', nodes: 5 }, 'k', 4)).toBe(false)    // a row was removed meanwhile
  expect(same(null, 'k', 5)).toBe(false)
  expect(same({ key: 'k', nodes: 5 }, null, 5)).toBe(false)   // alwaysRender tiles
})

test('PFU-6 quiet Today refreshes skip tiles whose data did not change; changes, manual loads and alwaysRender tiles render', async () => {
  page = loadBoardPage({ route: 'today' })
  page.run(`
    window.__data = { rows: [1, 2, 3] }; window.__renders = 0; window.__always = 0;
    TODAY_TILES.__t = { title: 'T', load: async () => JSON.parse(JSON.stringify(__data)),
      render: (body, d) => { __renders++; body.innerHTML = d.rows.map(r => '<p>' + r + '</p>').join('') } };
    TODAY_TILES.__a = { title: 'A', alwaysRender: true, load: async () => ({}), render: body => { __always++; body.innerHTML = '<p>a</p>' } };
  `)
  const load = (id, quiet) => page.run(`_todayLoadTile('${id}', { keepState: ${quiet}, skipSame: ${quiet} })`)
  await load('__t', false)
  await load('__t', true)
  await load('__t', true)
  expect(page.run('__renders')).toBe(1)                 // two quiet refreshes, same data → kept
  page.run('__data.rows.push(4)')
  await load('__t', true)
  expect(page.run('__renders')).toBe(2)                 // changed data
  await load('__t', false)
  expect(page.run('__renders')).toBe(3)                 // manual / first load always renders
  page.run("_todayTileEl('__t').querySelector('.today-tile-body p').remove()")
  await load('__t', true)
  expect(page.run('__renders')).toBe(4)                 // DOM changed by an action meanwhile
  await load('__a', false); await load('__a', true); await load('__a', true)
  expect(page.run('__always')).toBe(3)
  // UI toggles re-render with the same data (keepState without skipSame) — E-O-3's archived toggle
  await page.run("_todayLoadTile('__t', { keepState: true })")
  expect(page.run('__renders')).toBe(5)
})
