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

test('PFU-1 render() builds only one page of cards per column (32 columns × ~35 cards)', { timeout: 20_000 }, () => {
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

test('PFU-2 buildPatch: nothing changed → empty; a moved / edited card → card-level patches of just the touched columns', () => {
  boardPage(PRESETS.JOBS_LIKE())
  expect(page.run('JSON.stringify(buildPatch(baseState, state))')).toBe('{}')
  // move one card out of the 1300-card column
  page.run('{ const [c] = state.columns[1].cards.splice(0, 1); state.columns[0].cards.unshift(c) }')
  let patch = JSON.parse(page.run('JSON.stringify(buildPatch(baseState, state))'))
  expect(Object.keys(patch)).toEqual(['columnPatches'])
  expect(patch.columnPatches.map(c => c.id)).toEqual(['col-00000000', 'col-00000001'])
  expect(patch.columnPatches[0].upserts).toHaveLength(1)                 // the moved card, new to the column
  expect(patch.columnPatches[1].upserts).toBeUndefined()                 // only left the column
  expect(patch.columnPatches[1].cardOrder).toHaveLength(1299)
  expect(JSON.stringify(patch).length).toBeLessThan(30_000)              // whole columns: ~430 KB
  // an edit in place: no card order, just the card
  page.run("baseState = JSON.parse(JSON.stringify(state)); state.columns[1].cards[10].text = 'changed'")
  patch = JSON.parse(page.run('JSON.stringify(buildPatch(baseState, state))'))
  expect(patch.columnPatches).toEqual([expect.objectContaining({ id: 'col-00000001', upserts: [expect.objectContaining({ text: 'changed' })] })])
  expect(patch.columnPatches[0].cardOrder).toBeUndefined()
  // small columns (< 20 cards) stay whole
  page.run("baseState = JSON.parse(JSON.stringify(state)); state.columns[6].cards[0].text = 'small'")
  patch = JSON.parse(page.run('JSON.stringify(buildPatch(baseState, state))'))
  expect(Object.keys(patch)).toEqual(['updatedColumns'])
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

test('PFU-7 Notes tile: shown from the index at once, rendered again only when the WebDAV check changed it', async () => {
  const tree = title => ({ boards: [{ board: 'b', pages: 1, webdav: true, items: [{ type: 'page', id: 'n-1', title }] }], total: 1 })
  let full = tree('Old title')
  const urls = []
  page = loadBoardPage({ route: 'today', fetch: async url => {
    urls.push(url)
    if (url === '/api/today/widgets/notes?quiet=1') return jsonResponse(tree('Old title'))
    if (url === '/api/today/widgets/notes') { await new Promise(r => setTimeout(r, 20)); return jsonResponse(full) }
    return jsonResponse({}, 404)
  } })
  page.run(`window.__n = 0; { const r = TODAY_TILES.notes.render; TODAY_TILES.notes.render = function () { __n++; return r.apply(this, arguments) } }
            document.body.appendChild(_todayTileEl('notes'))`)
  const settle = () => new Promise(r => setTimeout(r, 80))
  await page.run("_todayLoadKind = 'first'; _todayLoadTile('notes')")
  expect(page.run('__n')).toBe(1)                          // quick render, not waiting for the check
  await settle()
  expect(page.run('__n')).toBe(1)                          // check found nothing new → no second render
  expect(urls.filter(u => u === '/api/today/widgets/notes')).toHaveLength(1)

  full = tree('Renamed in Nextcloud')
  await page.run("_todayFetchMemo = new Map(); _todayLoadKind = 'manual'; _todayLoadTile('notes')")
  await settle()
  expect(page.run('__n')).toBe(3)
  expect(page.document.querySelector('[data-tile="notes"] .today-tile-body').textContent).toContain('Renamed in Nextcloud')
  expect(urls.filter(u => u === '/api/today/widgets/notes')).toHaveLength(2)   // the re-render started no new check

  await page.run("_todayFetchMemo = new Map(); _todayLoadKind = 'quiet'; _todayLoadTile('notes', { keepState: true, skipSame: true })")
  await settle()
  expect(urls.filter(u => u === '/api/today/widgets/notes')).toHaveLength(2)   // auto-refresh: index only
})

// mergeStates before the id-map rewrite (v1.24.0) — the reference for PFU-8
function _findCardOld(st, id) {
  for (const col of st.columns) { const c = col.cards.find(x => x.id === id); if (c) return c }
  return null
}
function mergeStatesOld(base, remote, local) {
  const merged = JSON.parse(JSON.stringify(remote))
  for (const lCol of local.columns)
    if (!base.columns.find(c => c.id === lCol.id) && !merged.columns.find(c => c.id === lCol.id)) merged.columns.push(JSON.parse(JSON.stringify(lCol)))
  for (const bCol of base.columns)
    if (!local.columns.find(c => c.id === bCol.id)) merged.columns = merged.columns.filter(c => c.id !== bCol.id)
  for (const lCol of local.columns) {
    const bCol = base.columns.find(c => c.id === lCol.id); if (!bCol) continue
    const mCol = merged.columns.find(c => c.id === lCol.id); if (!mCol) continue
    if (lCol.title !== bCol.title) mCol.title = lCol.title
    if (lCol.color !== bCol.color) mCol.color = lCol.color
  }
  for (const lCol of local.columns) for (const lCard of lCol.cards)
    if (!_findCardOld(base, lCard.id) && !_findCardOld(merged, lCard.id)) {
      const mCol = merged.columns.find(c => c.id === lCol.id)
      if (mCol) mCol.cards.push(JSON.parse(JSON.stringify(lCard)))
    }
  for (const bCol of base.columns) for (const bCard of bCol.cards)
    if (!_findCardOld(local, bCard.id)) for (const mCol of merged.columns) mCol.cards = mCol.cards.filter(c => c.id !== bCard.id)
  for (const lCol of local.columns) for (const lCard of lCol.cards) {
    const bCard = _findCardOld(base, lCard.id); if (!bCard) continue
    const mCard = _findCardOld(merged, lCard.id); if (!mCard) continue
    for (const key of Object.keys(lCard)) {
      if (key === 'id') continue
      if (JSON.stringify(lCard[key]) !== JSON.stringify(bCard[key])) {
        if (JSON.stringify(mCard[key]) !== JSON.stringify(bCard[key])) { if ((lCard.lastModified || '') >= (mCard.lastModified || '')) mCard[key] = lCard[key] }
        else mCard[key] = lCard[key]
      }
    }
  }
  return merged
}

test('PFU-8 mergeStates (id maps) gives the same result as before on random concurrent edits', () => {
  const { prng, makeBoard } = require('../perf/fixtures')
  page = loadBoardPage({ route: 'board' })
  for (let seed = 1; seed <= 25; seed++) {
    const rnd = prng(seed)
    const base = makeBoard({ columns: [30, 60, 25, 10], descLen: 20, seed })
    const mutate = (st, tag) => {
      const n = () => Math.floor(rnd() * st.columns.length)
      const pick = col => col.cards[Math.floor(rnd() * col.cards.length)]
      for (let i = 0; i < 8; i++) {
        const col = st.columns[n()]
        if (!col.cards.length) continue
        const r = rnd()
        if (r < 0.3) { const c = pick(col); c.text += ` ${tag}`; c.lastModified = `2026-12-0${1 + Math.floor(rnd() * 9)}` }
        else if (r < 0.5) { const [c] = col.cards.splice(Math.floor(rnd() * col.cards.length), 1); st.columns[n()].cards.unshift(c) }
        else if (r < 0.65) col.cards.splice(Math.floor(rnd() * col.cards.length), 1)
        else if (r < 0.8) col.cards.push({ id: `id-${tag}${seed}${i}`, text: `new ${tag}` })
        else if (r < 0.9) pick(col).priority = 1 + Math.floor(rnd() * 5)
        else col.title += tag
      }
      if (rnd() < 0.2) st.columns.push({ id: `col-${tag}${seed}`, title: tag, cards: [{ id: `id-c${tag}${seed}`, text: 'in new col' }] })
      if (rnd() < 0.15) st.columns.splice(n(), 1)
      return st
    }
    const remote = mutate(JSON.parse(JSON.stringify(base)), 'R')
    const local  = mutate(JSON.parse(JSON.stringify(base)), 'L')
    const expected = mergeStatesOld(base, remote, local)
    page.window.__args = JSON.stringify([base, remote, local])
    const got = JSON.parse(page.run('JSON.stringify(mergeStates(...JSON.parse(__args)))'))
    expect(got, `seed ${seed}`).toEqual(expected)
  }
})

test('PFU-9 render() reuses untouched column elements in place and rebuilds what changed', () => {
  const board = PRESETS.ORG_LIKE()
  boardPage(board)
  page.run('render()')
  const doc = page.document
  const els = () => [...doc.querySelectorAll('#board .column')]
  const before = els()
  page.run('render()')
  expect(els().every((el, i) => el === before[i])).toBe(true)            // nothing changed → same nodes

  page.run('{ const [c] = state.columns[3].cards.splice(0, 1); state.columns[4].cards.unshift(c) }; render()')
  let now = els()
  expect(now[3]).not.toBe(before[3]); expect(now[4]).not.toBe(before[4])  // the two touched columns
  expect(now.filter((el, i) => el === before[i])).toHaveLength(30)

  const keep = els()
  page.run("state.columns[7].cards[2].text = 'edited in place'; render()")   // same objects, new content
  expect(els()[7]).not.toBe(keep[7])
  expect(els()[7].textContent).toContain('edited in place')

  const k2 = els()
  page.run(`selectedCards.set(state.columns[9].cards[0].id, state.columns[9].id); colColorFilter[state.columns[10].id] = '#ef4444'; render()`)
  expect(els()[9]).not.toBe(k2[9]); expect(els()[10]).not.toBe(k2[10]); expect(els()[11]).toBe(k2[11])

  const k3 = els()
  page.run('state = JSON.parse(JSON.stringify(state)); render()')         // reloaded state: new objects → rebuilt
  expect(els().some((el, i) => el === k3[i])).toBe(false)

  const k4 = els()
  page.run('state.columns.push(state.columns.shift()); render()')         // column order: nodes moved, not rebuilt
  const order = els().map(el => el.dataset.colId)
  expect(order).toEqual(page.run('state.columns.map(c => c.id)'))
  expect(els()[els().length - 1]).toBe(k4[0])
  expect(doc.querySelector('#board').lastElementChild.classList.contains('add-column-btn')).toBe(true)
}, 30_000)   // JSDOM builds the 32-column board several times
