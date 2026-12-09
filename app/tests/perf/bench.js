'use strict'
/**
 * Tiny benchmark helper for `npm run test:perf`.
 *
 *   const r = await bench('render ORG_LIKE', () => render(), { runs: 10, warmup: 2 })
 *   expectWithinBudget(r)          // budgets.json: { "<name>": { "p50": ms, ... } }
 *   record('api', { ... })         // extra numbers (bytes, counts) for the report
 *
 * Results are collected in tests/perf/results/latest.json (gitignored). Every test file merges
 * its own section, so the vitest perf project and the Playwright perf spec share one file.
 * PERF_BASELINE=1 also writes tests/perf/results/baseline.json.
 */
const fs   = require('fs')
const path = require('path')

const RESULTS_DIR = path.join(__dirname, 'results')
const LATEST      = path.join(RESULTS_DIR, 'latest.json')
const BUDGETS     = JSON.parse(fs.readFileSync(path.join(__dirname, 'budgets.json'), 'utf8'))

function _pct(sorted, p) {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1))
  return sorted[i]
}

const _round = n => Math.round(n * 100) / 100

/** Run `fn` (sync or async) `warmup` + `runs` times; returns { name, runs, p50, p95, max, min, mean }. */
async function bench(name, fn, { runs = 10, warmup = 2, before } = {}) {
  for (let i = 0; i < warmup; i++) { if (before) await before(); await fn() }
  const times = []
  for (let i = 0; i < runs; i++) {
    if (before) await before()
    const t0 = performance.now()
    await fn()
    times.push(performance.now() - t0)
  }
  const sorted = [...times].sort((a, b) => a - b)
  const res = {
    name, runs,
    p50: _round(_pct(sorted, 50)), p95: _round(_pct(sorted, 95)),
    min: _round(sorted[0]), max: _round(sorted[sorted.length - 1]),
    mean: _round(times.reduce((a, b) => a + b, 0) / times.length),
  }
  record('timings', { [name]: res })
  return res
}

function _readLatest() {
  try { return JSON.parse(fs.readFileSync(LATEST, 'utf8')) } catch { return {} }
}

/** Merge `values` into section `section` of latest.json (and baseline.json with PERF_BASELINE=1). */
function record(section, values) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  const all = _readLatest()
  all._updated = new Date().toISOString()
  all[section] = { ...(all[section] || {}), ...values }
  fs.writeFileSync(LATEST, JSON.stringify(all, null, 2))
  if (process.env.PERF_BASELINE === '1') fs.writeFileSync(path.join(RESULTS_DIR, 'baseline.json'), JSON.stringify(all, null, 2))
}

/** Budget for a benchmark name (`budgets.json`), or null. */
function budget(name) { return BUDGETS[name] || null }

/**
 * expect() the result's p50 / p95 against its budget (no budget → only recorded). Playwright
 * has no global expect — pass its own.
 */
function expectWithinBudget(res, exp = globalThis.expect) {
  const b = budget(res.name)
  if (!b) return
  if (b.p50 != null) exp(res.p50, `${res.name} p50 ${res.p50} ms > budget ${b.p50} ms`).toBeLessThanOrEqual(b.p50)
  if (b.p95 != null) exp(res.p95, `${res.name} p95 ${res.p95} ms > budget ${b.p95} ms`).toBeLessThanOrEqual(b.p95)
}

/** Like expectWithinBudget for a single number (bytes, counts): budgets.json `{ "<name>": { "max": n } }`. */
function expectMax(name, value, exp = globalThis.expect) {
  record('values', { [name]: value })
  const b = budget(name)
  if (b?.max != null) exp(value, `${name} = ${value} > budget ${b.max}`).toBeLessThanOrEqual(b.max)
}

module.exports = { bench, record, budget, expectWithinBudget, expectMax, RESULTS_DIR }
