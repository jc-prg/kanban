'use strict';
// ── Phones: focus mode for text fields (same pattern as the CV-App's MobileFocus) ──────────────────
// While a Markdown editor or a large textarea is edited on a phone, it covers the screen and follows the
// visible area above the on-screen keyboard (visualViewport — iOS only shrinks that, not the layout
// viewport, when the keyboard opens). Header: title, Undo / Redo (phone keyboards have none) and "Done";
// the editor's formatting toolbar moves to a bar at the bottom, right above the keyboard. A placeholder of
// the same height keeps the dialog's layout, so nothing jumps when the field returns.
// The overlay parts live inside the field's dialog (`.modal-backdrop` / open `<dialog>`): a fixed element
// can't leave the stacking context (and, with backdrop-filter, the containing block) of its dialog.
// Users: editor.js (Markdown editors — enter / exit with the edit mode) and textareas with
// data-mobile-focus="<title>" (automatic on focus; "off" disables it).
const MobileFocus = (() => {
  const mq = window.matchMedia('(max-width: 639px), (pointer: coarse) and (max-height: 500px)');
  let cur = null;   // { el, ph, opts, host, toolbar?, scrollY, style }
  let hdr = null, backdrop = null, tools = null, hmenu = null, timer = null;

  const UNDO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>';
  const REDO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/></svg>';

  // Taps on the bars must not take the focus (and with it the keyboard) from the field
  function keepFocus(e) { if (e.target.closest('button, .note-tb-btn')) e.preventDefault(); }

  function build() {
    backdrop = document.createElement('div');
    backdrop.className = 'mfocus-backdrop';
    hdr = document.createElement('div');
    hdr.className = 'mfocus-header';
    hdr.innerHTML =
      '<span class="mfocus-title"></span>' +
      `<button type="button" class="mfocus-btn" data-act="undo" title="Undo" aria-label="Undo">${UNDO}</button>` +
      `<button type="button" class="mfocus-btn" data-act="redo" title="Redo" aria-label="Redo">${REDO}</button>` +
      '<button type="button" class="mfocus-done">Done</button>';
    tools = document.createElement('div');
    tools.className = 'mfocus-tools';
    // Headings: one "H1…" button in the bar (room for the rest), H1 / H2 / H3 in a menu above it
    hmenu = document.createElement('div');
    hmenu.className = 'context-menu mfocus-hmenu';
    hmenu.hidden = true;
    hmenu.innerHTML = ['h1', 'h2', 'h3'].map(h =>
      `<button type="button" class="ctx-item mfocus-hmenu-${h}" data-h="${h}">Heading ${h[1]}</button>`).join('');
    tools.append(hmenu);
    tools.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || !cur?.toolbar) return;
      if (b.classList.contains('mfocus-hbtn')) {
        hmenu.style.left = Math.max(4, Math.round(b.getBoundingClientRect().left)) + 'px';
        hmenu.hidden = !hmenu.hidden;
        return;
      }
      hmenu.hidden = true;
      // the toolbar's own (hidden) heading button does the formatting
      if (b.dataset.h) cur.toolbar.el.querySelector(`[data-fmt="${b.dataset.h}"]`)?.click();
    });
    document.addEventListener('pointerdown', e => { if (!hmenu.hidden && !e.target.closest('.mfocus-tools')) hmenu.hidden = true; }, true);
    for (const bar of [hdr, tools]) {
      bar.addEventListener('pointerdown', keepFocus);
      bar.addEventListener('mousedown', keepFocus);
    }
    hdr.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || !cur) return;
      if (b.classList.contains('mfocus-done')) { done(); return; }
      const fn = cur.opts[b.dataset.act];
      if (fn) fn(); else { cur.el.focus?.(); document.execCommand(b.dataset.act); }
    });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', layout);
    vv?.addEventListener('scroll', layout);
    window.addEventListener('resize', layout);
    window.addEventListener('hashchange', () => { if (cur) done(); });
    window.addEventListener('popstate', () => { if (cur) done(); });
  }

  function _vpGap() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vp-gap')) || 0;
  }

  function layout() {
    if (!cur) return;
    const vv = window.visualViewport;
    const top = vv ? vv.offsetTop : 0;
    // Keyboard open: the visible area is clearly shorter than the layout viewport
    const kb = !!vv && window.innerHeight - vv.height > 120;
    document.body.classList.toggle('mfocus-kb', kb);
    // iOS Home-Screen app: without the keyboard the layout viewport may end short of the screen (viewport.js)
    const h = (vv ? vv.height : window.innerHeight) + (kb ? 0 : _vpGap());
    const hh = hdr.offsetHeight;
    const th = cur.toolbar ? tools.offsetHeight : 0;
    hdr.style.top = top + 'px';
    cur.el.style.top = (top + hh) + 'px';
    cur.el.style.height = Math.max(80, Math.round(h - hh - th)) + 'px';
    tools.style.top = (top + h - th) + 'px';
    cur.opts.onLayout?.();
  }

  function _hostOf(el) {
    return el.closest('dialog[open], .modal-backdrop') || document.body;
  }

  /**
   * Shows el full-screen above the keyboard. opts: { title (string | fn), onDone, undo, redo, onLayout,
   * toolbar (element moved to the bottom bar while active), noHistory }. Returns false when not on a phone.
   */
  function enter(el, opts = {}) {
    if (!mq.matches || !el || !el.isConnected) return false;
    if (cur?.el === el) { cur.opts = { ...cur.opts, ...opts }; layout(); return true; }
    if (cur) exit(cur.el);
    if (!hdr) build();
    const host = _hostOf(el);
    host.append(backdrop, hdr, tools);
    const r = el.getBoundingClientRect();
    const ph = document.createElement('div');
    ph.className = 'mfocus-placeholder';
    ph.style.cssText = `height:${r.height}px;flex:0 0 ${r.height}px;`;
    el.before(ph);
    cur = { el, ph, opts, host, scrollY: window.scrollY, style: { top: el.style.top, height: el.style.height } };
    if (opts.toolbar) {
      cur.toolbar = { el: opts.toolbar, parent: opts.toolbar.parentNode, next: opts.toolbar.nextSibling };
      tools.prepend(opts.toolbar);
      const h1 = opts.toolbar.querySelector('[data-fmt="h1"]');
      if (h1) {
        const hb = document.createElement('button');
        hb.type = 'button';
        hb.className = 'note-tb-btn mfocus-hbtn';
        hb.title = 'Heading'; hb.setAttribute('aria-label', 'Heading');
        hb.textContent = 'H1…';
        h1.before(hb);
      }
    }
    hmenu.hidden = true;
    tools.hidden = !opts.toolbar;
    const t = typeof opts.title === 'function' ? opts.title() : opts.title;
    hdr.querySelector('.mfocus-title').textContent = t || '';
    hdr.querySelectorAll('.mfocus-btn').forEach(b => { b.hidden = !!opts.noHistory; });
    el.classList.add('mfocus-el');
    host.classList.add('mfocus-host');
    document.body.classList.add('mfocus-open');
    layout();
    // Safety net: the dialog closed (or the field went away) without a blur — never leave the overlay behind
    timer = setInterval(() => {
      if (cur && (!cur.el.isConnected || !cur.el.getClientRects().length)) exit(cur.el);
    }, 500);
    return true;
  }

  function exit(el) {
    if (!cur || (el && cur.el !== el)) return;
    const { el: e, ph, host, toolbar, scrollY, style } = cur;
    cur = null;
    clearInterval(timer);
    e.classList.remove('mfocus-el');
    e.style.top = style.top; e.style.height = style.height;
    ph.remove();
    toolbar?.el.querySelector('.mfocus-hbtn')?.remove();
    hmenu.hidden = true;
    if (toolbar) toolbar.parent?.insertBefore(toolbar.el, toolbar.next?.parentNode === toolbar.parent ? toolbar.next : null);
    host.classList.remove('mfocus-host');
    backdrop.remove(); hdr.remove(); tools.remove();
    document.body.classList.remove('mfocus-open', 'mfocus-kb');
    if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);   // iOS scrolls the document on focus
  }

  function done() {
    if (!cur) return;
    const c = cur;
    if (c.opts.onDone) c.opts.onDone();
    else document.activeElement?.blur?.();
    exit(c.el);
  }

  // Textareas with data-mobile-focus: automatically on focus
  function _isFocusTextarea(t) {
    return t instanceof HTMLTextAreaElement && !t.readOnly && !t.disabled
      && t.dataset.mobileFocus != null && t.dataset.mobileFocus !== 'off';
  }
  document.addEventListener('focusin', e => {
    if (_isFocusTextarea(e.target)) enter(e.target, { title: e.target.dataset.mobileFocus || 'Text' });
  });
  document.addEventListener('focusout', e => {
    if (!cur || e.target !== cur.el || !(cur.el instanceof HTMLTextAreaElement)) return;
    const el = cur.el;
    setTimeout(() => { if (document.activeElement !== el) exit(el); }, 0);
  });

  return { enter, exit, layout, isPhone: () => mq.matches, active: () => cur?.el || null };
})();
window.MobileFocus = MobileFocus;
