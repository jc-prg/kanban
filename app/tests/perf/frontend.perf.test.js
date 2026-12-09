// @vitest-environment jsdom
'use strict'
/**
 * Frontend benchmarks (`npm run test:perf`) — the real board scripts in JSDOM
 * (tests/setup/boardDom.js) on the synthetic boards of tests/perf/fixtures.js.
 * Pure state work (buildPatch, save snapshot, mergeStates, separator groups / paging) is timed
 * against budgets; render() in JSDOM is only recorded (JSDOM's DOM is many times slower than
 * Chrome — the browser numbers come from tests/e2e-perf).
 */
const { loadBoardPage } = require('../setup/boardDom')
const { PRESETS } = require('./fixtures')
const { bench, record, expectWithinBudget } = require('./bench')

let page

beforeAll(() => { page = loadBoardPage({ route: 'board' }) })
afterAll(() => page?.close())

function setBoard(board) {
  page.window.__board = board
  page.run('state = __board; baseState = JSON.parse(JSON.stringify(state)); colCollapsed.clear()')
}

for (const preset of ['JOBS_LIKE', 'ORG_LIKE']) {
  describe(preset, () => {
    beforeAll(() => setBoard(PRESETS[preset]()))

    test(`PF-F-1 ${preset}: buildPatch (unchanged / one card moved) and the save snapshot`, async () => {
      const unchanged = await bench(`fe buildPatch unchanged ${preset}`, () => page.run('buildPatch(baseState, state)'), { runs: 20 })
      expectWithinBudget(unchanged)
      page.run('{ const [c] = state.columns[1].cards.splice(0, 1); state.columns[0].cards.unshift(c) }')
      const moved = await bench(`fe buildPatch moved ${preset}`, () => page.run('buildPatch(baseState, state)'), { runs: 20 })
      expectWithinBudget(moved)
      const snap = await bench(`fe save snapshot ${preset}`, () => page.run('JSON.parse(JSON.stringify(state))'), { runs: 20 })
      expectWithinBudget(snap)
      page.run('state = JSON.parse(JSON.stringify(baseState))')
    })

    test(`PF-F-2 ${preset}: mergeStates of a remote change into a local one`, async () => {
      page.run(`__remote = JSON.parse(JSON.stringify(baseState)); __remote.columns[2].cards[0].text += ' (remote)';
                __local  = JSON.parse(JSON.stringify(baseState)); __local.columns[3].cards[0].text += ' (local)'`)
      const r = await bench(`fe mergeStates ${preset}`, () => page.run('mergeStates(baseState, __remote, __local)'), { runs: 10 })
      expectWithinBudget(r)
    })

    test(`PF-F-3 ${preset}: separator groups + paging of the largest column`, async () => {
      page.run('__big = state.columns.reduce((a, c) => c.cards.length > a.cards.length ? c : a)')
      const r = await bench(`fe groups+paging ${preset}`,
        () => page.run('{ const g = cardGroupInfo(__big.cards); pageCardsWithGroups(__big.cards.filter(c => !g.hidden.has(c.id)), cardsPerPage(), true, undefined) }'),
        { runs: 20 })
      expectWithinBudget(r)
    })

    test(`PF-F-4 ${preset}: render() in JSDOM (recorded, no budget)`, async () => {
      const r = await bench(`fe render jsdom ${preset}`, () => page.run('render()'), { runs: 3, warmup: 1 })
      const cards = page.document.querySelectorAll('#board .card').length
      const nodes = page.document.querySelectorAll('#board *').length
      record('frontend', { [preset]: { renderJsdomP50: r.p50, cards, nodes } })
    })
  })
}
