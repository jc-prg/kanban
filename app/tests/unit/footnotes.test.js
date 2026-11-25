'use strict'
/**
 * Obsidian footnotes — FN-1 … FN-6
 *
 * frontend/footnotes.js extends the real marked bundle ([^id] references, "[^id]: text" definitions,
 * ^[inline] footnotes) and wires click / hover handlers on the document (jsdom).
 */

const fs   = require('fs')
const path = require('path')

const FRONTEND = path.resolve(__dirname, '../../frontend')

let marked

beforeAll(() => {
  const markedSrc = fs.readFileSync(path.join(FRONTEND, 'vendor-libs/marked.min.js'), 'utf8')
  const mod = { exports: {} }
  new Function('module', 'exports', 'define', markedSrc)(mod, mod.exports, undefined)
  marked = mod.exports.marked || mod.exports
  const src = fs.readFileSync(path.join(FRONTEND, 'footnotes.js'), 'utf8')
  new Function('window', 'marked', 'document', src)({ marked, innerWidth: 1000, innerHeight: 800 }, marked, document)
})

function render(md) {
  const div = document.createElement('div')
  div.innerHTML = marked.parse(md)
  return div
}

test('FN-1 references become numbers in order of first use, definitions a list at the end', () => {
  const el = render('Alpha[^b] and beta[^a].\n\nAgain[^b].\n\n[^a]: Source **A**\n[^b]: Source B\n')
  const sups = [...el.querySelectorAll('sup.footnote-ref')]
  expect(sups.map(s => s.textContent)).toEqual(['1', '2', '1'])
  expect(sups.map(s => s.dataset.fnRef)).toEqual(['b', 'a', 'b'])
  expect(sups.map(s => s.dataset.fnK)).toEqual(['1', '1', '2'])
  const items = [...el.querySelectorAll('section.footnotes li')]
  expect(items.map(li => li.dataset.fnId)).toEqual(['b', 'a'])
  expect(items[1].querySelector('strong').textContent).toBe('A')
  expect(items[0].querySelectorAll('.footnote-backref')).toHaveLength(2)
  expect(el.lastElementChild.matches('section.footnotes')).toBe(true)
  expect(el.textContent).not.toContain('[^')
  expect(el.querySelector('a[href]')).toBeNull()      // no "#" links (hash routes of the app)
})

test('FN-2 inline footnotes ^[text] and indented continuation lines', () => {
  const el = render('Text^[inline *note*] end[^x].\n\n[^x]: first line\n    second line\n')
  const items = [...el.querySelectorAll('section.footnotes li')]
  expect(items).toHaveLength(2)
  expect(items[0].querySelector('em').textContent).toBe('note')
  expect(items[1].textContent).toContain('first line\nsecond line')
})

test('FN-3 references without a definition stay text; no list when there are no footnotes', () => {
  const el = render('Just [^missing] here.')
  expect(el.querySelector('sup')).toBeNull()
  expect(el.textContent).toContain('[^missing]')
  expect(el.querySelector('section.footnotes')).toBeNull()
})

test('FN-4 state is reset per parse', () => {
  render('A[^1]\n\n[^1]: one\n')
  const el = render('B^[two]')
  expect(el.querySelectorAll('section.footnotes li')).toHaveLength(1)
  expect(el.querySelector('sup').textContent).toBe('1')
})

test('FN-5 a definition right below a paragraph line is not swallowed by it', () => {
  const el = render('Para with ref[^n]\n[^n]: note text')
  expect(el.querySelector('p').textContent).not.toContain('note text')
  expect(el.querySelector('section.footnotes li').textContent).toContain('note text')
})

test('FN-6 hovering a reference shows the footnote text (without back links) in a popover', () => {
  const el = render('Ref[^a]\n\n[^a]: The *source*\n')
  document.body.appendChild(el)
  el.querySelector('.footnote-ref a').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  const pop = document.querySelector('.fn-popover')
  expect(pop.style.display).toBe('block')
  expect(pop.querySelector('em').textContent).toBe('source')
  expect(pop.querySelector('.footnote-backref')).toBeNull()
  el.remove()
})
