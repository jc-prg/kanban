// ---- Footnotes like Obsidian (cards, notes, detail panel, print) ----
// [^id] in the text + "[^id]: text" (usually at the end; indented lines continue it), ^[inline text].
// References become superscript numbers (order of first reference), the definitions a numbered list at
// the end of the rendered text with ↩ back links. References without a definition stay plain text.
// No href on the links ("#…" would change the page hash — #card: / #note: deep links); clicks jump between
// reference and footnote, hovering a reference shows the footnote text in a popover. Same as the CV-App's
// md-editor.js / md-live.js. Loaded after marked.min.js; extends the global marked, so every
// marked.parse() renders footnotes. Per-parse state is reset by the preprocess hook.
(function () {
  if (!window.marked) return;

  const _esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const _fn = { known: new Set(), defs: new Map(), order: [], refs: new Map(), inline: 0 };
  const FN_DEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?: {2,}|\t)[^\n]*)*)\n?/;

  marked.use({
    hooks: {
      preprocess(md) {
        _fn.known = new Set([...md.matchAll(/^ {0,3}\[\^([^\]\s]+)\]:/gm)].map(m => m[1]));
        _fn.defs = new Map(); _fn.order = []; _fn.refs = new Map(); _fn.inline = 0;
        return md;
      },
      postprocess(html) {
        const ids = [..._fn.order, ...[..._fn.defs.keys()].filter(id => !_fn.order.includes(id))];
        if (!ids.length) return html;
        const items = ids.map(id => {
          const n = _fn.refs.get(id) || 0;
          const back = Array.from({ length: n }, (_, k) =>
            `<a class="footnote-backref" role="link" data-fn-back="${_esc(id)}" data-fn-k="${k + 1}" title="Back to the text">↩︎</a>`).join(' ');
          return `<li data-fn-id="${_esc(id)}">${_fn.defs.get(id) ?? ''}${back ? ' ' + back : ''}</li>`;
        }).join('');
        return `${html}<section class="footnotes"><hr><ol>${items}</ol></section>`;
      },
    },
    extensions: [{
      name: 'footnoteDef',
      level: 'block',
      start(src) {
        const m = /(^|\n) {0,3}\[\^[^\]\s]+\]:/.exec(src);
        return m ? m.index + m[1].length : undefined;
      },
      tokenizer(src) {
        const m = FN_DEF_RE.exec(src);
        if (!m) return undefined;
        const text = m[2].replace(/\n(?: {2,}|\t)/g, '\n');
        const tok = { type: 'footnoteDef', raw: m[0], id: m[1], text, tokens: [] };
        this.lexer.inline(text, tok.tokens);
        return tok;
      },
      renderer(t) { _fn.defs.set(t.id, this.parser.parseInline(t.tokens)); return ''; },
    }, {
      name: 'footnoteRef',
      level: 'inline',
      start(src) { const i = src.search(/\[\^|\^\[/); return i < 0 ? undefined : i; },
      tokenizer(src) {
        let m = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
        if (m && _fn.known.has(m[1])) return { type: 'footnoteRef', raw: m[0], id: m[1] };
        m = /^\^\[([^\]\n]+)\]/.exec(src);
        if (m) {
          const tok = { type: 'footnoteRef', raw: m[0], id: `^${++_fn.inline}`, tokens: [] };
          this.lexer.inlineTokens(m[1], tok.tokens);
          return tok;
        }
        return undefined;
      },
      renderer(t) {
        if (t.tokens && !_fn.defs.has(t.id)) _fn.defs.set(t.id, this.parser.parseInline(t.tokens));
        let n = _fn.order.indexOf(t.id) + 1;
        if (!n) { _fn.order.push(t.id); n = _fn.order.length; }
        const k = (_fn.refs.get(t.id) || 0) + 1;
        _fn.refs.set(t.id, k);
        return `<sup class="footnote-ref" data-fn-ref="${_esc(t.id)}" data-fn-k="${k}"><a role="link">${n}</a></sup>`;
      },
    }],
  });

  // ---- Interaction: click → jump, hover → popover ----
  let _pop = null, _popTimer = null;

  function showFnPopover(anchor, html) {
    clearTimeout(_popTimer);
    if (!_pop) {
      _pop = document.createElement('div');
      _pop.className = 'fn-popover card-desc-preview';
      _pop.addEventListener('mouseenter', () => clearTimeout(_popTimer));
      _pop.addEventListener('mouseleave', () => hideFnPopover());
      document.body.appendChild(_pop);
    }
    _pop.innerHTML = html || '<span class="fn-popover-empty">Footnote not found</span>';
    _pop.style.display = 'block';
    const r = anchor.getBoundingClientRect();
    _pop.style.maxWidth = Math.min(380, window.innerWidth - 16) + 'px';
    const pw = _pop.offsetWidth, ph = _pop.offsetHeight;
    const left = Math.max(8, Math.min(r.left - 12, window.innerWidth - pw - 8));
    const top = r.bottom + 6 + ph > window.innerHeight ? Math.max(8, r.top - ph - 6) : r.bottom + 6;
    _pop.style.left = left + 'px';
    _pop.style.top = top + 'px';
  }

  function hideFnPopover(delay = 150) {
    clearTimeout(_popTimer);
    _popTimer = setTimeout(() => { if (_pop) _pop.style.display = 'none'; }, delay);
  }

  function _flash(el) {
    el.classList.remove('fn-flash');
    void el.offsetWidth;
    el.classList.add('fn-flash');
    setTimeout(() => el.classList.remove('fn-flash'), 1600);
  }

  // The rendered text a reference belongs to: the nearest ancestor holding a footnote list
  function _fnRoot(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.querySelector('section.footnotes')) return p;
    }
    return document;
  }
  function _fnItem(root, id) { return [...root.querySelectorAll('li[data-fn-id]')].find(li => li.dataset.fnId === id); }
  function _fnItemHtml(li) {
    if (!li) return '';
    const c = li.cloneNode(true);
    c.querySelectorAll('.footnote-backref').forEach(a => a.remove());
    return c.innerHTML;
  }

  document.addEventListener('click', e => {
    const ref = e.target.closest?.('.footnote-ref');
    const back = !ref && e.target.closest?.('.footnote-backref');
    if (!ref && !back) return;
    e.preventDefault();
    const root = _fnRoot(ref || back);
    if (ref) {
      const li = _fnItem(root, ref.dataset.fnRef);
      if (li) { hideFnPopover(0); li.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); _flash(li); }
    } else {
      const sup = [...root.querySelectorAll('.footnote-ref')]
        .find(s => s.dataset.fnRef === back.dataset.fnBack && s.dataset.fnK === back.dataset.fnK);
      if (sup) { sup.scrollIntoView({ block: 'center', behavior: 'smooth' }); _flash(sup); }
    }
  });
  document.addEventListener('mouseover', e => {
    const ref = e.target.closest?.('.footnote-ref');
    if (!ref || ref.contains(e.relatedTarget)) return;
    showFnPopover(ref, _fnItemHtml(_fnItem(_fnRoot(ref), ref.dataset.fnRef)));
  });
  document.addEventListener('mouseout', e => {
    const ref = e.target.closest?.('.footnote-ref');
    if (ref && !ref.contains(e.relatedTarget)) hideFnPopover();
  });
  // A popover must not stay behind when its dialog closes or the content scrolls away
  document.addEventListener('scroll', () => { if (_pop?.style.display === 'block') hideFnPopover(0); }, true);
})();
