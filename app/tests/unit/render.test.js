'use strict'
/**
 * Render helper unit tests — section 2.2 (R-1 … R-8)
 *
 * Environment: jsdom (see vitest.config.js environmentMatchGlobs).
 * render.js is executed via indirect eval so its top-level function
 * declarations become globals on the jsdom window.
 */

const fs   = require('fs')
const path = require('path')

const FRONTEND = path.resolve(__dirname, '../../frontend')

// Stub globals that render.js or its callee helpers might reference before we
// load it. The full render() function uses DOM heavily, but the pure helpers
// at the top of the file do not.
beforeAll(() => {
  // render() touches document.getElementById('board') — mock it so that
  // accidentally calling render() doesn't crash.
  if (typeof globalThis.document !== 'undefined') {
    const stub = { innerHTML: '', appendChild: () => {}, querySelectorAll: () => [] }
    vi.spyOn(document, 'getElementById').mockReturnValue(stub)
    vi.spyOn(document, 'createElement').mockReturnValue({
      className: '', dataset: {}, style: {},
      addEventListener: () => {}, appendChild: () => {}, querySelectorAll: () => [],
      setAttribute: () => {},
    })
  }

  // Icons are used by render() but not by the pure helpers — supply a minimal stub.
  globalThis.ICONS      = {}
  globalThis.state      = { columns: [] }
  globalThis.notesState = { pages: [] }
  globalThis.COL_COLORS = ['#7c6af7']
  globalThis.CARDS_PER_PAGE = 30
  globalThis.colVisible      = {}
  globalThis.colCollapsed    = new Set()
  globalThis.colColorFilter  = {}
  globalThis.appUrl          = p => '/base' + p

  // Load render.js — pure functions (escHtml, safeLink, fmtDate,
  // getLinkBadgeHtml) become globals.
  const src = fs.readFileSync(path.join(FRONTEND, 'render.js'), 'utf8')
  ;(0, eval)(src)   // indirect eval → global scope
})

// ---------------------------------------------------------------------------
// escHtml
// ---------------------------------------------------------------------------
describe('escHtml', () => {
  it('R-1: escapes < > & "', () => {
    expect(globalThis.escHtml('<script>alert("x")&</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&amp;&lt;/script&gt;'
    )
  })

  it('converts non-string to string first', () => {
    expect(globalThis.escHtml(42)).toBe('42')
  })
})

// ---------------------------------------------------------------------------
// safeLink
// ---------------------------------------------------------------------------
describe('safeLink', () => {
  it('R-2: javascript: scheme → empty string', () => {
    expect(globalThis.safeLink('javascript:alert(1)')).toBe('')
  })

  it('R-3: https URL → returned unchanged', () => {
    expect(globalThis.safeLink('https://example.com')).toBe('https://example.com')
  })

  it('R-4: http URL → returned unchanged', () => {
    expect(globalThis.safeLink('http://example.com/path?q=1')).toBe('http://example.com/path?q=1')
  })

  it('data: scheme → empty string', () => {
    expect(globalThis.safeLink('data:text/html,<h1>hi</h1>')).toBe('')
  })

  it('malformed URL → empty string', () => {
    expect(globalThis.safeLink('not a url')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// fmtDate
// ---------------------------------------------------------------------------
describe('fmtDate', () => {
  it('R-5: ISO date string → readable format', () => {
    const result = globalThis.fmtDate('2024-01-05')
    expect(result).toContain('Jan')
    expect(result).toContain('5')
  })

  it('empty string → empty string', () => {
    expect(globalThis.fmtDate('')).toBe('')
  })

  it('null/undefined → empty string', () => {
    expect(globalThis.fmtDate(null)).toBe('')
    expect(globalThis.fmtDate(undefined)).toBe('')
  })
})

// ---------------------------------------------------------------------------
// getLinkBadgeHtml
// ---------------------------------------------------------------------------
describe('getLinkBadgeHtml', () => {
  it('R-6: LinkedIn URL → badge with LinkedIn blue background', () => {
    const html = globalThis.getLinkBadgeHtml(
      'https://www.linkedin.com/in/someone',
      'https://www.linkedin.com/in/someone'
    )
    expect(html).toContain('#0077b5')
    expect(html).toContain('linkedin.com')
  })

  it('Xing URL → badge with Xing green', () => {
    const html = globalThis.getLinkBadgeHtml('https://www.xing.com/profile/x', 'https://www.xing.com/profile/x')
    expect(html).toContain('#026466')
  })

  it('R-7: unknown host → site icon from our own server (never the linked site), BASE_PATH applied', () => {
    const html = globalThis.getLinkBadgeHtml('https://Jobs.Example.com:8443/x?y=1', 'https://Jobs.Example.com:8443/x?y=1')
    expect(html).toContain('card-link-badge--favicon')
    expect(html).toContain('src="/base/api/link-icon/jobs.example.com%3A8443"')
    expect(html).not.toMatch(/src="https?:/)
  })

  it('R-8: icon fails to load → ">" fallback, later renders skip the icon for that host', () => {
    const div = new DOMParser().parseFromString(
      `<div>${globalThis.getLinkBadgeHtml('https://noicon.example/a', 'https://noicon.example/a')}</div>`, 'text/html').body.firstChild
    document.body.appendChild(div)
    div.querySelector('img').dispatchEvent(new Event('error'))
    const badge = div.querySelector('.card-link-badge')
    expect(badge.classList.contains('card-link-badge--fallback')).toBe(true)
    expect(badge.textContent).toBe('>')
    const again = globalThis.getLinkBadgeHtml('https://noicon.example/b', 'https://noicon.example/b')
    expect(again).toContain('card-link-badge--fallback')
    expect(again).not.toContain('<img')
    div.remove()
  })
})

describe('cardLocationMetaHtml', () => {
  it('R-9: just the pin, the escaped location as tooltip; empty location → nothing', () => {
    globalThis.SVGICONS = { pin: () => '<svg class="pin"></svg>' }
    const html = globalThis.cardLocationMetaHtml('Café <b>"A"</b> & Co')
    expect(html).toBe('<span class="card-location" title="Café &lt;b&gt;&quot;A&quot;&lt;/b&gt; &amp; Co" aria-label="Location: Café &lt;b&gt;&quot;A&quot;&lt;/b&gt; &amp; Co"><svg class="pin"></svg></span>')
    expect(globalThis.cardLocationMetaHtml('  ')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// countCheckboxes
// ---------------------------------------------------------------------------
describe('countCheckboxes', () => {
  beforeAll(() => {
    if (!globalThis.marked) (0, eval)(fs.readFileSync(path.join(FRONTEND, 'vendor-libs/marked.min.js'), 'utf8'))
  })

  it('R-10: counts the task items marked renders — not NBSP lines or code blocks; nested, * and ordered count', () => {
    const desc = '- A\n  - [x] nbsp\n  - [ ] nbsp\n  - [x] nested done\n```\n- [ ] in code\n```\n* [ ] star\n1. [X] ordered\n> - [ ] quoted\n'
    expect(globalThis.countCheckboxes(desc)).toEqual({ done: 2, total: 4 })
    expect(globalThis.countCheckboxes('no tasks here')).toBeNull()
    expect(globalThis.countCheckboxes('```\n- [ ] only in code\n```')).toBeNull()
    expect(globalThis.countCheckboxes('')).toBeNull()
  })

  it('R-11: Unicode spaces in a task prefix count as spaces (mdNormalizeTaskSpaces, cards.js) — same length, only task prefixes', () => {
    const src = fs.readFileSync(path.join(FRONTEND, 'cards.js'), 'utf8')
    const a = src.indexOf('const _MD_USP ='), b = src.indexOf('marked.use({ hooks: { preprocess: mdNormalizeTaskSpaces')
    ;(0, eval)(src.slice(a, b).replace(/^const /gm, 'var '))
    const desc = '- A\n  -\u00a0[x] one\n  - [\u00a0] two\n\u00a0\u00a0- [ ] three\ntext\u00a0with nbsp\n'
    const norm = globalThis.mdNormalizeTaskSpaces(desc)
    expect(norm.length).toBe(desc.length)
    expect(norm).toBe('- A\n  - [x] one\n  - [ ] two\n  - [ ] three\ntext\u00a0with nbsp\n')
    expect(globalThis.countCheckboxes(desc)).toEqual({ done: 1, total: 3 })
  })
})
