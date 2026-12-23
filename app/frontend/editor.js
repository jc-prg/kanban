import {
  EditorView,
  EditorState,
  Decoration,
  ViewPlugin,
  RangeSetBuilder,
  keymap,
  drawSelection,
  highlightActiveLine,
  syntaxHighlighting,
  HighlightStyle,
  indentOnInput,
  bracketMatching,
  history,
  historyKeymap,
  defaultKeymap,
  markdown,
  tags,
  GFM,
} from './vendor-libs/codemirror-bundle.js';

// ---- syntax highlight style (adapts to app dark/light theme) ----
const _darkStyle = HighlightStyle.define([
  { tag: tags.heading1, color: '#ffffff', fontWeight: 'bold', fontSize: '1.3em',  fontFamily: "'Syne', sans-serif" },
  { tag: tags.heading2, color: '#ffffff', fontWeight: 'bold', fontSize: '1.15em', fontFamily: "'Syne', sans-serif" },
  { tag: tags.heading3, color: '#ffffff', fontWeight: 'bold',                     fontFamily: "'Syne', sans-serif" },
  { tag: tags.strong,         color: '#f2f2fa', fontWeight: 'bold' },
  { tag: tags.emphasis,       color: '#d4cfff', fontStyle: 'italic' },
  { tag: tags.strikethrough,  color: '#9090b0', textDecoration: 'line-through' },
  { tag: tags.link,           color: '#7c6af7', textDecoration: 'underline' },
  { tag: tags.url,            color: '#7c6af7' },
  { tag: tags.monospace,      color: '#a8d8a8', fontFamily: "'DM Mono', monospace" },
  { tag: tags.meta,           color: '#9090b0' },
  { tag: tags.processingInstruction, color: '#9090b0' },
  { tag: tags.punctuation,    color: '#6060a0' },
  { tag: tags.quote,          color: '#c4b5fd', fontStyle: 'italic' },
  { tag: tags.list,           color: 'inherit' },
]);

const _lightStyle = HighlightStyle.define([
  { tag: tags.heading1, color: '#1a1a2e', fontWeight: 'bold', fontSize: '1.3em',  fontFamily: "'Syne', sans-serif" },
  { tag: tags.heading2, color: '#1a1a2e', fontWeight: 'bold', fontSize: '1.15em', fontFamily: "'Syne', sans-serif" },
  { tag: tags.heading3, color: '#1a1a2e', fontWeight: 'bold',                     fontFamily: "'Syne', sans-serif" },
  { tag: tags.strong,         color: '#1a1a2e', fontWeight: 'bold' },
  { tag: tags.emphasis,       color: '#2a1a6e', fontStyle: 'italic' },
  { tag: tags.strikethrough,  color: '#707088', textDecoration: 'line-through' },
  { tag: tags.link,           color: '#5b4de0', textDecoration: 'underline' },
  { tag: tags.url,            color: '#5b4de0' },
  { tag: tags.monospace,      color: '#1a6b1a', fontFamily: "'DM Mono', monospace" },
  { tag: tags.meta,           color: '#707088' },
  { tag: tags.processingInstruction, color: '#707088' },
  { tag: tags.punctuation,    color: '#9090b0' },
  { tag: tags.quote,          color: '#4a3ddb', fontStyle: 'italic' },
  { tag: tags.list,           color: 'inherit' },
]);

function _highlightExtension() {
  const dark  = window.matchMedia('(prefers-color-scheme: dark)');
  // App default is dark; light only when media query explicitly matches light
  const light = window.matchMedia('(prefers-color-scheme: light)');
  return syntaxHighlighting(light.matches ? _lightStyle : _darkStyle, { fallback: true });
}

// ---- registry ----
const _editors = new Map(); // id → { view, preview, editorWrap }

// ---- <u>underline</u> ViewPlugin ----
const _ulMark = Decoration.mark({ class: 'cm-underline' });

function _buildUlDecorations(view) {
  const builder = new RangeSetBuilder();
  const re = /<u>([^<\n]*)<\/u>/g;
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      builder.add(from + m.index, from + m.index + m[0].length, _ulMark);
    }
  }
  return builder.finish();
}

const _ulPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) { this.decorations = _buildUlDecorations(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged) this.decorations = _buildUlDecorations(u.view);
    }
  },
  { decorations: v => v.decorations }
);

// ---- ==highlight== ViewPlugin ----
const _hlMark = Decoration.mark({ class: 'cm-highlight' });

function _buildHlDecorations(view) {
  const builder = new RangeSetBuilder();
  const re = /==([^=\n]+)==/g;
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      builder.add(from + m.index, from + m.index + m[0].length, _hlMark);
    }
  }
  return builder.finish();
}

const _hlPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) { this.decorations = _buildHlDecorations(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged) this.decorations = _buildHlDecorations(u.view);
    }
  },
  { decorations: v => v.decorations }
);

// ---- preview helpers ----

// Walk src and rendered in parallel, advancing src for markdown-syntax chars that have
// no counterpart in rendered text. Returns the src index corresponding to renderedPrefix.length.
function _alignToSource(src, renderedPrefix) {
  let si = 0, ri = 0;
  while (ri < renderedPrefix.length && si < src.length) {
    if (src[si] === renderedPrefix[ri]) { si++; ri++; }
    else si++;
  }
  return si;
}

// After rendering, stamp data-sc (source char offset) and data-sc-len on each direct-child
// block element and on direct <li> children of lists.
function _annotateBlocks(el, text) {
  if (!window.marked) return;
  const tokens = marked.lexer(text);
  const infos = [];
  const fnDefs = new Map();   // footnote id → source of its definition (rendered as the list at the end, footnotes.js)
  let pos = 0;
  for (const token of tokens) {
    if (token.type === 'footnoteDef') {
      if (!fnDefs.has(token.id)) fnDefs.set(token.id, { pos, len: token.raw.length });
    } else if (token.type !== 'space') {
      infos.push({ pos, len: token.raw.length });
      if (token.items) {
        let iPos = pos;
        for (const item of token.items) {
          infos.push({ pos: iPos, len: item.raw.length });
          iPos += item.raw.length;
        }
      }
    }
    pos += token.raw.length;
  }
  let idx = 0;
  for (const child of el.children) {
    if (idx >= infos.length) break;
    const info = infos[idx++];
    child.dataset.sc = info.pos;
    child.dataset.scLen = info.len;
    if (child.tagName === 'UL' || child.tagName === 'OL') {
      for (const li of child.querySelectorAll(':scope > li')) {
        if (idx >= infos.length) break;
        const linfo = infos[idx++];
        li.dataset.sc = linfo.pos;
        li.dataset.scLen = linfo.len;
      }
    }
  }
  for (const li of el.querySelectorAll(':scope > section.footnotes li[data-fn-id]')) {
    const def = fnDefs.get(li.dataset.fnId);
    if (def) { li.dataset.sc = def.pos; li.dataset.scLen = def.len; }
  }
}

// Source offsets of the ' ' / 'x' inside every task checkbox marked renders, in document order (-1 when not found).
// Taken from marked's own tokens, not a regex over the text: lines a regex counts but marked doesn't render as a
// task (task syntax inside code blocks …) would shift every later click onto an earlier box. Unicode spaces in task
// prefixes count as spaces (mdNormalizeTaskSpaces, cards.js), as in marked.parse.
function _taskCheckPositions(text) {
  const out = [];
  if (!window.marked) return out;
  // Same text marked.parse sees (preprocess hook in cards.js) — length-preserving, so offsets match the source
  if (window.mdNormalizeTaskSpaces) text = window.mdNormalizeTaskSpaces(text);
  let cursor = 0;
  const walk = tokens => {
    for (const t of tokens || []) {
      if (t.type === 'list') {
        for (const item of t.items) {
          if (item.task) {
            const first = item.raw.split('\n')[0];   // marker line, verbatim in the source (nested: minus indentation)
            const at = text.indexOf(first, cursor);
            const br = first.indexOf('[');
            if (at >= 0 && br >= 0) { out.push(at + br + 1); cursor = at + first.length; }
            else out.push(-1);
          }
          walk(item.tokens);
        }
      } else if (t.tokens) walk(t.tokens);   // blockquotes
    }
  };
  walk(marked.lexer(text));
  return out;
}

function _enhanceCheckboxes(entry) {
  entry.preview.querySelectorAll('input[type="checkbox"]').forEach((cb, i) => {
    cb.removeAttribute('disabled');
    cb.addEventListener('click', e => {
      e.stopPropagation();
      const text = entry.view.state.doc.toString();
      const pos = _taskCheckPositions(text)[i];
      if (pos == null || pos < 0) return;
      const ch = text[pos];
      if (ch == null || ch === '\n' || ch === ']') return;
      entry.view.dispatch({ changes: { from: pos, to: pos + 1, insert: ch === 'x' || ch === 'X' ? ' ' : 'x' } });
      _renderPreview(entry, entry.view.state.doc.toString());
    });
  });
}

// ---- Attachment images in rendered Markdown ----
// Images pointing at an attachment (`_attachments/…` in notes, `attachment:…` in cards) are no URLs the browser can
// load: put in with innerHTML they show the broken-image icon until a resolver swaps in a blob URL. They are inserted
// with a loading placeholder instead (`data-att-src`, class att-img--loading); loadAttachmentImage fetches each file
// once and keeps its blob URL, so switching between editing and preview shows them at once. Used by the card / note
// editors (cards.js, features/notes/frontend/notes.js) and the detail panel (dashboard.js) via window.attachImg.
const _ATT_SRC_RE    = /^(?:_attachments\/|attachment:)/;
const _ATT_PIXEL     = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const _ATT_CACHE_MAX = 200;
const _attCache      = new Map();   // url → Promise<blob URL>

function _deferAttachmentImages(root) {
  for (const img of root.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src');
    if (!_ATT_SRC_RE.test(src)) continue;
    img.dataset.attSrc = src;
    img.src = _ATT_PIXEL;
    img.classList.add('att-img--loading');
  }
}

/** Puts sanitized HTML into `el` without letting attachment images load (and show as broken) before they are resolved. */
function setAttachmentHtml(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  _deferAttachmentImages(tpl.content);   // template content loads nothing
  el.replaceChildren(tpl.content);
}

/** Attachment reference of an image: the deferred one, else its src. */
function attachmentSrc(img) {
  return img.dataset.attSrc || img.getAttribute('src') || '';
}

/** Blob URL of an attachment, fetched once and cached; rejects when it cannot be loaded. */
function attachmentBlobUrl(url) {
  let p = _attCache.get(url);
  if (!p) {
    p = fetch(url).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }).then(b => URL.createObjectURL(b));
    _attCache.set(url, p);
    p.catch(() => _attCache.delete(url));
    if (_attCache.size > _ATT_CACHE_MAX) {
      const [oldest, old] = _attCache.entries().next().value;
      _attCache.delete(oldest);
      old.then(u => URL.revokeObjectURL(u)).catch(() => {});
    }
  }
  return p;
}

/**
 * Shows an attachment in `img`: the first of `urls` that loads (cached blob URL). PDFs (`pdf: true`) replace the
 * image with an embed. The placeholder stays until then; the broken-image icon only when nothing could be loaded.
 */
async function loadAttachmentImage(img, urls, { pdf = false } = {}) {
  for (const url of [].concat(urls).filter(Boolean)) {
    try {
      const obj = await attachmentBlobUrl(url);
      if (pdf) {
        const embed = document.createElement('embed');
        embed.src = obj; embed.type = 'application/pdf'; embed.className = 'md-pdf-embed';
        img.replaceWith(embed);
      } else {
        img.src = obj;
        img.classList.remove('att-img--loading');
      }
      return obj;
    } catch { /* next source */ }
  }
  img.classList.remove('att-img--loading');
  img.classList.add('att-img--broken');
  img.src = 'data:,';   // not an image → the browser's broken-image icon
  return null;
}

/** Drops cached copies (after an upload / delete of that file). `url` or a prefix ending in "/". */
function forgetAttachment(url) {
  for (const [k, p] of [..._attCache]) {
    if (k === url || (url.endsWith('/') && k.startsWith(url))) { _attCache.delete(k); p.then(u => URL.revokeObjectURL(u)).catch(() => {}); }
  }
}

window.attachImg = { setHtml: setAttachmentHtml, src: attachmentSrc, blobUrl: attachmentBlobUrl, load: loadAttachmentImage, forget: forgetAttachment };

// Possible line breaks (<wbr>) in the preview: before / after inline `code`, before opening brackets ( [ { and
// after closing brackets ) ] } — so long unbroken runs wrap. Not inside <pre>; no break before trailing punctuation.
function _addBreakOpportunities(root) {
  const skip = 'pre, script, style, textarea';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement.closest(skip) && /[()[\]{}]/.test(n.nodeValue)) nodes.push(n);
  }
  for (const n of nodes) {
    const parts = n.nodeValue.split(/(?<=[)\]}])(?![\s.,;:!?)\]}])|(?<!^)(?=[([{])/);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((p, i) => {
      if (i) frag.appendChild(document.createElement('wbr'));
      frag.appendChild(document.createTextNode(p));
    });
    n.replaceWith(frag);
  }
  root.querySelectorAll('code').forEach(c => {
    if (c.closest(skip)) return;
    c.before(document.createElement('wbr'));
    c.after(document.createElement('wbr'));
  });
}

window.addBreakOpportunities = _addBreakOpportunities;

function _renderPreview(entry, text) {
  const el = entry.preview;
  if (!text || !text.trim()) {
    el.innerHTML = '';
    el.classList.add('cm-preview--empty');
    return;
  }
  el.classList.remove('cm-preview--empty');
  const raw = window.marked ? window.marked.parse(text) : text.replace(/\n/g, '<br>');
  const opts = Object.assign({ ADD_ATTR: ['target'] }, entry.sanitizeOpts);
  setAttachmentHtml(el, window.DOMPurify ? window.DOMPurify.sanitize(raw, opts) : raw);
  el.querySelectorAll('a[href^="http://"], a[href^="https://"]').forEach(a => {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });
  _addBreakOpportunities(el);
  if (window.buildToc) window.buildToc(el);
  if (entry.onPreview) entry.onPreview(el);
  _annotateBlocks(el, text);
  _enhanceCheckboxes(entry);
}

// srcPos: char offset in source to place cursor (optional).
// viewFraction: 0–1 — where in the editor viewport the cursor should appear (optional).
function _activateEditor(id, srcPos, viewFraction) {
  const entry = _editors.get(id);
  if (!entry) return;
  entry.preview.style.display = 'none';
  entry.editorWrap.style.display = '';

  const view = entry.view;
  // The editor was display: none — let CodeMirror measure its real size before it draws.
  view.requestMeasure();
  if (srcPos !== undefined) {
    const clampedPos = Math.max(0, Math.min(view.state.doc.length, srcPos));
    // Scroll through CodeMirror (scrollIntoView effect), never via scrollTop from outside: CodeMirror only
    // draws the lines it measured as visible, and a scrollTop set afterwards left its viewport at the old
    // position — only the cursor line was drawn, the text before and after it stayed blank (same fix as the CV-App).
    const scroller = view.scrollDOM;
    const yMargin = viewFraction !== undefined
      ? Math.max(4, Math.min(viewFraction * scroller.clientHeight - 10, scroller.clientHeight * 0.85))
      : scroller.clientHeight / 3;
    view.dispatch({
      selection: { anchor: clampedPos },
      effects: EditorView.scrollIntoView(clampedPos, { y: 'start', yMargin }),
    });
  }

  _mfEnter(id, entry);
  view.focus();
  requestAnimationFrame(() => view.requestMeasure());
}

// ---- phones: full-screen editor above the keyboard (MobileFocus in mobile-focus.js) ----
// Title source (the dialog's title field) and the formatting toolbar that moves to the bottom bar
const _mfFields = {
  cardDesc:     { title: 'cardText',      fallback: 'Description', toolbar: 'cardDescToolbar' },
  notePageDesc: { title: 'notePageTitle', fallback: 'Note',        toolbar: 'noteDescToolbar' },
};

function _mfHistory(view, key) {
  historyKeymap.find(k => k.key === key)?.run(view);
  view.focus();
}

function _mfEnter(id, entry) {
  const mf = window.MobileFocus;
  if (!mf) return;
  const f = _mfFields[id] || {};
  const view = entry.view;
  entry.mfH = Infinity;
  mf.enter(entry.mount, {
    title: () => document.getElementById(f.title)?.value.trim().split('\n')[0] || f.fallback || 'Text',
    toolbar: f.toolbar ? document.getElementById(f.toolbar) : null,
    onDone: () => view.contentDOM.blur(),   // focusout → _deactivateEditor → preview + exit
    undo: () => _mfHistory(view, 'Mod-z'),
    redo: () => _mfHistory(view, 'Mod-y'),
    // Keyboard opened (area got smaller): keep the cursor line in sight
    onLayout: () => {
      const h = entry.mount.offsetHeight;
      view.requestMeasure();
      if (h < entry.mfH - 20 && view.hasFocus) {
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest', yMargin: 48 }) });
      }
      entry.mfH = h;
    },
  });
}

function _deactivateEditor(id) {
  const entry = _editors.get(id);
  if (!entry) return;
  window.MobileFocus?.exit(entry.mount);
  entry.lastCursor = entry.view.state.selection.main.head;   // images uploaded later go here
  _renderPreview(entry, entry.view.state.doc.toString());
  entry.editorWrap.style.display = 'none';
  entry.preview.style.display = '';
  // Re-apply find highlights if find bar is open
  const st = _findState.get(id);
  if (st && st.bar.style.display !== 'none' && st.matches.length) {
    _applyFindHighlights(entry, st, st.idx);
  }
}

// ---- internal helpers ----
function _wrapSel(view, open, close) {
  const { from, to } = view.state.selection.main;
  const selected = view.state.doc.sliceString(from, to);
  const insert = open + selected + close;
  view.dispatch({
    changes: { from, to, insert },
    selection: selected ? { anchor: from, head: from + insert.length }
                        : { anchor: from + open.length },
  });
  view.focus();
}

function _linePrefix(view, prefix) {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  view.dispatch({ changes: { from: line.from, to: line.from, insert: prefix } });
  view.focus();
}

function _insertBlock(view, text, cursorOffset) {
  const { from } = view.state.selection.main;
  const doc = view.state.doc.toString();
  const needNl = from > 0 && doc[from - 1] !== '\n';
  const insert = (needNl ? '\n' : '') + text;
  const anchor = from + (needNl ? 1 : 0) + cursorOffset;
  view.dispatch({
    changes: { from, to: from, insert },
    selection: { anchor },
  });
  view.focus();
}

// ---- public API ----

function createMarkdownEditor(id, { onChange, onPreview, sanitizeOpts } = {}) {
  if (_editors.has(id)) return _editors.get(id).view;
  const mount  = document.getElementById(id + '-mount');
  const mirror = document.getElementById(id); // hidden textarea
  if (!mount) return null;

  // Preview pane — shown by default, click to edit
  const preview = document.createElement('div');
  preview.className = 'cm-preview card-desc-preview';
  mount.appendChild(preview);

  // Editor wrapper — hidden until activated
  const editorWrap = document.createElement('div');
  editorWrap.className = 'cm-editor-wrap';
  editorWrap.style.display = 'none';
  mount.appendChild(editorWrap);

  const view = new EditorView({
    state: EditorState.create({
      doc: mirror?.value || '',
      extensions: [
        history(),
        drawSelection(),
        highlightActiveLine(),
        _highlightExtension(),
        indentOnInput(),
        bracketMatching(),
        markdown({ extensions: GFM }),
        EditorView.lineWrapping,
        _ulPlugin,
        _hlPlugin,
        keymap.of([
          ...historyKeymap,
          { key: 'Ctrl-b', run: v => { _wrapSel(v, '**', '**');     return true; } },
          { key: 'Ctrl-i', run: v => { _wrapSel(v, '*', '*');       return true; } },
          { key: 'Ctrl-m', run: v => { _wrapSel(v, '==', '==');     return true; } },
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of(update => {
          if (!update.docChanged) return;
          const val = update.state.doc.toString();
          if (mirror) mirror.value = val;
          if (onChange) onChange(val);
        }),
      ],
    }),
    parent: editorWrap,
  });

  const entry = { view, mount, preview, editorWrap, onPreview, sanitizeOpts };
  _editors.set(id, entry);

  // Render initial preview
  _renderPreview(entry, mirror?.value || '');

  // Click preview → switch to editor, placing cursor at the clicked position
  preview.addEventListener('click', e => {
    if (e.target.closest('.footnote-ref, .footnote-backref')) return;   // jump inside the preview (footnotes.js)
    const previewRect = preview.getBoundingClientRect();
    const viewFraction = Math.max(0, Math.min(1, (e.clientY - previewRect.top) / preview.clientHeight));

    // Resolve exact caret position (Chrome/Safari vs Firefox API)
    const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY) ?? (() => {
      if (!document.caretPositionFromPoint) return null;
      const p = document.caretPositionFromPoint(e.clientX, e.clientY);
      return p ? { startContainer: p.offsetNode, startOffset: p.offset } : null;
    })();

    let srcPos;
    if (caret) {
      const { startContainer: node, startOffset: offset } = caret;
      // Walk up DOM to nearest block annotated with data-sc
      let blockEl = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      while (blockEl && blockEl !== preview && blockEl.dataset.sc === undefined) {
        blockEl = blockEl.parentElement;
      }
      if (blockEl && blockEl !== preview && blockEl.dataset.sc !== undefined) {
        const srcStart = +blockEl.dataset.sc;
        const src = entry.view.state.doc.sliceString(srcStart, srcStart + +blockEl.dataset.scLen);
        // Collect rendered text from block start up to the click point
        let renderedPrefix = '';
        const tw = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
        let tNode;
        while ((tNode = tw.nextNode())) {
          if (tNode === node) { renderedPrefix += tNode.textContent.slice(0, offset); break; }
          renderedPrefix += tNode.textContent;
        }
        srcPos = srcStart + _alignToSource(src, renderedPrefix);
      }
    }

    _activateEditor(id, srcPos, viewFraction);
  });

  // Focus leaves editorWrap → switch back to preview (unless focus moved to the find bar)
  editorWrap.addEventListener('focusout', e => {
    const st = _findState.get(id);
    if (st?.bar.contains(e.relatedTarget)) return;
    if (!editorWrap.contains(e.relatedTarget)) _deactivateEditor(id);
  });

  return view;
}

function getEditorValue(id) {
  const entry = _editors.get(id);
  if (entry) return entry.view.state.doc.toString();
  return document.getElementById(id)?.value ?? '';
}

function setEditorValue(id, text) {
  const entry = _editors.get(id);
  if (entry) {
    entry.lastCursor = null;
    entry.view.dispatch({ changes: { from: 0, to: entry.view.state.doc.length, insert: text } });
    _renderPreview(entry, text);
    // Return to preview mode when value is set programmatically
    window.MobileFocus?.exit(entry.mount);
    entry.editorWrap.style.display = 'none';
    entry.preview.style.display = '';
    return;
  }
  const el = document.getElementById(id);
  if (el) el.value = text;
}

function insertAtCursor(id, text) {
  const entry = _editors.get(id);
  if (!entry) return;
  _activateEditor(id);
  const { from, to } = entry.view.state.selection.main;
  entry.view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
  });
  entry.view.focus();
}

// An uploaded file's Markdown: files into the attachment list at the end, images at the last cursor
// position of the edit mode, else above that list (_attachmentEdit in attach-list.js). The mode stays.
function addAttachmentLink(id, md, image = false) {
  const entry = _editors.get(id);
  const el = entry ? null : document.getElementById(id);
  if (!entry && !el) return;
  const active = entry ? entry.editorWrap.style.display !== 'none' : document.activeElement === el;
  const text = entry ? entry.view.state.doc.toString() : el.value;
  const cursor = entry ? (active ? entry.view.state.selection.main.head : entry.lastCursor ?? null)
                       : (active ? el.selectionStart : null);
  const edit = window._attachmentEdit(text, md, { image, cursor });
  if (!edit) return;
  if (!entry) {
    el.value = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
    if (active && edit.cursor !== null) el.selectionStart = el.selectionEnd = edit.cursor;
    el.dispatchEvent(new Event('input'));
    return;
  }
  const changes = { from: edit.from, to: edit.to, insert: edit.insert };
  if (active && image && edit.cursor !== null) entry.view.dispatch({ changes, selection: { anchor: edit.cursor } });
  else entry.view.dispatch({ changes });
  if (!active) {
    entry.lastCursor = edit.cursor;
    _renderPreview(entry, entry.view.state.doc.toString());
  }
}

function focusEditor(id) {
  _activateEditor(id);
}

function isEditorActive(id) {
  const entry = _editors.get(id);
  return entry ? entry.editorWrap.style.display !== 'none' : false;
}

function scrollEditorToTop(id) {
  const entry = _editors.get(id);
  if (!entry) return;
  if (entry.editorWrap.style.display !== 'none') {
    entry.view.scrollDOM.scrollTop = 0;
  } else {
    entry.preview.scrollTop = 0;
  }
}

function appendToEditor(id, text) {
  const entry = _editors.get(id);
  if (entry) {
    _activateEditor(id);
    const doc = entry.view.state.doc;
    const end = doc.length;
    const lastChar = end > 0 ? doc.sliceString(end - 1, end) : '';
    const insert = (end > 0 && lastChar !== '\n') ? '\n' + text : text;
    entry.view.dispatch({
      changes: { from: end, to: end, insert },
      selection: { anchor: end + insert.length },
    });
    entry.view.focus();
    return;
  }
  const el = document.getElementById(id);
  if (el) {
    const prefix = el.value.length > 0 && !el.value.endsWith('\n') ? '\n' : '';
    el.value += prefix + text;
  }
}

// action 'insert': `text` at the cursor (replaces the selection) — the emoji picker of the toolbars
function applyEditorFormat(id, action, text) {
  const entry = _editors.get(id);
  if (!entry) return;
  _activateEditor(id);
  const view = entry.view;

  if (action === 'bold')          return _wrapSel(view, '**', '**');
  if (action === 'italic')        return _wrapSel(view, '*', '*');
  if (action === 'underline')     return _wrapSel(view, '<u>', '</u>');
  if (action === 'mark')          return _wrapSel(view, '==', '==');
  if (action === 'strikethrough') return _wrapSel(view, '~~', '~~');
  if (action === 'h1')            return _linePrefix(view, '# ');
  if (action === 'h2')            return _linePrefix(view, '## ');
  if (action === 'h3')            return _linePrefix(view, '### ');
  if (action === 'checkbox') {
    const { from } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    const prefix = '- [ ] ';
    view.dispatch({
      changes: { from: line.from, to: line.from, insert: prefix },
      selection: { anchor: line.from + prefix.length },
    });
    view.focus();
    return;
  }
  if (action === 'code') {
    const { from, to } = view.state.selection.main;
    if (from !== to) return _wrapSel(view, '```\n', '\n```');
    return _insertBlock(view, '```\n\n```', 4);
  }
  if (action === 'toc')           return _insertBlock(view, '[toc]', 5);
  if (action === 'subpages')      return _insertBlock(view, '[subpages]', 10);
  if (action === 'insert' && text) {
    view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' });
    view.focus();
  }
}

// ---- in-modal find bar (Ctrl+F / Ctrl+R inside card/note modals) ----

// Maps editor ID → its containing modal-backdrop element ID
const _editorModalMap = { cardDesc: 'modal', notePageDesc: 'noteModal' };

// Per-editor find state: { bar, input, counter, replaceRow, replaceInput, matches[], idx }
const _findState = new Map();

function _createFindBar(editorId) {
  if (_findState.has(editorId)) return _findState.get(editorId);
  const modalEl = document.getElementById(_editorModalMap[editorId]);
  if (!modalEl) return null;
  const inner = modalEl.querySelector('.modal');
  if (!inner) return null;

  const bar = document.createElement('div');
  bar.className = 'modal-find-bar';
  bar.style.display = 'none';
  bar.innerHTML =
    '<div class="modal-find-row">' +
      '<input class="modal-find-input" type="text" placeholder="Find in text…" spellcheck="false" autocomplete="off">' +
      '<span class="modal-find-counter"></span>' +
      '<button class="modal-find-btn" data-dir="-1" title="Previous (Shift+Enter)">↑</button>' +
      '<button class="modal-find-btn" data-dir="1" title="Next (Enter)">↓</button>' +
      '<button class="modal-find-close" title="Close (Esc)">✕</button>' +
    '</div>' +
    '<div class="modal-find-row modal-find-row--replace" style="display:none">' +
      '<input class="modal-find-input modal-find-replace-input" type="text" placeholder="Replace with…" spellcheck="false" autocomplete="off">' +
      '<button class="modal-find-replace-btn" data-act="replace-one" title="Replace (Enter)">Replace</button>' +
      '<button class="modal-find-replace-btn" data-act="replace-all" title="Replace all">All</button>' +
    '</div>';
  inner.appendChild(bar);

  const input        = bar.querySelector('.modal-find-input');
  const counter      = bar.querySelector('.modal-find-counter');
  const replaceRow   = bar.querySelector('.modal-find-row--replace');
  const replaceInput = bar.querySelector('.modal-find-replace-input');
  const st           = { bar, input, counter, replaceRow, replaceInput, matches: [], idx: 0, editorId };
  _findState.set(editorId, st);

  input.addEventListener('input', () => _runFind(st));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter')  { e.preventDefault(); _findNavigate(st, e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _closeFindBar(st); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); e.stopPropagation(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'r') { e.preventDefault(); e.stopPropagation(); _showReplaceRow(st); st.replaceInput.focus(); }
  });
  replaceInput.addEventListener('keydown', e => {
    if (e.key === 'Enter')  { e.preventDefault(); _replaceOne(st); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _closeFindBar(st); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); e.stopPropagation(); st.input.focus(); st.input.select(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'r') { e.preventDefault(); e.stopPropagation(); }
  });
  // Prevent mousedown from stealing focus away from the editor / preview
  bar.querySelectorAll('.modal-find-btn, .modal-find-close, .modal-find-replace-btn').forEach(btn => {
    btn.addEventListener('mousedown', e => e.preventDefault());
  });
  bar.querySelector('[data-dir="-1"]').addEventListener('click', () => _findNavigate(st, -1));
  bar.querySelector('[data-dir="1"]').addEventListener('click',  () => _findNavigate(st,  1));
  bar.querySelector('.modal-find-close').addEventListener('click', () => _closeFindBar(st));
  bar.querySelector('[data-act="replace-one"]').addEventListener('click', () => _replaceOne(st));
  bar.querySelector('[data-act="replace-all"]').addEventListener('click', () => _replaceAll(st));
  return st;
}

function _showReplaceRow(st) {
  st.replaceRow.style.display = 'flex';
}

function _openFindBar(editorId, mode = 'find', query = '') {
  const entry = _editors.get(editorId);
  if (!entry) return;
  const st = _createFindBar(editorId);
  if (!st) return;

  // Pre-fill find input from any active text selection (single-line, ≤200 chars)
  let selectedText = '';
  if (entry.editorWrap.style.display !== 'none') {
    const sel = entry.view.state.selection.main;
    if (sel.from !== sel.to) selectedText = entry.view.state.sliceDoc(sel.from, sel.to);
  } else {
    const domSel = window.getSelection();
    if (domSel?.rangeCount && entry.preview.contains(domSel.anchorNode))
      selectedText = domSel.toString();
  }
  if (selectedText && !selectedText.includes('\n') && selectedText.length <= 200)
    st.input.value = selectedText;
  if (query) st.input.value = query;   // deep link / search result: the phrase wins over a selection

  // Run find if there's a value — in editor mode this also positions the cursor
  if (st.input.value) _runFind(st);

  st.bar.style.display = 'flex';
  if (mode === 'replace') {
    _showReplaceRow(st);
    st.input.select();
    st.input.focus();
  } else {
    st.input.select();
    st.input.focus();
  }
}

function _closeFindBar(st) {
  st.bar.style.display = 'none';
  st.input.value = '';
  st.counter.textContent = '';
  st.replaceInput.value = '';
  st.replaceRow.style.display = 'none';
  st.matches = [];
  st.idx = 0;
  const entry = _editors.get(st.editorId);
  if (entry) {
    if (entry.editorWrap.style.display === 'none')
      _renderPreview(entry, entry.view.state.doc.toString());
    else
      entry.view.focus();
  }
}

function _replaceOne(st) {
  const entry = _editors.get(st.editorId);
  if (!entry || !st.matches.length) return;
  const match = st.matches[st.idx];
  const replaceWith = st.replaceInput.value;
  entry.view.dispatch({
    changes: { from: match.from, to: match.to, insert: replaceWith },
    selection: { anchor: match.from + replaceWith.length },
  });
  _runFind(st);
}

function _replaceAll(st) {
  const entry = _editors.get(st.editorId);
  if (!entry || !st.matches.length) return;
  const replaceWith = st.replaceInput.value;
  entry.view.dispatch({
    changes: st.matches.map(m => ({ from: m.from, to: m.to, insert: replaceWith })),
  });
  _runFind(st);
}

function _runFind(st) {
  const entry = _editors.get(st.editorId);
  if (!entry) return;
  const query = st.input.value;

  if (!query) {
    st.matches = [];
    st.counter.textContent = '';
    st.input.classList.remove('modal-find-input--nomatch');
    if (entry.editorWrap.style.display === 'none')
      _renderPreview(entry, entry.view.state.doc.toString());
    return;
  }

  const text = entry.view.state.doc.toString();
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const matches = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    matches.push({ from: m.index, to: m.index + m[0].length });
    if (matches.length >= 500) break;
  }
  st.matches = matches;
  st.idx = 0;
  st.input.classList.toggle('modal-find-input--nomatch', matches.length === 0);

  if (!matches.length) {
    st.counter.textContent = '0 / 0';
    if (entry.editorWrap.style.display === 'none')
      _renderPreview(entry, entry.view.state.doc.toString());
    return;
  }

  _findGoto(st, 0);
}

function _findNavigate(st, dir) {
  if (!st.matches.length) return;
  st.idx = (st.idx + dir + st.matches.length) % st.matches.length;
  _findGoto(st, st.idx);
}

function _findGoto(st, idx) {
  const entry = _editors.get(st.editorId);
  if (!entry) return;
  const match = st.matches[idx];
  st.counter.textContent = `${idx + 1} / ${st.matches.length}`;

  if (entry.editorWrap.style.display !== 'none') {
    // Editor is active — move cursor to match
    entry.view.dispatch({
      selection: { anchor: match.from, head: match.to },
      effects: EditorView.scrollIntoView(match.from, { y: 'center' }),
    });
  } else {
    // Preview mode — highlight all matches, scroll current into view
    _applyFindHighlights(entry, st, idx);
  }
}

function _applyFindHighlights(entry, st, currentIdx) {
  _renderPreview(entry, entry.view.state.doc.toString());
  if (!st.input.value || !st.matches.length) return;

  const re = new RegExp(
    st.input.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const walker = document.createTreeWalker(entry.preview, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) textNodes.push(n);

  let matchIdx = 0;
  for (const tn of textNodes) {
    const txt = tn.textContent;
    re.lastIndex = 0;
    if (!re.test(txt)) continue;
    re.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let last = 0, m2;
    while ((m2 = re.exec(txt)) !== null) {
      if (last < m2.index) frag.appendChild(document.createTextNode(txt.slice(last, m2.index)));
      const sp = document.createElement('span');
      sp.className = matchIdx === currentIdx
        ? 'modal-find-hl modal-find-hl--current'
        : 'modal-find-hl';
      sp.textContent = m2[0];
      frag.appendChild(sp);
      matchIdx++;
      last = m2.index + m2[0].length;
    }
    if (last < txt.length) frag.appendChild(document.createTextNode(txt.slice(last)));
    tn.parentNode.replaceChild(frag, tn);
    re.lastIndex = 0;
  }

  // Phrase only in a link's URL (link text differs): mark the complete link text instead
  for (const a of entry.preview.querySelectorAll('a[href]')) {
    if (a.querySelector('.modal-find-hl')) continue;
    let href = a.getAttribute('href') || '';
    try { href = decodeURI(href); } catch { /* keep raw */ }
    re.lastIndex = 0;
    if (!re.test(href) || !a.textContent.trim()) continue;
    const sp = document.createElement('span');
    sp.className = entry.preview.querySelector('.modal-find-hl--current') ? 'modal-find-hl' : 'modal-find-hl modal-find-hl--current';
    while (a.firstChild) sp.appendChild(a.firstChild);
    a.appendChild(sp);
  }

  entry.preview.querySelector('.modal-find-hl--current')
    ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Ctrl+F — intercept in capture phase when a card/note modal is open
document.addEventListener('keydown', e => {
  if (!((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'f')) return;
  for (const [editorId, modalId] of Object.entries(_editorModalMap)) {
    const modalEl = document.getElementById(modalId);
    if (!modalEl || modalEl.style.display === 'none') continue;
    e.preventDefault();
    e.stopImmediatePropagation();
    const st = _findState.get(editorId);
    if (st && st.bar.style.display !== 'none') {
      st.input.focus(); st.input.select(); // re-focus if already open
    } else {
      _openFindBar(editorId);
    }
    return;
  }
}, { capture: true });

// Ctrl+R — open find bar in replace mode when a card/note modal is open
document.addEventListener('keydown', e => {
  if (!((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'r')) return;
  for (const [editorId, modalId] of Object.entries(_editorModalMap)) {
    const modalEl = document.getElementById(modalId);
    if (!modalEl || modalEl.style.display === 'none') continue;
    e.preventDefault();
    e.stopImmediatePropagation();
    const st = _findState.get(editorId);
    if (st && st.bar.style.display !== 'none') {
      _showReplaceRow(st);
      st.input.select();
      st.input.focus();
    } else {
      _openFindBar(editorId, 'replace');
    }
    return;
  }
}, { capture: true });

// Ctrl+U (underline) — handled in capture phase so browsers cannot intercept it
// as "View Page Source" before CodeMirror's own keymap runs.
document.addEventListener('keydown', e => {
  if (!((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'u')) return;
  for (const entry of _editors.values()) {
    if (entry.editorWrap.style.display === 'none') continue;          // preview mode, not editing
    if (!entry.editorWrap.contains(document.activeElement)) continue; // editor not focused
    const backdrop = entry.editorWrap.closest('.modal-backdrop');
    if (backdrop?.style.display === 'none') continue;                 // modal not open
    e.preventDefault();
    e.stopPropagation();
    _wrapSel(entry.view, '<u>', '</u>');
    return;
  }
}, { capture: true });

// Arrow-key scrolling for the preview pane when the editor is not active
document.addEventListener('keydown', e => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  for (const entry of _editors.values()) {
    if (entry.editorWrap.style.display !== 'none') continue;       // editor active — CM handles it
    if (entry.preview.style.display === 'none') continue;          // preview hidden
    const backdrop = entry.preview.closest('.modal-backdrop');
    if (!backdrop || backdrop.style.display === 'none') continue;  // modal not open
    e.preventDefault();
    entry.preview.scrollBy({ top: e.key === 'ArrowDown' ? 60 : -60, behavior: 'smooth' });
  }
});

// Expose on window so non-module scripts (cards.js, notes.js) can call these
window.createMarkdownEditor = createMarkdownEditor;
window.getEditorValue       = getEditorValue;
window.setEditorValue       = setEditorValue;
window.insertAtCursor       = insertAtCursor;
window.focusEditor          = focusEditor;
window.applyEditorFormat    = applyEditorFormat;
window.isEditorActive       = isEditorActive;
window.appendToEditor       = appendToEditor;
window.addAttachmentLink    = addAttachmentLink;
window.scrollEditorToTop    = scrollEditorToTop;
window._editorLoaded?.();   // startup code waiting for these globals (state.js: editorReady) may go on
/**
 * Opens the in-modal find bar on a search phrase (search result, `?find=` deep link): every hit is marked, the first one
 * is scrolled to. A multi-word phrase that does not occur as such falls back to its first word that does.
 */
window.openModalFind        = (editorId, phrase) => {
  const entry = _editors.get(editorId);
  const q = String(phrase || '').trim();
  if (!entry || !q) return false;
  const text = entry.view.state.doc.toString().toLowerCase();
  let use = q;
  if (!text.includes(q.toLowerCase())) use = q.split(/\s+/).find(w => w && text.includes(w.toLowerCase())) || q;
  _openFindBar(editorId, 'find', use);
  return true;
};
window.closeModalFind       = editorId => {
  const st = _findState.get(editorId);
  if (st) _closeFindBar(st);
};
