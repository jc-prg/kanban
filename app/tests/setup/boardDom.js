'use strict'
/**
 * The real board-page frontend inside JSDOM: index.html plus the classic scripts in their
 * index.html order (vendor libs … scheduled.js; not init.js, which starts the login), each run
 * as a vm Script in the window's context so top-level `let` / `const` are shared like in a
 * browser. fetch is stubbed (never touches a server). Used by the render / save perf checks.
 *
 *   const page = loadBoardPage({ route: 'board' })
 *   page.run('state = __board; render()')   // code runs in the page's global scope
 *   page.close()
 */
const fs   = require('fs')
const path = require('path')
const vm   = require('vm')
const { JSDOM } = require('jsdom')

const FRONTEND = path.resolve(__dirname, '../../frontend')
const NOTES_FRONTEND = path.resolve(__dirname, '../../features/notes/frontend')

const SCRIPTS = [
  'vendor-libs/marked.min.js', 'vendor-libs/purify.min.js', 'footnotes.js', 'attach-list.js',
  'icons.js', 'state.js', 'drag.js', 'cards.js', 'render.js', 'menus.js', 'settings.js',
  '@notes', 'search.js', 'analytics.js', 'mail-markdown.js', 'dashboard.js', 'calview.js', 'mailview.js',
  'today.js', 'today-agenda.js', 'today-attention.js', 'today-weather.js', 'today-cvapp.js', 'today-progress.js', 'today-quickaccess.js', 'today-boards.js', 'today-notes.js', 'today-search.js', 'today-stickies.js', 'today-route.js', 'recurring.js', 'templates.js', 'scheduled.js',
]

/** Minimal fetch Response (JSDOM has none): `ok`, `status`, `headers.get`, `json()`, `text()`, `clone()`. */
function jsonResponse(data, status = 200, headers = {}) {
  const text = typeof data === 'string' ? data : JSON.stringify(data)
  const h = Object.fromEntries(Object.entries({ 'content-type': 'application/json', ...headers }).map(([k, v]) => [k.toLowerCase(), v]))
  const res = {
    ok: status >= 200 && status < 300, status,
    headers: { get: k => h[String(k).toLowerCase()] ?? null },
    json: async () => JSON.parse(text), text: async () => text,
    clone: () => jsonResponse(data, status, headers),
  }
  return res
}

const _srcCache = new Map()
function _src(file) {
  if (!_srcCache.has(file)) {
    const p = file === '@notes' ? path.join(NOTES_FRONTEND, 'notes.js') : path.join(FRONTEND, file)
    _srcCache.set(file, new vm.Script(fs.readFileSync(p, 'utf8'), { filename: p }))
  }
  return _srcCache.get(file)
}

/**
 * @param {object} [o]
 * @param {'board'|'today'} [o.route]
 * @param {(url, opts) => Response|Promise<Response>} [o.fetch]  stub (default: 404 JSON; see jsonResponse)
 * @param {number} [o.width]  window.innerWidth
 */
function loadBoardPage({ route = 'board', fetch, width = 1600 } = {}) {
  const html = fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8')
    .replace(/<script[\s\S]*?<\/script>/g, '')   // scripts are run below, in a controlled order
  const url = route === 'board' ? 'http://localhost/board/perf' : 'http://localhost/today'
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true })
  const win = dom.window
  Object.defineProperty(win, 'innerWidth', { value: width, configurable: true })
  win.fetch = fetch || (async () => jsonResponse({ error: 'not found' }, 404))
  win.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  win.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  win.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  win.scrollTo = () => {}
  // editor.js is an ES module (not run here): no-op stand-ins for the globals it exports
  for (const fn of ['createMarkdownEditor', 'getEditorValue', 'setEditorValue', 'insertAtCursor', 'focusEditor',
    'applyEditorFormat', 'isEditorActive', 'appendToEditor', 'addAttachmentLink', 'scrollEditorToTop', 'closeModalFind']) {
    win[fn] = () => (fn === 'getEditorValue' ? '' : undefined)
  }
  win.attachImg = { setHtml: (el, html) => { el.innerHTML = html }, src: s => s, blobUrl: async () => '', load: () => {}, forget: () => {} }
  win.Element.prototype.scrollIntoView ??= function () {}
  win.HTMLElement.prototype.scrollBy ??= function () {}
  const ctx = dom.getInternalVMContext()
  for (const f of SCRIPTS) _src(f).runInContext(ctx)
  return {
    dom, window: win, document: win.document,
    /** Evaluate `code` in the page's global scope (sees its `let` state). */
    run: code => vm.runInContext(code, ctx),
    close: () => win.close(),
  }
}

module.exports = { loadBoardPage, jsonResponse }
