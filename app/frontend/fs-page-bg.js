'use strict';
// ── Phones: page background = the header colour while a full-screen surface is open ─────────────────
// A full-screen widget, dialog or view (fullscreen tile, detail panel / editors / settings, calendar / mail
// full-screen mode, attachment viewer …) is found the way Safari 26 finds the colour for the status bar: the
// element at the top edge, up to its fixed container. When that container covers the screen, its flat colour
// — statusbar.css paints it in the header's colour, for cards the card colour (--detail-accent) — becomes the
// page background (<html> and <body>: rubber-band overscroll, the band below the viewport, the status bar).
// Generic on purpose: a new full-screen surface only needs its container in statusbar.css.
const FsPageBg = (() => {
  let raf = 0, current = '';

  const opaque = (c) => !!c && c !== 'transparent' && !/rgba?\(.*,\s*0(\.\d+)?\)$/.test(c) && !/\/\s*0?\.\d+\)$/.test(c);

  /** Background colour of the full-screen surface at the top edge, or '' when none is open. */
  function surfaceColor() {
    if (!window.MobileFocus?.isPhone()) return '';
    const w = innerWidth, h = innerHeight;
    let el = document.elementFromPoint(Math.round(w / 2), 0);
    while (el && el !== document.body && getComputedStyle(el).position !== 'fixed') el = el.parentElement;
    if (!el || el === document.body) return '';
    const r = el.getBoundingClientRect();
    if (r.top > 0 || r.left > 0 || r.right < w - 1 || r.bottom < h - 1) return '';   // not full screen
    const bg = getComputedStyle(el).backgroundColor;
    return opaque(bg) ? bg : '';
  }

  function sync() {
    raf = 0;
    const c = surfaceColor();
    if (c === current) return;
    current = c;
    const root = document.documentElement;
    if (c) { root.style.setProperty('--fs-page-bg', c); root.dataset.fsPageBg = ''; }
    else { root.style.removeProperty('--fs-page-bg'); delete root.dataset.fsPageBg; }
  }

  function schedule() { if (!raf) raf = requestAnimationFrame(sync); }

  // Surfaces open / close by class, style (display) or hidden changes anywhere — one check per frame at most;
  // animations (fade / scale in) end later, so check once more afterwards
  new MutationObserver(schedule).observe(document.documentElement,
    { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  addEventListener('resize', schedule);
  document.addEventListener('animationend', schedule, true);
  schedule();

  return { sync, surfaceColor };
})();
window.FsPageBg = FsPageBg;
