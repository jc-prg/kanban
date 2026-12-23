// ---- Markdown preview enhancement (copy buttons) — used by print/card-info ----
function enhanceMarkdownPreview(container) {
  container.querySelectorAll('pre').forEach(pre => {
    const btn = document.createElement('button');
    btn.className = 'md-copy-btn';
    btn.innerHTML = _svgDuplicate();
    btn.title = 'Copy code';
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const text = (pre.querySelector('code') || pre).textContent;
      navigator.clipboard.writeText(text).then(() => {
        btn.textContent = ICONS.done;
        setTimeout(() => { btn.innerHTML = _svgDuplicate(); }, 1500);
      });
    });
    pre.appendChild(btn);
  });
}

// Disable setext headings (text followed by --- or ===) so --- is always <hr>
marked.use({ tokenizer: { lheading() { return undefined; } } });

// Task lines with Unicode spaces (no-break space etc., e.g. pasted from mails / web pages) in the list prefix
// ("- [x]", "- [ ]", indentation): marked only takes ASCII spaces, so they would render as plain text.
// Each such space becomes ' ' — same length, so source offsets stay valid. Applied to every marked.parse (hook);
// callers of marked.lexer (editor.js _taskCheckPositions, render.js countCheckboxes) call it themselves.
const _MD_USP = '\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000';
const _MD_TASK_PREFIX_RE = new RegExp(
  `^[ \\t${_MD_USP}]*(?:[-*+]|\\d{1,9}[.)])[ \\t${_MD_USP}]+\\[[ xX${_MD_USP}]\\](?=[ \\t${_MD_USP}]|$)`, 'gm');
const _MD_USP_ANY = new RegExp(`[${_MD_USP}]`);
const _MD_USP_ALL = new RegExp(`[${_MD_USP}]`, 'g');
function mdNormalizeTaskSpaces(md) {
  if (!md || !_MD_USP_ANY.test(md)) return md;
  return md.replace(_MD_TASK_PREFIX_RE, m => m.replace(_MD_USP_ALL, ' '));
}
marked.use({ hooks: { preprocess: mdNormalizeTaskSpaces } });

// ==text== → <mark>text</mark>
marked.use({
  extensions: [{
    name: 'mark',
    level: 'inline',
    start(src) { return src.indexOf('=='); },
    tokenizer(src) {
      const match = src.match(/^==([^=\n]+)==/);
      if (match) return { type: 'mark', raw: match[0], text: match[1] };
    },
    renderer(token) { return `<mark>${token.text}</mark>`; }
  }]
});

function _escAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;'); }

const _notePageUrlRe = /^(?:https?:|ftp:|mailto:|attachment:|_attachments\/|#|\/)/;

// Internal note page links — two syntaxes, both resolved by resolveNotePageLinks in notes.js:
//   [[Page Title]]           — wiki-style, label = title
//   [[Page Title|Label]]     — wiki-style with custom label
//   [Label](Page Title)      — markdown-style, spaces allowed (matched before built-in link tokenizer)
marked.use({
  extensions: [{
    name: 'notepage',
    level: 'inline',
    start(src) { return src.indexOf('['); },
    tokenizer(src) {
      // [[title]] or [[title|label]] or [[url]] or [[url|label]]
      let m = src.match(/^\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/);
      if (m) {
        const inner = m[1].trim();
        if (_notePageUrlRe.test(inner)) {
          // [[https://url]] → external link, consume the brackets cleanly
          return { type: 'notepage', raw: m[0], href: inner, label: m[2]?.trim() || inner };
        }
        return { type: 'notepage', raw: m[0], title: inner, label: m[2]?.trim() };
      }
      // [label](title) where title is not a URL (intercepts before built-in link tokenizer, allows spaces)
      m = src.match(/^\[([^\]]+)\]\(([^)]+)\)/);
      if (m && !_notePageUrlRe.test(m[2].trimStart()))
        return { type: 'notepage', raw: m[0], title: m[2].trim(), label: m[1].trim() };
    },
    renderer(token) {
      if (token.href) {
        const icon = /^mailto:/i.test(token.href) ? _svgEmail(10,10) : _svgOpenLink(10,10);
        return `<a href="${_escAttr(token.href)}">${_escAttr(token.label)}<span class="md-link-icon">${icon}</span></a>`;
      }
      const display = token.label !== undefined ? token.label : token.title;
      return `<a class="note-page-link" data-note-page-title="${_escAttr(token.title)}" href="#">${_escAttr(display)}<span class="md-link-icon">${_svgNotePages(10,10)}</span></a>`;
    }
  }]
});

// Append link-type icons to standard Markdown links (http/https, mailto, attachments)
marked.use({
  renderer: {
    link({ href, title, text }) {
      const h = href || '';
      let icon = '';
      if (/^https?:/i.test(h))                       icon = _svgOpenLink(10, 10);
      else if (/^mailto:/i.test(h))                  icon = _svgEmail(10, 10);
      else if (/^(attachment:|_attachments\/)/.test(h)) icon = _svgAttachment(10, 10);
      const iconHtml = icon ? `<span class="md-link-icon">${icon}</span>` : '';
      const tAttr = title ? ` title="${_escAttr(title)}"` : '';
      return `<a href="${_escAttr(h)}"${tAttr}>${text}${iconHtml}</a>`;
    }
  }
});

// ---- Description markdown preview ----
// SVG geometry/presentation attributes stripped by DOMPurify when ALLOWED_URI_REGEXP
// is customized — their values ("none", "currentColor", "10"…) get URI-filtered.
const _SVG_SAFE_ATTR = [
  'viewBox', 'width', 'height',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'rx', 'ry', 'cx', 'cy', 'r', 'points',
];

function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
    ALLOWED_URI_REGEXP: /^(?:https?|ftp|mailto|attachment:|_attachments\/)/i,
    ADD_URI_SAFE_ATTR: ['type', ..._SVG_SAFE_ATTR],
    ADD_ATTR: ['data-note-page-title'],
  });
}


document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('cardAutoSave')?.addEventListener('change', e => {
    if (e.target.checked) _startCardAutoSave(); else _stopCardAutoSave();
  });

  document.getElementById('cardText').addEventListener('input', e => autoResizeTitle(e.target));

  document.getElementById('cardInfoBtn')?.addEventListener('click', () => {
    const col  = state.columns.find(c => c.id === modalColId);
    const card = col?.cards.find(c => c.id === editCardId);
    if (!card) return;
    if (window.innerWidth >= 1200) {
      const inlineEl = document.getElementById('cardInfoInline');
      const wasHidden = inlineEl.style.display === 'none';
      setCardSection('cardInfoInline', 'cardInfoBtn', wasHidden);
      if (wasHidden) _renderCardInfoContent(card, document.getElementById('cardInfoInlineContent'), false, false, { titleField: true });
    } else {
      openCardInfo(card, { titleField: true });
    }
  });

  document.getElementById('cardToggleDate')       ?.addEventListener('click', () => toggleCardSection('cardDateSection',        'cardToggleDate'));
  document.getElementById('cardToggleLocation')   ?.addEventListener('click', () => {
    toggleCardSection('cardLocationSection', 'cardToggleLocation');
    // 640–1199 px: the map opens together with the field (phones: pin → full screen; ≥ 1200 px: pin)
    const shown = document.getElementById('cardLocationSection').style.display !== 'none';
    if (shown && !_cardLocationMapOpen() && window.matchMedia?.('(min-width: 640px) and (max-width: 1199px)').matches
        && !(typeof _cvIsPhone === 'function' && _cvIsPhone())) _cardToggleLocationMap();
  });
  document.getElementById('cardLocationMapBtn')   ?.addEventListener('click', _cardToggleLocationMap);
  const _locInput = document.getElementById('cardLocation');
  _locInput?.addEventListener('input', _cardSyncLocationBtn);
  _locInput?.addEventListener('change', _cardLocationToMap);
  _locInput?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !_cardLocationMapOpen()) return;
    e.preventDefault();
    e.stopPropagation();   // Enter shows the place instead of submitting the dialog
    _cardLocationToMap();
  });
  document.getElementById('cardTogglePriority')   ?.addEventListener('click', () => toggleCardSection('cardPrioritySection',   'cardTogglePriority'));
  document.getElementById('cardToggleColor')      ?.addEventListener('click', () => toggleCardSection('cardColorSection',      'cardToggleColor'));
  document.getElementById('cardToggleNotePages')  ?.addEventListener('click', () => toggleCardSection('cardNotePagesSection',  'cardToggleNotePages'));
  document.getElementById('cardToggleAttachments')?.addEventListener('click', () => toggleCardSection('cardAttachmentsSection','cardToggleAttachments'));

  document.getElementById('cardAttachInput')?.addEventListener('change', e => {
    const aid = _activeCardId(); if (aid) _handleCardAttachUpload(aid, e.target.files);
    e.target.value = '';
  });

  // "From template" button — show dropdown of templates
  document.getElementById('cardFromTemplateBtn')?.addEventListener('click', e => {
    if (typeof templates === 'undefined' || templates.length === 0) return;
    const items = templates.map(tpl => ({
      label:  tpl.name,
      action: () => _applyTemplate(tpl),
    }));
    openContextMenu(e, items);
  });

  // "Save as template" button — pre-fill template form from current card
  document.getElementById('modalSaveAsTemplateBtn')?.addEventListener('click', () => {
    const col  = state.columns.find(c => c.id === modalColId);
    const card = col?.cards.find(c => c.id === editCardId);
    if (!card) return;
    if (typeof openTemplateFormFromCard === 'function') openTemplateFormFromCard(card);
  });

  // File drag-and-drop upload: drag files from OS file manager onto the card modal
  let _cardFileDragDepth = 0;
  const _cardModalEl = document.getElementById('modal');
  _cardModalEl.addEventListener('dragenter', e => {
    if (!_activeCardId() || !_cardAttachBase()) return;
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (++_cardFileDragDepth === 1) _cardModalEl.classList.add('modal--file-drag');
  }, {capture: true});
  _cardModalEl.addEventListener('dragleave', () => {
    if (--_cardFileDragDepth <= 0) {
      _cardFileDragDepth = 0;
      _cardModalEl.classList.remove('modal--file-drag');
    }
  }, {capture: true});
  _cardModalEl.addEventListener('dragover', e => {
    if (!_activeCardId() || !_cardAttachBase()) return;
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
  }, {capture: true});
  _cardModalEl.addEventListener('drop', e => {
    _cardFileDragDepth = 0;
    _cardModalEl.classList.remove('modal--file-drag');
    const aid = _activeCardId();
    if (!aid || !_cardAttachBase()) return;
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    _handleCardAttachUpload(aid, files);
  }, {capture: true});
  // Paste image upload: paste an image from clipboard into the card modal
  _cardModalEl.addEventListener('paste', e => {
    const aid = _activeCardId();
    if (!aid || !_cardAttachBase()) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imageItems = items.filter(it => it.kind === 'file' && it.type.startsWith('image/'));
    if (!imageItems.length) return;
    e.preventDefault();
    const files = imageItems.map(it => {
      const ext = it.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      return new File([it.getAsFile()], `pasted-${Date.now()}.${ext}`, { type: it.type });
    });
    _handleCardAttachUpload(aid, files);
  });

  createMarkdownEditor('cardDesc', {
    onPreview: el => resolveCardAttachments(el),
    sanitizeOpts: {
      ALLOWED_URI_REGEXP: /^(?:https?|ftp|mailto|attachment:|_attachments\/)/i,
      ADD_URI_SAFE_ATTR: ['type', ..._SVG_SAFE_ATTR],
    },
  });

  const _cardToolbar = document.getElementById('cardDescToolbar');
  _cardToolbar?.querySelectorAll('.note-tb-btn[data-fmt]').forEach(btn => {
    btn.addEventListener('pointerdown', e => e.preventDefault());
    btn.addEventListener('click', () => applyEditorFormat('cardDesc', btn.dataset.fmt));
  });
  // Emoji picker (the mail compose picker — mailview.js): inserts at the cursor
  const _cardEmoji = _cardToolbar?.querySelector('.note-tb-emoji');
  if (_cardEmoji && typeof mvWireEmojiPicker === 'function') mvWireEmojiPicker(_cardEmoji, ch => applyEditorFormat('cardDesc', 'insert', ch));
});

// ---- Link open button ----
(function () {
  function updateLinkBtn() {
    const url = document.getElementById('cardLink').value.trim();
    document.getElementById('cardLinkOpen').classList.toggle('has-url', !!url);
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('cardLink').addEventListener('input', updateLinkBtn);
    document.getElementById('cardLinkOpen').addEventListener('click', () => {
      const url = document.getElementById('cardLink').value.trim();
      if (url) window.open(url, '_blank', 'noopener');
    });
  });
  window._updateLinkBtn = updateLinkBtn;
})();

// ---- Card attachment constants & helpers ----
// Reassigned by setBoardContext (state.js) when Today edits a card in place
let CARD_ATTACH_API = API_BASE ? `${API_BASE}/cards/attachments` : null;

// Temp card used in inbox mode for pre-upload before the card is saved
let _inboxTempCardId = null;
let _inboxTempBoard  = null;
let _inboxTempTimer  = null;

// Returns the attachment API base for whichever context is currently active
function _cardAttachBase() {
  if (modalMode === 'inbox' && _inboxTempBoard)
    return `/api/${encodeURIComponent(_inboxTempBoard)}/cards/attachments`;
  return CARD_ATTACH_API;
}
// Returns the active card ID (edit cardId or inbox temp ID)
function _activeCardId() {
  return modalMode === 'inbox' ? _inboxTempCardId : editCardId;
}

function _cancelInboxTempTimer() {
  if (_inboxTempTimer) { clearTimeout(_inboxTempTimer); _inboxTempTimer = null; }
}
async function _deleteInboxTempAttachments(board, cardId) {
  if (!board || !cardId) return;
  try {
    const api  = `/api/${encodeURIComponent(board)}/cards/attachments/${encodeURIComponent(cardId)}`;
    const list = await fetch(api).then(r => r.ok ? r.json() : []);
    await Promise.all(list.map(f =>
      fetch(`${api}/${encodeURIComponent(f.name)}`, { method: 'DELETE' }).catch(() => {})
    ));
  } catch {}
}
function _scheduleInboxCleanup(board, cardId, delayMs = 60 * 60 * 1000) {
  _cancelInboxTempTimer();
  if (!delayMs) { _deleteInboxTempAttachments(board, cardId); return; }
  _inboxTempTimer = setTimeout(() => _deleteInboxTempAttachments(board, cardId), delayMs);
}

let cardAttachMap = new Map(); // cardId → attachment count (null = unknown, number = known)

/** cardId → attachment count of the current board (empty map on errors). */
async function fetchCardAttachSet() {
  if (!CARD_ATTACH_API) return new Map();
  try {
    const r = await fetch(CARD_ATTACH_API);
    const entries = r.ok ? await r.json() : [];
    return new Map(entries.map(({ id, count }) => [id, count]));
  } catch { return new Map(); }
}

/** Pure: same card → count entries. */
function sameAttachMap(a, b) {
  if (a.size !== b.size) return false;
  for (const [id, n] of a) if (b.get(id) !== n) return false;
  return true;
}

/** Reload the attachment set; the board is rendered again only when it changed. */
async function loadCardAttachSet() {
  if (!CARD_ATTACH_API) return;
  const next = await fetchCardAttachSet();
  const changed = !sameAttachMap(cardAttachMap, next);
  cardAttachMap = next;
  if (changed) render();
}

function _fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function _attachType(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (['svg','jpg','jpeg','png','gif','webp','bmp'].includes(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (['html','htm'].includes(ext)) return 'html';
  if (ext === 'md' || ext === 'markdown') return 'md';
  return 'other';
}

const _MD_ATTACH_MAX = 1024 * 1024;   // larger Markdown files are shown as plain text, not parsed

/**
 * An attached Markdown file for #attachViewer (cards + notes module via cfg.markdown.fileView): rendered and
 * sanitised like the card preview; external links open in a new tab, other links (relative,
 * attachment:) lose their href — they would leave the app; tables sit in a horizontally scrolling
 * .attach-viewer-table. Over 1 MB → plain text. Unit MDA-1..MDA-3.
 */
function _mdAttachmentElement(text) {
  const box = document.createElement('div');
  box.className = 'card-desc-preview attach-viewer-md';
  if (text.length > _MD_ATTACH_MAX) {
    const pre = document.createElement('pre');
    pre.textContent = text;
    box.appendChild(pre);
    return box;
  }
  box.innerHTML = renderMarkdown(text);
  if (window.addBreakOpportunities) window.addBreakOpportunities(box);   // editor.js: <wbr> around code / brackets
  // Tables wider than the page scroll horizontally in a wrapper of their own (not the whole page)
  for (const t of box.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'attach-viewer-table';
    t.replaceWith(wrap);
    wrap.appendChild(t);
  }
  for (const a of box.querySelectorAll('a[href]')) {
    if (/^(?:https?:|mailto:)/i.test(a.getAttribute('href'))) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } else {
      a.removeAttribute('href');
    }
  }
  return box;
}

async function _openInNewTab(url) {
  const r = await fetch(url);
  if (!r.ok) return;
  window.open(URL.createObjectURL(await r.blob()), '_blank');
}

// ---- Fallback attachment viewer / download ----
// initNotes() (features/notes/frontend/notes.js) replaces both via window.* on board pages;
// pages without the notes module (Today: detail panel, mail view) use these.

async function _downloadAttachment(url, name) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const u = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = u;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
  } catch (e) { console.error('Download failed:', e.message); }
}

function _closeFallbackViewer() {
  const viewer = document.getElementById('attachViewer');
  if (viewer) viewer.style.display = 'none';
  const content = document.getElementById('attachViewerContent');
  if (content) content.innerHTML = '';
}

/** Images and PDFs in #attachViewer; other types are downloaded. */
/** Wire close button, backdrop click and Escape of the fallback viewer once (also used by the mail source view). */
function _wireFallbackViewer() {
  const viewer = document.getElementById('attachViewer');
  if (viewer && !viewer.dataset.fallbackWired) {
    viewer.dataset.fallbackWired = '1';
    document.getElementById('attachViewerClose')?.addEventListener('click', _closeFallbackViewer);
    viewer.addEventListener('click', e => { if (e.target === viewer) _closeFallbackViewer(); });
    // Capture phase: Escape closes only the viewer, not views below it (e.g. the mail view)
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || viewer.style.display !== 'flex') return;
      e.preventDefault();
      e.stopPropagation();
      _closeFallbackViewer();
    }, true);
  }
}

async function openAttachmentViewer(url, name, type) {
  const viewer  = document.getElementById('attachViewer');
  const content = document.getElementById('attachViewerContent');
  if (!viewer || !content) return;
  _wireFallbackViewer();
  const isImage = ['image', 'svg', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(type);
  const isMd = type === 'md';
  if (!isImage && !isMd && type !== 'pdf') { _downloadAttachment(url, name); return; }
  document.getElementById('attachViewerName').textContent = name;
  content.innerHTML = '<span class="note-attach-empty">Loading\u2026</span>';
  viewer.style.display = 'flex';
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const blob = await r.blob();
    content.innerHTML = '';
    if (isMd) {
      content.appendChild(_mdAttachmentElement(await blob.text()));
    } else {
      const el = document.createElement(isImage ? 'img' : 'iframe');
      el.src = URL.createObjectURL(blob);
      el.className = isImage ? 'attach-viewer-img' : 'attach-viewer-iframe';
      content.appendChild(el);
    }
    document.getElementById('attachViewerDl').onclick = () => _downloadAttachment(url, name);
  } catch (e) {
    content.innerHTML = `<span class="note-attach-empty">Failed to load file (${escHtml(e.message)})</span>`;
  }
}

// ---- Card attachment functions ----
async function loadCardAttachments(cardId) {
  const list = document.getElementById('cardAttachList');
  if (!list || !_cardAttachBase()) return;
  try {
    const r = await fetch(`${_cardAttachBase()}/${cardId}`);
    renderCardAttachments(cardId, r.ok ? await r.json() : []);
  } catch { renderCardAttachments(cardId, []); }
}

function renderCardAttachments(cardId, files) {
  const list = document.getElementById('cardAttachList');
  if (!list) return;
  list.innerHTML = '';
  const hadAttach = cardAttachMap.has(cardId);
  const prevCount = cardAttachMap.get(cardId);
  if (files.length) cardAttachMap.set(cardId, files.length); else cardAttachMap.delete(cardId);
  if (hadAttach !== cardAttachMap.has(cardId) || prevCount !== files.length) render();
  _updateToggleCount('cardToggleAttachments', files.length);
  if (!files.length) {
    const p = document.createElement('p');
    p.className = 'note-attach-empty';
    p.textContent = 'No attachments yet';
    list.appendChild(p);
    return;
  }
  for (const f of files) {
    const ft  = _attachType(f.name);
    const url = `${_cardAttachBase()}/${cardId}/${encodeURIComponent(f.name)}`;
    const item = document.createElement('div');
    item.className = 'note-attach-item';
    const icon = (ft === 'image' || ft === 'svg') ? _svgFileImage() : ft === 'pdf' ? _svgFilePdf() : ft === 'html' ? _svgFileWeb() : _svgAttachment();
    item.innerHTML =
      `<span class="note-attach-icon">${icon}</span>` +
      `<span class="note-attach-name" title="${escHtml(f.name)}">${escHtml(f.name)}</span>` +
      `<span class="note-attach-size">${_fmtSize(f.size)}</span>` +
      `<div class="note-attach-btns">` +
        (ft === 'image' || ft === 'pdf' ? `<button class="note-attach-btn" data-act="view" title="View fullscreen">${_svgFullscreen()}</button>` : '') +
        (ft === 'md' ? `<button class="note-attach-btn" data-act="view" title="Preview">${_svgFullscreen()}</button>` : '') +
        (ft === 'html' ? `<button class="note-attach-btn" data-act="view" title="Open in new tab">${_svgOpenLink()}</button>` : '') +
        `<button class="note-attach-btn" data-act="insert"   title="Insert in description">⌅</button>` +
        `<button class="note-attach-btn" data-act="download" title="Download">${_svgDownload()}</button>` +
        `<button class="note-attach-btn note-attach-btn--del" data-act="delete" title="Delete">${_svgDelete()}</button>` +
      `</div>`;
    if (ft === 'image' || ft === 'pdf' || ft === 'md')
      item.querySelector('[data-act="view"]').addEventListener('click',     () => openAttachmentViewer(url, f.name, ft));
    else if (ft === 'html')
      item.querySelector('[data-act="view"]').addEventListener('click',     () => _openInNewTab(url));
    item.querySelector('[data-act="insert"]').addEventListener('click',     () => _insertCardAttachMd(f.name, ft));
    item.querySelector('[data-act="download"]').addEventListener('click',   () => _downloadAttachment(url, f.name));
    item.querySelector('[data-act="delete"]').addEventListener('click', async () => {
      if (!await showConfirm(`Delete "${f.name}"?`, { okLabel: 'Delete', danger: true })) return;
      await fetch(`${_cardAttachBase()}/${cardId}/${encodeURIComponent(f.name)}`, { method: 'DELETE' });
      window.attachImg?.forget(`${_cardAttachBase()}/${cardId}/${encodeURIComponent(f.name)}`);
      loadCardAttachments(cardId);
    });
    list.appendChild(item);
  }
}

// Uploaded file → description: images at the last edit cursor, other files into the list at the end
function _appendAttachMd(taId, name, prefix = 'attachment:') {
  const ft = _attachType(name);
  const image = ft === 'image' || ft === 'svg';
  addAttachmentLink(taId, image ? `![${name}](${prefix}${name})` : `[${name}](${prefix}${name})`, image);
}

async function _handleCardAttachUpload(cardId, fileList) {
  if (!_cardAttachBase() || !fileList.length) return;
  const label = document.querySelector('label[for="cardAttachInput"]');
  const input = document.getElementById('cardAttachInput');
  if (label) {
    label.innerHTML = 'Uploading<span class="loading-dots"></span>';
    label.classList.add('btn-accent', 'note-upload-label--busy');   // like Save, while it runs
  }
  if (input) input.disabled = true;
  try {
    for (const file of Array.from(fileList)) {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch(`${_cardAttachBase()}/${cardId}`, { method: 'POST', body: fd });
      if (r.ok) {
        const { name } = await r.json();
        window.attachImg?.forget(`${_cardAttachBase()}/${cardId}/${encodeURIComponent(name)}`);   // same name re-uploaded
        _appendAttachMd('cardDesc', name, 'attachment:');
      } else {
        const data = await r.json().catch(() => ({}));
        await showMessage(data.error || 'Upload failed.');
      }
    }
  } finally {
    if (label) {
      label.textContent = '+ Upload';
      label.classList.remove('btn-accent', 'note-upload-label--busy');
    }
    if (input) input.disabled = false;
    loadCardAttachments(cardId);
  }
}

function _insertCardAttachMd(name, type) {
  const md = type === 'image' ? `![${name}](attachment:${name})` : `[${name}](attachment:${name})`;
  insertAtCursor('cardDesc', md);
}

// Add-to-inbox dialog opened from a mail: name → URL of the mail attachment the card will get. The
// preview shows those images at once — they reach the card only in the background or on saving.
let _inboxAttachSources = null;

async function resolveCardAttachments(container, cardId = null) {
  const id = cardId ?? _activeCardId();
  const sources = cardId == null && modalMode === 'inbox' ? _inboxAttachSources : null;
  const base = id && _cardAttachBase() ? `${_cardAttachBase()}/${id}` : null;
  if (!base && !sources) return;
  for (const img of container.querySelectorAll('img')) {
    // Deferred by the editor (window.attachImg: loading placeholder, cached blob URLs) or a plain src
    const ref = window.attachImg ? window.attachImg.src(img) : img.getAttribute('src') || '';
    if (!ref.startsWith('attachment:')) continue;
    const fn = ref.slice('attachment:'.length);
    if (window.attachImg) {
      window.attachImg.load(img, [sources?.get(fn), base && `${base}/${encodeURIComponent(fn)}`], { pdf: _attachType(fn) === 'pdf' });
      continue;
    }
    try {
      let r = sources?.has(fn) ? await fetch(sources.get(fn)) : null;
      if (!r?.ok && base) r = await fetch(`${base}/${encodeURIComponent(fn)}`);
      if (!r?.ok) continue;
      const obj = URL.createObjectURL(await r.blob());
      if (_attachType(fn) === 'pdf') {
        const embed = document.createElement('embed');
        embed.src = obj;
        embed.type = 'application/pdf';
        embed.className = 'md-pdf-embed';
        img.replaceWith(embed);
      } else {
        img.src = obj;
      }
    } catch {}
  }
  for (const a of container.querySelectorAll('a[href^="attachment:"]')) {
    const fn = a.getAttribute('href').slice('attachment:'.length);
    const url = sources?.get(fn) || (base && `${base}/${encodeURIComponent(fn)}`);
    if (!url) continue;
    a.removeAttribute('href');
    a.style.cursor = 'pointer';
    const ft = _attachType(fn);
    if (ft === 'image' || ft === 'pdf' || ft === 'md')
      a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openAttachmentViewer(url, fn, ft); });
    else if (ft === 'html')
      a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); _openInNewTab(url); });
    else
      a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); _downloadAttachment(url, fn); });
  }
}

// ---- Card auto-save ----
let _cardAutoSaveTimer = null;

function _stopCardAutoSave() {
  clearInterval(_cardAutoSaveTimer);
  _cardAutoSaveTimer = null;
}

function _startCardAutoSave() {
  _stopCardAutoSave();
  const ms = (state.settings?.autoSaveIntervalMin ?? 5) * 60 * 1000;
  _cardAutoSaveTimer = setInterval(() => {
    if (modalMode === 'edit' && hasModalChanges()) saveCardInPlace();
  }, ms);
}

// ---- Modal state ----
let modalColId       = null;
let modalMode        = 'add'; // 'add' | 'edit' | 'inbox'
let editCardId       = null;
let selectedColor    = COLORS[0];
let selectedPriority = 0;
let modalDone        = false;
let modalOriginalData = null;
let _inboxOnSuccess  = null; // optional callback fired after a successful inbox card submit
let _inboxExtra      = null; // hidden card fields from the prefill (e.g. calEvent); first card only
let _cardFullscreen  = false;

function toggleCardFullscreen() {
  const modalEl = document.querySelector('#modal .modal');
  const btn = document.getElementById('cardFullscreenBtn');
  if (!modalEl) return;
  _cardFullscreen = !_cardFullscreen;
  modalEl.classList.toggle('modal--fullscreen', _cardFullscreen);
  if (btn) btn.title = _cardFullscreen ? 'Exit full screen (Esc)' : 'Enter full screen';
}

function _exitCardFullscreen() {
  if (!_cardFullscreen) return;
  _cardFullscreen = false;
  document.querySelector('#modal .modal')?.classList.remove('modal--fullscreen');
  const btn = document.getElementById('cardFullscreenBtn');
  if (btn) btn.title = 'Enter full screen';
}

function captureModalOriginal() {
  modalOriginalData = {
    text:     document.getElementById('cardText').value,
    desc:     getEditorValue('cardDesc'),
    link:     document.getElementById('cardLink').value,
    start:    document.getElementById('cardStart').value,
    end:      document.getElementById('cardEnd').value,
    location: document.getElementById('cardLocation').value,
    priority: selectedPriority,
    color:    selectedColor,
    done:     modalDone,
  };
}

function hasModalChanges() {
  if (!modalOriginalData) return false;
  const o = modalOriginalData;
  return document.getElementById('cardText').value  !== o.text  ||
         getEditorValue('cardDesc')                  !== o.desc  ||
         document.getElementById('cardLink').value  !== o.link  ||
         document.getElementById('cardStart').value !== o.start ||
         document.getElementById('cardEnd').value   !== o.end   ||
         document.getElementById('cardLocation').value !== o.location ||
         selectedPriority !== o.priority || selectedColor !== o.color ||
         modalDone !== o.done;
}

/** The open card dialog follows changes made elsewhere (chat bot): untouched → refilled from `state`; with unsaved
 *  input it stays as it is (only the file list reloads). Call after the board state was refreshed. */
function refreshOpenCard() {
  if (document.getElementById('modal').style.display === 'none' || modalMode !== 'edit' || !editCardId) return;
  if (hasModalChanges()) { if (CARD_ATTACH_API) loadCardAttachments(editCardId); return; }
  for (const col of state.columns || []) {
    const card = col.cards.find(c => c.id === editCardId);
    if (!card) continue;
    const o = modalOriginalData;
    const same = o && (card.text || '') === o.text && (card.description || '') === o.desc && (card.link || '') === o.link &&
      (card.startDate || '') === o.start && (card.endDate || '') === o.end && (card.location || '') === o.location &&
      (card.priority || 0) === o.priority && (card.color || COLORS[0]) === o.color && !!card.done === o.done;
    if (!same) openEditModal(col.id, card);
    else if (CARD_ATTACH_API) loadCardAttachments(editCardId);
    return;
  }
}

function setModalDone(val) {
  modalDone = !!val;
  document.getElementById('cardDoneBtn').classList.toggle('done', modalDone);
}

function toggleModalDone() {
  setModalDone(!modalDone);
}

async function tryCloseModal() {
  if (modalMode !== 'inbox' && hasModalChanges()) {
    if (await showConfirm('Close without saving changes?', { okLabel: 'Close', danger: true }))
      closeModal();
  } else {
    closeModal();
  }
}

function _updateToggleCount(btnId, count) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  let countEl = btn.querySelector('.attach-count');
  if (count > 0) {
    if (countEl) countEl.textContent = count;
    else btn.insertAdjacentHTML('beforeend', `<span class="attach-count">${count}</span>`);
  } else {
    countEl?.remove();
  }
}

// ---- Collapsible card sections ----
function setCardSection(sectionId, btnId, open) {
  const section = document.getElementById(sectionId);
  const btn     = document.getElementById(btnId);
  if (section) section.style.display = open ? '' : 'none';
  if (btn)     btn.classList.toggle('card-section-toggle--active', open);
}

function toggleCardSection(sectionId, btnId) {
  const section = document.getElementById(sectionId);
  setCardSection(sectionId, btnId, section?.style.display === 'none');
}

function resetCardSections() {
  const wide = window.innerWidth >= 1200;
  setCardSection('cardDateSection',     'cardToggleDate',     wide);
  setCardSection('cardLocationSection', 'cardToggleLocation', wide);
  _cardSetLocationMap(false);
  setCardSection('cardPrioritySection', 'cardTogglePriority', wide);
  setCardSection('cardColorSection',    'cardToggleColor',    wide);
  const canAttach = !!_activeCardId() && !!_cardAttachBase();
  const attachToggle = document.getElementById('cardToggleAttachments');
  if (attachToggle) attachToggle.style.display = canAttach ? '' : 'none';
  setCardSection('cardAttachmentsSection', 'cardToggleAttachments', canAttach && wide);
  setCardSection('cardInfoInline', 'cardInfoBtn', false);
}

// ---- Location: inline map (planner of the Map widget, today-route.js) ----
function _cardLocationMapOpen() {
  return !document.getElementById('cardLocationMap')?.hidden;
}

/** Pin button: highlighted while the map is open, dimmed without a location (like the link button). */
function _cardSyncLocationBtn() {
  const btn = document.getElementById('cardLocationMapBtn');
  if (!btn) return;
  const open = _cardLocationMapOpen();
  btn.classList.toggle('has-url', open || !!document.getElementById('cardLocation').value.trim());
  btn.classList.toggle('card-location-map-btn--on', open);
  btn.setAttribute('aria-pressed', String(open));
  btn.title = open ? 'Hide map' : 'Show on map';
  btn.setAttribute('aria-label', btn.title);
}

function _cardSetLocationMap(open) {
  const box = document.getElementById('cardLocationMap');
  if (!box) return;
  box.hidden = !open;
  _cardSyncLocationBtn();
}

/** Toggle the small map below the field; phones open the full-screen map panel instead. */
function _cardToggleLocationMap() {
  if (typeof _rtCreate !== 'function') return;
  const loc = document.getElementById('cardLocation').value.trim();
  if (typeof _cvIsPhone === 'function' && _cvIsPhone()) { openMapAt(loc); return; }
  if (_cardLocationMapOpen()) { _cardSetLocationMap(false); return; }
  _cardSetLocationMap(true);
  const inst = _rtCreate(document.getElementById('cardLocationMap'), { startOrder: 'here' });
  _rtInvalidate(inst);
  _cardLocationToMap();
  requestAnimationFrame(() => inst.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

/** Show the field's text on the open map (Place tab: marker, Route here); it is also the Route tab's
 *  default destination. No location: the Place tab, destination emptied (left from another card). */
function _cardLocationToMap() {
  _cardSyncLocationBtn();
  if (!_cardLocationMapOpen() || typeof _rtCreate !== 'function') return;
  const inst = _rtCreate(document.getElementById('cardLocationMap'), { startOrder: 'here' });
  const loc = document.getElementById('cardLocation').value.replace(/\s+/g, ' ').trim();
  if (!loc) { _rtSetDestination(inst, ''); _rtSetTab(inst, 'place'); return; }
  if (inst.tab === 'place' && inst.input('place').value === loc && inst.ends.place
      && inst.input('to').value.trim() === loc) return;   // shown already
  _rtShowPlace(inst, loc, { asDestination: true });
}

// ---- Calendar event a card was created from ----
let _cardCalEventSeq = 0;
/** Show the linked calendar event (card.calEvent) below the link field; resolves title + date via the API. */
function renderCardCalEvent(ref) {
  const field = document.getElementById('cardCalEventField');
  const link  = document.getElementById('cardCalEventLink');
  const text  = document.getElementById('cardCalEventText');
  if (!field || !link || !text) return;
  const seq = ++_cardCalEventSeq;
  field.style.display = ref ? '' : 'none';
  if (!ref) return;
  text.textContent = 'Loading\u2026';
  link.href = appUrl('/today?cal=week');
  link.classList.remove('card-cal-event--missing');
  fetch(`/api/dashboard/calendar/${encodeURIComponent(ref.accountId)}/event/${encodeURIComponent(ref.uid)}`)
    .then(r => r.ok ? r.json() : null)
    .catch(() => null)
    .then(ev => {
      if (seq !== _cardCalEventSeq) return;
      if (!ev) {
        text.textContent = 'Event not found';
        link.classList.add('card-cal-event--missing');
        return;
      }
      const day = (ev.allDay ? (ev.start || '').slice(0, 10) : _ymdLocal(new Date(ev.start))) || '';
      text.textContent = `${ev.title || '(no title)'}${day ? ' \u2014 ' + fmtDate(day) : ''}`;
      if (day) link.href = appUrl(`/today?cal=week&date=${day}`);
    });
}

/** Today URL that opens the mail view on a message identified by its Message-ID. */
function mailRefUrl(ref) {
  const qs = new URLSearchParams({ mail: ref.accountId, folder: ref.folder || 'INBOX', mid: ref.messageId });
  return appUrl(`/today?${qs}`);
}

/** Show the mail a card was created from (card.mailRef) below the link field. */
function renderCardMailRef(ref) {
  const field = document.getElementById('cardMailRefField');
  const link  = document.getElementById('cardMailRefLink');
  const text  = document.getElementById('cardMailRefText');
  if (!field || !link || !text) return;
  field.style.display = ref ? '' : 'none';
  if (!ref) return;
  text.textContent = ref.subject || '(no subject)';
  link.href = mailRefUrl(ref);
}

/**
 * Calendar event / mail links of the card dialog: open the view over the current page (board or Today —
 * overlay host, dashboard.js) instead of navigating to Today; closes the dialog first (asks about unsaved
 * changes). Modifier / middle clicks keep the href (new tab).
 */
async function _openCardRefInPlace(e) {
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  if (typeof _isOverlayHostPage !== 'function' || !_isOverlayHostPage()) return;
  const params = new URL(e.currentTarget.href, location.href).searchParams;
  e.preventDefault();
  if (modalMode !== 'inbox' && hasModalChanges()
      && !(await showConfirm('Close without saving changes?', { okLabel: 'Close', danger: true }))) return;
  closeModal();
  await _initOverlayHost();
  if (params.has('mail')) {
    openMailViewMessage(params.get('mail'), params.get('mid'), params.get('folder'));
  } else {
    openCalView(params.get('cal'));
    const day = params.get('date');
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) _cvNavigate(_cvParseYmd(day));
  }
}
document.getElementById('cardCalEventLink')?.addEventListener('click', _openCardRefInPlace);
document.getElementById('cardMailRefLink')?.addEventListener('click', _openCardRefInPlace);

/** Local calendar day of a Date as YYYY-MM-DD. */
function _ymdLocal(d) {
  if (!(d instanceof Date) || isNaN(d)) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---- Linked note pages on a card ----
function renderCardLinkedPages(cardId) {
  const section = document.getElementById('cardNotePagesSection');
  const toggle  = document.getElementById('cardToggleNotePages');
  const list    = document.getElementById('cardLinkedPagesList');
  if (!list) return;

  const linked = [];
  (function search(items) {
    for (const item of items) {
      if (item.type === 'folder') { search(item.children || []); continue; }
      if ((item.linkedCards || []).includes(cardId)) linked.push(item);
    }
  })(window._notesModule ? (window._notesModule.getNotesState().items || []) : []);

  const hasLinked = linked.length > 0;
  const wide = window.innerWidth >= 1200;
  if (toggle)  toggle.style.display = hasLinked ? '' : 'none';
  setCardSection('cardNotePagesSection', 'cardToggleNotePages', hasLinked && wide);
  _updateToggleCount('cardToggleNotePages', linked.length);

  list.innerHTML = '';
  linked.forEach(page => {
    const chip = document.createElement('button');
    chip.className = 'card-linked-page-chip';
    chip.textContent = page.title;
    const path = typeof getNotePath === 'function'
      ? getNotePath(page.id, window._notesModule?.getNotesState()?.items || [])
      : null;
    chip.title = path ? path.map(p => p.title).join(' › ') : page.title;
    chip.addEventListener('click', () => { closeModal(); window._notesModule?.openNoteModal(page.id); });
    list.appendChild(chip);
  });
}

// ---- Auto-resize for title textareas ----
function autoResizeTitle(ta) {
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}

// ---- Card add/edit modal ----
// Apply a template to the currently-open add modal
function _applyTemplate(tpl) {
  if (tpl.text) {
    const ct = document.getElementById('cardText');
    ct.value = tpl.text;
    autoResizeTitle(ct);
  }
  if (tpl.description) setEditorValue('cardDesc', tpl.description);
  if (tpl.link)        document.getElementById('cardLink').value = tpl.link;
  if (tpl.color) {
    selectedColor = tpl.color;
    renderColorRow();
  }
  if (tpl.priority) {
    selectedPriority = tpl.priority;
    renderPriorityRow();
  }
}

function openModal(colId) {
  window.closeModalFind?.('cardDesc');
  modalMode = 'add';
  modalColId = colId;
  editCardId = null;
  selectedColor = COLORS[0];
  selectedPriority = 0;
  document.getElementById('cardText').value  = '';
  setEditorValue('cardDesc', '');
  document.getElementById('cardLink').value  = '';
  document.getElementById('cardStart').value = '';
  document.getElementById('cardEnd').value   = '';
  document.getElementById('cardLocation').value = '';
  document.getElementById('cardDoneBtn').style.display = 'none';
  document.getElementById('cardInfoBtn').style.display  = 'none';
  renderCardCalEvent(null);
  renderCardMailRef(null);
  document.getElementById('modalPrintBtn').style.display = 'none';
  document.getElementById('modalSaveAsTemplateBtn').style.display = 'none';
  const _fromTplBtn = document.getElementById('cardFromTemplateBtn');
  if (_fromTplBtn) _fromTplBtn.style.display = (typeof templates !== 'undefined' && templates.length > 0) ? '' : 'none';
  _updateLinkBtn();
  document.getElementById('modalTitle').textContent      = 'Add Card';
  document.querySelector('#modalSubmitBtn .btn-label').textContent  = 'Add Card';
  document.getElementById('modalAddCloseBtn').style.display = 'none';
  resetCardSections();
  renderColorRow();
  renderPriorityRow();
  captureModalOriginal();
  const autoSaveLbl = document.getElementById('cardAutoSaveLabel');
  if (autoSaveLbl) autoSaveLbl.style.display = 'none';
  _stopCardAutoSave();
  if (ROUTE === 'board') document.title = `${BOARD_NAME} - New Card (card)`;
  document.getElementById('modal').style.display = 'flex';
  const ct = document.getElementById('cardText');
  autoResizeTitle(ct);
  requestAnimationFrame(() => ct.focus());
}

function openEditModal(colId, card) {
  window.closeModalFind?.('cardDesc');
  modalMode = 'edit';
  modalColId = colId;
  editCardId = card.id;
  if (card.unread) { markRead(card); render(); schedulesSave(); }
  selectedColor    = card.color    || COLORS[0];
  selectedPriority = card.priority || 0;
  document.getElementById('cardText').value  = card.text        || '';
  setEditorValue('cardDesc', card.description || '');
  document.getElementById('cardLink').value  = card.link        || '';
  document.getElementById('cardStart').value = card.startDate   || '';
  document.getElementById('cardEnd').value   = card.endDate     || '';
  document.getElementById('cardLocation').value = card.location || '';
  document.getElementById('cardDoneBtn').style.display  = '';
  document.getElementById('cardInfoBtn').style.display  = '';
  document.getElementById('modalPrintBtn').style.display = '';
  document.getElementById('modalSaveAsTemplateBtn').style.display = '';
  const _fromTplBtnE = document.getElementById('cardFromTemplateBtn');
  if (_fromTplBtnE) _fromTplBtnE.style.display = 'none';
  setModalDone(card.done || false);
  _updateLinkBtn();
  document.getElementById('modalTitle').textContent     = 'Edit Card';
  document.querySelector('#modalSubmitBtn .btn-label').textContent = 'Save';
  document.getElementById('modalAddCloseBtn').style.display = 'none';
  document.getElementById('modalDeleteBtn').style.display = '';
  resetCardSections();
  renderColorRow();
  renderPriorityRow();
  renderCardLinkedPages(card.id);
  renderCardCalEvent(card.calEvent);
  renderCardMailRef(card.mailRef);
  if (CARD_ATTACH_API) loadCardAttachments(card.id);
  captureModalOriginal();
  const autoSaveEl  = document.getElementById('cardAutoSave');
  const autoSaveLbl = document.getElementById('cardAutoSaveLabel');
  if (autoSaveLbl) autoSaveLbl.style.display = '';
  if (autoSaveEl) {
    autoSaveEl.checked = state.settings?.autoSaveDialogs ?? false;
    if (autoSaveEl.checked) _startCardAutoSave(); else _stopCardAutoSave();
  }
  if (ROUTE === 'board') {
    document.title = `${BOARD_NAME} - ${card.text} (card)`;
    history.replaceState(null, '', '#card:' + card.id);
  }
  document.getElementById('modal').style.display = 'flex';
  const ct = document.getElementById('cardText');
  autoResizeTitle(ct);
}

function closeModal() {
  window.closeModalFind?.('cardDesc');
  _inboxOnSuccess = null;
  _inboxExtra     = null;
  // Clean up inbox temp attachments immediately on close (card was not saved)
  if (_inboxTempCardId && _inboxTempBoard) {
    const _b = _inboxTempBoard, _id = _inboxTempCardId;
    _cancelInboxTempTimer();
    _deleteInboxTempAttachments(_b, _id);
  }
  _inboxTempCardId = null;
  _inboxTempBoard  = null;
  _exitCardFullscreen();
  _stopCardAutoSave();
  if (ROUTE === 'board') {
    document.title = `jc://${BOARD_NAME}/`;
    if (location.hash.startsWith('#card:')) history.replaceState(null, '', location.pathname + location.search);
  }
  const wasInPlaceEdit = ROUTE === 'today' && modalMode === 'edit';
  document.getElementById('modal').style.display = 'none';
  document.getElementById('modalBoardField').style.display    = 'none';
  document.getElementById('modalStatusMsg').style.display     = 'none';
  document.getElementById('modalGoBoardBtn').style.display    = 'none';
  document.getElementById('modalGoBoardBtn').onclick          = null;
  document.getElementById('modalDeleteBtn').style.display     = 'none';
  document.getElementById('modalAddCloseBtn').style.display   = 'none';
  document.getElementById('modalSubmitBtn').classList.add('btn-accent');
  setCardSection('cardNotePagesSection', 'cardToggleNotePages', false);
  const noteToggle = document.getElementById('cardToggleNotePages');
  if (noteToggle) noteToggle.style.display = 'none';
  resetCardSections();
  if (wasInPlaceEdit && typeof _todayAfterCardEdit === 'function') _todayAfterCardEdit();
}

function submitCard() {
  if (modalMode === 'inbox') { submitInboxCard(); return; }
  const text = document.getElementById('cardText').value.trim();
  if (!text) return;
  const data = {
    text,
    color:       selectedColor,
    priority:    selectedPriority || undefined,
    description: getEditorValue('cardDesc').trim()                  || undefined,
    link:        document.getElementById('cardLink').value.trim()   || undefined,
    startDate:   document.getElementById('cardStart').value         || undefined,
    endDate:     document.getElementById('cardEnd').value           || undefined,
    location:    document.getElementById('cardLocation').value.trim() || undefined,
    done:        modalMode === 'edit' ? modalDone : undefined,
  };
  if (modalMode === 'edit') {
    if (modalDone && !modalOriginalData?.done) data.doneAt = new Date().toISOString();
    else if (!modalDone) data.doneAt = null;
  }
  if (modalMode === 'add') addCard(modalColId, data);
  else updateCardFull(modalColId, editCardId, data);
  closeModal();
}

async function openInboxModal(preselectedBoard, prefill = null, onSuccess = null, preselectedColumn = null, existingTempCardId = null) {
  _inboxOnSuccess = onSuccess;
  _inboxExtra     = prefill?.extra || null;
  _inboxAttachSources = prefill?.attachmentSources || null;
  // Set up a fresh temp card ID for inbox attachments; cancel any leftover cleanup timer
  _cancelInboxTempTimer();
  if (_inboxTempCardId && _inboxTempBoard && _inboxTempCardId !== existingTempCardId) {
    // Previous unsaved temp — clean up now (shouldn't normally happen, but be safe)
    _deleteInboxTempAttachments(_inboxTempBoard, _inboxTempCardId);
  }
  _inboxTempCardId = existingTempCardId || uid();
  _inboxTempBoard  = preselectedBoard || null;
  modalMode = 'inbox';
  selectedColor    = COLORS[0];
  selectedPriority = 0;
  document.getElementById('cardText').value  = prefill?.text || '';
  setEditorValue('cardDesc', prefill?.description || '');
  document.getElementById('cardLink').value  = prefill?.link      || '';
  document.getElementById('cardStart').value = prefill?.startDate || '';
  document.getElementById('cardEnd').value   = prefill?.endDate   || '';
  document.getElementById('cardLocation').value = prefill?.location || '';
  _cardSetLocationMap(false);
  _updateLinkBtn();
  renderCardCalEvent(_inboxExtra?.calEvent || null);
  renderCardMailRef(_inboxExtra?.mailRef || null);
  modalOriginalData = null;
  document.getElementById('modalTitle').textContent     = 'Add to Inbox';
  const _inboxSubmitBtn = document.getElementById('modalSubmitBtn');
  _inboxSubmitBtn.textContent = 'Add + Next';
  _inboxSubmitBtn.classList.remove('btn-accent');
  document.getElementById('modalAddCloseBtn').style.display = '';
  document.getElementById('modalStatusMsg').style.display  = 'none';
  document.getElementById('modalGoBoardBtn').style.display = 'none';
  renderColorRow();
  renderPriorityRow();

  const field        = document.getElementById('modalBoardField');
  const select       = document.getElementById('modalBoardSelect');
  const colSelect    = document.getElementById('modalColumnSelect');
  field.style.display = '';

  const submitBtn = document.getElementById('modalSubmitBtn');

  function _setInboxEnabled(enabled) {
    colSelect.disabled  = !enabled;
    submitBtn.disabled  = !enabled;
  }

  async function _loadColumns(boardName) {
    colSelect.innerHTML = '<option value="__inbox__">INBOX*</option>';
    if (!boardName) { _setInboxEnabled(false); return; }
    _setInboxEnabled(true);
    try {
      const data = await fetch(`/api/${encodeURIComponent(boardName)}/board`).then(r => r.json());
      const cols = (data.columns || []).filter(c => c.title);
      cols.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.title;
        opt.textContent = c.title;
        colSelect.appendChild(opt);
      });
    } catch { /* keep INBOX* only */ }
  }

  try {
    const boards = await fetch('/api/boards').then(r => r.json());
    // Active boards first, archived ones below a separator line (a disabled option: <hr> in <select> is not
    // rendered everywhere)
    const opt = b => `<option value="${escHtml(b.name)}">${escHtml(b.name)}${b.archived ? ' (archive)' : ''}</option>`;
    const active   = boards.filter(b => !b.archived);
    const archived = boards.filter(b => b.archived);
    select.innerHTML = '<option value="" disabled selected hidden>Select board \u2026</option>'
      + active.map(opt).join('')
      + (active.length && archived.length ? '<option disabled>\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500</option>' : '')
      + archived.map(opt).join('');
    if (preselectedBoard) select.value = preselectedBoard;
  } catch {
    select.innerHTML = '<option value="">Failed to load boards</option>';
  }
  colSelect.innerHTML = '<option value="__inbox__">INBOX*</option>';
  await _loadColumns(select.value);
  if (preselectedColumn) colSelect.value = preselectedColumn;
  select.onchange = () => {
    const newBoard = select.value;
    if (_inboxTempBoard && _inboxTempBoard !== newBoard && _inboxTempCardId) {
      // Delete old board's temp attachments immediately and start fresh
      _scheduleInboxCleanup(_inboxTempBoard, _inboxTempCardId, 0);
      _inboxTempCardId = uid();
    }
    _inboxTempBoard = newBoard || null;
    if (_inboxTempCardId && _inboxTempBoard) {
      _scheduleInboxCleanup(_inboxTempBoard, _inboxTempCardId);
      loadCardAttachments(_inboxTempCardId);
    }
    resetCardSections();
    _loadColumns(newBoard);
  };

  // Show attachment section if a board is already selected
  resetCardSections();
  if (_inboxTempCardId && _inboxTempBoard) {
    _scheduleInboxCleanup(_inboxTempBoard, _inboxTempCardId);
    loadCardAttachments(_inboxTempCardId);
  }

  document.getElementById('modal').style.display = 'flex';
}

async function submitInboxCard(closeAfter = false) {
  document.getElementById('modalGoBoardBtn').style.display = 'none';
  const board  = document.getElementById('modalBoardSelect').value;
  const column = document.getElementById('modalColumnSelect').value;
  const text   = document.getElementById('cardText').value.trim();
  if (!board) { showModalStatus('Select a board.', true); return; }
  if (!text)  { showModalStatus('Text is required.', true); return; }

  const cardData = {
    text,
    color:       selectedColor,
    priority:    selectedPriority || null,
    description: getEditorValue('cardDesc').trim()                  || null,
    link:        document.getElementById('cardLink').value.trim()   || null,
    startDate:   document.getElementById('cardStart').value         || null,
    endDate:     document.getElementById('cardEnd').value           || null,
    location:    document.getElementById('cardLocation').value.trim() || null,
  };

  try {
    // Load board state for all cases
    const boardRes = await fetch(`/api/${encodeURIComponent(board)}/board`);
    if (!boardRes.ok) throw new Error('Failed to load board');
    const boardData = await boardRes.json();
    const columns   = boardData.columns || [];

    let col;
    let newColumnCreated = false;
    if (column === '__inbox__') {
      const d   = new Date();
      const dd  = String(d.getDate()).padStart(2, '0');
      const mm  = String(d.getMonth() + 1).padStart(2, '0');
      const inboxWithDate = boardData.settings?.inboxWithDate;
      const inboxTitle    = inboxWithDate ? `Inbox ${dd}.${mm}.` : 'Inbox';
      col = inboxWithDate
        ? columns.find(c => c.title === inboxTitle)
        : columns.find(c => /^inbox/i.test(c.title));
      if (!col) {
        col = { id: uid(), title: inboxTitle, cards: [] };
        columns.unshift(col);
        newColumnCreated = true;
      }
    } else {
      col = columns.find(c => c.title === column);
      if (!col) { showModalStatus('Column not found.', true); return; }
    }

    const today   = new Date().toISOString().slice(0, 10);
    const newCard = { ...cardData, ..._inboxExtra, id: _inboxTempCardId || uid(), created: today };
    col.cards = [newCard, ...(col.cards || [])];

    const patchBody = newColumnCreated
      ? { columnOrder: columns.map(c => c.id), updatedColumns: columns }
      : { updatedColumns: [col] };

    const r = await fetch(`/api/${encodeURIComponent(board)}/board`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    });
    if (!r.ok) throw new Error('Failed to save card');
    const added = true;

    if (added) {
      // The temp card ID is now a real card — clear it before calling onSuccess/closeModal
      _cancelInboxTempTimer();
      const savedCardId = _inboxTempCardId;
      _inboxTempCardId  = null;
      _inboxExtra       = null;
      renderCardCalEvent(null);
      renderCardMailRef(null);
      if (_inboxOnSuccess) { _inboxOnSuccess(board, savedCardId); _inboxOnSuccess = null; }
      if (closeAfter) {
        closeModal();
      } else {
        // Prepare a fresh temp ID for the next card
        _inboxTempCardId = uid();
        _inboxTempBoard  = board;
        _scheduleInboxCleanup(_inboxTempBoard, _inboxTempCardId);
        showModalStatus('Card added.', false);
        document.getElementById('cardText').value  = '';
        setEditorValue('cardDesc', '');
        document.getElementById('cardLink').value  = '';
        document.getElementById('cardStart').value = '';
        document.getElementById('cardEnd').value   = '';
        document.getElementById('cardLocation').value = '';
        _cardSetLocationMap(false);
        _updateLinkBtn();
        selectedColor = COLORS[0]; selectedPriority = 0;
        renderColorRow(); renderPriorityRow();
        loadCardAttachments(_inboxTempCardId);
        const goBtn = document.getElementById('modalGoBoardBtn');
        goBtn.href = `${BASE_PATH}/board/${encodeURIComponent(board)}`;
        goBtn.style.display = '';
        document.getElementById('cardText').focus();
      }
    }
  } catch (e) {
    showModalStatus(e.message || 'Failed to add card.', true);
  }
}

function showModalStatus(text, isError) {
  const el = document.getElementById('modalStatusMsg');
  el.textContent = text;
  el.className   = 'inbox-msg ' + (isError ? 'inbox-msg-error' : 'inbox-msg-ok');
  el.style.display = '';
  if (!isError) setTimeout(() => { if (el.textContent === text) el.style.display = 'none'; }, 3000);
}

// ---- Card colour as the header colour (phones, full screen — statusbar.css [data-card-hdr]) ----
// Any CSS colour (also ones not in COLORS, e.g. set through the API) is normalised by a canvas; the text goes
// black or white, whichever contrasts more (WCAG relative luminance).
let _cardHdrCtx = null;
function _cardHdrRgb(color) {
  if (!color || typeof color !== 'string') return null;
  _cardHdrCtx ||= document.createElement('canvas').getContext('2d');
  if (!_cardHdrCtx) return null;
  _cardHdrCtx.fillStyle = '#000';
  _cardHdrCtx.fillStyle = color;               // invalid colours leave it at #000 …
  const v = _cardHdrCtx.fillStyle;
  if (v === '#000000' && !/^\s*(#0{3}(0{3})?|black|rgba?\(\s*0[\s,]+0[\s,]+0)/i.test(color)) return null;   // … so check for real black
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v) || /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  if (!m) return null;
  return m[0].startsWith('#') ? m.slice(1, 4).map(h => parseInt(h, 16)) : m.slice(1, 4).map(Number);
}

/** `el` (a dialog backdrop): its header in the card colour `color` — or back to the tinted default (null). */
function cardHdrApply(el, color) {
  if (!el) return;
  const rgb = _cardHdrRgb(color);
  if (!rgb) {
    delete el.dataset.cardHdr;
    el.style.removeProperty('--card-hdr');
    el.style.removeProperty('--card-hdr-fg');
    return;
  }
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  el.dataset.cardHdr = '';
  el.style.setProperty('--card-hdr', `rgb(${rgb.join(' ')})`);
  el.style.setProperty('--card-hdr-fg', 1.05 / (L + 0.05) >= (L + 0.05) / 0.05 ? '#fff' : '#111');
}

function renderColorRow() {
  const row = document.getElementById('colorRow');
  row.innerHTML = COLORS.map(c => `
    <div class="color-swatch ${c === selectedColor ? 'selected' : ''}"
         data-color="${escHtml(c)}"
         style="background:${c}"></div>
  `).join('');
  row.onclick = e => { const c = e.target.dataset.color; if (c) selectColor(c); };
  // Dialog header tinted with the card colour, like the detail panel (--detail-accent) — set on the backdrop,
  // so in fullscreen it shares the header's colour (statusbar.css)
  const bar = document.getElementById('modal');
  if (selectedColor) bar?.style.setProperty('--detail-accent', selectedColor);
  else bar?.style.removeProperty('--detail-accent');
  cardHdrApply(bar, selectedColor);   // phones: header + page in the card colour itself (statusbar.css)
}


function selectColor(c) {
  selectedColor = c;
  renderColorRow();
}

function renderPriorityRow() {
  const row = document.getElementById('priorityRow');
  row.innerHTML = [0,1,2,3,4,5].map(p => {
    const isSelected = selectedPriority === p;
    if (p === 0) {
      return `<button class="priority-btn ${isSelected ? 'selected' : ''}"
        data-priority="0"
        style="${isSelected ? 'background:var(--surface);border-color:var(--accent);color:var(--text)' : ''}">—</button>`;
    }
    const col = PRIORITY_COLORS[p];
    return `<button class="priority-btn ${isSelected ? 'selected' : ''}"
      data-priority="${p}"
      style="color:${col};${isSelected ? `background:${col};border-color:${col};color:#fff` : `border-color:var(--border)`}">${PRIORITY_LABELS[p]}</button>`;
  }).join('');
  row.onclick = e => {
    const btn = e.target.closest('.priority-btn');
    if (btn) selectPriority(parseInt(btn.dataset.priority, 10));
  };
}

function selectPriority(p) {
  selectedPriority = p;
  renderPriorityRow();
}

document.getElementById('modalAddCloseBtn').addEventListener('click', () => submitInboxCard(true));

let _backdropMousedown = false;
document.getElementById('modal').addEventListener('mousedown', e => {
  _backdropMousedown = e.target === document.getElementById('modal');
});
document.getElementById('modal').addEventListener('click', e => {
  if (_backdropMousedown && e.target === document.getElementById('modal')) tryCloseModal();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('modal').style.display !== 'none') {
    if (_cardFullscreen) { _exitCardFullscreen(); return; }
    tryCloseModal();
  }
  if (e.key === 'F11' && document.getElementById('modal').style.display !== 'none') {
    e.preventDefault();
    toggleCardFullscreen();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && document.getElementById('modal').style.display !== 'none') {
    e.preventDefault();
    saveCardInPlace();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'p' && document.getElementById('modal').style.display !== 'none' && modalMode === 'edit') {
    e.preventDefault();
    printCardFromModal();
    return;
  }
  if (e.key === 'Enter' && document.getElementById('modal').style.display !== 'none' && !e.shiftKey) {
    if (document.getElementById('cardDesc-mount')?.contains(document.activeElement)) return;
    if (document.activeElement?.closest?.('.rt')) return;   // location map: Enter searches / routes there
    e.preventDefault();
    submitCard();
  }
});

async function deleteCardFromModal() {
  const ok = await showConfirm('Delete this card?', { okLabel: 'Delete' });
  if (!ok) return;
  deleteCard(modalColId, editCardId);
  closeModal();
}

function saveCardInPlace() {
  const text = document.getElementById('cardText').value.trim();
  if (!text || modalMode === 'inbox') return;
  const data = {
    text,
    color:       selectedColor,
    priority:    selectedPriority || undefined,
    description: getEditorValue('cardDesc').trim()                  || undefined,
    link:        document.getElementById('cardLink').value.trim()   || undefined,
    startDate:   document.getElementById('cardStart').value         || undefined,
    endDate:     document.getElementById('cardEnd').value           || undefined,
    location:    document.getElementById('cardLocation').value.trim() || undefined,
    done:        modalMode === 'edit' ? modalDone : undefined,
  };
  if (modalMode === 'edit') updateCardFull(modalColId, editCardId, data);
  else if (modalMode === 'add') {
    const card = addCard(modalColId, data);
    if (card) {
      modalMode  = 'edit';
      editCardId = card.id;
      setModalDone(card.done || false);
      document.getElementById('cardDoneBtn').style.display = '';
      document.getElementById('cardInfoBtn').style.display = '';
      document.getElementById('modalTitle').textContent     = 'Edit Card';
      document.querySelector('#modalSubmitBtn .btn-label').textContent = 'Save';
      document.getElementById('modalDeleteBtn').style.display = '';
      history.replaceState(null, '', '#card:' + card.id);
    }
  }
  captureModalOriginal();
  const msg = document.getElementById('modalSavedMsg');
  msg.textContent = `${ICONS.done} saved`;
  msg.classList.add('modal-saved-msg--visible');
  setTimeout(() => { msg.textContent = ''; msg.classList.remove('modal-saved-msg--visible'); }, 2000);
}

// ---- Card info dialog ----

// Copies all attachments from one card to another (same or different board).
async function _copyCardAttachments(srcBoard, srcCardId, dstBoard, dstCardId) {
  try {
    const srcBase = `/api/${encodeURIComponent(srcBoard)}/cards/attachments/${encodeURIComponent(srcCardId)}`;
    const dstBase = `/api/${encodeURIComponent(dstBoard)}/cards/attachments/${encodeURIComponent(dstCardId)}`;
    const files = await fetch(srcBase).then(r => r.ok ? r.json() : []);
    if (!files.length) return;
    await Promise.all(files.map(async f => {
      const blob = await fetch(`${srcBase}/${encodeURIComponent(f.name)}`).then(r => r.blob());
      const fd = new FormData();
      fd.append('file', blob, f.name);
      await fetch(dstBase, { method: 'POST', body: fd });
    }));
  } catch {}
}

let dateEditMode = false;

// Separator cards: the title starts with '#' (render.js shows them as a label without it).
// Checking adds "# ", unchecking removes the leading '#' and the spaces after it.
function _isSeparatorText(text) { return String(text || '').startsWith('#'); }
function _separatorText(text, on) {
  const t = String(text || '');
  if (on) return _isSeparatorText(t) ? t : `# ${t}`;
  return t.replace(/^#\s*/, '');
}

// Renders card info into `container`. `showTitle` controls whether the card
// text heading is included (true = dialog, false = inline sidebar panel).
// `isInline` changes post-action behaviour: moves close the card modal,
// copies collapse the inline panel; in dialog mode both call closeCardInfo().
// `titleField`: opened from the card dialog — the Separator checkbox edits its title field (saved with
// the dialog) instead of the stored card.
function _renderCardInfoContent(card, container, showTitle, isInline, { titleField = false } = {}) {
  container.innerHTML = '<span class="card-info-loading">Loading…</span>';

  function _done(isMove) {
    if (isInline) {
      if (isMove) { closeModal(); } else { setCardSection('cardInfoInline', 'cardInfoBtn', false); }
    } else {
      closeCardInfo();
    }
  }

  fetch(`${API_BASE}/card/${encodeURIComponent(card.id)}`)
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(({ created, moves, column }) => {
      let html = '';
      if (showTitle) html += `<div class="card-info-title">${escHtml(card.text)}</div>`;
      html += '<table class="card-info-table">';
      html += `<tr><th>ID</th><td>${escHtml(card.id)}</td></tr>`;
      // Inline (card dialog): follows the title field; dialog: the card's saved title
      const titleInput = titleField ? document.getElementById('cardText') : null;
      const sepOn = _isSeparatorText(titleInput ? titleInput.value : card.text);
      html += `<tr><th><label for="cardInfoSep-${escHtml(card.id)}">Separator card</label></th><td><input type="checkbox" class="card-info-sep" id="cardInfoSep-${escHtml(card.id)}" data-ci="separator"${sepOn ? ' checked' : ''} aria-label="Separator card"></td></tr>`;
      if (dateEditMode) {
        html += `<tr><th>Created</th><td><input class="card-info-date-input" type="date" data-field="created" value="${escHtml(created || '')}"></td></tr>`;
      } else if (created) {
        html += `<tr><th>Created</th><td>${escHtml(created)}</td></tr>`;
      }
      if (card.lastModified) html += `<tr><th>Last modified</th><td>${escHtml(new Date(card.lastModified).toLocaleString())}</td></tr>`;
      if (dateEditMode && card.done) {
        const localVal = card.doneAt
          ? (() => { const d = new Date(card.doneAt); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); })()
          : '';
        html += `<tr><th>Done at</th><td><input class="card-info-date-input" type="datetime-local" data-field="doneAt" value="${escHtml(localVal)}"></td></tr>`;
      } else if (card.doneAt) {
        html += `<tr><th>Done</th><td>${escHtml(new Date(card.doneAt).toLocaleString())}</td></tr>`;
      }
      html += `<tr><th>Current column</th><td>
        <div class="card-info-location">
          <span>${escHtml(column)}</span>
          <button class="card-info-act" data-ci="copy-col" title="Copy to column">${_svgDuplicate()}</button>
          <button class="card-info-act" data-ci="move-col" title="Move to column">${_svgMoveTo()}</button>
        </div>
      </td></tr>`;
      html += `<tr><th>Current board</th><td>
        <div class="card-info-location">
          <span>${escHtml(BOARD_NAME || '')}</span>
          <button class="card-info-act" data-ci="copy-board" title="Copy to board">${_svgDuplicate()}</button>
          <button class="card-info-act" data-ci="move-board" title="Move to board">${_svgMoveTo()}</button>
        </div>
      </td></tr>`;
      html += '</table>';
      if (moves && moves.length) {
        html += '<h3 class="card-info-section">Move history</h3>';
        html += '<ol class="card-info-moves">';
        for (const m of moves) {
          const when = m.at ? new Date(m.at).toLocaleString() : '?';
          const fromLabel = (m.board && m.board !== BOARD_NAME)
            ? `<span class="card-info-move-board">${escHtml(m.board)} ›</span> ${escHtml(m.from)}`
            : escHtml(m.from);
          const toLabel = (m.toBoard && m.toBoard !== BOARD_NAME)
            ? `<span class="card-info-move-board">${escHtml(m.toBoard)} ›</span> ${escHtml(m.to)}`
            : escHtml(m.to);
          html += `<li><span class="card-info-move-time">${escHtml(when)}</span> ` +
                  `<span class="card-info-move-from">${fromLabel}</span>` +
                  ` → <span class="card-info-move-to">${toLabel}</span></li>`;
        }
        html += '</ol>';
      } else {
        html += '<p class="card-info-empty">No move history.</p>';
      }
      container.innerHTML = html;

      const sepBox = container.querySelector('[data-ci="separator"]');
      if (titleInput) {
        sepBox.addEventListener('change', () => {
          titleInput.value = _separatorText(titleInput.value, sepBox.checked);
          const titleEl = container.querySelector('.card-info-title');   // narrow screens: the info dialog over the card dialog
          if (titleEl) titleEl.textContent = titleInput.value;
          titleInput.dispatchEvent(new Event('input', { bubbles: true }));   // unsaved-changes tracking / autosave
        });
        // Typing "# " (or removing it) in the title ticks / unticks the box
        const sync = () => { if (sepBox.isConnected) sepBox.checked = _isSeparatorText(titleInput.value); else titleInput.removeEventListener('input', sync); };
        titleInput.addEventListener('input', sync);
      } else {
        sepBox.addEventListener('change', () => {
          const liveCard = state.columns.flatMap(c => c.cards).find(c => c.id === card.id);
          if (!liveCard) return;
          liveCard.text = _separatorText(liveCard.text, sepBox.checked);
          liveCard.lastModified = new Date().toISOString();
          card.text = liveCard.text;
          const titleEl = container.querySelector('.card-info-title');
          if (titleEl) titleEl.textContent = liveCard.text;
          render();
          schedulesSave();
        });
      }

      if (dateEditMode) {
        container.querySelectorAll('.card-info-date-input').forEach(input => {
          input.addEventListener('change', () => {
            const liveCard = state.columns.flatMap(c => c.cards).find(c => c.id === card.id);
            if (!liveCard) return;
            if (input.dataset.field === 'created') {
              liveCard.created = input.value;
            } else if (input.dataset.field === 'doneAt') {
              liveCard.doneAt = input.value ? new Date(input.value).toISOString() : undefined;
            }
            schedulesSave();
          });
        });
      }

      const fromCol = state.columns.find(c => c.cards.some(ca => ca.id === card.id));
      let _boardList = null;
      fetch('/api/boards').then(r => r.json()).then(b => { _boardList = b; }).catch(() => {});

      container.querySelector('[data-ci="copy-col"]').addEventListener('click', e => {
        const cols = state.columns.filter(c => !fromCol || c.id !== fromCol.id);
        if (!cols.length) return;
        openContextMenu(e, cols.map(c => ({
          labelHtml: `<span class="ctx-icon">${_svgCard(12, 9)}</span>${escHtml(c.title)}`,
          action: async () => {
            const toCol = state.columns.find(col => col.id === c.id);
            if (!toCol) return;
            const copy = { ...JSON.parse(JSON.stringify(card)), id: uid(), lastModified: new Date().toISOString() };
            delete copy.unread;
            toCol.cards.unshift(copy);
            render();
            schedulesSave();
            _done(false);
            await _copyCardAttachments(BOARD_NAME, card.id, BOARD_NAME, copy.id);
            showMessage(`Card copied to column "${c.title}".`);
          }
        })));
      });

      container.querySelector('[data-ci="move-col"]').addEventListener('click', e => {
        const cols = state.columns.filter(c => !fromCol || c.id !== fromCol.id);
        if (!cols.length) return;
        openContextMenu(e, cols.map(c => ({
          labelHtml: `<span class="ctx-icon">${_svgMoveTo()}</span>${escHtml(c.title)}`,
          action: () => {
            if (!fromCol) return;
            moveCardToColumn(fromCol.id, card.id, c.id);
            _done(true);
            showMessage(`Card moved to column "${c.title}".`);
          }
        })));
      });

      async function _openBoardMenu(e, mode) {
        if (!_boardList) {
          try { _boardList = await fetch('/api/boards').then(r => r.json()); } catch { return; }
        }
        const others = _boardList.filter(b => b.name !== BOARD_NAME);
        if (!others.length) return;
        const icon = mode === 'copy' ? _svgDuplicate() : _svgMoveTo();
        openContextMenu(e, others.map(b => ({
          labelHtml: `<span class="ctx-icon">${icon}</span>${escHtml(b.name)}`,
          action: async () => {
            const cardData = { text: card.text };
            if (card.color)       cardData.color       = card.color;
            if (card.priority)    cardData.priority    = card.priority;
            if (card.link)        cardData.link        = card.link;
            if (card.description) cardData.description = card.description;
            if (mode === 'move') {
              const moves = [...(card.moves || [])];
              moves.push({ at: new Date().toISOString(), from: fromCol?.title || '', to: 'Inbox', board: BOARD_NAME, toBoard: b.name });
              cardData.moves = moves;
            }
            const importRes = await fetch(`/api/${encodeURIComponent(b.name)}/inbox`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify([cardData])
            }).then(r => r.json());
            const newCardId = (importRes.added_items?.[0] ?? importRes.duplicate_items?.[0])?.id;
            if (newCardId) await _copyCardAttachments(BOARD_NAME, card.id, b.name, newCardId);
            if (mode === 'move' && fromCol) {
              fromCol.cards = fromCol.cards.filter(c => c.id !== card.id);
              render();
              schedulesSave();
            }
            _done(mode === 'move');
            const verb = mode === 'move' ? 'moved' : 'copied';
            showMessage(`Card ${verb} to inbox of board "${b.name}".`);
          }
        })));
      }

      container.querySelector('[data-ci="copy-board"]').addEventListener('click', e => _openBoardMenu(e, 'copy'));
      container.querySelector('[data-ci="move-board"]').addEventListener('click', e => _openBoardMenu(e, 'move'));
    })
    .catch(() => { container.innerHTML = '<span class="card-info-error">Failed to load card info.</span>'; });
}

function openCardInfo(card, opts) {
  const backdrop = document.getElementById('cardInfoBackdrop');
  const content  = document.getElementById('cardInfoContent');
  backdrop.style.display = 'flex';
  _renderCardInfoContent(card, content, true, false, opts);
}

function closeCardInfo() {
  document.getElementById('cardInfoBackdrop').style.display = 'none';
}

document.getElementById('cardInfoBackdrop').addEventListener('mousedown', e => {
  _backdropMousedown = e.target === document.getElementById('cardInfoBackdrop');
});
document.getElementById('cardInfoBackdrop').addEventListener('click', e => {
  if (_backdropMousedown && e.target === document.getElementById('cardInfoBackdrop')) closeCardInfo();
});

// ---- Print ----

function _fmtPrintDate(d) {
  return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}

function _buildPrintItem({ board, context, title, body, footerRows }) {
  const header =
    `<div class="print-header">` +
      `<span class="print-board">${escHtml(board)}</span>` +
      (context ? `<span class="print-context">${escHtml(context)}</span>` : '') +
    `</div>`;
  const bodyHtml = body
    ? `<div class="print-body card-desc-preview">${body}</div>`
    : '';
  const footerHtml = footerRows.length
    ? `<div class="print-footer">` +
        footerRows.map(([label, value]) =>
          `<div class="print-footer-row">` +
            `<span class="print-footer-label">${escHtml(label)}</span>` +
            `<span class="print-footer-value">${escHtml(value)}</span>` +
          `</div>`
        ).join('') +
      `</div>`
    : '';
  return `<div class="print-item">${header}<h1 class="print-title">${escHtml(title)}</h1>${bodyHtml}${footerHtml}</div>`;
}

function _waitForImages(container) {
  const pending = [...container.querySelectorAll('img')].filter(img => !img.complete);
  if (!pending.length) return Promise.resolve();
  return Promise.all(pending.map(img => new Promise(resolve => {
    img.onload = img.onerror = resolve;
  })));
}

async function _triggerPrint(root) {
  await _waitForImages(root);
  window.onafterprint = () => { root.innerHTML = ''; };
  window.print();
}

function _cardPrintFooter(card) {
  const rows = [];
  if (card.priority)  rows.push(['Priority', PRIORITY_LABELS[card.priority]]);
  if (card.created)   rows.push(['Created', card.created]);
  if (card.done && card.doneAt) rows.push(['Done', new Date(card.doneAt).toLocaleString()]);
  else if (card.done) rows.push(['Done', 'yes']);
  if (card.startDate || card.endDate) {
    const val = card.startDate && card.endDate
      ? `${card.startDate} \u2192 ${card.endDate}`
      : card.startDate ? `${card.startDate} \u2192` : `\u2192 ${card.endDate}`;
    rows.push(['Dates', val]);
  }
  if (card.location) rows.push(['Location', card.location]);
  if (card.link)  rows.push(['Link', card.link]);
  rows.push(['ID', card.id]);
  rows.push(['URL', location.href.split('#')[0] + '#card:' + card.id]);
  rows.push(['Status', _fmtPrintDate(new Date())]);
  return rows;
}

async function printCard(card) {
  const col   = state.columns.find(c => c.cards.some(x => x.id === card.id));
  const board = BOARD_NAME || 'kanban';
  const root  = document.getElementById('print-root');
  root.innerHTML = _buildPrintItem({
    board,
    context: col ? `Column: ${col.title}` : '',
    title:   card.text,
    body:    card.description ? renderMarkdown(card.description) : '',
    footerRows: _cardPrintFooter(card),
  });
  buildToc(root);
  await resolveCardAttachments(root, card.id);
  await _triggerPrint(root);
}

function printCardFromModal() {
  const card = state.columns.flatMap(c => c.cards).find(c => c.id === editCardId);
  if (card) printCard(card);
}

async function printColumn(colId) {
  const col = state.columns.find(c => c.id === colId);
  if (!col || !col.cards.length) return;
  const board = BOARD_NAME || 'kanban';
  const root  = document.getElementById('print-root');
  root.innerHTML = col.cards.map(card => _buildPrintItem({
    board,
    context: `Column: ${col.title}`,
    title:   card.text,
    body:    card.description ? renderMarkdown(card.description) : '',
    footerRows: _cardPrintFooter(card),
  })).join('');
  const items = root.querySelectorAll('.print-item');
  for (let i = 0; i < col.cards.length; i++) {
    buildToc(items[i]);
    await resolveCardAttachments(items[i], col.cards[i].id);
  }
  await _triggerPrint(root);
}
