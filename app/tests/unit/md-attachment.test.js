'use strict'
/**
 * Markdown attachment preview (cards.js `_attachType` 'md', `_mdAttachmentElement`) — MDA-1 … MDA-4
 *
 * Environment: jsdom. The helpers are cut out of cards.js and evaluated together with
 * the vendored marked + DOMPurify, so the real sanitiser runs.
 */

const fs   = require('fs')
const path = require('path')

const FRONTEND = path.resolve(__dirname, '../../frontend')

beforeAll(() => {
  const ev = src => (0, eval)(src)
  if (!globalThis.marked)    ev(fs.readFileSync(path.join(FRONTEND, 'vendor-libs/marked.min.js'), 'utf8'))
  if (!globalThis.DOMPurify) ev(fs.readFileSync(path.join(FRONTEND, 'vendor-libs/purify.min.js'), 'utf8'))
  const src = fs.readFileSync(path.join(FRONTEND, 'cards.js'), 'utf8')
  const cut = (from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a)
    expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a)
    return src.slice(a, b)
  }
  ev(cut('const _SVG_SAFE_ATTR =', '\ndocument.addEventListener').replace(/^const /gm, 'var '))
  ev(cut('function _attachType(', 'async function _openInNewTab').replace(/^const /gm, 'var '))
})

describe('Markdown attachment preview', () => {
  it('MDA-1: _attachType recognises .md / .markdown (any case), others unchanged', () => {
    expect(globalThis._attachType('readme.md')).toBe('md')
    expect(globalThis._attachType('Notes.MARKDOWN')).toBe('md')
    expect(globalThis._attachType('a.pdf')).toBe('pdf')
    expect(globalThis._attachType('a.txt')).toBe('other')
  })

  it('MDA-5: .svg counts as an image (fullscreen preview button in the card attachment list)', () => {
    expect(globalThis._attachType('logo.SVG')).toBe('image')
  })

  it('MDA-2: renders + sanitises; external links open in a new tab, other links lose their href', () => {
    const el = globalThis._mdAttachmentElement(
      '# Hello\n\n<script>window.__x = 1</script><img src="x" onerror="window.__x = 2">\n\n' +
      '[ext](https://example.com) [mail](mailto:a@b.c) [rel](other.md) [att](attachment:f.pdf)\n')
    expect(el.classList.contains('attach-viewer-md')).toBe(true)
    expect(el.querySelector('h1').textContent).toBe('Hello')
    expect(el.querySelector('script')).toBeNull()
    expect(el.innerHTML).not.toContain('onerror')
    const links = Object.fromEntries([...el.querySelectorAll('a')].map(a => [a.textContent, a]))
    expect(links.ext.getAttribute('target')).toBe('_blank')
    expect(links.ext.getAttribute('rel')).toBe('noopener noreferrer')
    expect(links.mail.getAttribute('href')).toBe('mailto:a@b.c')
    expect(links.rel.hasAttribute('href')).toBe(false)
    expect(links.att.hasAttribute('href')).toBe(false)
    expect(window.__x).toBeUndefined()
  })

  it('MDA-4: tables sit in a horizontally scrolling .attach-viewer-table wrapper', () => {
    const el = globalThis._mdAttachmentElement('| a | b |\n|---|---|\n| 1 | 2 |\n')
    const t = el.querySelector('table')
    expect(t.parentElement.className).toBe('attach-viewer-table')
    expect(t.parentElement.parentElement).toBe(el)
  })

  it('MDA-3: text over 1 MB is shown as plain text, not parsed', () => {
    const big = '# Big\n' + 'x'.repeat(1024 * 1024)
    const el = globalThis._mdAttachmentElement(big)
    expect(el.querySelector('h1')).toBeNull()
    expect(el.querySelector('pre').textContent).toBe(big)
  })
})
