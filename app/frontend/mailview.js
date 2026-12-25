// ---- Mail view (folders / message list / reader / compose) — opened from Today ----
// Shares the overlay slot with the calendar view (calview.js): opening one replaces the other.

const _MV_COLLAPSED_KEY = 'mail-view-collapsed';
const _MV_HIDDEN_KEY    = 'mail-view-hidden';      // legacy per-browser list of hidden folders — moved to the server once
const _MV_SPECIAL_ORDER = ['\\Inbox', '\\Drafts', '\\Sent', '\\Archive', '\\Junk', '\\Trash'];
const _MV_NO_ROLLUP     = new Set(['\\Trash', '\\Junk']);   // unread counts not summed into collapsed parents
const _MV_WIDTHS_KEY    = 'mail-view-widths';
const _MV_SORT_KEY      = 'mail-view-sort';
const _MV_LIGHT_KEY     = 'mail-view-light';   // '1': the reader shows mails on white also in dark mode
const _MV_SORTS         = ['date', 'date-asc', 'from'];   // = MAIL_SORTS in features/mail/backend/mail.js
const _MV_READ_DELAY_MS = 5000;   // an unread message counts as read once it stayed open this long (alone)
const _MV_THREADS_KEY   = 'mail-view-threads';       // '1': the list groups conversations
const _MV_TSTRIP_KEY    = 'mail-view-thread-open';   // '1': the reader's conversation tree is expanded
const _MV_MAX_DEPTH     = 6;      // deeper replies are indented like this level
// Trash / spam folders offering "Empty folder" (same rules as isEmptyableFolder in features/mail/backend/mail.js)
const _MV_EMPTYABLE_USES  = new Set(['\\Trash', '\\Junk']);
const _MV_EMPTYABLE_NAMES = new Set([
  'trash', 'spam', 'junk', 'junk-e-mail', 'junk e-mail', 'junk-mail', 'gelöschte elemente',
  'gelöschte objekte', 'deleted items', 'deleted messages', 'papierkorb', 'bulk mail',
]);
// Folder icons: trash can / paper plane / sheet with pencil for the trash, sent and drafts folders (account setting,
// special use, else these names)
const _MV_TRASH_NAMES = new Set(['trash', 'deleted items', 'deleted messages', 'gelöschte elemente', 'gelöschte objekte', 'papierkorb']);
const _MV_SENT_NAMES  = new Set(['sent', 'sent items', 'sent messages', 'sent mail', 'gesendet', 'gesendete elemente', 'gesendete objekte']);
const _MV_DRAFT_NAMES = new Set(['drafts', 'draft', 'entwürfe', 'entwurf']);
const _MV_DEFAULT_W     = { folders: 210, list: 340 };
const _MV_MIN_W         = { folders: 120, list: 180 };

let _mvAccounts    = [];          // [{ accountId, label, color, webInterfaceUrl, own: [addr], canSend }]
let _mvFolders     = new Map();   // accountId → { list: [folder], error }
let _mvAccountId   = null;        // account of the open folder
let _mvFolder      = 'INBOX';     // open folder path
let _mvMsgs        = [];          // summaries of the loaded pages
let _mvTotal       = 0;
let _mvPage        = 0;
let _mvQuery       = '';
let _mvSelId       = null;        // uid of the message open in the reader
let _mvChecked     = new Set();   // uids marked in the list (Shift / Ctrl+click); the open one is always included
let _mvAnchor      = null;        // anchor of Shift+click ranges
let _mvMsg         = null;        // full selected message
let _mvCollapsed   = _mvLoadCollapsed();
let _mvHidden      = new Set();   // folders hidden from the tree (`<accountId>\n<path>`), saved server-side
let _mvShowHidden  = new Set();   // accountIds whose hidden folders are revealed ("Show more …")
let _mvPushed      = false;       // true when open() pushed a history entry
let _mvListSeq     = 0;           // discards responses of superseded list loads
let _mvPlain       = false;       // open message shown as plain text (HTML is the default)
let _mvMsgSeq      = 0;
let _mvCompose     = null;        // { files: [File], reply: { uid, folder } | null, dirty, draft, rev / savedRev, … } — see _mvOpenCompose
let _mvWidths      = _mvLoadWidths(); // requested column widths (px); applied clamped to the body width
let _mvOpts        = _mvDefaultListOpts();   // list order + filters of the options popup (sort kept per browser)
let _mvLight       = _mvLoadLight();   // reader on a white background in dark mode (sun / moon toolbar button)
let _mvReadTimer   = null;        // { id, accountId, folder, t }: marks the open message read after _MV_READ_DELAY_MS
let _mvThreads     = [];          // conversation mode: [{ id, messages }] of the loaded pages (tree order, every folder)
let _mvTotalMsgs   = 0;           // conversation mode: messages behind the `_mvTotal` conversations
let _mvTOpen       = new Map();   // conversation id → expanded in the list (default: expanded while filtered)
let _mvExtSel      = null;        // { id, folder }: open message of another folder (from a conversation)
let _mvThread      = null;        // reader: { id, messages } conversation of the open message
let _mvTStripOpen  = (() => { try { return localStorage.getItem(_MV_TSTRIP_KEY) === '1'; } catch { return false; } })();

// ---- Pure helpers (unit-tested) ----

/** Local day YYYY-MM-DD → ISO time of its start (`plusDays` later). */
function _mvDayStart(day, plusDays = 0) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + plusDays).toISOString();
}

/**
 * Query string part of the list options: sort (default 'date' left out), date filter, attachments, duplicate
 * copies (same rule as the list badge / "Delete duplicates"), unread messages.
 * range 'newer' = after the day in `from`, 'older' = before it, 'between' = `from` … `to` inclusive
 * (one open end allowed, swapped when reversed) — days in the local time zone.
 */
function _mvListOptsQs(o) {
  const p = [];
  const day = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null;
  if (o.sort && o.sort !== 'date') p.push(`sort=${encodeURIComponent(o.sort)}`);
  let since = null, before = null;
  if (o.range === 'newer' && day(o.from)) since = _mvDayStart(o.from, 1);
  if (o.range === 'older' && day(o.from)) before = _mvDayStart(o.from);
  if (o.range === 'between') {
    let a = day(o.from), b = day(o.to);
    if (a && b && a > b) [a, b] = [b, a];
    if (a) since = _mvDayStart(a);
    if (b) before = _mvDayStart(b, 1);
  }
  if (since)  p.push(`since=${encodeURIComponent(since)}`);
  if (before) p.push(`before=${encodeURIComponent(before)}`);
  if (o.attachments) p.push('attachments=1');
  if (o.duplicates)  p.push('duplicates=1');
  if (o.unread)      p.push('unread=1');
  if (o.threads)     p.push('threads=1');
  return p.map(x => `&${x}`).join('');
}

/** True when the options narrow the list down (date / attachment / duplicate / unread filter — not the order or grouping). */
function _mvListFiltered(o) {
  return _mvListOptsQs({ ...o, sort: 'date', threads: false }) !== '';
}

/** Subject without reply / forward prefixes ("Re: AW: Fwd: …"). */
function _mvBareSubject(subject) {
  return String(subject || '').replace(/^\s*((re|aw|fwd?|wg|sv|vs)(\[\d+\])?\s*:\s*)+/i, '').trim() || '(no subject)';
}

function _mvTime(m) {
  const t = new Date(m?.date || 0).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Visible list rows of the conversation mode. Pure. threads: [{ id, messages }] — messages in tree order with
 * `depth`, `foreign` (another folder) and `placeholder` (missing message); isOpen(thread) → expanded.
 * A conversation with one message is a plain 'msg' row; else a 'thread' row = its first message (the root —
 * the first one there is when the root is missing; may be in another folder) followed, when open, by one row
 * per further message ('msg', foreign ones included) or missing one ('gap'). The root is never repeated.
 * Returns [{ kind: 'msg' | 'thread' | 'gap', thread, msg, depth, child?, open? }].
 */
function _mvThreadRows(threads, isOpen) {
  const rows = [];
  for (const th of threads) {
    const real = th.messages.filter(m => !m.placeholder);
    const own  = real.filter(m => !m.foreign);
    if (!own.length) continue;
    if (real.length === 1) { rows.push({ kind: 'msg', thread: th, msg: own[0], depth: 0 }); continue; }
    const head = real[0];
    const open = !!isOpen(th);
    rows.push({ kind: 'thread', thread: th, msg: head, depth: 0, open });
    if (open) {
      for (const m of th.messages) {
        if (m === head) continue;
        rows.push({ kind: m.placeholder ? 'gap' : 'msg', thread: th, msg: m.placeholder ? null : m, depth: m.depth || 0, child: true });
      }
    }
  }
  return rows;
}

/**
 * What a move in the reply tree takes along. Pure. threads: [{ messages }] (tree order, `depth`, `folder`);
 * anchors: [{ id, folder }] — the messages the user moves. Each anchor brings its replies (the deeper entries
 * following it); an anchor inside another one's subtree counts as a reply; anchors in no conversation move
 * alone; messages already in `target` stay. Returns { items: [{ id, folder }], anchors (moved anchors), replies }.
 */
function _mvTreeMovePlan(threads, anchors, target) {
  const key = m => `${m.folder}\n${m.id}`;
  const want = new Set(anchors.map(key));
  const taken = new Map(), roots = new Set();
  for (const th of threads) {
    const msgs = th?.messages || [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.placeholder || !want.has(key(m)) || taken.has(key(m))) continue;
      roots.add(key(m));
      taken.set(key(m), m);
      const d = m.depth || 0;
      for (let j = i + 1; j < msgs.length && (msgs[j].depth || 0) > d; j++) {
        if (!msgs[j].placeholder && !taken.has(key(msgs[j]))) taken.set(key(msgs[j]), msgs[j]);
      }
    }
  }
  for (const a of anchors) if (!taken.has(key(a))) { roots.add(key(a)); taken.set(key(a), a); }
  const items = [...taken.values()].filter(m => m.folder !== target).map(m => ({ id: m.id, folder: m.folder }));
  const moved = items.filter(m => roots.has(key(m))).length;
  return { items, anchors: moved, replies: items.length - moved };
}

/** Messages of a conversation in date order (placeholders left out). Pure. */
function _mvThreadChron(messages) {
  return messages.filter(m => !m.placeholder).sort((a, b) => _mvTime(a) - _mvTime(b) || Number(a.id) - Number(b.id));
}

function _mvParentPath(f) {
  const i = f.delimiter ? f.path.lastIndexOf(f.delimiter) : -1;
  return i > 0 ? f.path.slice(0, i) : '';
}

function _mvLeafName(path, delimiter) {
  const i = delimiter ? path.lastIndexOf(delimiter) : -1;
  return i >= 0 ? path.slice(i + delimiter.length) : path;
}

function _mvSpecialRank(f) {
  if (f.path.toUpperCase() === 'INBOX') return 0;
  const i = _MV_SPECIAL_ORDER.indexOf(f.specialUse);
  return i < 0 ? 99 : i;
}

/** Flat folder list → [{ folder, children }], inbox and special folders first, then by name. */
function _mvBuildTree(folders) {
  const nodes = new Map(folders.map(f => [f.path, { folder: f, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(_mvParentPath(node.folder));
    (parent && parent !== node ? parent.children : roots).push(node);
  }
  const sort = list => {
    list.sort((a, b) => _mvSpecialRank(a.folder) - _mvSpecialRank(b.folder)
      || (a.folder.name || a.folder.path).localeCompare(b.folder.name || b.folder.path, undefined, { sensitivity: 'base' }));
    list.forEach(n => sort(n.children));
    return list;
  };
  return sort(roots);
}

/** Unread messages in a subtree (Trash / Junk excluded below the top node). */
function _mvSubtreeUnseen(node, top = true) {
  if (!top && _MV_NO_ROLLUP.has(node.folder.specialUse)) return 0;
  return (node.folder.unseen || 0) + node.children.reduce((n, c) => n + _mvSubtreeUnseen(c, false), 0);
}

/** "Re: …" without stacking prefixes (also recognises German AW:). */
function _mvReplySubject(subject) {
  const s = (subject || '').trim();
  return /^(re|aw|antw)\s*:/i.test(s) ? s : `Re: ${s}`;
}

/** "Fwd: …" without stacking prefixes (also recognises FW: and German WG:). */
function _mvForwardSubject(subject) {
  const s = (subject || '').trim();
  return /^(fwd?|wg)\s*:/i.test(s) ? s : `Fwd: ${s}`;
}

/** Split an address list on , or ; outside quotes and angle brackets. */
function _mvSplitAddrs(str) {
  const out = [];
  let cur = '', quoted = false, angle = false;
  let esc = false;
  for (const ch of str || '') {
    if (esc) { esc = false; cur += ch; continue; }
    if (ch === '\\' && quoted) { esc = true; cur += ch; continue; }   // \" inside a quoted name
    if (ch === '"') quoted = !quoted;
    else if (ch === '<') angle = true;
    else if (ch === '>') angle = false;
    if ((ch === ',' || ch === ';') && !quoted && !angle) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  // Unquoted "Doe, Jane <jane@x>" (older server responses): a fragment without any address belongs
  // to the next entry — rebuilt as a quoted name so replies stay valid
  for (let i = out.length - 2; i >= 0; i--) {
    const m = !/[@<]/.test(out[i]) && out[i + 1].match(/^([^"<]*?)\s*(<[^<>]+>)$/);
    if (m) out.splice(i, 2, `"${`${out[i]}, ${m[1]}`.trim().replace(/(["\\])/g, '\\$1')}" ${m[2]}`);
  }
  return out;
}

/** Bare lower-case address of "Name <a@b>" or "a@b". */
function _mvAddrOf(entry) {
  const m = (entry || '').match(/<([^<>]+)>\s*$/);
  return (m ? m[1] : entry || '').trim().toLowerCase();
}

/** Display name of "Name <a@b>" (falls back to the address). */
function _mvDisplayName(entry) {
  const first = _mvSplitAddrs(entry)[0] || '';
  const name  = first.replace(/<[^<>]*>\s*$/, '').trim().replace(/^"(.*)"$/, (m, q) => q.replace(/\\(.)/g, '$1'));
  return name || _mvAddrOf(first);
}

/** Sender addresses of an SMTP `fromAddress` ("a@x, Name <b@x>"), bare and de-duplicated; falls back to `fallback`. */
function _mvParseSenders(str, fallback) {
  const out = [];
  for (const e of _mvSplitAddrs(str)) {
    const a = _mvAddrOf(e);
    if (a.includes('@') && !out.includes(a)) out.push(a);
  }
  if (!out.length && fallback && fallback.includes('@')) out.push(fallback.trim().toLowerCase());
  return out;
}

/** Sender for a reply: the configured address the original was sent to (To, then Cc), else the first one. */
function _mvReplySender(msg, senders) {
  const rcpt = [..._mvSplitAddrs(msg?.to), ..._mvSplitAddrs(msg?.cc)].map(_mvAddrOf);
  return rcpt.find(a => senders.includes(a)) || senders[0] || '';
}

/**
 * Recipients, subject and threading headers for a reply.
 * `all` = reply all; `own` = the account's own addresses (never re-added).
 */
function _mvReplyFields(msg, all, own) {
  const ownSet  = new Set((own || []).map(a => a.toLowerCase()));
  let primary   = _mvSplitAddrs(msg.replyTo || msg.from);
  // Answering one's own sent mail: write to its recipients instead
  if (primary.length && primary.every(e => ownSet.has(_mvAddrOf(e))) && msg.to) primary = _mvSplitAddrs(msg.to);
  const seen = new Set(primary.map(_mvAddrOf));
  const keep = e => {
    const a = _mvAddrOf(e);
    if (!a || ownSet.has(a) || seen.has(a)) return false;
    seen.add(a);
    return true;
  };
  const to = all ? [...primary, ..._mvSplitAddrs(msg.to).filter(keep)] : primary;
  const cc = all ? _mvSplitAddrs(msg.cc).filter(keep) : [];
  const references = [...(msg.references || [])];
  if (msg.messageId && !references.includes(msg.messageId)) references.push(msg.messageId);
  return {
    to:         to.join(', '),
    cc:         cc.join(', '),
    subject:    _mvReplySubject(msg.subject),
    inReplyTo:  msg.messageId || '',
    references,
  };
}

/**
 * Body of the original as editor-safe HTML (no styles / classes leaking into the app).
 * The editor lives in the app document, so trackers and (unless the sender is trusted)
 * remote images are removed first — quoting must not load them.
 */
function _mvOriginalHtml(msg) {
  return msg.bodyHtml
    ? DOMPurify.sanitize(_mailPrivacyHtml(msg.bodyHtml, { loadImages: _mailImagesAllowed(msg) }).html,
        { FORBID_TAGS: ['style', 'link', 'meta', 'title'], FORBID_ATTR: ['class', 'id', 'data-jc-blocked'] })
    : escHtml(msg.body || '').replace(/\r?\n/g, '<br>');
}

/** Quoted original below an empty first line. */
function _mvQuoteHtml(msg) {
  const when = msg.date ? new Date(msg.date).toLocaleString() : '';
  const head = `On ${when}, ${msg.from || ''} wrote:`;
  return `<p><br></p><p>${escHtml(head)}</p><blockquote type="cite">${_mvOriginalHtml(msg)}</blockquote>`;
}

/** Forwarded original: header block (From / Date / Subject / To / Cc) followed by the body. */
function _mvForwardHtml(msg) {
  const rows = [
    ['From', msg.from], ['Date', msg.date ? new Date(msg.date).toLocaleString() : ''],
    ['Subject', msg.subject], ['To', msg.to], ['Cc', msg.cc],
  ].filter(([, v]) => v).map(([k, v]) => `${k}: ${escHtml(v)}`);
  // The original in its own block: it keeps its own paragraph spacing (only top-level lines are the new text)
  return `<p><br></p><p>-------- Forwarded message --------<br>${rows.join('<br>')}</p><br><div>${_mvOriginalHtml(msg)}</div>`;
}

/** Same format as the dashboard mail panel: "hh:mm" today, else "dd.mm. hh:mm" (plus "yy" for other years). */
function _mvFmtListDate(iso, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p2 = n => String(n).padStart(2, '0');
  const time = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return time;
  const year = d.getFullYear() === now.getFullYear() ? '' : p2(d.getFullYear() % 100);
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${year} ${time}`;
}

function _mvFmtSize(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** True for trash / spam folders, which can be emptied. */
function _mvIsEmptyable(f, trashFolder) {
  if (_MV_EMPTYABLE_USES.has(f.specialUse)) return true;
  if (trashFolder && f.path === trashFolder) return true;
  return _MV_EMPTYABLE_NAMES.has(String(f.name || f.path).trim().toLowerCase());
}

/** Display name of a folder ("INBOX" → "Inbox"). */
function _mvFolderLabel(f) {
  return f.path.toUpperCase() === 'INBOX' ? 'Inbox' : (f.name || f.path);
}

/** { accountId, folder } from a query string; null when the mail view is not requested. */
function _mvParseUrl(search) {
  const params = new URLSearchParams(search);
  if (!params.has('mail')) return null;
  return { accountId: params.get('mail') || null, folder: params.get('folder') || 'INBOX', mid: params.get('mid') || null };
}

/**
 * Column widths that fit `total`: each column at least its minimum, folders + list
 * together at most half of the width so the reader keeps ≥ 50 %. The list gives way first.
 */
function _mvClampWidths(w, total) {
  const max = Math.floor(total / 2);
  const folders = Math.max(_MV_MIN_W.folders, Math.min(w.folders, max - _MV_MIN_W.list));
  const list    = Math.max(_MV_MIN_W.list, Math.min(w.list, max - folders));
  return { folders, list };
}

// ---- Persistence ----

function _mvLoadWidths() {
  try {
    const w = JSON.parse(localStorage.getItem(_MV_WIDTHS_KEY));
    if (w && Number.isFinite(w.folders) && Number.isFinite(w.list)) return { folders: w.folders, list: w.list };
  } catch { /* ignore */ }
  return { ..._MV_DEFAULT_W };
}

function _mvSaveWidths() {
  try { localStorage.setItem(_MV_WIDTHS_KEY, JSON.stringify(_mvWidths)); } catch { /* ignore */ }
}

/**
 * Options popup defaults; the sort order is remembered per browser, the filters only while the page is open.
 * `loadAll` (checkbox / "Load all" button): every list load fetches the whole result — kept across search and
 * filter changes, reset by a folder switch.
 */
function _mvDefaultListOpts() {
  let sort = 'date';
  try { sort = localStorage.getItem(_MV_SORT_KEY) || 'date'; } catch { /* ignore */ }
  let threads = false;
  try { threads = localStorage.getItem(_MV_THREADS_KEY) === '1'; } catch { /* ignore */ }
  return { sort: _MV_SORTS.includes(sort) ? sort : 'date', range: '', from: '', to: '', attachments: false, duplicates: false, unread: false, loadAll: false, threads };
}

function _mvLoadLight() {
  try { return localStorage.getItem(_MV_LIGHT_KEY) === '1'; } catch { return false; }
}

function _mvSystemDark() {
  try { return !!window.matchMedia?.('(prefers-color-scheme: dark)').matches; } catch { return false; }
}

/** The reader shows the mail body black with white text: dark mode, unless switched to white. */
function _mvBodyDark() {
  return _mvSystemDark() && !_mvLight;
}

/** Re-render the open mail's body (format / background switch) and the toolbar. */
function _mvRerenderBody() {
  const body = document.querySelector('#mailViewReader .mv-reader-body');
  if (!_mvMsg || !body) return;
  body.replaceChildren();
  _renderMailBody(body, _mvMsg, { plain: _mvPlain, toggle: false, attachments: _MV_BODY_ATTACHMENTS, dark: _mvBodyDark() });
  _mvRenderReaderActions();
}

function _mvToggleLight() {
  _mvLight = !_mvLight;
  try { if (_mvLight) localStorage.setItem(_MV_LIGHT_KEY, '1'); else localStorage.removeItem(_MV_LIGHT_KEY); } catch { /* ignore */ }
  _mvRerenderBody();
}

function _mvSaveSort() {
  try {
    if (_mvOpts.sort === 'date') localStorage.removeItem(_MV_SORT_KEY);
    else localStorage.setItem(_MV_SORT_KEY, _mvOpts.sort);
    if (_mvOpts.threads) localStorage.setItem(_MV_THREADS_KEY, '1');
    else localStorage.removeItem(_MV_THREADS_KEY);
  } catch { /* ignore */ }
}

/** Apply the requested widths, clamped to the current body width. */
function _mvApplyWidths() {
  const body = document.querySelector('#mailView .mailview-body');
  if (!body || !body.clientWidth) return;
  const w = _mvClampWidths(_mvWidths, body.clientWidth);
  body.style.setProperty('--mv-folders-w', `${w.folders}px`);
  body.style.setProperty('--mv-list-w', `${w.list}px`);
}

function _mvLoadCollapsed() {
  try { return new Set(JSON.parse(localStorage.getItem(_MV_COLLAPSED_KEY)) || []); } catch { return new Set(); }
}

/** Server list { [accountId]: [path] } → Set of `<accountId>\n<path>` keys. Pure. */
function _mvHiddenKeys(folders) {
  const keys = new Set();
  for (const [acc, paths] of Object.entries(folders || {})) for (const p of paths || []) keys.add(`${acc}\n${p}`);
  return keys;
}

/** Load the hidden folders (settings, server-side); a list left in this browser's storage is moved there once. */
async function _mvLoadHidden() {
  try {
    const { folders } = await _mvJson('/api/dashboard/mail-hidden-folders');
    _mvHidden = _mvHiddenKeys(folders);
  } catch { return; }
  let legacy = [];
  try { legacy = JSON.parse(localStorage.getItem(_MV_HIDDEN_KEY)) || []; } catch { /* ignore */ }
  if (!legacy.length) return;
  const accounts = new Set();
  for (const key of legacy) {
    if (_mvHidden.has(key)) continue;
    _mvHidden.add(key);
    accounts.add(key.slice(0, key.indexOf('\n')));
  }
  const ok = await Promise.all([...accounts].map(_mvSaveHidden));
  if (ok.every(Boolean)) try { localStorage.removeItem(_MV_HIDDEN_KEY); } catch { /* ignore */ }
}

/** Save one account's hidden folders; true on success. */
async function _mvSaveHidden(accountId) {
  const prefix = `${accountId}\n`;
  const folders = [..._mvHidden].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
  try {
    await _mvJson('/api/dashboard/mail-hidden-folders', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, folders }),
    });
    return true;
  } catch (err) {
    _mvFlash(`Could not save the hidden folders: ${err.message}`, true);
    return false;
  }
}

/** Hide / show a folder (with its subfolders) in the tree; hidden ones are listed behind "Show more …". */
function _mvSetFolderHidden(accountId, path, hidden) {
  const key = `${accountId}\n${path}`;
  if (hidden) _mvHidden.add(key); else _mvHidden.delete(key);
  _mvRenderTree();
  _mvSaveHidden(accountId);
}

/** Hidden folders that exist in an account's folder list (stale keys of deleted / renamed folders are ignored). Pure. */
function _mvHiddenFolders(accountId, list, hiddenKeys) {
  return (list || []).filter(f => hiddenKeys.has(`${accountId}\n${f.path}`));
}

/** A rename / move keeps the hidden state of the folder and its subfolders. */
function _mvMoveHidden(accountId, from, to, delim) {
  const prefix = `${accountId}\n${from}`;
  let changed = false;
  for (const key of [..._mvHidden]) {
    if (key !== prefix && !key.startsWith(prefix + delim)) continue;
    _mvHidden.delete(key);
    _mvHidden.add(`${accountId}\n${to}${key.slice(prefix.length)}`);
    changed = true;
  }
  if (changed) _mvSaveHidden(accountId);
}

function _mvToggleCollapsed(key) {
  if (_mvCollapsed.has(key)) _mvCollapsed.delete(key); else _mvCollapsed.add(key);
  try { localStorage.setItem(_MV_COLLAPSED_KEY, JSON.stringify([..._mvCollapsed])); } catch { /* ignore */ }
  _mvRenderTree();
}

// ---- Open / close / URL state ----

function _mvIsOpen() {
  const el = document.getElementById('mailView');
  return !!el && el.style.display !== 'none';
}

/** Chat bot context of the open mail view (chatbot-host.js viewContext), null when closed:
 *  { account?: { id, label } (only with more than one account), folder, message?: { uid, folder, subject },
 *    selected?: [uid] (only when several messages are marked) }. uid / account id / folder = the MCP mail tools' args. */
function mailViewContext() {
  if (!_mvIsOpen()) return null;
  const ctx = { folder: _mvFolder };
  if (_mvAccounts.length > 1) {
    const acc = _mvAccounts.find(a => a.accountId === _mvAccountId);
    if (_mvAccountId) ctx.account = { id: _mvAccountId, label: acc?.label || _mvAccountId };
  }
  const openId = _mvExtSel?.id || _mvSelId;
  if (openId && !_mvCompose) {
    const folder = _mvExtSel?.folder || _mvFolder;
    const summary = _mvMsgs.find(m => m.id === openId);
    const subject = (_mvMsg && String(_mvMsg.id) === String(openId) ? _mvMsg.subject : summary?.subject) || '';
    ctx.message = { uid: String(openId), folder, subject };
  }
  if (_mvChecked.size > 1) ctx.selected = _mvSelectedIds().map(String);
  return ctx;
}

function _mvSetUrl(push) {
  const url = new URL(window.location.href);
  url.searchParams.delete('cal');
  url.searchParams.delete('date');
  url.searchParams.delete('mid');
  url.searchParams.set('mail', _mvAccountId || '');
  url.searchParams.set('folder', _mvFolder);
  if (push) history.pushState({ mailView: true }, '', url);
  else history.replaceState(history.state, '', url);
}

function openMailView(accountId, folder) {
  // Exclusive with the calendar view: take over its history entry instead of stacking another
  let push = true;
  if (_cvIsOpen()) {
    _mvPushed = _cvPushed;
    _cvPushed = false;
    _cvHide();
    push = false;
  } else {
    _mvPushed = true;
  }
  if (accountId) _mvAccountId = accountId;
  _mvFolder = folder || (accountId ? 'INBOX' : _mvFolder || 'INBOX');
  _mvSetUrl(push);
  _mvShow();
}

async function closeMailView() {
  if (!_mvIsOpen()) return;
  _mvLeaveCompose();   // the message being written is kept as a draft
  _mvHide();
  if (_mvPushed) { _mvPushed = false; history.back(); return; }
  const url = new URL(window.location.href);
  url.searchParams.delete('mail');
  url.searchParams.delete('folder');
  url.searchParams.delete('mid');
  history.replaceState(history.state, '', url);
}

/** Open the mail view on the message with this Message-ID (e.g. from a card's mailRef). */
function openMailViewMessage(accountId, messageId, folderHint) {
  openMailView(accountId, folderHint || 'INBOX');
  _mvOpenByMessageId(accountId, messageId, folderHint);
}

/**
 * Locate a message by Message-ID, switch to its folder and open it. The hint folder is
 * checked first; if the mail was moved, all folders are searched behind a cancellable dialog.
 */
async function _mvOpenByMessageId(accountId, messageId, folderHint) {
  const locate = (scope, signal) => {
    const qs = new URLSearchParams({ messageId, ...(folderHint ? { folder: folderHint } : {}), ...(scope ? { scope } : {}) });
    return _mvJson(_mvApi(accountId, `/locate?${qs}`), signal ? { signal } : undefined);
  };
  let found = null;
  try {
    found = await locate('hint');
  } catch (err) {
    if (!/not found/i.test(err.message)) { showMessage(`Could not open the mail: ${err.message}`); return; }
  }
  if (!found) {
    if (!_mvIsOpen()) return;
    const ctrl = new AbortController();
    const dlg  = showProgress(`The mail is no longer in "${folderHint || 'INBOX'}" — searching all folders…`);
    dlg.cancelled.then(() => ctrl.abort());
    try {
      found = await locate('', ctrl.signal);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      dlg.close();
      showMessage(/not found/i.test(err.message)
        ? 'The mail could not be found in any folder. It may have been deleted.'
        : `Could not search for the mail: ${err.message}`);
      return;
    }
    dlg.close();
  }
  if (!_mvIsOpen()) return;
  if (found.folder !== _mvFolder || accountId !== _mvAccountId) _mvSelectFolder(accountId, found.folder);
  _mvOpenMessage(found.uid);
}

function _mvShow() {
  _overlaySyncHeaderOffset();
  const view = document.getElementById('mailView');
  view.style.display = '';
  _syncOverlayHost();
  view.dataset.pane = 'list';
  _mvApplyWidths();
  document.body.classList.add('mailview-open');
  return _mvReload();
}

function _mvHide() {
  const view = document.getElementById('mailView');
  if (!view) return;
  _mvLeaveCompose();   // before hiding: the text part is read from the rendered editor
  view.style.display = 'none';
  _mvCancelRead();
  _syncOverlayHost();
  document.body.classList.remove('mailview-open', 'mail-over-dialog');
  _mvClosePicker(null);
}

/**
 * Open the view if the URL asks for it; resolves once the folders and the message list are loaded (a ?mid=
 * lookup continues on its own). Pages opened with ?mail= call it before loading what lies behind the view.
 */
function _mvInitFromUrl() {
  const req = _mvParseUrl(window.location.search);
  if (!req) { if (_mvIsOpen()) _mvHide(); return; }
  const changed = req.accountId !== _mvAccountId || req.folder !== _mvFolder;
  _mvAccountId = req.accountId;
  _mvFolder    = req.folder;
  let loaded = null;
  if (!_mvIsOpen()) loaded = _mvShow();
  else if (changed) _mvSelectFolder(_mvAccountId, _mvFolder, { url: false });
  if (req.mid && req.accountId) {
    _mvSetUrl(false);   // drop ?mid= so reloads / back navigation don't reopen it
    _mvOpenByMessageId(req.accountId, req.mid, req.folder);
  }
  return loaded;
}

// ---- Data ----

function _mvApi(accountId, path = '') {
  return `/api/dashboard/mail/${encodeURIComponent(accountId)}${path}`;
}

function _mvFolderQs(folder = _mvFolder) {
  return `folder=${encodeURIComponent(folder)}`;
}

async function _mvJson(url, opts) {
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

/** Reload accounts, folder trees and the open folder (resolves when those are loaded; the folder size follows). */
async function _mvReload() {
  _mvRenderTree();
  _mvRenderList();
  _mvRenderReader();
  const hiddenLoaded = _mvLoadHidden();
  _mailLoadTrusted().then(_mailSyncTrustedBadges);   // trusted badges in the list
  try {
    const cfg = await _mvJson('/api/dashboard/config');
    _mvAccounts = (cfg.mailAccounts || []).map(a => ({
      accountId:       a.id,
      label:           a.label || a.user || a.id,
      color:           a.color || null,
      webInterfaceUrl: a.webInterfaceUrl || null,
      senders:         _mvParseSenders(a.smtp?.fromAddress, a.user),
      own:             [a.user, ..._mvParseSenders(a.smtp?.fromAddress)].filter(x => x && x.includes('@')),
      canSend:         !!a.smtp?.host,
      trashFolder:     a.trashFolder || null,
      sentFolder:      a.sentFolder || null,
      draftsFolder:    a.draftsFolder || null,
    }));
  } catch { _mvAccounts = []; }
  if (!_mvAccounts.some(a => a.accountId === _mvAccountId)) {
    _mvAccountId = _mvAccounts[0]?.accountId || null;
    _mvFolder    = 'INBOX';
    if (_mvAccountId) _mvSetUrl(false);
  }
  _mvRenderToolbar();
  await hiddenLoaded;
  _mvLoadFolderSize();   // a scan of the whole folder: not waited for
  await Promise.all([
    ..._mvAccounts.map(a => _mvLoadFolders(a.accountId)),
    _mvLoadList(0),
  ]);
}

/** Refresh button: folder trees (unread counts), the open folder's list and size; the open message stays. */
async function _mvRefresh() {
  if (!_mvAccounts.length || !_mvAccountId) return _mvReload();
  _mvLoadFolderSize();
  await Promise.all([..._mvAccounts.map(a => _mvLoadFolders(a.accountId)), _mvLoadList(0)]);
}

async function _mvLoadFolders(accountId) {
  try {
    const data = await _mvJson(_mvApi(accountId, '/folders?status=1'));
    _mvFolders.set(accountId, { list: data.folders || [], error: null });
  } catch (err) {
    _mvFolders.set(accountId, { list: _mvFolders.get(accountId)?.list || [], error: err.message });
  }
  _mvRenderTree();
  _mvRenderToolbar();
}

let _mvFolderTimer = null;
/** Refresh unread counts (and the open folder's size) shortly after a mutation (batched). */
function _mvRefreshFoldersSoon(accountId) {
  clearTimeout(_mvFolderTimer);
  _mvFolderTimer = setTimeout(() => {
    _mvLoadFolders(accountId);
    if (accountId === _mvAccountId) _mvLoadFolderSize();
  }, 800);
}

let _mvSizeSeq = 0;
/** Size of the open folder in the folder-column footer (sum of message sizes, fetched server-side). */
async function _mvLoadFolderSize() {
  const el = document.getElementById('mailViewFolderSize');
  if (!el) return;
  const seq = ++_mvSizeSeq;
  const accountId = _mvAccountId, folder = _mvFolder;
  if (!accountId) { el.textContent = ''; el.title = ''; return; }
  el.textContent = '\u2026';
  let data;
  try {
    data = await _mvJson(_mvApi(accountId, `/folder-size?${_mvFolderQs(folder)}`));
  } catch (err) {
    if (seq === _mvSizeSeq) { el.textContent = ''; el.title = err.message; }
    return;
  }
  if (seq !== _mvSizeSeq) return;
  const f = _mvFolderInfo(accountId, folder);
  const name = f ? _mvFolderLabel(f) : _mvLeafName(folder, '/');
  const size = data.size ?? 0, messages = data.messages ?? 0;
  el.textContent = `${name}: ${_mvFmtSize(size) || '0 B'}`;
  el.title = `${name}: ${messages} message${messages === 1 ? '' : 's'}, ${size.toLocaleString()} bytes`;
}

// Whole-mailbox size per account for the account row's tooltip: accountId → { at, data | null, error, pending }
const _mvBoxSize = new Map();
const _MV_BOX_SIZE_TTL_MS = 5 * 60 * 1000;

/** Tooltip of an account row: "N folders, X total" (quota: "of Y"); the total once loaded. */
function _mvAccountTitle(accountId) {
  const n = _mvFolders.get(accountId)?.list?.length;
  const e = _mvBoxSize.get(accountId);
  const folders = n == null ? '' : `${n} folder${n === 1 ? '' : 's'}, `;
  if (e?.data) {
    const { size, limit } = e.data;
    return `${folders}${_mvFmtSize(size) || '0 B'} total${limit ? ` (of ${_mvFmtSize(limit)})` : ''}`;
  }
  return `${folders}${e?.error ? `total size unavailable: ${e.error}` : 'total size \u2026'}`;
}

/** Hover on an account row: fetch the mailbox size (cached 5 min here, 10 min on the server), then update the tooltip. */
async function _mvLoadMailboxSize(accountId) {
  const e = _mvBoxSize.get(accountId);
  if (e?.pending || (e?.data && Date.now() - e.at < _MV_BOX_SIZE_TTL_MS)) return;
  _mvBoxSize.set(accountId, { ...e, pending: true });
  let next;
  try { next = { at: Date.now(), data: await _mvJson(_mvApi(accountId, '/mailbox-size')), error: null }; }
  catch (err) { next = { at: Date.now(), data: e?.data || null, error: e?.data ? null : err.message }; }
  _mvBoxSize.set(accountId, next);
  document.querySelectorAll(`#mailViewFolders .mv-account-head[data-mv-account="${CSS.escape(accountId)}"]`)
    .forEach(el => { el.title = _mvAccountTitle(accountId); });
}

/** Load a page of the open folder (`all`: every message from `page` on — "Load all"). */
async function _mvLoadList(page, { all = false } = {}) {
  if (!_mvAccountId) { _mvMsgs = []; _mvTotal = 0; _mvRenderList(); return; }
  if (_mvOpts.loadAll) all = true;
  const seq = ++_mvListSeq;
  const list = document.getElementById('mailViewList');
  list.classList.add('mailview-loading');
  if (!_mvMsgs.length) _mvRenderList();   // "Loading..." instead of "No messages." until the first page arrives
  let data;
  try {
    const q = _mvQuery ? `&q=${encodeURIComponent(_mvQuery)}` : '';
    const opts = _mvListOptsQs(_mvOpts) + (all ? '&all=1' : '');
    data = await _mvJson(_mvApi(_mvAccountId, `/messages?${_mvFolderQs()}&page=${page}${q}${opts}`));
  } catch (err) {
    data = { messages: [], total: 0, error: err.message };
  }
  if (seq !== _mvListSeq) return;
  list.classList.remove('mailview-loading');
  _mvTotal = data.total || 0;
  // Conversation mode: the list's messages are the threads' own messages (same objects, so updates show in both)
  const threads = _mvOpts.threads ? (data.threads || []) : [];
  _mvThreads   = page === 0 ? threads : [..._mvThreads, ...threads];
  _mvTotalMsgs = data.totalMessages || 0;
  const fresh = _mvOpts.threads ? threads.flatMap(t => t.messages.filter(m => !m.placeholder && !m.foreign)) : data.messages;
  _mvMsgs  = page === 0 ? fresh : [..._mvMsgs, ...fresh];
  _mvPage  = all ? Math.max(page, Math.ceil(_mvLoadedCount() / (data.pageSize || 50)) - 1) : page;
  _mvChecked = new Set([..._mvChecked].filter(id => _mvMsgs.some(m => m.id === id)));
  _mvRenderList(data.error);
}

/** Loaded list entries: conversations in conversation mode, else messages (compared with `_mvTotal`). */
function _mvLoadedCount() {
  return _mvOpts.threads ? _mvThreads.length : _mvMsgs.length;
}

function _mvFolderInfo(accountId = _mvAccountId, path = _mvFolder) {
  return _mvFolders.get(accountId)?.list.find(f => f.path === path) || null;
}

function _mvAdjustUnseen(delta, accountId = _mvAccountId, path = _mvFolder) {
  const f = _mvFolderInfo(accountId, path);
  if (f && typeof f.unseen === 'number') f.unseen = Math.max(0, f.unseen + delta);
  _mvRenderTree();
}

// ---- Navigation ----

function _mvSelectFolder(accountId, path, { url = true } = {}) {
  _mvAccountId = accountId;
  _mvFolder    = path;
  _mvSelId     = null;
  _mvMsg       = null;
  _mvChecked   = new Set();
  _mvAnchor    = null;
  _mvMsgs      = [];
  _mvTotal     = 0;
  _mvThreads   = [];
  _mvTOpen     = new Map();
  _mvExtSel    = null;
  _mvThread    = null;
  _mvCancelRead();
  _mvOpts.loadAll = false;   // "Load all" applies to one folder
  _mvSyncListOpts();
  if (url) _mvSetUrl(false);
  if (!_mvCompose) _mvRenderReader();
  _mvSetPane('list');
  _mvRenderTree();
  _mvRenderToolbar();
  _mvRenderList();
  _mvLoadList(0);
  _mvLoadFolderSize();
}

/** Phones show one column at a time. */
function _mvSetPane(pane) {
  document.getElementById('mailView').dataset.pane = pane;
}

/** Open a message in the reader; `folder` ≠ the list's folder = a message of another folder (from a conversation). */
async function _mvOpenMessage(id, folder = _mvFolder) {
  _mvLeaveCompose();   // the message being written is kept as a draft
  const foreign = folder !== _mvFolder;
  _mvSelId  = foreign ? null : id;
  _mvExtSel = foreign ? { id, folder } : null;
  _mvMsg    = null;
  _mvThread = null;
  _mvPlain  = false;
  _mvChecked = foreign ? new Set() : new Set([id]);
  if (!foreign) _mvAnchor = id;
  _mvScheduleRead(id, folder);
  _mvRenderListSelection();
  _mvSetPane('reader');
  _mvRenderReader('loading');
  const seq = ++_mvMsgSeq;
  const accountId = _mvAccountId;
  let msg;
  try {
    msg = await _mvJson(_mvApi(accountId, `/message/${encodeURIComponent(id)}?${_mvFolderQs(folder)}`));
  } catch (err) {
    if (seq === _mvMsgSeq) _mvRenderReader('error', err.message);
    return;
  }
  if (seq !== _mvMsgSeq) return;
  msg.folder = folder;
  _mvMsg = msg;
  _mvRenderReader();
  _mvLoadThread(msg);
  _mvCheckDraftHint(msg);
}

// ---- Read after a while: navigating through the list leaves the messages passed unread ----

function _mvCancelRead() {
  if (_mvReadTimer) clearTimeout(_mvReadTimer.t);
  _mvReadTimer = null;
}

/** Mark `id` (in `folder`) read once it stayed the only selected, open message for _MV_READ_DELAY_MS. */
function _mvScheduleRead(id, folder = _mvFolder) {
  _mvCancelRead();
  if (!_mvFindListed(id, folder)?.unread) return;
  const timer = { id, msgFolder: folder, accountId: _mvAccountId, folder: _mvFolder };
  timer.t = setTimeout(() => {
    if (_mvReadTimer !== timer) return;
    _mvReadTimer = null;
    if (!_mvIsOpen() || _mvCurKey() !== _mvKey(id, folder) || _mvAccountId !== timer.accountId || _mvFolder !== timer.folder) return;
    if (_mvChecked.size > 1) return;   // part of a multi-selection: never marked read
    if (!_mvFindListed(id, folder)?.unread) return;
    if (folder === _mvFolder) _mvSetUnread([id], false);
    else _mvExtSetUnread(id, folder, false);
  }, _MV_READ_DELAY_MS);
  _mvReadTimer = timer;
}

/** Select every message in the list (Ctrl/Cmd+A) — the loaded, filtered ones. */
function _mvSelectAll() {
  if (!_mvMsgs.length) return;
  _mvChecked = new Set(_mvMsgs.map(m => m.id));
  if (!_mvAnchor) _mvAnchor = _mvSelId || _mvMsgs[0].id;
  if (_mvChecked.size > 1) _mvCancelRead();
  _mvRenderListSelection();
}

// ---- Conversations ----

function _mvKey(id, folder = _mvFolder) {
  return `${folder}\n${id}`;
}

/** Key of the open message (list folder or another folder). */
function _mvCurKey() {
  return _mvExtSel ? _mvKey(_mvExtSel.id, _mvExtSel.folder) : _mvSelId ? _mvKey(_mvSelId) : null;
}

function _mvThreadOpen(th) {
  if (_mvTOpen.has(th.id)) return _mvTOpen.get(th.id);
  return !!(_mvQuery || _mvListFiltered(_mvOpts));   // filtered: the hits are shown inside their conversation
}

/** Conversation of the list containing a message, null when none / not in conversation mode. */
function _mvThreadOf(id, folder = _mvFolder) {
  return _mvThreads.find(t => t.messages.some(m => !m.placeholder && m.id === id && m.folder === folder)) || null;
}

/** Every loaded copy of a message (list, conversations, the reader's conversation) — `[0]` is the list's one. */
function _mvAllListed(id, folder = _mvFolder) {
  const out = [];
  if (folder === _mvFolder) out.push(..._mvMsgs.filter(m => m.id === id));
  for (const m of [..._mvThreads.flatMap(t => t.messages), ...(_mvThread?.messages || [])]) {
    if (!m.placeholder && m.id === id && (m.folder || _mvFolder) === folder && !out.includes(m)) out.push(m);
  }
  return out;
}

function _mvFindListed(id, folder = _mvFolder) {
  return _mvAllListed(id, folder)[0] || null;
}

/**
 * Rows the keyboard walks through: messages, or in conversation mode the visible rows (a collapsed
 * conversation = its latest message; foreign messages of open conversations included).
 */
function _mvNavRows() {
  if (!_mvOpts.threads) return _mvMsgs.map(m => ({ id: m.id, folder: _mvFolder }));
  return _mvThreadRows(_mvThreads, _mvThreadOpen).filter(r => r.msg)
    .map(r => ({ id: r.msg.id, folder: r.msg.foreign ? r.msg.folder : _mvFolder }));
}

/** In-folder messages a list row stands for: all of a collapsed conversation (its first message's row), else the message. */
function _mvRowIds(id) {
  if (!_mvOpts.threads) return [id];
  const th = _mvThreadOf(id);
  if (!th || _mvThreadOpen(th)) return [id];
  const own = th.messages.filter(m => !m.placeholder && !m.foreign).map(m => m.id);
  return own.length > 1 ? own : [id];
}

function _mvThreadOwnIds(threadId) {
  const th = _mvThreads.find(t => t.id === threadId);
  return th ? th.messages.filter(m => !m.placeholder && !m.foreign).map(m => m.id) : [];
}

/** Conversations of the list with ≥ 2 messages (the ones that can be expanded). */
function _mvMultiThreads() {
  return _mvThreads.filter(t => t.messages.filter(m => !m.placeholder).length > 1);
}

/** List toolbar: grouping toggle (pressed while on) and Expand / Collapse all (only with expandable conversations). */
function _mvSyncThreadBtns() {
  const btn = document.getElementById('mailViewThreads');
  const all = document.getElementById('mailViewThreadsAll');
  if (!btn || !all) return;
  btn.setAttribute('aria-pressed', String(!!_mvOpts.threads));
  btn.title = _mvOpts.threads ? 'Ungroup conversations' : 'Group conversations';
  const multi = _mvOpts.threads ? _mvMultiThreads() : [];
  all.hidden = !multi.length;
  const expand = multi.some(t => !_mvThreadOpen(t));
  const label = expand ? 'Expand all conversations' : 'Collapse all conversations';
  if (all.dataset.mode !== (expand ? 'expand' : 'collapse')) {
    all.dataset.mode = expand ? 'expand' : 'collapse';
    all.innerHTML = expand ? SVGICONS.expandAll() : SVGICONS.collapseAll();
  }
  all.title = label;
  all.setAttribute('aria-label', label);
}

/** Expand (some are closed) or collapse every loaded conversation. */
function _mvToggleAllThreads() {
  const multi = _mvMultiThreads();
  const open = multi.some(t => !_mvThreadOpen(t));
  for (const t of multi) _mvTOpen.set(t.id, open);
  _mvRenderList();
}

function _mvSetThreadOpen(threadId, open) {
  _mvTOpen.set(threadId, open);
  _mvRenderList();
}

function _mvToggleThread(threadId) {
  const th = _mvThreads.find(t => t.id === threadId);
  if (th) _mvSetThreadOpen(threadId, !_mvThreadOpen(th));
}

/** ← / →: collapse / expand the conversation of the open message. */
function _mvExpandCurrent(open) {
  const cur = _mvExtSel || (_mvSelId && { id: _mvSelId, folder: _mvFolder });
  const th = cur && _mvThreadOf(cur.id, cur.folder);
  if (!th || _mvThreadOpen(th) === open || th.messages.filter(m => !m.placeholder).length < 2) return;
  const head = _mvThreadRows([th], () => false)[0]?.msg;
  const headFolder = head?.foreign ? head.folder : _mvFolder;
  // Collapsing hides the replies: the selection goes to the conversation's first message
  if (!open && head && _mvKey(head.id, headFolder) !== _mvKey(cur.id, cur.folder)) _mvOpenMessage(head.id, headFolder);
  _mvSetThreadOpen(th.id, open);
  _mvScrollToRow(_mvExtSel || { id: _mvSelId, folder: _mvFolder });
}

function _mvRowSelector({ id, folder }) {
  return folder === _mvFolder
    ? `#mailViewList [data-mv-msg="${CSS.escape(id)}"]`
    : `#mailViewList [data-mv-ext-uid="${CSS.escape(id)}"][data-mv-ext-folder="${CSS.escape(folder)}"]`;
}

function _mvScrollToRow(row) {
  if (row?.id) document.querySelector(_mvRowSelector(row))?.scrollIntoView({ block: 'nearest' });
}

/** Open the first (`'first'`) or last loaded message of the list (Home / End). */
function _mvJumpSelection(where) {
  const rows = _mvNavRows();
  const next = where === 'first' ? rows[0] : rows.at(-1);
  if (!next) return;
  if (_mvKey(next.id, next.folder) !== _mvCurKey()) _mvOpenMessage(next.id, next.folder);
  _mvScrollToRow(next);
}

function _mvMoveSelection(dir) {
  const rows = _mvNavRows();
  if (!rows.length) return;
  const cur = _mvCurKey();
  const i = rows.findIndex(r => _mvKey(r.id, r.folder) === cur);
  const next = rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + dir))];
  if (next && _mvKey(next.id, next.folder) !== cur) {
    _mvOpenMessage(next.id, next.folder);
    _mvScrollToRow(next);
  }
}

// ---- Selection: click opens, Shift+click adds a range, Ctrl/Cmd+click toggles one ----

/** Ids from a to b (inclusive, either direction) in list order. */
function _mvRangeIds(ids, a, b) {
  const i = ids.indexOf(a), j = ids.indexOf(b);
  if (j < 0) return [];
  if (i < 0) return [b];
  return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** Selected ids in list order (a collapsed conversation counts with all its messages); falls back to the open message. */
function _mvSelectedIds() {
  const picked = _mvMsgs.filter(m => _mvChecked.has(m.id)).map(m => m.id);
  const ids = new Set((picked.length ? picked : (_mvSelId ? [_mvSelId] : [])).flatMap(_mvRowIds));
  const out = _mvMsgs.filter(m => ids.has(m.id)).map(m => m.id);
  return out.length ? out : (_mvSelId ? [_mvSelId] : []);
}

function _mvClickMessage(e, id) {
  if (e.shiftKey && _mvAnchor) {
    const ids = _mvNavRows().filter(r => r.folder === _mvFolder).map(r => r.id);
    for (const x of _mvRangeIds(ids, _mvAnchor, id)) _mvChecked.add(x);
    if (_mvChecked.size > 1) _mvCancelRead();
    _mvRenderListSelection();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    if (!_mvChecked.size && _mvSelId) _mvChecked.add(_mvSelId);
    if (_mvChecked.has(id)) _mvChecked.delete(id); else _mvChecked.add(id);
    if (_mvChecked.size > 1) _mvCancelRead();
    _mvAnchor = id;
    _mvRenderListSelection();
    return;
  }
  _mvOpenMessage(id);
}

// ---- Message actions (all take a list of ids → one request with a UID set) ----

function _mvMessagesUrl(ids, suffix, folder) {
  return _mvApi(_mvAccountId, `/message/${ids.join(',')}${suffix}?${_mvFolderQs(folder)}`);
}

async function _mvSetUnread(ids, unread) {
  if (_mvReadTimer && ids.includes(_mvReadTimer.id)) _mvCancelRead();
  const changed = ids.map(id => _mvMsgs.find(x => x.id === id)).filter(m => m && m.unread !== unread);
  if (!changed.length) return;
  changed.forEach(m => { m.unread = unread; });
  _mvAdjustUnseen(unread ? changed.length : -changed.length);
  _mvRenderList();
  if (_mvMsg && ids.includes(_mvMsg.id)) _mvRenderReaderActions();
  try {
    await _mvJson(_mvMessagesUrl(changed.map(m => m.id), ''), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: !unread }),
    });
  } catch (err) {
    _mvFlash(`Could not update ${changed.length === 1 ? 'message' : 'messages'}: ${err.message}`, true);
    _mvLoadList(0);
  }
}

/** Flag messages with an Apple Mail colour (`_MAIL_FLAGS` in dashboard.js) or clear the flag (null). */
async function _mvSetFlag(ids, color) {
  const changed = ids.map(id => _mvMsgs.find(x => x.id === id)).filter(m => m && (m.flagColor || null) !== color);
  if (!changed.length) return;
  changed.forEach(m => { m.flagColor = color; m.flagged = !!color; });
  if (_mvMsg && ids.includes(_mvMsg.id)) { _mvMsg.flagColor = color; _mvMsg.flagged = !!color; }
  _mvRenderList();
  if (_mvMsg && ids.includes(_mvMsg.id)) _mvRenderReaderActions();
  try {
    await _mvJson(_mvMessagesUrl(changed.map(m => m.id), ''), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ flag: color }),
    });
  } catch (err) {
    _mvFlash(`Could not ${color ? 'flag' : 'unflag'} ${changed.length === 1 ? 'message' : 'messages'}: ${err.message}`, true);
    _mvLoadList(0);
  }
}

/** `s`: flag the selection red, or clear it when the first one is flagged. */
function _mvToggleFlag(ids) {
  _mvSetFlag(ids, _mvMsgs.find(m => m.id === ids[0])?.flagColor ? null : 'red');
}

/** Flag colour menu below a button (reader toolbar). */
function _mvFlagMenuAt(btn, ids) {
  const r = btn.getBoundingClientRect();
  const msgs = ids.map(id => _mvMsgs.find(m => m.id === id)).filter(Boolean);
  const colors = new Set(msgs.map(m => m.flagColor || null));
  openContextMenu({ clientX: r.left, clientY: r.bottom + 4, stopPropagation() {} },
    _mailFlagMenuItems(colors.size === 1 ? [...colors][0] : null, c => _mvSetFlag(ids, c), msgs.some(m => m.flagColor)));
}

/**
 * Remove messages from the list; if the open one goes, open its neighbour
 * (`stay`: just close it and keep showing the list — swipe actions on phones).
 */
function _mvDropFromList(ids, { stay = false } = {}) {
  const drop = new Set(ids);
  const first = _mvMsgs.findIndex(m => drop.has(m.id));
  if (first < 0) return;
  const removed = _mvMsgs.filter(m => drop.has(m.id));
  _mvMsgs  = _mvMsgs.filter(m => !drop.has(m.id));
  if (_mvOpts.threads) {
    // Conversations keep their other messages; one without a message in this folder leaves the list
    const before = _mvThreads.length;
    _mvThreads = _mvThreads
      .map(t => ({ ...t, messages: t.messages.filter(m => m.foreign || m.placeholder || !drop.has(m.id)) }))
      .filter(t => t.messages.some(m => !m.placeholder && !m.foreign));
    _mvTotal = Math.max(0, _mvTotal - (before - _mvThreads.length));
    _mvTotalMsgs = Math.max(0, _mvTotalMsgs - removed.length);
  } else {
    _mvTotal = Math.max(0, _mvTotal - removed.length);
  }
  const unread = removed.filter(m => m.unread).length;
  if (unread) _mvAdjustUnseen(-unread);
  ids.forEach(id => _mvChecked.delete(id));
  if (_mvSelId && drop.has(_mvSelId)) {
    const next = _mvMsgs[first] || _mvMsgs[first - 1];
    _mvSelId = null;
    _mvMsg   = null;
    if (next && !stay) _mvOpenMessage(next.id);
    else { _mvRenderReader(); _mvSetPane('list'); }
  }
  _mvRenderList();
}

async function _mvDeleteMessages(ids, opts = {}) {
  if (!ids.length) return;
  const accountId = _mvAccountId, folder = _mvFolder;
  const f = _mvFolderInfo();
  // Several messages out of trash / spam: deletion may be permanent → ask first
  if (ids.length > 1 && f && _mvIsEmptyable(f, _mvAccounts.find(a => a.accountId === accountId)?.trashFolder)
      && !(await showConfirm(`Delete ${ids.length} messages from "${_mvFolderLabel(f)}"? This cannot be undone.`, { okLabel: 'Delete', danger: true }))) return;
  // Conversation mode: one row can stand for several messages → say how many
  else if (ids.length > 1 && _mvOpts.threads && !opts.confirmed
      && !(await showConfirm(`Delete ${ids.length} messages?`, { okLabel: 'Delete', danger: true }))) return;
  const mids = _mvMessageIdsOf(ids, folder);
  _mvDropFromList(ids, opts);
  const n = ids.length === 1 ? 'Message' : `${ids.length} messages`;
  try {
    const res = await _mvJson(_mvMessagesUrl(ids, '', folder), { method: 'DELETE' });
    _mvFlash(res.permanent ? `${n} deleted permanently` : `${n} moved to trash`);
    _mvSetUndo(accountId, res.permanent ? [] : [_mvUndoGroup(folder, ids, mids, res)]);
  } catch (err) {
    _mvFlash(`Delete failed: ${err.message}`, true);
    _mvLoadList(0);
  }
  _mvRefreshFoldersSoon(accountId);
}

async function _mvMoveMessages(ids, target, accountId = _mvAccountId, folder = _mvFolder, opts = {}) {
  if (!ids.length || target === folder) return;
  // Conversations: a message moves with its replies (any folder)
  if (_mvOpts.threads && accountId === _mvAccountId && folder === _mvFolder) return _mvMoveItems(_mvMoveAnchors(ids), target, opts);
  const mids = _mvMessageIdsOf(ids, folder);
  if (accountId === _mvAccountId && folder === _mvFolder) _mvDropFromList(ids, opts);
  try {
    const res = await _mvJson(_mvApi(accountId, `/message/${ids.join(',')}/move?${_mvFolderQs(folder)}`), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: target }),
    });
    _mvSetUndo(accountId, [_mvUndoGroup(folder, ids, mids, res)]);
    _addRecentFolder(accountId, target);
    const tf = _mvFolderInfo(accountId, target);
    _mvFlash(`${ids.length === 1 ? 'Moved' : `${ids.length} messages moved`} to ${tf ? _mvFolderLabel(tf) : target}`);
  } catch (err) {
    _mvFlash(`Move failed: ${err.message}`, true);
    _mvLoadList(0);
  }
  _mvRefreshFoldersSoon(accountId);
}

// ---- Keys ----

let _mvKeydown = null;   // the view's key handler (wired with the view)

/**
 * Keydown inside a mail body iframe (dashboard.js `_mailtoWireFrame`): a click into the mail text moves the focus
 * there, so the reader's iframe passes its keys on to the view (Delete, r, u, Escape …). Keys that act on the
 * mail text itself stay there: select all / copy, arrows, Space, Page up / down.
 */
function _mailFrameKeydown(e, iframe) {
  if (!_mvKeydown || !iframe.closest('#mailViewReader')) return;
  if ((e.ctrlKey || e.metaKey) && !['z', 'Z'].includes(e.key)) return;
  if (/^(Arrow|Page)/.test(e.key) || e.key === ' ' || e.key === 'Home' || e.key === 'End') return;
  _mvKeydown(e);
}

// ---- Undo (Ctrl+Z): the last move / delete to the trash goes back ----

let _mvUndo = null;   // { accountId, groups: [{ from, to, items: [{ uid?, messageId? }] }] } — only the last action

/** Message-IDs of messages by UID (read before they leave the list) — the undo's fallback without new UIDs. */
function _mvMessageIdsOf(ids, folder) {
  const out = {};
  for (const id of ids) {
    const m = _mvFindListed(id, folder) || (_mvMsg?.id === id && (_mvMsg.folder || _mvFolder) === folder ? _mvMsg : null);
    if (m?.messageId) out[id] = m.messageId;
  }
  return out;
}

/** Undo entry of one move request: the messages' UIDs in the target (server's COPYUID), else their Message-IDs. */
function _mvUndoGroup(from, ids, mids, res) {
  return {
    from, to: res?.folder,
    items: ids.map(id => ({ uid: res?.uids?.[id] || null, messageId: mids?.[id] || null })).filter(it => it.uid || it.messageId),
  };
}

function _mvSetUndo(accountId, groups) {
  groups = groups.filter(g => g.to && g.to !== g.from && g.items.length);
  _mvUndo = groups.length ? { accountId, groups } : null;
}

/** Ctrl+Z: move the messages of the last move / delete back to where they came from. */
async function _mvUndoLast() {
  const u = _mvUndo;
  if (!u) return;
  _mvUndo = null;
  let moved = 0, error = null;
  for (const g of u.groups) {
    const uids = [];
    for (const it of g.items) {
      if (it.uid) { uids.push(it.uid); continue; }
      try {   // server without UIDPLUS: find it in the target by Message-ID
        const qs = new URLSearchParams({ messageId: it.messageId, folder: g.to, scope: 'hint' });
        const found = await _mvJson(_mvApi(u.accountId, `/locate?${qs}`));
        if (found?.folder === g.to && found.uid) uids.push(found.uid);
      } catch { /* gone meanwhile */ }
    }
    for (let i = 0; i < uids.length; i += 500) {
      const chunk = uids.slice(i, i + 500);
      try {
        await _mvJson(_mvApi(u.accountId, `/message/${chunk.join(',')}/move?${_mvFolderQs(g.to)}`), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: g.from }),
        });
        moved += chunk.length;
      } catch (err) { error = err.message; }
    }
  }
  if (error) _mvFlash(`Undo failed${moved ? ` for some messages (${moved} moved back)` : ''}: ${error}`, true);
  else if (!moved) _mvFlash('Nothing to undo — the messages were not found', true);
  else {
    const back = [...new Set(u.groups.map(g => g.from))];
    const tf = back.length === 1 ? _mvFolderInfo(u.accountId, back[0]) : null;
    const where = back.length === 1 ? ` to ${tf ? _mvFolderLabel(tf) : back[0]}` : '';
    _mvFlash(`Undone: ${moved === 1 ? 'message' : `${moved} messages`} moved back${where}`);
  }
  if (u.accountId === _mvAccountId && u.groups.some(g => g.from === _mvFolder || g.to === _mvFolder)) _mvLoadList(0);
  _mvRefreshFoldersSoon(u.accountId);
}

/**
 * Anchors of a move from list ids: a collapsed conversation's row (all its messages here, _mvRowIds) is its first
 * message — so the whole conversation goes; other ids are themselves.
 */
function _mvMoveAnchors(ids) {
  const out = new Map();
  for (const id of ids) {
    const th = _mvThreadOf(id);
    const head = th && !_mvThreadOpen(th) && _mvThreadRows([th], () => false)[0];
    const a = head?.kind === 'thread' ? { id: head.msg.id, folder: head.msg.folder || _mvFolder } : { id, folder: _mvFolder };
    out.set(_mvKey(a.id, a.folder), a);
  }
  return [...out.values()];
}

/**
 * Move messages of any folder with their replies (_mvTreeMovePlan over the list's conversations and the reader's)
 * to `target`; asks first when replies come along. One request per source folder (≤ 500 UIDs each).
 */
async function _mvMoveItems(anchors, target, opts = {}) {
  const accountId = _mvAccountId;
  const plan = _mvTreeMovePlan([..._mvThreads, ...(_mvThread ? [_mvThread] : [])], anchors, target);
  if (!plan.items.length) return;
  const tf = _mvFolderInfo(accountId, target);
  const label = tf ? _mvFolderLabel(tf) : target;
  if (plan.replies > 0) {
    const what = plan.anchors === 1 ? 'this message' : `${plan.anchors} messages`;
    const replies = `${plan.replies} ${plan.replies === 1 ? 'reply' : 'replies'}`;
    if (!(await showConfirm(`Move ${what} and ${replies} to "${label}"?`, { okLabel: 'Move' }))) return;
  }
  const byFolder = new Map();
  for (const m of plan.items) (byFolder.get(m.folder) || byFolder.set(m.folder, []).get(m.folder)).push(m.id);
  const mids = new Map([...byFolder].map(([folder, ids]) => [folder, _mvMessageIdsOf(ids, folder)]));
  // Out of the list, the conversations and the reader at once
  const gone = new Set(plan.items.map(m => _mvKey(m.id, m.folder)));
  const keep = m => m.placeholder || !gone.has(_mvKey(m.id, m.folder || _mvFolder));
  if (byFolder.has(_mvFolder)) _mvDropFromList(byFolder.get(_mvFolder), opts);
  _mvThreads = _mvThreads.map(t => ({ ...t, messages: t.messages.filter(keep) }));
  if (_mvThread) _mvThread = { ..._mvThread, messages: _mvThread.messages.filter(keep) };
  if (_mvExtSel && gone.has(_mvKey(_mvExtSel.id, _mvExtSel.folder))) {
    _mvExtSel = null;
    _mvMsg = null;
    _mvThread = null;
    _mvRenderReader();
    _mvSetPane('list');
  }
  _mvRenderList();
  _mvRenderThreadStrip();
  let moved = 0, error = null;
  const undo = [];
  for (const [folder, ids] of byFolder) {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      try {
        const res = await _mvJson(_mvApi(accountId, `/message/${chunk.join(',')}/move?${_mvFolderQs(folder)}`), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: target }),
        });
        moved += chunk.length;
        undo.push(_mvUndoGroup(folder, chunk, mids.get(folder), res));
      } catch (err) { error = err.message; }
    }
  }
  _mvSetUndo(accountId, undo);
  if (moved) _addRecentFolder(accountId, target);
  if (error) {
    _mvFlash(`Move failed${moved ? ` for some messages (${moved} moved)` : ''}: ${error}`, true);
    _mvLoadList(0);
  } else {
    _mvFlash(`${moved === 1 ? 'Moved' : `${moved} messages moved`} to ${label}`);
    if (target === _mvFolder) _mvLoadList(0);   // they belong to this folder now
  }
  _mvRefreshFoldersSoon(accountId);
}

/** "Move to…" for a message of another folder (conversation row / reader): with its replies. */
async function _mvPickAndMoveItem(id, folder) {
  const target = await _mvPickFolder(_mvAccountId, 'Move message to…', { exclude: [folder], withRecents: true });
  if (target) _mvMoveItems([{ id, folder }], target);
}

async function _mvPickAndMoveMessages(ids, opts = {}) {
  const title = ids.length === 1 ? 'Move message to…' : `Move ${ids.length} messages to…`;
  const target = await _mvPickFolder(_mvAccountId, title, { exclude: [_mvFolder], withRecents: true });
  if (target) _mvMoveMessages(ids, target, _mvAccountId, _mvFolder, opts);
}

// ---- Messages of other folders (opened from a conversation): reader actions on their own folder ----

function _mvExtPatch(id, folder, body) {
  return _mvJson(_mvMessagesUrl([id], '', folder), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

function _mvExtRender() {
  _mvRenderList();
  _mvRenderReaderActions();
  _mvRenderThreadStrip();
}

async function _mvExtSetUnread(id, folder, unread) {
  const copies = _mvAllListed(id, folder);
  if (_mvReadTimer?.id === id && _mvReadTimer.msgFolder === folder) _mvCancelRead();
  copies.forEach(m => { m.unread = unread; });
  _mvExtRender();
  try {
    await _mvExtPatch(id, folder, { seen: !unread });
    _mvRefreshFoldersSoon(_mvAccountId);
  } catch (err) {
    _mvFlash(`Could not update message: ${err.message}`, true);
  }
}

async function _mvExtSetFlag(id, folder, color) {
  const copies = _mvAllListed(id, folder);
  for (const m of [...copies, _mvMsg?.id === id && _mvMsg.folder === folder ? _mvMsg : null]) {
    if (m) { m.flagColor = color; m.flagged = !!color; }
  }
  _mvExtRender();
  try { await _mvExtPatch(id, folder, { flag: color }); }
  catch (err) { _mvFlash(`Could not ${color ? 'flag' : 'unflag'} message: ${err.message}`, true); }
}

/** The message left its folder (moved / deleted): out of the conversations, the reader closes. */
function _mvExtDrop(id, folder) {
  const gone = m => !m.placeholder && m.id === id && m.folder === folder;
  _mvThreads = _mvThreads.map(t => ({ ...t, messages: t.messages.filter(m => !gone(m)) }));
  if (_mvThread) _mvThread = { ..._mvThread, messages: _mvThread.messages.filter(m => !gone(m)) };
  if (_mvExtSel?.id === id && _mvExtSel.folder === folder) {
    _mvExtSel = null;
    _mvMsg = null;
    _mvThread = null;
    _mvRenderReader();
    _mvSetPane('list');
  }
  _mvRenderList();
}

/** Reader toolbar on a message of another folder: read state, flag, move, delete in that folder. */
async function _mvExtAction(act, btn) {
  const msg = _mvMsg;
  if (!msg) return;
  const { id, folder } = msg, accountId = _mvAccountId;
  const listed = _mvFindListed(id, folder) || msg;
  if (act === 'unread') return _mvExtSetUnread(id, folder, !listed.unread);
  if (act === 'flag') {
    const r = btn.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4, stopPropagation() {} },
      _mailFlagMenuItems(listed.flagColor || null, c => _mvExtSetFlag(id, folder, c), !!listed.flagColor));
    return;
  }
  if (act === 'move') return _mvPickAndMoveItem(id, folder);   // with its replies
  const mids = _mvMessageIdsOf([id], folder);
  try {
    const res = await _mvJson(_mvMessagesUrl([id], '', folder), { method: 'DELETE' });
    _mvFlash(res.permanent ? 'Message deleted permanently' : 'Message moved to trash');
    _mvSetUndo(accountId, res.permanent ? [] : [_mvUndoGroup(folder, [id], mids, res)]);
  } catch (err) {
    _mvFlash(`Delete failed: ${err.message}`, true);
    return;
  }
  _mvExtDrop(id, folder);
  _mvRefreshFoldersSoon(accountId);
}

let _mvBoardsCache = null;
/** Active (non-archived) board names for "Create card"; cached per page load. */
async function _mvBoards() {
  if (_mvBoardsCache) return _mvBoardsCache;
  try {
    const boards = await _mvJson('/api/boards');
    _mvBoardsCache = (Array.isArray(boards) ? boards : []).filter(b => !b.archived).map(b => b.name);
  } catch { return []; }
  return _mvBoardsCache;
}

/** Card from a mail via the dashboard's add-to-inbox modal; marks the mail read in this view afterwards. */
function _mvCreateCard(id, board = null) {
  const accountId = _mvAccountId, folder = _mvFolder;
  _createCardFromMail(accountId, id, board, {
    folder,
    markRead: () => { if (accountId === _mvAccountId && folder === _mvFolder) _mvSetUnread([id], false); },
    onLinked: ref => {
      if (accountId !== _mvAccountId || folder !== _mvFolder) return;
      for (const m of [_mvMsgs.find(x => x.id === id), _mvMsg?.id === id ? _mvMsg : null]) {
        if (m && !(m.cardRefs || []).some(r => r.cardId === ref.cardId)) m.cardRefs = [...(m.cardRefs || []), ref];
      }
      _mvRenderList();
      if (_mvMsg?.id === id) _mvRenderReader();
    },
  });
}

/** Bare lower-case address of a header link (mailto:…), '' if none. */
function _mvMailtoAddr(href) {
  const m = String(href || '').match(/^mailto:([^?]+)/i);
  if (!m) return '';
  try { return decodeURIComponent(m[1]).trim().toLowerCase(); } catch { return m[1].trim().toLowerCase(); }
}

/** Right-click on an address in the reader header: trust / untrust it (remote images). */
/** Address of a mailto: link as written (no display name, case kept), '' if none. */
function _mvMailtoDisplay(href) {
  const m = String(href || '').match(/^mailto:([^?#]+)/i);
  if (!m) return '';
  try { return decodeURIComponent(m[1]).trim(); } catch { return m[1].trim(); }
}

/** Copy text to the clipboard — also without the Clipboard API (plain http on the LAN). */
async function _mvCopyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}

/** Right-click on an address in the reader: the address (not clickable), Write email, Copy address, trust / untrust. */
async function _mvAddressMenu(e, addr, shown = addr) {
  await _mailLoadTrusted();
  const trusted = !!_mailTrusted?.has(addr);
  const set = async on => {
    try {
      await _mailSetTrusted(addr, on);
      _mvFlash(on ? `${addr} is now a trusted sender` : `${addr} removed from trusted senders`);
      _mvRenderReader();   // the open mail reloads / blocks its images and updates the badge
    } catch (err) {
      _mvFlash(`Could not update trusted senders: ${err.message}`, true);
    }
  };
  const copy = async () => {
    const ok = await _mvCopyText(shown);
    _mvFlash(ok ? `Copied ${shown}` : 'Could not copy to the clipboard', !ok);
  };
  // Same as a click on the address (dashboard.js _mailtoClick): compose form, else the mail program
  const write = async () => {
    if (await _mailCanSend()) _todayCompose({ to: shown });
    else window.location.href = `mailto:${shown}`;
  };
  openContextMenu(e, [
    { header: shown },
    { separator: true },
    { labelHtml: `<span class="ctx-icon">${SVGICONS.email(13, 13)}</span>Write email`, action: write },
    { labelHtml: `<span class="ctx-icon">${SVGICONS.duplicate(13, 13)}</span>Copy address`, action: copy },
    trusted
      ? { labelHtml: `<span class="ctx-icon">${SVGICONS.shield()}</span>Remove from trusted senders`, action: () => set(false) }
      : { labelHtml: `<span class="ctx-icon">${SVGICONS.shieldCheck()}</span>Trust sender and load images`, action: () => set(true) },
  ]);
}

/** Context menu: acts on the whole selection when the row is part of a multi-selection. */
/** `group`: the in-folder messages of a conversation row (collapsed or its header). */
async function _mvMessageMenu(e, id, group = null) {
  const m = _mvMsgs.find(x => x.id === id);
  if (!m) return;
  const ids   = _mvChecked.size > 1 && _mvChecked.has(id) ? _mvSelectedIds() : (group?.length ? group : [id]);
  const multi = ids.length > 1;
  const msgs  = ids.map(x => _mvMsgs.find(y => y.id === x)).filter(Boolean);
  const count = multi ? ` (${ids.length})` : '';
  const items = [];
  if (!multi && _mvAccounts.some(a => a.canSend)) {
    // Forwarding needs the full message (body + attachment list) → open it first
    items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.forward()}</span>Forward`, action: async () => {
      if (_mvMsg?.id !== id) await _mvOpenMessage(id);
      if (_mvMsg?.id === id) _mvOpenCompose('forward');
    } });
  }
  if (!multi) {
    const boards = await _mvBoards();
    items.push({
      labelHtml: `<span class="ctx-icon">${SVGICONS.card()}</span>Create card`,
      action:    () => _mvCreateCard(id),
      ...(boards.length ? { children: boards.map(b => ({ label: b, action: () => _mvCreateCard(id, b) })) } : {}),
    });
    const refs = m.cardRefs || [];
    if (refs.length === 1) {
      items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.openLink()}</span>Open card`, action: () => _openLinkedCard(refs[0].board, refs[0].cardId) });
    } else if (refs.length > 1) {
      items.push({
        labelHtml: `<span class="ctx-icon">${SVGICONS.openLink()}</span>Open card`,
        children:  refs.map(r => ({ label: `${r.board} \u00b7 ${r.cardId}`, action: () => _openLinkedCard(r.board, r.cardId) })),
      });
    }
  }
  if (msgs.some(x => x.unread)) {
    items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.markRead()}</span>Mark as read${count}`, action: () => _mvSetUnread(ids, false) });
  }
  if (msgs.some(x => !x.unread)) {
    items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.markUnread()}</span>Mark as unread${count}`, action: () => _mvSetUnread(ids, true) });
  }
  const flagColors = new Set(msgs.map(x => x.flagColor || null));
  items.push({
    labelHtml: `<span class="ctx-icon">${SVGICONS.flag()}</span>Flag${count}`,
    children:  _mailFlagMenuItems(flagColors.size === 1 ? [...flagColors][0] : null, c => _mvSetFlag(ids, c), msgs.some(x => x.flagColor)),
  });
  items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.moveTo()}</span>Move to…${count}`, action: () => _mvPickAndMoveMessages(ids) });
  const recents = _getRecentFolders(_mvAccountId).filter(p => p !== _mvFolder && _mvFolderInfo(_mvAccountId, p));
  if (recents.length) {
    items.push({
      labelHtml: `<span class="ctx-icon">${SVGICONS.folder()}</span>Recent folders`,
      children:  recents.map(p => ({ label: _mvFolderLabel(_mvFolderInfo(_mvAccountId, p)), action: () => _mvMoveMessages(ids, p) })),
    });
  }
  items.push({ separator: true });
  items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.delete()}</span>Delete${count}`, danger: true, action: () => _mvDeleteMessages(ids) });
  openContextMenu(e, items);
}

// Attachments: same file types as card attachments (cards.js _attachType) —
// image / pdf → fullscreen viewer, html → new tab, everything else → download.

/** Icon per attachment type (as in renderCardAttachments). */
function _mvAttIcon(ft) {
  return (ft === 'image' || ft === 'svg') ? _svgFileImage(12, 12) : ft === 'pdf' ? _svgFilePdf(12, 12) : ft === 'html' ? _svgFileWeb(12, 12) : _svgAttachment(12, 12);
}

/** What a click on the attachment name does: 'view' | 'tab' | 'download'. */
function _mvAttAction(ft) {
  return ft === 'image' || ft === 'pdf' ? 'view' : ft === 'html' ? 'tab' : 'download';
}

async function _mvFetchAttachment(att) {
  const r = await fetch(_mvAttachmentUrl(att));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

function _mvSaveBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
}

async function _mvDownloadAttachment(att) {
  try {
    _mvSaveBlob(await (await _mvFetchAttachment(att)).blob(), att.name);
  } catch (err) {
    _mvFlash(`Download failed: ${err.message}`, true);
  }
}

/** HTML attachments come from external senders: sanitised before opening (the blob tab shares the app origin). */
async function _mvOpenHtmlAttachment(att) {
  try {
    const html = DOMPurify.sanitize(await (await _mvFetchAttachment(att)).text(), { WHOLE_DOCUMENT: true });
    const u = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(u, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  } catch (err) {
    _mvFlash(`Could not open attachment: ${err.message}`, true);
  }
}

function _mvOpenAttachment(att) {
  const ft = _attachType(att.name);
  const action = _mvAttAction(ft);
  if (action === 'view')     openAttachmentViewer(_mvAttachmentUrl(att), att.name, ft);
  else if (action === 'tab') _mvOpenHtmlAttachment(att);
  else                       _mvDownloadAttachment(att);
}

/** Switch the open message between its HTML and plain-text version. */
function _mvToggleFormat() {
  if (!_mvMsg || !document.querySelector('#mailViewReader .mv-reader-body')) return;
  _mvPlain = !_mvPlain;
  _mvRerenderBody();
}

const _MV_SOURCE_MAX = 2 * 1024 * 1024;   // characters shown; the download always has everything

/** Raw source of the open message in the attachment viewer (plain text, downloadable as .eml). */
async function _mvOpenSource() {
  const msg = _mvMsg;
  const viewer  = document.getElementById('attachViewer');
  const content = document.getElementById('attachViewerContent');
  if (!msg || !viewer || !content) return;
  _wireFallbackViewer();
  const name = `${(msg.subject || 'message').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100)}.eml`;
  document.getElementById('attachViewerName').textContent = `Source: ${msg.subject || '(no subject)'}`;
  content.innerHTML = '<span class="note-attach-empty">Loading\u2026</span>';
  viewer.style.display = 'flex';
  let blob;
  try {
    const r = await fetch(_mvApi(_mvAccountId, `/message/${encodeURIComponent(msg.id)}/source?${_mvFolderQs(msg.folder)}`));
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    blob = await r.blob();
  } catch (err) {
    content.innerHTML = `<span class="note-attach-empty">Failed to load the source (${escHtml(err.message)})</span>`;
    return;
  }
  const text = await blob.text();
  const pre = document.createElement('pre');
  pre.className = 'mv-source';
  pre.textContent = text.length > _MV_SOURCE_MAX
    ? `${text.slice(0, _MV_SOURCE_MAX)}\n\n[\u2026 truncated — download to see all ${_mvFmtSize(blob.size)}]`
    : text;
  content.innerHTML = '';
  content.appendChild(pre);
  document.getElementById('attachViewerDl').onclick = () =>
    _mvSaveBlob(new Blob([blob], { type: 'message/rfc822' }), name);
}

// Image attachments below the body (trusted senders): fetched / opened like the attachment chips
const _MV_BODY_ATTACHMENTS = { url: att => _mvAttachmentUrl(att), open: att => _mvOpenAttachment(att) };

function _mvAttachmentUrl(att) {
  return _mvApi(_mvAccountId, `/message/${encodeURIComponent(_mvMsg.id)}/attachment/${encodeURIComponent(att.part)}?${_mvFolderQs(_mvMsg.folder)}`);
}

// ---- Folder actions ----

function _mvDelimiter(accountId, parentPath) {
  const list = _mvFolders.get(accountId)?.list || [];
  return list.find(f => f.path === parentPath)?.delimiter || list[0]?.delimiter || '/';
}

async function _mvFolderOp(accountId, url, opts, okMsg) {
  try {
    await _mvJson(url, opts);
    _mvFlash(okMsg);
    return true;
  } catch (err) {
    _mvFlash(err.message, true);
    return false;
  } finally {
    _mvLoadFolders(accountId);
  }
}

async function _mvCreateFolder(accountId, parentPath) {
  const name = await _mvInlineInput(accountId, parentPath, 'new', '');
  if (!name) return;
  const delim = _mvDelimiter(accountId, parentPath);
  if (name.includes(delim)) { _mvFlash(`Folder names cannot contain "${delim}"`, true); return; }
  const path = parentPath ? `${parentPath}${delim}${name}` : name;
  if (parentPath) { _mvCollapsed.delete(`${accountId}\n${parentPath}`); }
  await _mvFolderOp(accountId, _mvApi(accountId, '/folders'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
  }, `Created ${name}`);
}

/** Rename (same parent) or move (different parent) a folder; follows the open folder. */
async function _mvRenameFolderTo(accountId, from, to) {
  if (!to || to === from) return;
  const ok = await _mvFolderOp(accountId, _mvApi(accountId, '/folders/rename'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to }),
  }, 'Folder updated');
  if (ok) { _mvMoveHidden(accountId, from, to, _mvDelimiter(accountId, from)); _mvRenderTree(); }
  if (ok && accountId === _mvAccountId && (_mvFolder === from || _mvFolder.startsWith(from + _mvDelimiter(accountId, from)))) {
    _mvSelectFolder(accountId, to + _mvFolder.slice(from.length));
  }
}

async function _mvRenameFolder(accountId, path) {
  const f = _mvFolderInfo(accountId, path);
  const delim = f?.delimiter || '/';
  const name = await _mvInlineInput(accountId, path, 'rename', _mvLeafName(path, delim));
  if (!name) return;
  if (name.includes(delim)) { _mvFlash(`Folder names cannot contain "${delim}"`, true); return; }
  const parent = f ? _mvParentPath(f) : '';
  await _mvRenameFolderTo(accountId, path, parent ? `${parent}${delim}${name}` : name);
}

async function _mvMoveFolder(accountId, path, targetParent) {
  const f = _mvFolderInfo(accountId, path);
  const delim = f?.delimiter || '/';
  if (targetParent === null || targetParent === undefined) {
    const descendants = (_mvFolders.get(accountId)?.list || []).filter(x => x.path === path || x.path.startsWith(path + delim)).map(x => x.path);
    targetParent = await _mvPickFolder(accountId, 'Move folder into…', { exclude: descendants, allowRoot: true, allowNoselect: true });
    if (targetParent === null) return;
  }
  if (targetParent === path || targetParent.startsWith(path + delim)) return;
  const leaf = _mvLeafName(path, delim);
  await _mvRenameFolderTo(accountId, path, targetParent ? `${targetParent}${delim}${leaf}` : leaf);
}

async function _mvMarkFolderRead(accountId, path) {
  const f = _mvFolderInfo(accountId, path);
  // Optimistic: counts and the open list update immediately
  if (f) f.unseen = 0;
  if (accountId === _mvAccountId && path === _mvFolder) {
    _mvMsgs.forEach(m => { m.unread = false; });
    _mvRenderList();
    if (_mvMsg) _mvRenderReaderActions();
  }
  _mvRenderTree();
  try {
    await _mvJson(_mvApi(accountId, '/folders/mark-read'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
    });
    _mvFlash(`All messages in "${f ? _mvFolderLabel(f) : path}" marked as read`);
  } catch (err) {
    _mvFlash(`Could not mark as read: ${err.message}`, true);
    if (accountId === _mvAccountId && path === _mvFolder) _mvLoadList(0);
  }
  _mvLoadFolders(accountId);
}

async function _mvEmptyFolder(accountId, path) {
  const f = _mvFolderInfo(accountId, path);
  const n = f?.messages;
  const what = typeof n === 'number' ? `all ${n} message${n === 1 ? '' : 's'}` : 'all messages';
  if (!(await showConfirm(`Permanently delete ${what} in "${f ? _mvFolderLabel(f) : path}"? This cannot be undone.`, { okLabel: 'Empty folder', danger: true }))) return;
  let res;
  try {
    res = await _mvJson(_mvApi(accountId, '/folders/empty'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
    });
  } catch (err) {
    _mvFlash(`Could not empty folder: ${err.message}`, true);
    return;
  }
  _mvFlash(`Deleted ${res.deleted} message${res.deleted === 1 ? '' : 's'}`);
  if (accountId === _mvAccountId && path === _mvFolder) {
    _mvSelId = null;
    _mvMsg   = null;
    _mvRenderReader();
    _mvLoadList(0);
    _mvLoadFolderSize();
  }
  _mvLoadFolders(accountId);
}

/**
 * Folder context menu "Delete duplicates": the server lists duplicate copies (same sender, To, subject,
 * date / time and Message-ID — size without one; the largest copy of each kept); after confirming they go to the trash (permanently
 * deleted inside the trash), in UID sets of ≤ 500 per request.
 */
async function _mvDeleteDuplicates(accountId, path) {
  const f = _mvFolderInfo(accountId, path);
  const label = f ? _mvFolderLabel(f) : path;
  const ctrl = new AbortController();
  const dlg  = showProgress(`Checking "${label}" for duplicates…`);
  dlg.cancelled.then(() => ctrl.abort());
  let res;
  try {
    res = await _mvJson(_mvApi(accountId, `/duplicates?${_mvFolderQs(path)}`), { signal: ctrl.signal });
  } catch (err) {
    if (ctrl.signal.aborted) return;
    dlg.close();
    _mvFlash(`Could not check for duplicates: ${err.message}`, true);
    return;
  }
  dlg.close();
  const uids = res.uids || [];
  const checked = `${res.messages} message${res.messages === 1 ? '' : 's'} checked`;
  if (!uids.length) { showMessage(`No duplicates found in "${label}" (${checked}).`); return; }
  const n = `${uids.length} duplicate${uids.length === 1 ? '' : 's'}`;
  const permanent = f && _mvIsEmptyable(f, _mvAccounts.find(a => a.accountId === accountId)?.trashFolder);
  const ok = await showConfirm(
    `Found ${n} in "${label}" (${checked}; the largest copy of each is kept). `
      + (permanent ? 'Delete them permanently? This cannot be undone.' : 'Move them to the trash?'),
    { okLabel: permanent ? 'Delete' : 'Move to trash', danger: true });
  if (!ok) return;
  const ids = uids.map(String);
  if (accountId === _mvAccountId && path === _mvFolder) _mvDropFromList(ids.filter(id => _mvMsgs.some(m => m.id === id)));
  let done = 0;
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const set = ids.slice(i, i + 500);
      await _mvJson(_mvApi(accountId, `/message/${set.join(',')}?${_mvFolderQs(path)}`), { method: 'DELETE' });
      done += set.length;
    }
    _mvFlash(`${n} ${permanent ? 'deleted permanently' : 'moved to trash'}`);
  } catch (err) {
    _mvFlash(`Deleted ${done} of ${uids.length} duplicates: ${err.message}`, true);
  }
  if (accountId === _mvAccountId && path === _mvFolder) { _mvLoadList(0); _mvLoadFolderSize(); }
  _mvLoadFolders(accountId);
}

async function _mvDeleteFolder(accountId, path) {
  const f = _mvFolderInfo(accountId, path);
  const delim = f?.delimiter || '/';
  const subs = (_mvFolders.get(accountId)?.list || []).filter(x => x.path.startsWith(path + delim)).length;
  const parts = [];
  if (f?.messages) parts.push(`${f.messages} message${f.messages === 1 ? '' : 's'}`);
  if (subs) parts.push(`${subs} subfolder${subs === 1 ? '' : 's'}`);
  const what = parts.length ? ` including ${parts.join(' and ')}` : '';
  if (!(await showConfirm(`Delete folder "${f ? _mvFolderLabel(f) : path}"${what}? This cannot be undone.`, { okLabel: 'Delete folder', danger: true }))) return;
  const ok = await _mvFolderOp(accountId, _mvApi(accountId, `/folders?path=${encodeURIComponent(path)}`), { method: 'DELETE' }, 'Folder deleted');
  if (ok && accountId === _mvAccountId && _mvFolder === path) _mvSelectFolder(accountId, 'INBOX');
}

function _mvFolderMenu(e, accountId, path) {
  const isInbox = path.toUpperCase() === 'INBOX';
  const items = [
    { labelHtml: `<span class="ctx-icon">${SVGICONS.create()}</span>New subfolder`, action: () => _mvCreateFolder(accountId, path) },
  ];
  const f = _mvFolderInfo(accountId, path);
  if (f && !f.noselect && f.unseen > 0) {
    items.unshift({ labelHtml: `<span class="ctx-icon">${SVGICONS.email()}</span>Mark all as read`, action: () => _mvMarkFolderRead(accountId, path) });
  }
  if (f && !f.noselect) {
    items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.duplicate()}</span>Delete duplicates`, action: () => _mvDeleteDuplicates(accountId, path) });
  }
  if (!isInbox) {
    const hidden = _mvHidden.has(`${accountId}\n${path}`);
    items.push(hidden
      ? { labelHtml: `<span class="ctx-icon">${SVGICONS.eye()}</span>Show folder`, action: () => _mvSetFolderHidden(accountId, path, false) }
      : { labelHtml: `<span class="ctx-icon">${SVGICONS.eyeOff()}</span>Hide folder`, action: () => _mvSetFolderHidden(accountId, path, true) });
    items.push(
      { labelHtml: `<span class="ctx-icon">${SVGICONS.edit()}</span>Rename`,    action: () => _mvRenameFolder(accountId, path) },
      { labelHtml: `<span class="ctx-icon">${SVGICONS.moveTo()}</span>Move to…`, action: () => _mvMoveFolder(accountId, path, null) },
    );
  }
  // Destructive entries below the line: Empty folder (trash / spam), Delete folder
  const danger = [];
  if (f && !f.noselect && _mvIsEmptyable(f, _mvAccounts.find(a => a.accountId === accountId)?.trashFolder)) {
    danger.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.delete()}</span>Empty folder`, danger: true, action: () => _mvEmptyFolder(accountId, path) });
  }
  if (!isInbox) danger.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.delete()}</span>Delete folder`, danger: true, action: () => _mvDeleteFolder(accountId, path) });
  if (danger.length) items.push({ separator: true }, ...danger);
  openContextMenu(e, items);
}

function _mvAccountMenu(e, accountId) {
  const acc = _mvAccounts.find(a => a.accountId === accountId);
  const items = [
    { labelHtml: `<span class="ctx-icon">${SVGICONS.create()}</span>New folder`, action: () => _mvCreateFolder(accountId, '') },
    { labelHtml: `<span class="ctx-icon">${SVGICONS.sync()}</span>Reload folders`, action: () => _mvLoadFolders(accountId) },
  ];
  if (acc?.webInterfaceUrl) {
    items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.openLink()}</span>Open webmail`, action: () => window.open(acc.webInterfaceUrl, '_blank', 'noopener,noreferrer') });
  }
  items.push({ labelHtml: `<span class="ctx-icon">${SVGICONS.settings()}</span>Mail settings`, action: () => openSettingsDialog('mail-accounts') });
  openContextMenu(e, items);
}

// ---- Inline name input (new / rename folder) ----

let _mvInline = null;   // { accountId, path, mode, value, resolve }

function _mvInlineInput(accountId, path, mode, value) {
  _mvInline?.resolve(null);
  return new Promise(resolve => {
    _mvInline = { accountId, path, mode, value, resolve: v => { _mvInline = null; resolve(v); _mvRenderTree(); } };
    if (mode === 'new' && path) _mvCollapsed.delete(`${accountId}\n${path}`);
    if (mode === 'new' && !path) _mvCollapsed.delete(`${accountId}\n`);
    _mvRenderTree();
    const input = document.querySelector('#mailViewFolders .mv-inline-input');
    if (!input) return;
    input.focus();
    input.select();
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter')  { e.preventDefault(); _mvInline?.resolve(input.value.trim() || null); }
      if (e.key === 'Escape') { e.preventDefault(); _mvInline?.resolve(null); }
    });
    input.addEventListener('blur', () => _mvInline?.resolve(input.value.trim() || null));
  });
}

// ---- Folder picker ----

let _mvPicker = null;   // { resolve }

/** Resolves with a folder path, '' for "top level" (allowRoot) or null when cancelled. */
function _mvPickFolder(accountId, title, { exclude = [], allowRoot = false, allowNoselect = false, withRecents = false } = {}) {
  _mvClosePicker(null);
  const box = document.getElementById('mailViewPicker');
  const list = (_mvFolders.get(accountId)?.list || []).filter(f => !exclude.includes(f.path) && (allowNoselect || !f.noselect));
  const recents = withRecents ? _getRecentFolders(accountId).filter(p => list.some(f => f.path === p)) : [];
  const row = (path, label, depth, extra = '') =>
    `<button class="mv-picker-item${extra}" data-mv-pick="${escHtml(path)}" style="--mv-depth:${depth}">${SVGICONS.folder(12, 12)}<span>${escHtml(label)}</span></button>`;
  const flat = [];
  (function walk(nodes, depth) {
    for (const n of nodes) {
      if (list.includes(n.folder)) flat.push({ f: n.folder, depth });
      walk(n.children, depth + 1);
    }
  })(_mvBuildTree(_mvFolders.get(accountId)?.list || []), 0);

  box.querySelector('.mv-picker-title').textContent = title;
  box.querySelector('.mv-picker-filter').value = '';
  box.querySelector('.mv-picker-list').innerHTML =
    (allowRoot ? row('', '(top level)', 0, ' mv-picker-root') : '')
    + (recents.length ? recents.map(p => row(p, _mvFolderLabel(list.find(f => f.path === p)), 0, ' mv-picker-recent')).join('') + '<div class="ctx-separator"></div>' : '')
    + flat.map(({ f, depth }) => row(f.path, _mvFolderLabel(f), depth)).join('');
  box.hidden = false;
  box.querySelector('.mv-picker-filter').focus();
  return new Promise(resolve => { _mvPicker = { resolve }; });
}

function _mvClosePicker(value) {
  const box = document.getElementById('mailViewPicker');
  if (box) box.hidden = true;
  const p = _mvPicker;
  _mvPicker = null;
  p?.resolve(value);
}

// ---- Render ----

function _mvRenderToolbar() {
  const acc = _mvAccounts.find(a => a.accountId === _mvAccountId);
  const f   = _mvFolderInfo();
  const title = document.getElementById('mailViewTitle');
  title.innerHTML = acc
    ? `<span class="mv-title-folder">${escHtml(f ? _mvFolderLabel(f) : _mvLeafName(_mvFolder, '/'))}</span><span class="mv-title-acc" style="${acc.color ? `--card-color:${escHtml(acc.color)}` : ''}">${escHtml(acc.label)}</span>`
    : 'Mail';
  // Phones: the folders button carries the account colour (the swatch is hidden there)
  const foldersBtn = document.getElementById('mailViewFoldersBtn');
  if (acc?.color) foldersBtn.style.setProperty('--mv-acc-color', acc.color);
  else foldersBtn.style.removeProperty('--mv-acc-color');
  document.getElementById('mailViewCompose').disabled = !_mvAccounts.some(a => a.canSend);
  document.getElementById('mailViewCompose').title = _mvAccounts.some(a => a.canSend)
    ? 'New message (c)' : 'Configure an SMTP server in the mail settings to write messages';
}

/**
 * Role of a folder for its icon: 'trash' / 'sent' / 'drafts' — the account's trashFolder / sentFolder / draftsFolder,
 * else the server's \Trash / \Sent / \Drafts folder, else a well-known name (only when the account has no such folder already); null otherwise.
 */
function _mvFolderRole(accountId, f) {
  const acc  = _mvAccounts.find(a => a.accountId === accountId);
  const list = _mvFolders.get(accountId)?.list || [];
  const name = String(f.name || f.path).trim().toLowerCase();
  const role = (setting, use, names) => {
    if (setting) return f.path === setting;
    if (list.some(x => x.specialUse === use)) return f.specialUse === use;
    return f.specialUse === use || names.has(name);
  };
  if (role(acc?.trashFolder, '\\Trash', _MV_TRASH_NAMES)) return 'trash';
  if (role(acc?.sentFolder, '\\Sent', _MV_SENT_NAMES)) return 'sent';
  if (role(acc?.draftsFolder, '\\Drafts', _MV_DRAFT_NAMES)) return 'drafts';
  return null;
}

function _mvFolderIconHtml(accountId, f) {
  const role = _mvFolderRole(accountId, f);
  const icon = { trash: SVGICONS.delete, sent: SVGICONS.paperPlane, drafts: SVGICONS.draft }[role]?.(12, 12) || SVGICONS.folder(12, 12);
  return `<span class="mv-folder-icon"${role ? ` data-mv-role="${role}"` : ''}>${icon}</span>`;
}

function _mvTreeNodeHtml(accountId, node, depth) {
  const f = node.folder;
  const key = `${accountId}\n${f.path}`;
  const hidden = _mvHidden.has(key);
  if (hidden && !_mvShowHidden.has(accountId)) return '';
  const hasKids = node.children.length > 0 || (_mvInline?.mode === 'new' && _mvInline.accountId === accountId && _mvInline.path === f.path);
  const collapsed = hasKids && _mvCollapsed.has(key);
  const active = accountId === _mvAccountId && f.path === _mvFolder;
  const unseen = collapsed ? _mvSubtreeUnseen(node) : (f.unseen || 0);
  const special = (f.specialUse || (f.path.toUpperCase() === 'INBOX' ? '\\Inbox' : '')).replace('\\', '').toLowerCase();
  const editing = _mvInline?.mode === 'rename' && _mvInline.accountId === accountId && _mvInline.path === f.path;
  const label = editing
    ? `<input class="mv-inline-input" value="${escHtml(_mvInline.value)}" maxlength="120" spellcheck="false">`
    : `<span class="mv-folder-name">${escHtml(_mvFolderLabel(f))}</span>`;
  let html = `<div class="mv-folder${active ? ' active' : ''}${hidden ? ' mv-folder--hidden' : ''}${f.noselect ? ' mv-noselect' : ''}${special ? ` mv-special-${escHtml(special)}` : ''}"
      data-mv-acc="${escHtml(accountId)}" data-mv-folder="${escHtml(f.path)}" style="--mv-depth:${depth}"
      ${f.path.toUpperCase() !== 'INBOX' && !editing ? 'draggable="true"' : ''} title="${escHtml(f.path)}${hidden ? ' (hidden)' : ''}">
      <button class="mv-twisty${hasKids ? '' : ' mv-twisty-none'}" data-mv-toggle="${escHtml(key)}" tabindex="-1" aria-label="${collapsed ? 'Expand' : 'Collapse'}">${hasKids ? (collapsed ? '▸' : '▾') : ''}</button>
      ${_mvFolderIconHtml(accountId, f)}${label}
      ${unseen ? `<span class="mv-badge${collapsed && !f.unseen ? ' mv-badge-rollup' : ''}">${unseen}</span>` : ''}
    </div>`;
  if (!collapsed) {
    html += node.children.map(c => _mvTreeNodeHtml(accountId, c, depth + 1)).join('');
    if (_mvInline?.mode === 'new' && _mvInline.accountId === accountId && _mvInline.path === f.path) {
      html += _mvNewInputHtml(depth + 1);
    }
  }
  return html;
}

function _mvNewInputHtml(depth) {
  return `<div class="mv-folder mv-folder-new" style="--mv-depth:${depth}"><span class="mv-twisty mv-twisty-none"></span>
    <span class="mv-folder-icon">${SVGICONS.folder(12, 12)}</span><input class="mv-inline-input" placeholder="Folder name" maxlength="120" spellcheck="false"></div>`;
}

function _mvRenderTree() {
  const el = document.getElementById('mailViewFolders');
  if (!el) return;
  if (!_mvAccounts.length) {
    el.innerHTML = `<p class="dashboard-empty">No mail accounts configured.</p>
      <button class="btn mv-settings-link" data-mv-settings="1">${SVGICONS.settings(12, 12)} Mail settings</button>`;
    return;
  }
  // Keep a focused inline input alive while counts refresh in the background
  if (_mvInline && el.querySelector('.mv-inline-input:focus')) return;
  el.innerHTML = _mvAccounts.map(acc => {
    const state = _mvFolders.get(acc.accountId);
    const rootKey = `${acc.accountId}\n`;
    const collapsed = _mvCollapsed.has(rootKey);
    const tree = _mvBuildTree(state?.list || []);
    const inboxUnseen = (state?.list || []).find(f => f.path.toUpperCase() === 'INBOX')?.unseen || 0;
    let body = '';
    if (!collapsed) {
      if (!state) body = '<p class="mv-tree-note">Loading…</p>';
      else if (state.error && !state.list.length) body = `<p class="mv-tree-note mv-tree-error">${escHtml(state.error)}</p>`;
      else body = tree.map(n => _mvTreeNodeHtml(acc.accountId, n, 1)).join('');
      if (_mvInline?.mode === 'new' && _mvInline.accountId === acc.accountId && !_mvInline.path) body += _mvNewInputHtml(1);
      const nHidden = _mvHiddenFolders(acc.accountId, state?.list, _mvHidden).length;
      if (nHidden) {
        const open = _mvShowHidden.has(acc.accountId);
        body += `<button class="mv-hidden-toggle" data-mv-hidden-toggle="${escHtml(acc.accountId)}" aria-expanded="${open}"
          title="${open ? 'Hide the hidden folders again' : 'Show hidden folders — right-click one → Show folder to show it again'}">${open ? 'Show less' : `Show more \u2026 (${nHidden})`}</button>`;
      }
    }
    return `<div class="mv-account" style="${acc.color ? `--card-color:${escHtml(acc.color)}` : ''}">
      <div class="mv-account-head" data-mv-account="${escHtml(acc.accountId)}" title="${escHtml(_mvAccountTitle(acc.accountId))}">
        <button class="mv-twisty" data-mv-toggle="${escHtml(rootKey)}" tabindex="-1">${collapsed ? '▸' : '▾'}</button>
        <span class="mv-account-swatch"></span><span class="mv-account-label">${escHtml(acc.label)}</span>
        ${collapsed && inboxUnseen ? `<span class="mv-badge">${inboxUnseen}</span>` : ''}
        <button class="mv-account-more" data-mv-account-menu="${escHtml(acc.accountId)}" title="Account actions">${SVGICONS.moreOptions(12, 12)}</button>
      </div>${body}</div>`;
  }).join('');
}

/** Lower-case addresses of a formatted address list ("Jane <j@x>, b@y"), sorted. */
function _mvAddrKey(str) {
  return (String(str || '').match(/[^\s<>,;"]+@[^\s<>,;"]+/g) || []).map(a => a.toLowerCase()).sort().join(',');
}

/**
 * Duplicates among the loaded messages — the rules of the folder menu's "Delete duplicates" (findDuplicateUids
 * in features/mail/backend/mail.js): same sender, To, subject, exact date / time and Message-ID (size when there is
 * none). The largest copy of each group is the original (ties: lowest UID); returns the ids of the others. Pure.
 */
function _mvDuplicateIds(msgs) {
  const groups = new Map();
  for (const m of msgs) {
    const t = m.date ? new Date(m.date).getTime() : NaN;
    const mid = (m.messageId || '').trim();
    const key = JSON.stringify([_mvAddrKey(m.from), _mvAddrKey(m.to), (m.subject || '').trim(), Number.isNaN(t) ? '' : t,
                                mid ? `mid:${mid}` : `size:${m.size ?? ''}`]);
    (groups.get(key) || groups.set(key, []).get(key)).push(m);
  }
  const dupes = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => (b.size || 0) - (a.size || 0) || Number(a.id) - Number(b.id));
    g.slice(1).forEach(m => dupes.add(m.id));
  }
  return dupes;
}

/**
 * One message row. `child`: inside an open conversation (indented by `depth`); messages of other folders
 * (`m.foreign`) are dimmed, carry their folder as a chip and open via data-mv-ext-* (no selection / drag).
 * `thread` (a 'thread' row of _mvThreadRows): the conversation's first message with the expand chevron in front
 * and the message count (+ unread here); collapsed it is bold while any message here is unread, and selection,
 * drag, swipe and menus act on all its messages in the folder (_mvRowIds).
 */
function _mvListItemHtml(m, dupes, { child = false, depth = 0, thread = null } = {}) {
  const special = _mvFolderInfo(_mvAccountId, m.foreign ? m.folder : _mvFolder)?.specialUse;
  const who = special === '\\Sent' || special === '\\Drafts' ? `To: ${_mvDisplayName(m.to)}` : _mvDisplayName(m.from);
  // Same markup classes as the dashboard mail panel items (card-text / card-meta)
  const meta = [];
  if (m.flagColor)      meta.push(_mailFlagHtml(m.flagColor, 11));
  // `duplicate` from the server covers the whole folder; the loaded-only check is the fallback (e.g. after a move)
  if (m.duplicate ?? dupes?.has(m.id)) meta.push('<span class="card-duplicate-badge" title="Same message (Message-ID, sender, recipients, subject, date) as a larger or older copy in this folder">duplicate</span>');
  // Answered / forwarded: not in conversation mode — the reply tree shows that already
  if (!_mvOpts.threads) {
    if (m.answered)     meta.push('<span class="dashboard-mail-attach mv-msg-answered" title="Answered">\u21a9</span>');
    if (m.forwarded)    meta.push('<span class="dashboard-mail-attach mv-msg-answered" title="Forwarded">\u21aa</span>');
  }
  if (m.hasAttachments) meta.push(`<span class="dashboard-mail-attach" title="Has attachments">${SVGICONS.attachment(11, 11)}</span>`);
  if (m.cardRefs?.length) meta.push(`<span class="dashboard-mail-attach" title="Linked to a card">${SVGICONS.card(13, 9)}</span>`);
  if (who)              meta.push(`<span class="dashboard-mail-from">${escHtml(who)}</span>`);
  // Trusted sender: same badge as in the reader (kept in sync by _mailSyncTrustedBadges); not for To: rows
  if (who && !who.startsWith('To: ')) meta.push(_mailTrustedBadgeHtml(m));
  const date = _mvFmtListDate(m.date);
  if (date)             meta.push(`<span class="card-date">${escHtml(date)}</span>`);
  if (m.foreign)        meta.push(`<span class="mv-folder-chip" title="In folder ${escHtml(m.folder)}">${escHtml(_mvFolderName(m.folder))}</span>`);
  const selected = !m.foreign && _mvChecked.size > 1 && _mvChecked.has(m.id);
  const active = m.foreign ? _mvExtSel?.id === m.id && _mvExtSel.folder === m.folder : m.id === _mvSelId;
  const cls = (child ? ' mv-msg--child' : '') + (m.foreign ? ' mv-msg--foreign' : '') + (m.match === false ? ' mv-msg--nomatch' : '');
  const attrs = m.foreign
    ? `data-mv-ext-uid="${escHtml(m.id)}" data-mv-ext-folder="${escHtml(m.folder)}" draggable="true"`
    : `data-mv-msg="${escHtml(m.id)}" draggable="true"`;
  const style = child ? ` style="--mv-depth:${Math.min(depth, _MV_MAX_DEPTH)}"` : '';
  let bold = m.unread, text = '';
  let tcls = '', tattr = '';
  if (thread) {
    const th = thread.thread;
    const real = th.messages.filter(x => !x.placeholder);
    const unread = real.filter(x => !x.foreign && x.unread).length;
    const folders = new Set(real.map(x => x.folder)).size;
    const tip = `${real.length} messages${folders > 1 ? ` in ${folders} folders` : ''}${unread ? `, ${unread} unread` : ''}`;
    if (!thread.open && unread) bold = true;
    tcls  = ` mv-thread${thread.open ? ' mv-thread--open' : ''}`;
    tattr = ` data-mv-thread="${escHtml(th.id)}"`;
    const subject = escHtml(m.subject);
    text = `<button type="button" class="mv-thread-chev" data-mv-tchev="${escHtml(th.id)}" aria-expanded="${thread.open}" title="${thread.open ? 'Collapse' : 'Expand'} conversation">${SVGICONS.chevronDown(10, 10)}</button>`
      + `<span class="mv-thread-subject">${bold ? `<strong>${subject}</strong>` : subject}</span>`
      + `<span class="mv-thread-count" title="${escHtml(tip)}">${real.length}${unread ? ` \u00b7 ${unread}` : ''}</span>`;
  } else {
    text = bold ? `<strong>${escHtml(m.subject)}</strong>` : escHtml(m.subject);
  }
  // Wrapper: on phones the row slides inside it to reveal the swipe actions
  return `<div class="mv-msg-wrap"><div class="mv-msg${bold ? ' mv-unread' : ''}${active ? ' active' : ''}${selected ? ' selected' : ''}${cls}${tcls}" ${attrs}${tattr}${style}>
      <div class="card-text">${text}</div>
      ${meta.length ? `<div class="card-meta">${meta.join('')}</div>` : ''}
    </div></div>`;
}

/** Folder label for chips (special-use name / leaf name). */
function _mvFolderName(path) {
  const f = _mvFolderInfo(_mvAccountId, path);
  return f ? _mvFolderLabel(f) : _mvLeafName(path, '/');
}

/** "Jane, me, Bob" — senders of a conversation in date order, own addresses as "me" (≤ 3 names). */
function _mvParticipants(messages) {
  const own = new Set((_mvAccounts.find(a => a.accountId === _mvAccountId)?.own || []).map(a => a.toLowerCase()));
  const names = [];
  for (const m of _mvThreadChron(messages)) {
    const name = own.has(_mvAddrOf(_mvSplitAddrs(m.from)[0] || '')) ? 'me' : _mvDisplayName(m.from);
    if (name && !names.includes(name)) names.push(name);
  }
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
}

function _mvThreadRowHtml(r, dupes) {
  if (r.kind === 'thread') return _mvListItemHtml(r.msg, dupes, { thread: r });
  if (r.kind === 'gap') {
    return `<div class="mv-msg-wrap"><div class="mv-msg mv-msg--child mv-msg--gap" style="--mv-depth:${Math.min(r.depth, _MV_MAX_DEPTH)}">Earlier message not available</div></div>`;
  }
  return _mvListItemHtml(r.msg, dupes, { child: !!r.child, depth: r.depth });
}

// ---- Swipe actions on phones: left → Move + Delete, right → Mark read / unread + Flag / Clear flag ----

const _MV_SWIPE_BTN = 64;   // px per action button
const _MV_SWIPE_FLAG = 'orange';   // colour the Flag swipe action sets (also on Today, today.js)
let _mvSwipe = null;        // { row, offset } of the row that is currently swiped open

/**
 * Where a released row snaps to: open to the left (-endW), open to the right
 * (+startW) or closed (0). Past half of an action area it opens.
 */
function _mvSwipeSnap(offset, startW, endW) {
  if (endW && offset <= -endW / 2) return -endW;
  if (startW && offset >= startW / 2) return startW;
  return 0;
}

/** Action layers next to a row: `end` (revealed by a left swipe) and `start` (right swipe). */
function _mvSwipeLayers(row) {
  const wrap = row.parentElement;
  let end   = wrap.querySelector('.mv-swipe-actions--end');
  let start = wrap.querySelector('.mv-swipe-actions--start');
  if (!end) {
    const group = _mvRowIds(row.dataset.mvMsg).map(id => _mvMsgs.find(x => x.id === id)).filter(Boolean);
    const m = { unread: group.some(x => x.unread), flagColor: group.find(x => x.flagColor)?.flagColor };
    const btn = (act, icon, label, cls) =>
      `<button type="button" class="mv-swipe-btn mv-swipe-btn--${cls}" data-mv-swipe="${act}" title="${label}" aria-label="${label}">${icon}</button>`;
    wrap.insertAdjacentHTML('afterbegin',
      `<div class="mv-swipe-actions mv-swipe-actions--start">${m?.unread
        ? btn('read', SVGICONS.markRead(20, 20), 'Mark as read', 'read')
        : btn('unread', SVGICONS.markUnread(20, 20), 'Mark as unread', 'read')}${m?.flagColor
        ? btn('unflag', SVGICONS.flag(20, 20), 'Clear flag', 'flag')
        : btn('flag', SVGICONS.flag(20, 20), 'Flag', 'flag')}</div>`
      + `<div class="mv-swipe-actions mv-swipe-actions--end">${btn('move', SVGICONS.moveTo(20, 20), 'Move', 'move')}`
      + `${btn('delete', SVGICONS.delete(20, 20), 'Delete', 'delete')}</div>`);
    end   = wrap.querySelector('.mv-swipe-actions--end');
    start = wrap.querySelector('.mv-swipe-actions--start');
  }
  return { start, end, startW: start.children.length * _MV_SWIPE_BTN, endW: end.children.length * _MV_SWIPE_BTN };
}

/** Move a row to `offset` px; each action layer fills exactly the space the row frees. */
function _mvSwipeSet(row, offset, animate) {
  const { start, end } = _mvSwipeLayers(row);
  row.classList.toggle('mv-swipe-anim', !!animate);
  for (const el of [start, end]) el.classList.toggle('mv-swipe-anim', !!animate);
  row.style.transform = offset ? `translateX(${offset}px)` : '';
  start.style.width = `${Math.max(0, offset)}px`;
  end.style.width   = `${Math.max(0, -offset)}px`;
}

function _mvSwipeClose(animate = true) {
  if (!_mvSwipe) return;
  const { row } = _mvSwipe;
  _mvSwipe = null;
  if (!row.isConnected) return;
  _mvSwipeSet(row, 0, animate);
  // Drop the layers once closed so the row needs no opaque background
  setTimeout(() => { if (_mvSwipe?.row !== row) row.parentElement?.querySelectorAll('.mv-swipe-actions').forEach(el => el.remove()); }, animate ? 220 : 0);
}

function _mvSwipeAction(act, id) {
  _mvSwipeClose(false);
  const m = _mvMsgs.find(x => x.id === id);
  if (!m) return;
  const ids = _mvRowIds(id);   // a collapsed conversation: all its messages in this folder
  if (act === 'read' || act === 'unread') _mvSetUnread(ids, act === 'unread');
  else if (act === 'flag' || act === 'unflag') _mvSetFlag(ids, act === 'flag' ? _MV_SWIPE_FLAG : null);
  // Swipe actions keep the list in view (no jump to the next message)
  else if (act === 'delete') _mvDeleteMessages(ids, { stay: true });
  else if (act === 'move') _mvPickAndMoveMessages(ids, { stay: true });
}

/** Touch swipe on the message list (phone layout only). */
function _mvWireSwipe(list) {
  let g = null;   // gesture: { row, id, x0, y0, base, mode: 'pending' | 'swipe', startW, endW, offset }
  let suppressClick = 0;
  list.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !_cvIsPhone() || e.target.closest('.mv-swipe-actions')) return;
    const row = e.target.closest('.mv-msg');
    if (!row?.dataset.mvMsg) return;   // other folders' messages / expanded conversation headers don't swipe
    // Touching another row while one is open only closes the open one (unless it turns into a swipe)
    const closedOther = !!_mvSwipe && _mvSwipe.row !== row;
    if (closedOther) _mvSwipeClose();
    g = { row, x0: e.clientX, y0: e.clientY, base: _mvSwipe?.row === row ? _mvSwipe.offset : 0, mode: 'pending', offset: 0, closedOther };
  });
  list.addEventListener('pointermove', e => {
    if (!g || e.pointerType !== 'touch') return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (g.mode === 'pending') {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }   // vertical: let the list scroll
      if (Math.abs(dx) < 10) return;
      g.mode = 'swipe';
      Object.assign(g, _mvSwipeLayers(g.row));
    }
    // Resist beyond the action area (rubber band)
    const raw = g.base + dx;
    const max = raw > 0 ? g.startW : g.endW;
    const over = Math.abs(raw) - max;
    g.offset = over > 0 ? Math.sign(raw) * (max + over / 4) : raw;
    _mvSwipeSet(g.row, g.offset, false);
  });
  const end = e => {
    if (!g || e.pointerType !== 'touch') return;
    const done = g;
    g = null;
    if (done.mode !== 'swipe') {
      // Tap on an open row closes it instead of opening the message
      if (_mvSwipe?.row === done.row) { suppressClick = Date.now(); _mvSwipeClose(); }
      else if (done.closedOther) suppressClick = Date.now();
      return;
    }
    suppressClick = Date.now();
    const target = e.type === 'pointercancel' ? 0 : _mvSwipeSnap(done.offset, done.startW, done.endW);
    if (target) {
      _mvSwipe = { row: done.row, offset: target };
      _mvSwipeSet(done.row, target, true);
    } else {
      _mvSwipe = { row: done.row, offset: 0 };
      _mvSwipeClose();
    }
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  // Capture: a swipe or the closing tap must not also open the message
  list.addEventListener('click', e => {
    const btn = e.target.closest('[data-mv-swipe]');
    if (btn) {
      e.stopPropagation();
      _mvSwipeAction(btn.dataset.mvSwipe, btn.closest('.mv-msg-wrap').querySelector('[data-mv-msg]').dataset.mvMsg);
      return;
    }
    if (Date.now() - suppressClick < 400) { e.stopPropagation(); e.preventDefault(); return; }
    if (_mvSwipe) { e.stopPropagation(); _mvSwipeClose(); }
  }, true);
  list.addEventListener('scroll', () => { if (_mvSwipe && !g) _mvSwipeClose(); }, { passive: true });
}

function _mvRenderList(error) {
  const el = document.getElementById('mailViewList');
  if (!el) return;
  _mvRenderCount();
  _mvSyncThreadBtns();
  el.classList.toggle('mv-list--threads', !!_mvOpts.threads);   // common text start, chevrons in the gutter
  if (error) { el.innerHTML = `<p class="dashboard-source-error">${escHtml(error)}</p>`; return; }
  if (!_mvAccountId) { el.innerHTML = ''; return; }
  if (!_mvMsgs.length) {
    el.innerHTML = el.classList.contains('mailview-loading') || _mvListSeq === 0
      ? `<p class="dashboard-empty">${_mvOpts.threads ? 'Loading conversations' : 'Loading'}<span class="mv-loading-dots" aria-hidden="true"></span></p>`
      : `<p class="dashboard-empty">${_mvQuery ? 'No messages match the search.' : _mvListFiltered(_mvOpts) ? 'No messages match the filters.' : 'No messages.'}</p>`;
    return;
  }
  _mvSwipe = null;
  const dupes = _mvDuplicateIds(_mvMsgs);   // only among the loaded messages
  const rest = _mvTotal - _mvLoadedCount();
  el.innerHTML = (_mvOpts.threads
    ? _mvThreadRows(_mvThreads, _mvThreadOpen).map(r => _mvThreadRowHtml(r, dupes))
    : _mvMsgs.map(m => _mvListItemHtml(m, dupes))).join('')
    + (rest > 0 ? `<div class="mv-load-more">
        <button class="btn" data-mv-more="1">Load more (${Math.min(50, rest)})</button>
        <button class="btn" data-mv-all="1">Load all (${rest})</button>
      </div>` : '');
}

function _mvRenderListSelection() {
  const multi = _mvChecked.size > 1;
  document.querySelectorAll('#mailViewList .mv-msg').forEach(el => {
    const ext = el.dataset.mvExtUid;
    el.classList.toggle('active', ext ? _mvExtSel?.id === ext && _mvExtSel.folder === el.dataset.mvExtFolder
      : !!el.dataset.mvMsg && el.dataset.mvMsg === _mvSelId);
    el.classList.toggle('selected', multi && !!el.dataset.mvMsg && _mvChecked.has(el.dataset.mvMsg));
  });
  _mvRenderCount();
}

function _mvRenderCount() {
  const count = document.getElementById('mailViewCount');
  if (!count) return;
  const found = _mvQuery || _mvListFiltered(_mvOpts);
  let total = !_mvTotal ? ''
    : _mvOpts.threads ? `${_mvTotal} ${_mvTotal === 1 ? 'conversation' : 'conversations'} \u00b7 ${_mvTotalMsgs} ${found ? 'found' : 'messages'}`
    : `${_mvTotal} ${found ? 'found' : 'messages'}`;
  const loaded = _mvLoadedCount();
  if (loaded && loaded < _mvTotal) total += ` \u00b7 ${loaded} loaded`;
  count.textContent = _mvChecked.size > 1 ? `${total} \u00b7 ${_mvChecked.size} selected` : total;
}

function _mvRenderReaderActions() {
  const bar = document.getElementById('mailViewReaderActions');
  if (!bar || !_mvMsg) return;
  const acc = _mvAccounts.find(a => a.accountId === _mvAccountId);
  const listed = _mvFindListed(_mvMsg.id, _mvMsg.folder || _mvFolder);
  const unread = listed?.unread;
  const flag   = listed ? listed.flagColor : _mvMsg.flagColor;
  // Icon + label; below 670 px toolbar width only the icon (CSS container query; label stays as tooltip / aria-label)
  const btn = (act, icon, label, { key = '', disabled = '', cls = '' } = {}) => {
    const tip = disabled || (key ? `${label} (${key})` : label);
    return `<button class="btn${cls}" data-mv-act="${act}" title="${escHtml(tip)}" aria-label="${escHtml(label)}"${disabled ? ' disabled' : ''}>`
      + `${icon(12, 12)}<span class="mv-act-label">${label}</span></button>`;
  };
  const noSmtp = acc?.canSend ? '' : 'No SMTP server configured for this account';
  const noFwd  = _mvAccounts.some(a => a.canSend) ? '' : 'No SMTP server configured';
  bar.innerHTML = [
    btn('reply',    SVGICONS.reply,    'Reply',     { key: 'r', disabled: noSmtp }),
    btn('replyall', SVGICONS.replyAll, 'Reply all', { key: 'a', disabled: noSmtp }),
    btn('forward',  SVGICONS.forward,  'Forward',   { key: 'f', disabled: noFwd }),
    unread ? btn('unread', SVGICONS.markRead, 'Mark read', { key: 'u' }) : btn('unread', SVGICONS.markUnread, 'Mark unread', { key: 'u' }),
    btn('flag',     flag ? (w, h) => `<span class="mv-flag-icon" style="color:${_mailFlagInfo(flag).color}">${SVGICONS.flag(w, h)}</span>` : SVGICONS.flag,
        flag ? `Flagged (${_mailFlagInfo(flag).label})` : 'Flag', { key: 's' }),
    btn('move',     SVGICONS.moveTo,   'Move'),
    btn('delete',   SVGICONS.delete,   'Delete',    { key: 'Del', cls: ' btn-danger-soft' }),
    _mailHasBothParts(_mvMsg) ? (t => `<button class="btn mv-format-btn" data-mv-act="format" title="${t.title}" aria-label="${t.title}" aria-pressed="${_mvPlain}">${escHtml(t.label)}</button>`)(_mailFormatToggle(_mvPlain)) : '',
    `<button class="btn btn--icon mv-source-btn" data-mv-act="source" title="Show source" aria-label="Show source">${SVGICONS.cardInfo(12, 12)}</button>`,
    // Dark mode only: black (default) ⇄ white background of the mail
    _mvSystemDark() ? (_mvLight
      ? `<button class="btn btn--icon mv-theme-btn" data-mv-act="theme" title="Dark background" aria-label="Dark background" aria-pressed="true">${SVGICONS.moon(12, 12)}</button>`
      : `<button class="btn btn--icon mv-theme-btn" data-mv-act="theme" title="White background" aria-label="White background" aria-pressed="false">${SVGICONS.sun(12, 12)}</button>`) : '',
  ].join('');
}

function _mvRenderReader(mode, error) {
  const el = document.getElementById('mailViewReader');
  if (!el || _mvCompose) return;
  if (mode === 'loading') { el.innerHTML = '<p class="dashboard-empty">Loading…</p>'; return; }
  if (mode === 'error')   { el.innerHTML = `<p class="dashboard-source-error">${escHtml(error)}</p>`; return; }
  if (!_mvMsg) {
    el.innerHTML = `<div class="mv-reader-empty">${SVGICONS.email(32, 32)}<p>${_mvMsgs.length ? 'Select a message' : ''}</p></div>`;
    return;
  }
  const msg = _mvMsg;
  const rows = [];
  rows.push(['From', _foldAddresses(msg.from) + _mailTrustedBadgeHtml(msg)]);
  if (msg.to) rows.push(['To', _foldAddresses(msg.to)]);
  if (msg.cc) rows.push(['Cc', _foldAddresses(msg.cc)]);
  if (msg.date) rows.push(['Date', escHtml(new Date(msg.date).toLocaleString())]);
  if (msg.folder && msg.folder !== _mvFolder) {
    rows.push(['Folder', `<a href="#" class="mv-show-folder" data-mv-showfolder title="Open this folder">${escHtml(_mvFolderName(msg.folder))}</a>`]);
  }
  if (msg.cardRefs?.length) rows.push([msg.cardRefs.length > 1 ? 'Cards' : 'Card', _linkedCardLinksHtml(msg.cardRefs)]);
  const atts = (msg.attachments || []).map((a, i) => {
    const ft = _attachType(a.name);
    const action = _mvAttAction(ft);
    const verb = action === 'view' ? 'View' : action === 'tab' ? 'Open in new tab:' : 'Download';
    const extra = action === 'view'
      ? `<button class="mv-att-dl" data-mv-att-view="${i}" title="View fullscreen">${_svgFullscreen(12, 12)}</button>`
      : action === 'tab' ? `<button class="mv-att-dl" data-mv-att-view="${i}" title="Open in new tab">${_svgOpenLink(12, 12)}</button>` : '';
    return `<span class="mv-att">
        <button class="mv-att-name" data-mv-att-view="${i}" title="${verb} ${escHtml(a.name)}">${_mvAttIcon(ft)}<span>${escHtml(a.name)}</span>${a.size ? `<span class="mv-att-size">${_mvFmtSize(a.size)}</span>` : ''}</button>
        ${extra}<button class="mv-att-dl" data-mv-att-dl="${i}" title="Download">${SVGICONS.download(12, 12)}</button>
      </span>${_mailIsIcs(a) ? _mailIcsButtonHtml(`data-mv-att-cal="${i}"`) : ''}`;
  }).join('');
  el.innerHTML = `
    <div class="mv-reader-head">
      <button class="btn mv-back" data-mv-back="list" title="Back">‹</button>
      <h2 class="mv-subject">${escHtml(msg.subject)}</h2>
    </div>
    <div class="mv-reader-actions" id="mailViewReaderActions"></div>
    ${msg.draft ? _mvDraftHintHtml('This is a draft.', { accountId: _mvAccountId, id: msg.id, folder: msg.folder || _mvFolder }, false) : '<div class="mv-draft-hint" hidden></div>'}
    <div class="mv-thread-strip" id="mailViewThread" hidden></div>
    <table class="dashboard-detail-table mv-headers">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>
    ${atts ? `<div class="mv-atts">${atts}</div>` : ''}
    <div class="mv-reader-body"></div>`;
  _mvRenderReaderActions();
  _mvRenderThreadStrip();
  _resolveLinkedCardLinks(el.querySelector('.mv-headers'));
  _renderMailBody(el.querySelector('.mv-reader-body'), msg, { plain: _mvPlain, toggle: false, attachments: _MV_BODY_ATTACHMENTS, dark: _mvBodyDark() });
}

// ---- Reader: conversation strip (position, ‹ › through the conversation in date order, tree) ----

/**
 * Conversation of the opened message: from the list in conversation mode, else fetched — only for messages that
 * belong to one (In-Reply-To / References, or answered), so plain mails cost no request.
 */
async function _mvLoadThread(msg) {
  const folder = msg.folder || _mvFolder;
  const th = _mvThreadOf(msg.id, folder);
  if (th) { _mvThread = { id: th.id, messages: th.messages }; _mvRenderThreadStrip(); return; }
  if (!msg.inReplyTo && !msg.references?.length && !_mvFindListed(msg.id, folder)?.answered) return;
  let data;
  try { data = await _mvJson(_mvApi(_mvAccountId, `/thread/${encodeURIComponent(msg.id)}?${_mvFolderQs(folder)}`)); }
  catch { return; }
  if (_mvMsg !== msg || !Array.isArray(data?.messages)) return;
  _mvThread = { id: data.id, messages: data.messages };
  _mvRenderThreadStrip();
}

function _mvThreadPos() {
  const chron = _mvThreadChron(_mvThread?.messages || []);
  const folder = _mvMsg?.folder || _mvFolder;
  return { chron, i: chron.findIndex(m => m.id === _mvMsg?.id && (m.folder || _mvFolder) === folder) };
}

/** `[` / `]`, ‹ ›: previous / next message of the conversation in date order (any folder). */
function _mvThreadStep(dir) {
  const { chron, i } = _mvThreadPos();
  const next = i < 0 ? null : chron[i + dir];
  if (!next) return;
  const folder = next.folder || _mvFolder;
  const th = _mvThreadOf(next.id, folder);
  if (folder !== _mvFolder && th && !_mvThreadOpen(th)) _mvSetThreadOpen(th.id, true);   // keep it visible in the list
  _mvOpenMessage(next.id, folder);
  _mvScrollToRow({ id: next.id, folder });
}

function _mvRenderThreadStrip() {
  const el = document.getElementById('mailViewThread');
  if (!el) return;
  const msgs = (_mvThread?.messages || []).filter(m => !m.placeholder);
  if (!_mvMsg || msgs.length < 2) { el.hidden = true; el.innerHTML = ''; return; }
  const { chron, i } = _mvThreadPos();
  const folders = new Set(msgs.map(m => m.folder)).size;
  const cur = _mvKey(_mvMsg.id, _mvMsg.folder || _mvFolder);
  const tree = !_mvTStripOpen ? '' : `<div class="mv-thread-tree">${_mvThread.messages.map(m => {
    const depth = `--mv-depth:${Math.min(m.depth || 0, _MV_MAX_DEPTH)}`;
    if (m.placeholder) return `<div class="mv-thread-node mv-thread-node--gap" style="${depth}">Earlier message not available</div>`;
    const folder = m.folder || _mvFolder;
    const chip = folder !== _mvFolder ? `<span class="mv-folder-chip">${escHtml(_mvFolderName(folder))}</span>` : '';
    const on = _mvKey(m.id, folder) === cur;
    return `<button type="button" class="mv-thread-node${on ? ' active' : ''}${m.unread ? ' mv-unread' : ''}" style="${depth}"`
      + ` data-mv-topen="${escHtml(m.id)}" data-mv-tfolder="${escHtml(folder)}"${on ? ' aria-current="true"' : ''}>`
      + `<span class="mv-thread-from">${escHtml(_mvParticipants([m]))}</span>${chip}`
      + `<span class="card-date">${escHtml(_mvFmtListDate(m.date))}</span></button>`;
  }).join('')}</div>`;
  el.hidden = false;
  el.classList.add('panel');
  el.classList.toggle('mv-thread-strip--open', _mvTStripOpen);
  el.innerHTML = `<div class="mv-thread-bar panel-hdr">
      <button type="button" class="mv-thread-toggle panel-hdr-title" data-mv-ttoggle aria-expanded="${_mvTStripOpen}" title="${_mvTStripOpen ? 'Hide' : 'Show'} the conversation">`
    + `<span class="mv-thread-chev" aria-hidden="true">${SVGICONS.chevronDown(10, 10)}</span>`
    + `Conversation \u00b7 ${msgs.length} messages${folders > 1 ? ` \u00b7 ${folders} folders` : ''}</button>
      <span class="mv-thread-nav">
        <button type="button" class="btn btn--icon" data-mv-tnav="-1" title="Previous in conversation ([)" aria-label="Previous in conversation"${i <= 0 ? ' disabled' : ''}>\u2039</button>
        <span class="mv-thread-pos">${i + 1} / ${chron.length}</span>
        <button type="button" class="btn btn--icon" data-mv-tnav="1" title="Next in conversation (])" aria-label="Next in conversation"${i < 0 || i >= chron.length - 1 ? ' disabled' : ''}>\u203a</button>
      </span>
    </div>${tree}`;
}

function _mvToggleThreadStrip() {
  _mvTStripOpen = !_mvTStripOpen;
  try { if (_mvTStripOpen) localStorage.setItem(_MV_TSTRIP_KEY, '1'); else localStorage.removeItem(_MV_TSTRIP_KEY); } catch { /* ignore */ }
  _mvRenderThreadStrip();
}

// ---- Compose ----

/**
 * `prefill` ({ to, subject, body?, onSent? }) fills a new message, e.g. from an event's organiser;
 * `body` = plain text (one paragraph per line), `onSent()` runs after a successful send.
 */
function _mvOpenCompose(mode, prefill = null) {
  const sendable = _mvAccounts.filter(a => a.canSend);
  if (!sendable.length) { _mvFlash('Configure an SMTP server in the mail settings first', true); return; }
  _mvLeaveCompose();   // another message being written: kept as a draft
  // mode 'draft': continue a saved draft — prefill { draft: message (+ accountId, folder), original?: the answered message }
  const draft   = mode === 'draft' ? prefill?.draft : null;
  const reply   = (mode === 'reply' || mode === 'replyall') && _mvMsg ? _mvMsg : null;
  const forward = mode === 'forward' && _mvMsg ? _mvMsg : null;
  const fields  = reply ? _mvReplyFields(reply, mode === 'replyall', _mvAccounts.find(a => a.accountId === _mvAccountId)?.own)
    : forward ? { to: '', cc: '', subject: _mvForwardSubject(forward.subject) }
    : draft ? { to: draft.to || '', cc: draft.cc || '', subject: draft.subject === '(no subject)' ? '' : draft.subject || '',
                inReplyTo: draft.inReplyTo || '', references: draft.references || [] }
    : prefill ? { to: prefill.to || '', cc: prefill.cc || '', subject: prefill.subject || '' } : null;
  const ownAcc   = draft ? draft.accountId : _mvAccountId;
  const fromAcc  = sendable.find(a => a.accountId === ownAcc) || sendable[0];
  const draftFrom = draft && _mvAddrOf(draft.from || '').toLowerCase();
  const fromAddr = reply && fromAcc.accountId === _mvAccountId ? _mvReplySender(reply, fromAcc.senders)
    : draftFrom ? fromAcc.senders.find(a => a.toLowerCase() === draftFrom) || fromAcc.senders[0]
    : fromAcc.senders[0];
  // One option per (account, sender address): the address with the account's colour swatch
  const fromOpts = sendable.flatMap(a => (a.senders.length ? a.senders : ['']).map(addr => ({ acc: a, addr })));
  const fromSel  = fromOpts.find(o => o.acc === fromAcc && o.addr === (fromAddr || '')) || fromOpts[0];
  const original = draft && prefill.original;
  _mvCompose = {
    files:  [],
    dirty:  false,
    rev: 0, savedRev: 0,   // changes made / saved as draft (_mvMarkDirty, _mvSaveDraft)
    reply:  reply ? { uid: reply.id, folder: reply.folder || _mvFolder, accountId: _mvAccountId }
      : original ? { uid: original.id, folder: original.folder || _mvFolder, accountId: _mvAccountId }
      : draft?.draftReply ? { ...draft.draftReply, accountId: draft.accountId } : null,
    // Original attachments are attached server-side; removing a chip drops it from `atts`
    forward: forward ? { uid: forward.id, folder: forward.folder || _mvFolder, accountId: _mvAccountId, atts: [...(forward.attachments || [])] }
      : draft?.draftForward ? { ...draft.draftForward, accountId: draft.accountId, atts: [] } : null,
    // The saved draft (replaced by every save); its attachments are taken over server-side
    draft: draft ? { accountId: draft.accountId, uid: draft.id, folder: draft.folder, atts: (draft.attachments || []).filter(a => !a.cid) } : null,
    inReplyTo:  fields?.inReplyTo || '',
    references: fields?.references || [],
    onSent:     (!reply && !forward && !draft && prefill?.onSent) || null,
  };
  const bodyHtml = draft ? _mvDraftBodyHtml(draft)
    : !reply && !forward && prefill?.body
    ? prefill.body.split('\n').map(l => `<p>${l.trim() ? escHtml(l) : '<br>'}</p>`).join('')
    : '<p><br></p>';
  const title = reply || _mvCompose.reply ? 'Reply' : forward || _mvCompose.forward ? 'Forward' : 'New message';
  _mvSetPane('reader');
  const el = document.getElementById('mailViewReader');
  el.innerHTML = `
    <form class="mv-compose" autocomplete="off">
      <div class="mv-reader-head">
        <button type="button" class="btn mv-back" data-mv-back="list" title="Back">‹</button>
        <h2 class="mv-subject">${title}${draft ? ' <span class="mv-draft-tag">draft</span>' : ''}</h2>
      </div>
      <button type="button" class="mv-compose-summary" title="Show sender, recipients and subject">
        <span class="mv-compose-summary-text"></span><span class="mv-compose-summary-caret" aria-hidden="true">▾</span></button>
      <div class="mv-compose-fields">
        <label>From</label>
        ${_mvFromPickerHtml(fromOpts, fromSel)}
        <label>To</label>
        <input class="modal-input" name="to" type="text" spellcheck="false" value="${escHtml(fields?.to || '')}">
        <label>Cc</label>
        <div class="mv-cc-row"><input class="modal-input" name="cc" type="text" spellcheck="false" value="${escHtml(fields?.cc || '')}">
          <button type="button" class="btn mv-bcc-toggle" data-mv-bcc="1">Bcc</button></div>
        <label class="mv-bcc" hidden>Bcc</label>
        <input class="modal-input mv-bcc" name="bcc" type="text" spellcheck="false" hidden>
        <label>Subject</label>
        <input class="modal-input" name="subject" type="text" maxlength="998" value="${escHtml(fields?.subject || '')}">
      </div>
      <div class="mv-toolbar" role="toolbar" aria-label="Formatting">
        <button type="button" data-mv-cmd="bold" title="Bold (Ctrl+B)"><b>B</b></button>
        <button type="button" data-mv-cmd="italic" title="Italic (Ctrl+I)"><i>I</i></button>
        <button type="button" data-mv-cmd="underline" title="Underline (Ctrl+U)"><u>U</u></button>
        <span class="mv-toolbar-sep"></span>
        ${_mvFontToolsHtml()}
        <span class="mv-toolbar-sep"></span>
        <button type="button" data-mv-cmd="insertUnorderedList" title="Bulleted list">• List</button>
        <button type="button" data-mv-cmd="insertOrderedList" title="Numbered list">1. List</button>
        <button type="button" data-mv-cmd="formatBlock:blockquote" title="Quote">❝</button>
        <button type="button" data-mv-cmd="link" title="Link">${SVGICONS.link(12, 12)}</button>
        <button type="button" data-mv-cmd="removeFormat" title="Clear formatting">T̸</button>
        <span class="mv-toolbar-sep"></span>
        <span class="mv-emoji-wrap">
          <button type="button" class="mv-emoji-toggle" data-mv-emoji-toggle="1" title="Insert emoji" aria-label="Insert emoji" aria-haspopup="true" aria-expanded="false">😊</button>
          <div class="mv-emoji-pop" role="dialog" aria-label="Emoji" hidden></div>
        </span>
      </div>
      <div class="mv-editor" contenteditable="true" role="textbox" aria-multiline="true" spellcheck="true">${reply ? _mvQuoteHtml(reply) : forward ? _mvForwardHtml(forward) : bodyHtml}</div>
      <div class="mv-compose-files"></div>
      <div class="mv-compose-foot">
        <button type="submit" class="btn btn-accent mv-send">Send</button>
        <button type="button" class="btn" data-mv-attach="1">${SVGICONS.attachment(12, 12)} Attach</button>
        <input type="file" multiple hidden class="mv-file-input">
        <span class="mv-compose-status"></span>
        <button type="button" class="btn mv-discard" data-mv-discard="1">Discard</button>
      </div>
    </form>`;
  const form = el.querySelector('.mv-compose');
  _mvCompose.form = form;   // drafts are taken from it, also after it was replaced in the reader
  form.addEventListener('input', () => { _mvMarkDirty(); });
  form.addEventListener('submit', e => { e.preventDefault(); _mvSend(form); });
  _mvWireFromPicker(form.querySelector('.mv-from'));
  const editor = form.querySelector('.mv-editor');
  // Remember the caret so the emoji picker inserts at the last position in the text
  for (const ev of ['keyup', 'mouseup', 'input', 'blur']) editor.addEventListener(ev, _mvSaveEditorRange);
  editor.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); _mvAddFiles(files); }
  });
  form.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); form.classList.add('mv-drop'); } });
  form.addEventListener('dragleave', e => { if (!form.contains(e.relatedTarget)) form.classList.remove('mv-drop'); });
  form.addEventListener('drop', e => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    form.classList.remove('mv-drop');
    _mvAddFiles([...e.dataTransfer.files]);
  });
  form.querySelector('.mv-file-input').addEventListener('change', e => { _mvAddFiles([...e.target.files]); e.target.value = ''; });
  // Bcc from the prefill (mailto: links): shown at once
  const bcc = draft ? draft.bcc : !reply && !forward && prefill?.bcc;
  if (bcc) {
    form.querySelectorAll('.mv-bcc').forEach(b => { b.hidden = false; });
    form.querySelector('[name="bcc"]').value = bcc;
    form.querySelector('[data-mv-bcc]').hidden = true;
  }
  _mvRenderComposeFiles();
  _mvWireComposeFit(form);
  if (draft) { editor.focus(); }
  else if (reply) { editor.focus(); const r = document.createRange(); r.setStart(editor, 0); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); }
  else if (fields?.to && !fields.subject) form.querySelector('[name="subject"]').focus();
  else if (fields?.to) { editor.focus(); }
  else form.querySelector('[name="to"]').focus();
}

// ---- Compose layout: toolbar and Send row always in sight ----
// The editor scrolls on its own. While the message needs the room — its text overflows the editor, or
// the editor would be squeezed below _MV_COMPOSE_MIN_EDITOR — the address fields fold to a one-line
// summary (`.mv-compose--folded`); a click on it, or focus in a field, opens them again.
const _MV_COMPOSE_MIN_EDITOR = 160;

/** Fold (pure): fields open while focused / opened by the user; else fold when the message needs the room. */
function _mvComposeFold({ fieldsActive, overflow, editorHeight }) {
  if (fieldsActive) return false;
  return overflow || editorHeight < _MV_COMPOSE_MIN_EDITOR;
}

function _mvComposeSummaryHtml(form) {
  const val = n => form.querySelector(`[name="${n}"]`)?.value.trim() || '';
  const part = (label, v) => v ? `<b>${label}</b>${escHtml(v)}` : '';
  const from = form.querySelector('.mv-from-btn');
  return [
    `<b>From</b>${from?.querySelector('.mv-account-swatch')?.outerHTML || ''}${escHtml(from?.querySelector('.mv-from-addr')?.textContent || '')}`,
    part('To', val('to')) || '<b>To</b><i>—</i>', part('Cc', val('cc')), part('Bcc', val('bcc')),
    part('Subject', val('subject')) || '<b>Subject</b><i>—</i>',
  ].filter(Boolean).join(' · ');
}

function _mvFitCompose(form) {
  if (!form.isConnected) return;
  const fields = form.querySelector('.mv-compose-fields');
  const editor = form.querySelector('.mv-editor');
  const fieldsActive = form._mvFieldsOpen || fields.contains(document.activeElement);
  // Measured with the fields shown — so folding never flips back and forth
  form.classList.remove('mv-compose--folded');
  const fold = _mvComposeFold({ fieldsActive, overflow: editor.scrollHeight > editor.clientHeight + 1, editorHeight: editor.clientHeight });
  if (fold) form.querySelector('.mv-compose-summary-text').innerHTML = _mvComposeSummaryHtml(form);
  form.classList.toggle('mv-compose--folded', fold);
}

function _mvWireComposeFit(form) {
  let raf = 0;
  const fit = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => _mvFitCompose(form)); };
  form.querySelector('.mv-compose-summary').addEventListener('click', () => {
    form._mvFieldsOpen = true;
    form.classList.remove('mv-compose--folded');
    form.querySelector('[name="to"]').focus();
  });
  // Back in the message (or elsewhere): the fields may fold again
  form.addEventListener('focusin', e => {
    if (!e.target.closest('.mv-compose-fields, .mv-compose-summary')) form._mvFieldsOpen = false;
    fit();
  });
  form.addEventListener('focusout', fit);
  form.addEventListener('input', fit);
  form.addEventListener('click', e => { if (e.target.closest('[data-mv-bcc], .mv-from-list li')) fit(); });
  new ResizeObserver(fit).observe(form);
  new MutationObserver(fit).observe(form.querySelector('.mv-compose-files'), { childList: true });
  _mvFitCompose(form);
}

/** Inner HTML of a sender entry: account colour swatch + address (account label as fallback). */
function _mvFromOptHtml({ acc, addr }) {
  return `<span class="mv-account-swatch" style="${acc.color ? `--card-color:${escHtml(acc.color)}` : ''}"></span>`
    + `<span class="mv-from-addr">${escHtml(addr || acc.label)}</span>`;
}

/**
 * Sender picker of the compose form. A native <select> cannot show the account
 * colour, so this is a button + listbox; the choice lives in the hidden
 * `from` (account ID) and `fromAddr` inputs read by _mvSend.
 */
function _mvFromPickerHtml(opts, sel) {
  return `<div class="mv-from">
      <input type="hidden" name="from" value="${escHtml(sel.acc.accountId)}">
      <input type="hidden" name="fromAddr" value="${escHtml(sel.addr)}">
      <button type="button" class="modal-input mv-from-btn" aria-haspopup="listbox" aria-expanded="false"
        title="${escHtml(sel.acc.label)}" ${opts.length < 2 ? 'disabled' : ''}>${_mvFromOptHtml(sel)}<span class="mv-from-caret" aria-hidden="true">▾</span></button>
      <ul class="mv-from-list" role="listbox" hidden>${opts.map(o =>
        `<li role="option" tabindex="-1" title="${escHtml(o.acc.label)}" data-acc="${escHtml(o.acc.accountId)}" data-addr="${escHtml(o.addr)}"
          aria-selected="${o === sel}">${_mvFromOptHtml(o)}</li>`).join('')}</ul>
    </div>`;
}

function _mvWireFromPicker(root) {
  const btn  = root.querySelector('.mv-from-btn');
  const list = root.querySelector('.mv-from-list');
  const items = () => [...list.querySelectorAll('[role="option"]')];
  const open = show => {
    list.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show) (items().find(li => li.getAttribute('aria-selected') === 'true') || items()[0])?.focus();
  };
  const choose = li => {
    root.querySelector('[name="from"]').value     = li.dataset.acc;
    root.querySelector('[name="fromAddr"]').value = li.dataset.addr;
    items().forEach(x => x.setAttribute('aria-selected', String(x === li)));
    btn.innerHTML = li.innerHTML + '<span class="mv-from-caret" aria-hidden="true">▾</span>';
    btn.title = li.title;
    _mvMarkDirty();
    open(false);
    btn.focus();
  };
  btn.addEventListener('click', () => open(list.hidden));
  btn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(true); }
  });
  list.addEventListener('click', e => { const li = e.target.closest('[role="option"]'); if (li) choose(li); });
  list.addEventListener('keydown', e => {
    const all = items(), i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      all[e.key === 'Home' ? 0 : all.length - 1].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (i >= 0) choose(all[i]);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      open(false);
      if (e.key === 'Escape') btn.focus();
    }
  });
  // Close when focus leaves the picker (click elsewhere, Tab)
  root.addEventListener('focusout', e => { if (!root.contains(e.relatedTarget)) open(false); });
}

function _mvAddFiles(files) {
  if (!_mvCompose) return;
  const total = [..._mvCompose.files, ...files];
  if (total.length > 10) { _mvFlash('At most 10 attachments', true); return; }
  if (files.some(f => f.size > 25 * 1024 * 1024)) { _mvFlash('Attachments are limited to 25 MB each', true); return; }
  _mvCompose.files = total;
  _mvMarkDirty();
  _mvRenderComposeFiles();
}

function _mvRenderComposeFiles() {
  const el = document.querySelector('#mailViewReader .mv-compose-files');
  if (!el || !_mvCompose) return;
  const chip = (name, size, attr) =>
    `<span class="mv-att"><span class="mv-att-name">${SVGICONS.attachment(11, 11)}<span>${escHtml(name)}</span><span class="mv-att-size">${_mvFmtSize(size)}</span></span>
      <button type="button" class="mv-att-dl" ${attr} title="Remove">${SVGICONS.close(10, 10)}</button></span>`;
  el.innerHTML = (_mvCompose.draft?.atts || []).map((a, i) => chip(a.name, a.size, `data-mv-undraft="${i}"`)).join('')
    + (_mvCompose.forward?.atts || []).map((a, i) => chip(a.name, a.size, `data-mv-unforward="${i}"`)).join('')
    + _mvCompose.files.map((f, i) => chip(f.name, f.size, `data-mv-unattach="${i}"`)).join('');
}

// ---- Emoji picker (compose toolbar) ----

const _MV_EMOJI = [
  ['Smileys', '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🤧 🥵 🥶 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖'],
  ['Gestures', '👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 👀 🧠 🙋 🙆 🙅 🤷 🤦 🙇 💁'],
  ['Hearts', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💋 😻 🌹 🌷 🌸 💐'],
  ['Nature', '☀️ 🌤️ ⛅ 🌧️ ⛈️ 🌩️ ❄️ ☃️ 🌈 🌙 ⭐ 🌟 ✨ ⚡ 🔥 💧 🌊 🌍 🌲 🌳 🌴 🌵 🍀 🍁 🍂 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦆 🦉 🐝 🦋 🐌 🐞 🐢 🐍 🐙 🐬 🐳'],
  ['Food', '☕ 🍵 🍺 🍻 🥂 🍷 🍸 🍹 🥤 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🥕 🌽 🥐 🍞 🥨 🧀 🥚 🍳 🥓 🍔 🍟 🍕 🌭 🥪 🌮 🍝 🍜 🍣 🍱 🍰 🎂 🧁 🍪 🍫 🍬 🍦'],
  ['Activities', '🎉 🎊 🎈 🎁 🎀 🏆 🥇 🥈 🥉 🏅 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🏸 ⛳ 🎯 🎳 🎮 🎲 🧩 🎨 🎭 🎬 🎤 🎧 🎵 🎶 🎸 🎹 🥁 🚴 🏃 🧘 🏊 ⛷️ 🏄'],
  ['Travel', '🚗 🚕 🚌 🚎 🚑 🚒 🚚 🚲 🛴 🏍️ ✈️ 🚀 🚁 ⛵ 🚢 🚆 🚇 🚉 🗺️ 🧭 🏔️ 🏖️ 🏝️ 🏠 🏡 🏢 🏥 🏦 🏨 🏫 ⛪ 🏰 🗼 🗽 ⛺ 🌆 🌉 🎡'],
  ['Objects', '📧 📨 📩 📤 📥 📦 📫 📮 📝 📄 📃 📑 📊 📈 📉 📅 📆 🗓️ 📌 📍 📎 🖇️ ✂️ 🗂️ 📁 📂 🗃️ 🗑️ 🔒 🔓 🔑 🔨 🛠️ ⚙️ 🔧 💡 🔦 🔋 🔌 💻 🖥️ 🖨️ ⌨️ 🖱️ 📱 ☎️ 📞 📷 🎥 📺 ⏰ ⌛ ⏳ 💰 💶 💳 🧾 ✉️ 🎓 📚 📖 ✏️ 🖊️ 🖍️'],
  ['Symbols', '✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ➗ ✖️ ❓ ❔ ❗ ❕ ‼️ ⁉️ ⚠️ 🚫 ⛔ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🔺 🔻 🔸 🔹 ▶️ ⏸️ ⏹️ ⏩ ⏪ 🔁 🔄 ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ ↩️ ↪️ 💯 🆗 🆕 🆓 🔝 ℹ️ ©️ ®️ ™️ #️⃣ 🔢 💤 💬 💭 🗨️ 🔔 🔕 📣 ♻️ ⭕ 🏁 🚩'],
].map(([name, list]) => [name, list.split(' ')]);
const _MV_EMOJI_RECENT_KEY = 'mail-emoji-recent';
let _mvEmojiTab = null;   // category shown last (null = Recent if any, else the first)

function _mvEmojiRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(_MV_EMOJI_RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter(x => typeof x === 'string').slice(0, 24) : [];
  } catch { return []; }
}

function _mvEmojiRemember(ch) {
  try { localStorage.setItem(_MV_EMOJI_RECENT_KEY, JSON.stringify([ch, ..._mvEmojiRecent().filter(x => x !== ch)].slice(0, 24))); }
  catch { /* storage unavailable — recent list is a convenience only */ }
}

/** Remember the editor selection (only while it lies inside the editor). */
function _mvSaveEditorRange() {
  const editor = document.querySelector('#mailViewReader .mv-editor');
  const sel = getSelection();
  if (!_mvCompose || !editor || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  if (editor.contains(r.commonAncestorContainer)) _mvCompose.range = r.cloneRange();
}

function _mvRenderEmojiPop(pop) {
  const recent = _mvEmojiRecent();
  const tabs = [...(recent.length ? [['Recent', recent]] : []), ..._MV_EMOJI];
  const cur  = tabs.find(([n]) => n === _mvEmojiTab) || tabs[0];
  pop.innerHTML = `
    <div class="mv-emoji-tabs" role="tablist">${tabs.map(([n, list]) =>
      `<button type="button" role="tab" data-mv-emoji-tab="${n}" title="${n}" aria-selected="${n === cur[0]}">${n === 'Recent' ? '🕘' : list[0]}</button>`).join('')}</div>
    <div class="mv-emoji-name">${cur[0]}</div>
    <div class="mv-emoji-grid">${cur[1].map(ch => `<button type="button" data-mv-emoji="${escHtml(ch)}" title="${escHtml(ch)}">${escHtml(ch)}</button>`).join('')}</div>`;
}

function _mvToggleEmojiPop(show) {
  const pop = document.querySelector('#mailViewReader .mv-emoji-pop');
  if (!pop) return;
  show ??= pop.hidden;
  if (show) { _mvSaveEditorRange(); _mvRenderEmojiPop(pop); }
  pop.hidden = !show;
  document.querySelector('#mailViewReader [data-mv-emoji-toggle]')?.setAttribute('aria-expanded', String(show));
}

/**
 * The same picker outside the mail view — card / note description toolbars (`.note-tb-emoji`): `wrap` holds the
 * toggle button ([data-emoji-toggle]) and an empty `.mv-emoji-pop`; `onPick(ch)` inserts the emoji. Categories and
 * the recent list are shared with the compose picker. The text field keeps its focus (pointer / mouse down on the
 * buttons prevented — the editor would otherwise switch to its preview). Shift+click keeps the picker open; outside
 * click / Escape close it. Its right edge lines up with the button's. In the phone focus mode the toolbar sits in the bottom bar (.mfocus-tools, a scrolling
 * row): the picker then opens upwards, fixed above that bar.
 */
function mvWireEmojiPicker(wrap, onPick) {
  const btn = wrap.querySelector('[data-emoji-toggle]');
  const pop = wrap.querySelector('.mv-emoji-pop');
  const toggle = (show) => {
    show ??= pop.hidden;
    if (show) {
      _mvRenderEmojiPop(pop);
      const bar = wrap.closest('.mfocus-tools');
      pop.classList.toggle('mv-emoji-pop--up', !!bar);
      pop.style.bottom = bar ? `${Math.round(innerHeight - bar.getBoundingClientRect().top + 4)}px` : '';
      pop.style.right = '';
    }
    pop.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    // Right edge aligned with the button's (notes.css); only a window too narrow shifts it right
    if (show && !pop.classList.contains('mv-emoji-pop--up')) {
      const over = 8 - pop.getBoundingClientRect().left;
      if (over > 0) pop.style.right = `${-over}px`;
    }
  };
  for (const type of ['pointerdown', 'mousedown']) wrap.addEventListener(type, e => { if (e.target.closest('button')) e.preventDefault(); });
  btn.addEventListener('click', () => toggle());
  pop.addEventListener('click', e => {
    const tab = e.target.closest('[data-mv-emoji-tab]');
    if (tab) { _mvEmojiTab = tab.dataset.mvEmojiTab; _mvRenderEmojiPop(pop); return; }
    const em = e.target.closest('[data-mv-emoji]');
    if (!em) return;
    _mvEmojiRemember(em.dataset.mvEmoji);
    onPick(em.dataset.mvEmoji);
    toggle(e.shiftKey);
  });
  // composedPath(): a category tab re-renders the picker before this runs (the clicked button is detached)
  document.addEventListener('click', e => { if (!pop.hidden && !e.composedPath().includes(wrap)) toggle(false); });
  // Escape closes only the picker, before the dialog's own Escape (exit full screen / close)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !pop.hidden) { e.preventDefault(); e.stopImmediatePropagation(); toggle(false); }
  }, true);
  return { toggle };
}

/** Insert `ch` at the last caret position in the editor (end of the text if there is none). */
function _mvInsertEmoji(ch) {
  const editor = document.querySelector('#mailViewReader .mv-editor');
  if (!editor || !_mvCompose) return;
  editor.focus();
  const sel = getSelection();
  let range = _mvCompose.range;
  if (!range || !editor.contains(range.commonAncestorContainer)) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
  // insertText keeps the browser's undo history; fall back to a manual insert
  if (!document.execCommand('insertText', false, ch)) {
    range.deleteContents();
    const node = document.createTextNode(ch);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  _mvSaveEditorRange();
  _mvMarkDirty();
  _mvEmojiRemember(ch);
}

// ---- Font face, size and colour ----
// Applied as <span style="…"> — inline styles survive sending (_mvComposeHtml) and look the same in the
// reader and other mail clients. The browser marks the selection with <font face="…marker…"> (execCommand
// fontName), which is then replaced by spans; a caret without selection gets an empty styled span
// (zero-width space, removed on sending) to type into.
const _MV_FONT_DEFAULT_FACE = "system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const _MV_FONT = {
  face: {
    prop: 'fontFamily', title: 'Font', fallback: _MV_FONT_DEFAULT_FACE,
    options: [
      ['Default', null], ['Arial', 'Arial,Helvetica,sans-serif'], ['Verdana', 'Verdana,Geneva,sans-serif'],
      ['Trebuchet MS', "'Trebuchet MS',Helvetica,sans-serif"], ['Georgia', 'Georgia,serif'],
      ['Times New Roman', "'Times New Roman',Times,serif"], ['Courier New', "'Courier New',Courier,monospace"],
    ],
  },
  size: {
    prop: 'fontSize', title: 'Font size', fallback: '14px',
    options: [['Small', '11px'], ['Smaller', '12px'], ['Normal', null], ['Larger', '16px'], ['Large', '18px'], ['Huge', '24px'], ['Giant', '32px']],
  },
  color: {
    prop: 'color', title: 'Text colour', fallback: '#222222',
    options: [['Default', null], ...['#666666', '#999999', '#d0021b', '#e8590c', '#f5a623', '#2b8a3e', '#7ed321',
      '#0b5cad', '#4a90e2', '#5f3dc4', '#bd10e0', '#c2255c'].map(c => [c, c])],
  },
};
const _MV_FONT_MARK = 'rgb(1, 2, 3)';   // temporary highlight that marks the selection

function _mvFontToolsHtml() {
  const btn = (kind, label) => `<span class="mv-fmt-wrap">
      <button type="button" class="mv-fmt-toggle" data-mv-fmt-toggle="${kind}" title="${_MV_FONT[kind].title}" aria-label="${_MV_FONT[kind].title}"
        aria-haspopup="true" aria-expanded="false">${label}<span class="mv-fmt-caret" aria-hidden="true">▾</span></button>
      <div class="mv-fmt-pop mv-fmt-pop--${kind}" role="menu" hidden>${_mvFontOptionsHtml(kind)}</div>
    </span>`;
  return btn('face', '<span class="mv-fmt-face">Font</span>') + btn('size', '<span class="mv-fmt-size">A<small>A</small></span>')
    + btn('color', '<span class="mv-fmt-color">A<span class="mv-fmt-color-bar"></span></span>');
}

function _mvFontOptionsHtml(kind) {
  return _MV_FONT[kind].options.map(([label, value]) => {
    const v = escHtml(value ?? '');
    if (kind === 'color') return value
      ? `<button type="button" role="menuitem" class="mv-fmt-swatch" data-mv-fmt="color" data-value="${v}" title="${v}" style="--swatch:${v}"></button>`
      : `<button type="button" role="menuitem" class="mv-fmt-opt mv-fmt-opt--wide" data-mv-fmt="color" data-value="">Default</button>`;
    const style = kind === 'face' ? `font-family:${value || _MV_FONT_DEFAULT_FACE}` : `font-size:${value || '14px'}`;
    return `<button type="button" role="menuitem" class="mv-fmt-opt" data-mv-fmt="${kind}" data-value="${v}" style="${escHtml(style)}">${escHtml(label)}${
      kind === 'size' ? ` <small>${value || '14px'}</small>` : ''}</button>`;
  }).join('');
}

function _mvToggleFontPop(kind, show) {
  const reader = document.getElementById('mailViewReader');
  for (const pop of reader.querySelectorAll('.mv-fmt-pop')) {
    const k = pop.closest('.mv-fmt-wrap').querySelector('[data-mv-fmt-toggle]');
    const open = k.dataset.mvFmtToggle === kind && (show ?? pop.hidden);
    if (open) _mvSaveEditorRange();
    pop.hidden = !open;
    k.setAttribute('aria-expanded', String(open));
  }
}

/** The selection inside the editor — the remembered one when the focus went elsewhere. */
function _mvEditorSelection(editor) {
  editor.focus();
  const sel = getSelection();
  if (sel.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) return sel;
  const r = _mvCompose?.range && editor.contains(_mvCompose.range.commonAncestorContainer) ? _mvCompose.range : null;
  if (!r) return null;
  sel.removeAllRanges();
  sel.addRange(r);
  return sel;
}

/** Nearest element between `node` and the editor that sets `prop` inline. */
function _mvStyledAncestor(node, editor, prop) {
  for (let el = node.nodeType === 1 ? node : node.parentElement; el && el !== editor; el = el.parentElement)
    if (el.style?.[prop]) return el;
  return null;
}

function _mvUnwrap(el) {
  el.replaceWith(...el.childNodes);
}

/** Apply a font face / size / colour (`value` null = default) to the editor selection. */
function _mvApplyFont(kind, value) {
  const editor = document.querySelector('#mailViewReader .mv-editor');
  const def = _MV_FONT[kind];
  if (!editor || !def) return;
  const sel = _mvEditorSelection(editor);
  if (!sel) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed) {
    // Caret only: a styled span to type into
    const inherited = _mvStyledAncestor(range.startContainer, editor, def.prop);
    if (!value && !inherited) return;
    const span = document.createElement('span');
    span.style[def.prop] = value || def.fallback;
    span.textContent = '\u200b';
    range.insertNode(span);
    const r = document.createRange();
    r.setStart(span.firstChild, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  } else {
    // Mark the selection with a temporary highlight colour (a property these tools never set, so the
    // browser leaves face / size / colour alone), then turn the marked elements into styled spans
    document.execCommand('styleWithCSS', false, true);
    document.execCommand('hiliteColor', false, _MV_FONT_MARK);
    document.execCommand('styleWithCSS', false, false);
    const spans = [];
    for (const el of [...editor.querySelectorAll('[style]')].filter(x => x.style.backgroundColor === _MV_FONT_MARK)) {
      el.style.backgroundColor = '';
      let span = el;
      if (el.tagName !== 'SPAN') { span = document.createElement('span'); span.append(...el.childNodes); el.append(span); }
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
      // The new value replaces this property inside the selection
      for (const inner of span.querySelectorAll('span, font')) {
        if (inner.tagName === 'FONT') inner.removeAttribute({ fontFamily: 'face', fontSize: 'size', color: 'color' }[def.prop]);
        else inner.style[def.prop] = '';
        if ([...inner.attributes].every(at => at.name === 'style' && !at.value.trim())) _mvUnwrap(inner);   // nothing left
      }
      // Same text as a span around it (picked one after the other): one span with all the styles
      const parent = span.parentElement;
      if (parent?.tagName === 'SPAN' && parent !== editor && parent.childNodes.length === 1) {
        for (const prop of ['fontFamily', 'fontSize', 'color']) if (span.style[prop] && !parent.style[prop]) parent.style[prop] = span.style[prop];
        _mvUnwrap(span);
        span = parent;
      }
      span.style[def.prop] = '';
      if (value) span.style[def.prop] = value;
      else if (_mvStyledAncestor(span.parentNode, editor, def.prop)) span.style[def.prop] = def.fallback;
      spans.push(span);
    }
    // Keep the text selected (spans without a style are unwrapped afterwards)
    if (spans.length) {
      const r = document.createRange();
      r.setStartBefore(spans[0]);
      r.setEndAfter(spans[spans.length - 1]);
      for (const sp of spans) if (!sp.getAttribute('style')) {
        const first = sp.firstChild, last = sp.lastChild;
        _mvUnwrap(sp);
        if (sp === spans[0] && first) r.setStartBefore(first);
        if (sp === spans[spans.length - 1] && last) r.setEndAfter(last);
      }
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }
  if (kind === 'color') editor.closest('.mv-compose')?.querySelector('.mv-fmt-color-bar')?.style.setProperty('background', value || '');
  _mvSaveEditorRange();
  _mvMarkDirty();
}

function _mvExecCmd(cmd) {
  const editor = document.querySelector('#mailViewReader .mv-editor');
  if (!editor) return;
  editor.focus();
  if (cmd === 'link') {
    const url = (window.prompt('Link URL (https://…)') || '').trim();
    if (!url) return;
    if (!/^(https?:|mailto:)/i.test(url)) { _mvFlash('Only http(s) and mailto links are allowed', true); return; }
    if (getSelection().isCollapsed) document.execCommand('insertHTML', false, `<a href="${escHtml(url)}">${escHtml(url)}</a>`);
    else document.execCommand('createLink', false, url);
  } else if (cmd.startsWith('formatBlock:')) {
    document.execCommand('formatBlock', false, cmd.split(':')[1]);
  } else {
    document.execCommand(cmd, false, null);
  }
  _mvMarkDirty();
}

async function _mvDiscardCompose() {
  const c = _mvCompose;
  const saved = !!(c?.draft?.uid || c?.saving);
  if ((c?.dirty || saved) && !(await showConfirm(saved ? 'Discard this message? Its saved draft is deleted too.' : 'Discard the message you are writing?', { okLabel: 'Discard', danger: true }))) return;
  if (c) {
    c.closed = true;   // no more draft saves
    clearTimeout(c.draftT);
    if (saved) _mvDeleteDraftOf(c);
  }
  if (_mvCompose !== c) return;
  _mvCompose = null;
  _mvRenderReader();
  _mvSetPane(_mvMsg ? 'reader' : 'list');
}

// Look of a written message — the same in the editor (mailview.css .mv-editor), the reader (base style of
// _renderMailHtml in dashboard.js) and other mail clients, which only see the inline styles below.
const _MV_MAIL_FONT = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6";
const _MV_MAIL_BLOCK = {
  P:          'margin:0',
  UL:         'margin:4px 0;padding-left:24px',
  OL:         'margin:4px 0;padding-left:24px',
  BLOCKQUOTE: 'margin:8px 0;padding:0 12px;border-left:3px solid #ddd;color:#555',
};

/** HTML to send: the editor content with inline styles on the top-level blocks the user wrote
 *  (styles already there win), wrapped in the font / size / line height of the editor. */
function _mvComposeHtml(editor) {
  const root = editor.cloneNode(true);
  // Zero-width spaces of styled carets (_mvApplyFont)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) if (t.nodeValue.includes('\u200b')) t.nodeValue = t.nodeValue.replace(/\u200b/g, '');
  for (const el of root.children) {
    const css = _MV_MAIL_BLOCK[el.tagName];
    if (!css) continue;
    const own = el.getAttribute('style');
    el.setAttribute('style', own ? `${css};${own}` : css);
  }
  return `<div style="${_MV_MAIL_FONT}">${DOMPurify.sanitize(root.innerHTML)}</div>`;
}

async function _mvSend(form) {
  const v = name => form.querySelector(`[name="${name}"]`).value.trim();
  const to = v('to');
  if (!to) { _mvFlash('Please enter a recipient', true); form._mvFieldsOpen = true; form.classList.remove('mv-compose--folded'); form.querySelector('[name="to"]').focus(); return; }
  if (!v('subject') && !(await showConfirm('Send this message without a subject?', { okLabel: 'Send' }))) return;
  const c = _mvCompose;
  // A draft save still running: wait for it — the message continues (and deletes) the draft it stored
  c.sending = true;
  clearTimeout(c.draftT);
  await c.saving;
  const { accountId, payload } = _mvComposePayload(form, c);
  _mvAddDraftFields(payload, c, accountId);

  const fd = new FormData();
  fd.append('payload', JSON.stringify(payload));
  c.files.forEach(f => fd.append('files', f, f.name));

  const btn = form.querySelector('.mv-send');
  const status = form.querySelector('.mv-compose-status');
  btn.disabled = true;
  status.textContent = 'Sending…';
  let res;
  try {
    res = await _mvJson(_mvApi(accountId, '/send'), { method: 'POST', body: fd });
  } catch (err) {
    c.sending = false;
    if (c.rev !== c.savedRev) _mvMarkDirty();   // changes made meanwhile: save them again
    btn.disabled = false;
    status.textContent = '';
    _mvFlash(`Sending failed: ${err.message}`, true);
    return;
  }
  c.closed = true;
  if (c.inReplyTo) _mvDraftHints.delete(`${c.reply?.accountId || accountId}|${c.inReplyTo}`);
  if (_mvCompose !== c) return;
  _mvCompose = null;
  _mvFlash(res.warning || 'Message sent', !!res.warning);
  if (c.forward && c.forward.accountId === accountId && c.forward.accountId === _mvAccountId && c.forward.folder === _mvFolder) {
    const m = _mvMsgs.find(x => x.id === c.forward.uid);
    if (m) m.forwarded = true;
    _mvRenderList();
  }
  if (c.reply) {
    const m = _mvMsgs.find(x => x.id === c.reply.uid);
    if (m && c.reply.accountId === _mvAccountId && c.reply.folder === _mvFolder) m.answered = true;
    _mvRenderList();
  }
  _mvRenderReader();
  _mvSetPane(_mvMsg ? 'reader' : 'list');
  _mvRefreshFoldersSoon(accountId);
  c.onSent?.();
}

/** The message in the compose form (`to` only when filled — a draft may lack it). */
function _mvComposePayload(form, c) {
  const v = name => form.querySelector(`[name="${name}"]`).value.trim();
  const editor = form.querySelector('.mv-editor');
  const accountId = form.querySelector('[name="from"]').value;
  const payload = { subject: v('subject'), html: _mvComposeHtml(editor), text: editor.innerText.replace(/\u200b/g, '') };
  if (v('to')) payload.to = v('to');
  const fromAddr = form.querySelector('[name="fromAddr"]').value;
  if (fromAddr) payload.from = fromAddr;
  if (v('cc'))  payload.cc  = v('cc');
  if (v('bcc')) payload.bcc = v('bcc');
  if (c.inReplyTo) payload.inReplyTo = c.inReplyTo;
  if (c.references.length) payload.references = c.references.slice(-50);
  if (c.reply && c.reply.accountId === accountId) { payload.replyUid = c.reply.uid; payload.replyFolder = c.reply.folder; }
  if (c.forward) {
    payload.forwardUid    = c.forward.uid;
    payload.forwardFolder = c.forward.folder;
    if (c.forward.accountId !== accountId) payload.forwardAccount = c.forward.accountId;
    if (c.forward.atts.length) payload.forwardParts = c.forward.atts.map(a => a.part);
  }
  return { accountId, payload };
}

// ---- Drafts ----
// The message being written is kept as a draft in the drafts folder of the From account: saved
// _MV_DRAFT_IDLE_MS after the last change (at the latest _MV_DRAFT_MAX_MS after the first unsaved one), and
// when the form is left — another message or compose form, the view closed, the tab hidden (no question
// asked any more). Every save replaces the previous draft (its attachments are taken over server-side, so
// files are uploaded once); Send and Discard delete it. Opening a message that has a draft reply shows a
// hint to continue it (_mvCheckDraftHint); a message in the drafts folder can be continued as well.
const _MV_DRAFT_IDLE_MS = 3000;
const _MV_DRAFT_MAX_MS  = 30000;
const _mvDraftHints = new Map();   // `${accountId}|${Message-ID}` → Promise<{ folder, drafts }> (per session)

function _mvMarkDirty() {
  const c = _mvCompose;
  if (!c) return;
  c.dirty = true;
  c.rev++;
  if (!c.firstUnsaved) c.firstUnsaved = Date.now();
  clearTimeout(c.draftT);
  const wait = Math.max(0, Math.min(_MV_DRAFT_IDLE_MS, c.firstUnsaved + _MV_DRAFT_MAX_MS - Date.now()));
  c.draftT = setTimeout(() => _mvSaveDraft(c), wait);
}

/** The draft to continue / replace: its uid, folder, account and the attachments kept from it. */
function _mvAddDraftFields(payload, c, accountId) {
  if (!c.draft?.uid) return;
  payload.draftUid    = c.draft.uid;
  payload.draftFolder = c.draft.folder;
  if (c.draft.accountId !== accountId) payload.draftAccount = c.draft.accountId;
  if (c.draft.atts.length) payload.draftParts = c.draft.atts.map(a => a.part);
}

/**
 * Save the compose form `c` as a draft if it has unsaved changes. The content is taken at once (the form may be
 * replaced right after); saves run one after another. Resolves true when saved (or nothing to save).
 */
function _mvSaveDraft(c, { keepalive = false } = {}) {
  if (!c?.form || c.closed || c.sending) return Promise.resolve(true);
  clearTimeout(c.draftT);
  if (c.rev === c.savedRev) return c.saving || Promise.resolve(true);
  const rev = c.rev;
  const { accountId, payload } = _mvComposePayload(c.form, c);
  const files = [...c.files];
  const fwdParts = payload.forwardParts || [];
  const run = async () => {
    if (c.closed || c.sending) return true;
    _mvAddDraftFields(payload, c, accountId);
    const fd = new FormData();
    fd.append('payload', JSON.stringify(payload));
    files.forEach(f => fd.append('files', f, f.name));
    const status = () => (c === _mvCompose ? c.form.querySelector('.mv-compose-status') : null);
    let res;
    try {
      res = await _mvJson(_mvApi(accountId, '/draft'), { method: 'POST', body: fd, keepalive: keepalive && !files.length });
    } catch (err) {
      const st = status();
      if (st) { st.textContent = 'Draft not saved'; st.title = err.message; }
      return false;
    }
    // Sent / discarded meanwhile: this copy must not stay behind
    if (c.closed && res.uid) { _mvJson(_mvApi(accountId, `/draft/${encodeURIComponent(res.uid)}`), { method: 'DELETE' }).catch(() => {}); return true; }
    c.draft = res.uid ? { accountId, uid: res.uid, folder: res.folder, atts: (res.attachments || []).filter(a => !a.cid) } : null;
    // Uploaded files and forwarded attachments now live in the draft
    c.files = c.files.filter(f => !files.includes(f));
    if (c.forward) c.forward.atts = c.forward.atts.filter(a => !fwdParts.includes(a.part));
    c.savedRev = Math.max(c.savedRev, rev);
    if (c.savedRev === c.rev) c.firstUnsaved = 0;
    if (c.inReplyTo) _mvDraftHints.delete(`${c.reply?.accountId || accountId}|${c.inReplyTo}`);
    const st = status();
    if (st) { st.textContent = `Draft saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; st.title = ''; }
    if (c === _mvCompose) _mvRenderComposeFiles();
    _mvRefreshFoldersSoon(accountId);
    return true;
  };
  c.saving = (c.saving || Promise.resolve(true)).then(run, run);
  return c.saving;
}

/** Leave the compose form (another message, view closed): unsaved changes are saved as a draft. */
function _mvLeaveCompose() {
  const c = _mvCompose;
  if (!c) return;
  _mvCompose = null;
  if (c.closed) return;
  const unsaved = c.dirty && c.rev !== c.savedRev;
  _mvSaveDraft(c).then(ok => {
    c.closed = true;
    if (!unsaved) return;
    if (ok) _mvFlash('Saved as draft');
    else showMessage('The message you were writing could not be saved as a draft.');
  });
}

function _mvDeleteDraftOf(c) {
  (c.saving || Promise.resolve()).then(() => {
    const d = c.draft;
    if (!d?.uid) return;
    c.draft = null;
    _mvJson(_mvApi(d.accountId, `/draft/${encodeURIComponent(d.uid)}`), { method: 'DELETE' })
      .then(() => { if (c.inReplyTo) _mvDraftHints.clear(); _mvRefreshFoldersSoon(d.accountId); })
      .catch(err => _mvFlash(`Deleting the draft failed: ${err.message}`, true));
  });
}

/** Draft body for the editor: the saved HTML without the font wrapper _mvComposeHtml put around it. */
function _mvDraftBodyHtml(d) {
  if (!d.bodyHtml) return (d.body || '').split('\n').map(l => `<p>${l.trim() ? escHtml(l) : '<br>'}</p>`).join('') || '<p><br></p>';
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(d.bodyHtml);
  const only = tpl.content.children.length === 1 ? tpl.content.firstElementChild : null;
  return (only?.tagName === 'DIV' && /font-family/.test(only.getAttribute('style') || '') ? only.innerHTML : tpl.innerHTML) || '<p><br></p>';
}

function _mvDraftHintHtml(text, draft, isReply) {
  const attrs = `data-account="${escHtml(draft.accountId)}" data-folder="${escHtml(draft.folder)}"`;
  return `<div class="mv-draft-hint">${SVGICONS.edit(13, 13)}<span>${escHtml(text)}</span>
    <button type="button" class="btn btn-accent" data-mv-draft-continue="${escHtml(draft.id)}" ${attrs}${isReply ? ' data-reply="1"' : ''}>Continue</button>
    ${isReply ? `<button type="button" class="btn" data-mv-draft-delete="${escHtml(draft.id)}" ${attrs}>Delete draft</button>` : ''}</div>`;
}

/** Opened message with a saved draft reply (this account's drafts folder): hint above the headers. */
async function _mvCheckDraftHint(msg) {
  if (!msg?.messageId || msg.draft) return;
  const accountId = _mvAccountId;
  const key = `${accountId}|${msg.messageId}`;
  if (!_mvDraftHints.has(key)) {
    _mvDraftHints.set(key, _mvJson(_mvApi(accountId, `/drafts?inReplyTo=${encodeURIComponent(msg.messageId)}`)).catch(() => ({ drafts: [] })));
  }
  const data = await _mvDraftHints.get(key);
  const slot = document.querySelector('#mailViewReader .mv-draft-hint');
  if (_mvMsg !== msg || _mvCompose || !slot || !data.drafts?.length) return;
  const d = data.drafts[0];
  const when = d.date ? new Date(d.date).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '';
  slot.outerHTML = _mvDraftHintHtml(`You started a reply to this message${when ? ` (saved ${when})` : ''}.`, { accountId, id: d.id, folder: data.folder }, true);
}

/** Continue a saved draft; `original` = the message it answers (open in the reader). */
async function _mvResumeDraft(accountId, uid, folder, original = null) {
  let d;
  try { d = await _mvJson(_mvApi(accountId, `/message/${encodeURIComponent(uid)}?${_mvFolderQs(folder)}`)); }
  catch (err) { _mvFlash(`Could not open the draft: ${err.message}`, true); return; }
  _mvOpenCompose('draft', { draft: { ...d, accountId, folder }, original });
}

async function _mvDeleteDraftFromHint(accountId, uid) {
  if (!(await showConfirm('Delete the saved draft reply?', { okLabel: 'Delete', danger: true }))) return;
  try { await _mvJson(_mvApi(accountId, `/draft/${encodeURIComponent(uid)}`), { method: 'DELETE' }); }
  catch (err) { _mvFlash(`Deleting the draft failed: ${err.message}`, true); return; }
  _mvDraftHints.clear();
  document.querySelector('#mailViewReader .mv-draft-hint')?.replaceWith(Object.assign(document.createElement('div'), { className: 'mv-draft-hint', hidden: true }));
  _mvRefreshFoldersSoon(accountId);
}

// ---- Status line ----

let _mvFlashTimer = null;
function _mvFlash(text, isError = false) {
  const el = document.getElementById('mailViewFlash');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('mv-flash-error', isError);
  el.hidden = false;
  clearTimeout(_mvFlashTimer);
  _mvFlashTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 2500);
}

// ---- Sort / filter popup ----

function _mvToggleListOpts(open) {
  const pop = document.getElementById('mailViewListOptsPop');
  const btn = document.getElementById('mailViewListOpts');
  if (!pop || !btn) return;
  const show = open ?? pop.hidden;
  pop.hidden = !show;
  btn.setAttribute('aria-expanded', String(show));
  if (show) _mvSyncListOpts();
}

function _mvReadListOpts(pop) {
  return {
    sort:        pop.querySelector('[name="mvSort"]:checked')?.value || 'date',
    range:       pop.querySelector('[data-mv-opts-range]').value,
    from:        pop.querySelector('[data-mv-opts-from]').value,
    to:          pop.querySelector('[data-mv-opts-to]').value,
    attachments: pop.querySelector('[data-mv-opts-att]').checked,
    duplicates:  pop.querySelector('[data-mv-opts-dup]').checked,
    unread:      pop.querySelector('[data-mv-opts-unread]').checked,
    loadAll:     pop.querySelector('[data-mv-opts-all]').checked,
    threads:     pop.querySelector('[data-mv-opts-threads]').checked,
  };
}

/** Popup inputs + button highlight from `_mvOpts`. */
function _mvSyncListOpts() {
  const pop = document.getElementById('mailViewListOptsPop');
  const btn = document.getElementById('mailViewListOpts');
  if (!pop || !btn) return;
  pop.querySelectorAll('[name="mvSort"]').forEach(r => { r.checked = r.value === _mvOpts.sort; });
  pop.querySelector('[data-mv-opts-range]').value = _mvOpts.range;
  pop.querySelector('[data-mv-opts-from]').value  = _mvOpts.from;
  pop.querySelector('[data-mv-opts-to]').value    = _mvOpts.to;
  pop.querySelector('[data-mv-opts-att]').checked = _mvOpts.attachments;
  pop.querySelector('[data-mv-opts-dup]').checked = _mvOpts.duplicates;
  pop.querySelector('[data-mv-opts-unread]').checked = _mvOpts.unread;
  pop.querySelector('[data-mv-opts-all]').checked = _mvOpts.loadAll;
  pop.querySelector('[data-mv-opts-threads]').checked = !!_mvOpts.threads;
  _mvSyncThreadBtns();
  pop.querySelector('.mv-listopts-dates').hidden  = !_mvOpts.range;
  pop.querySelectorAll('.mv-listopts-between').forEach(el => { el.hidden = _mvOpts.range !== 'between'; });
  const on = _mvOpts.sort !== 'date' || _mvListFiltered(_mvOpts);
  btn.classList.toggle('mv-listopts-btn--on', on);
  btn.title = on ? 'Sort & filter (active)' : 'Sort & filter';
}

/**
 * Take over new options; reloads the list when the request changes. Turning "Load all" on loads the rest of
 * the list (keeps the selection); turning it off keeps the loaded messages until the next reload.
 */
function _mvApplyListOpts(next) {
  const before = _mvListOptsQs(_mvOpts), wasAll = _mvOpts.loadAll;
  _mvOpts = { ..._mvOpts, ...next };
  _mvSaveSort();
  _mvSyncListOpts();
  if (_mvListOptsQs(_mvOpts) === before) {
    if (_mvOpts.loadAll && !wasAll && _mvAccountId && _mvMsgs.length < _mvTotal) _mvLoadList(_mvPage + 1);
    return;
  }
  _mvSelId = null;
  _mvExtSel = null;
  _mvCancelRead();
  _mvLoadList(0);
}

/** Open the folder of a message (from a conversation) with the message selected. */
function _mvShowInFolder(id, folder) {
  _mvSelectFolder(_mvAccountId, folder);
  _mvOpenMessage(id);
}

/**
 * Drag start of message / folder rows: the source rows dim (`mv-dragging`, removed on dragend) and
 * the drag image is a copy of the row at 50 % opacity — a multi-selection adds a count chip.
 */
function _mvDragStart(e, row, rows, count) {
  rows.forEach(r => r.classList.add('mv-dragging'));
  if (!e.dataTransfer?.setDragImage) return;
  const host = row.closest('.mailview-list, .mailview-folders');
  const img = document.createElement('div');
  img.className = `${host?.className || ''} mv-drag-image`;
  img.style.width = `${row.offsetWidth}px`;
  const copy = row.cloneNode(true);
  copy.classList.remove('mv-dragging');
  img.appendChild(copy);
  if (count > 1) img.insertAdjacentHTML('beforeend', `<span class="mv-drag-count">${count} messages</span>`);
  document.body.appendChild(img);
  const r = row.getBoundingClientRect();
  e.dataTransfer.setDragImage(img, Math.max(0, Math.min(e.clientX - r.left, r.width)), Math.max(0, Math.min(e.clientY - r.top, r.height)));
  setTimeout(() => img.remove(), 0);   // the browser has taken its snapshot
}

// ---- Wiring ----

// Tab hidden (app switch on a phone) or page left: the message being written goes to the drafts folder
document.addEventListener('visibilitychange', () => { if (document.hidden && _mvCompose) _mvSaveDraft(_mvCompose, { keepalive: true }); });
globalThis.addEventListener?.('pagehide', () => { if (_mvCompose) _mvSaveDraft(_mvCompose, { keepalive: true }); });

document.addEventListener('DOMContentLoaded', () => {
  const view = document.getElementById('mailView');
  if (!view) return;
  const folders = document.getElementById('mailViewFolders');
  const list    = document.getElementById('mailViewList');
  const reader  = document.getElementById('mailViewReader');
  const search  = document.getElementById('mailViewSearch');

  folders.addEventListener('mouseover', e => {
    const head = e.target.closest('.mv-account-head');
    if (head) _mvLoadMailboxSize(head.dataset.mvAccount);
  });
  document.getElementById('mailViewClose').addEventListener('click', closeMailView);
  // Refresh: only the mail view (the page behind it is left alone)
  document.getElementById('mailViewRefresh').addEventListener('click', () => _mvRefresh());
  document.getElementById('mailViewCompose').addEventListener('click', () => _mvOpenCompose('new'));
  document.getElementById('mailViewSettings').addEventListener('click', () => openSettingsDialog('mail-accounts'));
  document.getElementById('mailViewFoldersBtn').addEventListener('click', () => _mvSetPane('folders'));

  // Column resizing (drag the right edge of the folder / list column)
  const body = view.querySelector('.mailview-body');
  let resize = null;   // { which, startX, start: { folders, list }, handle }
  body.addEventListener('pointerdown', e => {
    const handle = e.target.closest('[data-mv-resize]');
    if (!handle || e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    resize = { which: handle.dataset.mvResize, startX: e.clientX, start: _mvClampWidths(_mvWidths, body.clientWidth), handle };
    handle.classList.add('mv-resizing');
    view.classList.add('mv-col-resizing');
  });
  body.addEventListener('pointermove', e => {
    if (!resize) return;
    const dx = e.clientX - resize.startX;
    const next = { ...resize.start };
    if (resize.which === 'folders') {
      next.folders = resize.start.folders + dx;
      // Widening the folders squeezes the list before the reader drops below half
      next.list = Math.min(resize.start.list, Math.floor(body.clientWidth / 2) - Math.max(_MV_MIN_W.folders, next.folders));
    } else {
      next.list = resize.start.list + dx;
    }
    _mvWidths = _mvClampWidths(next, body.clientWidth);
    _mvApplyWidths();
  });
  const endResize = () => {
    if (!resize) return;
    resize.handle.classList.remove('mv-resizing');
    view.classList.remove('mv-col-resizing');
    resize = null;
    _mvSaveWidths();
  };
  body.addEventListener('pointerup', endResize);
  body.addEventListener('pointercancel', endResize);
  body.addEventListener('dblclick', e => {
    if (!e.target.closest('[data-mv-resize]')) return;
    _mvWidths = { ..._MV_DEFAULT_W };
    _mvSaveWidths();
    _mvApplyWidths();
  });
  window.addEventListener('resize', () => { if (_mvIsOpen()) _mvApplyWidths(); });

  let searchTimer = null;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      _mvQuery = search.value.trim();
      _mvSelId = null;
      _mvLoadList(0);
    }, 300);
  });
  search.addEventListener('keydown', e => {
    if (e.key === 'Escape' && search.value) {
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      _mvQuery = '';
      _mvLoadList(0);
    }
  });

  // Sort / filter popup next to the search field
  const optsBtn = document.getElementById('mailViewListOpts');
  const optsPop = document.getElementById('mailViewListOptsPop');
  optsBtn.addEventListener('click', e => { e.stopPropagation(); _mvToggleListOpts(); });
  optsPop.addEventListener('change', () => _mvApplyListOpts(_mvReadListOpts(optsPop)));
  // Conversations right in the list toolbar: group on / off, expand / collapse all
  document.getElementById('mailViewThreads').addEventListener('click', () => _mvApplyListOpts({ threads: !_mvOpts.threads }));
  document.getElementById('mailViewThreadsAll').addEventListener('click', _mvToggleAllThreads);
  optsPop.querySelector('[data-mv-opts-reset]').addEventListener('click', () => {
    _mvApplyListOpts({ sort: 'date', range: '', from: '', to: '', attachments: false, duplicates: false, unread: false, loadAll: false });
  });
  document.addEventListener('pointerdown', e => {
    if (!optsPop.hidden && !e.target.closest('#mailViewListOptsPop, #mailViewListOpts')) _mvToggleListOpts(false);
  }, true);
  _mvSyncListOpts();

  // Folder tree
  folders.addEventListener('click', e => {
    if (e.target.closest('.mv-inline-input')) return;
    if (e.target.closest('[data-mv-settings]')) { openSettingsDialog('mail-accounts'); return; }
    const toggle = e.target.closest('[data-mv-toggle]');
    if (toggle && !toggle.classList.contains('mv-twisty-none')) { e.stopPropagation(); _mvToggleCollapsed(toggle.dataset.mvToggle); return; }
    const more = e.target.closest('[data-mv-account-menu]');
    if (more) { e.stopPropagation(); _mvAccountMenu(e, more.dataset.mvAccountMenu); return; }
    const showHidden = e.target.closest('[data-mv-hidden-toggle]');
    if (showHidden) {
      const acc = showHidden.dataset.mvHiddenToggle;
      if (_mvShowHidden.has(acc)) _mvShowHidden.delete(acc); else _mvShowHidden.add(acc);
      _mvRenderTree();
      return;
    }
    const head = e.target.closest('[data-mv-account]');
    if (head) { _mvToggleCollapsed(`${head.dataset.mvAccount}\n`); return; }
    const row = e.target.closest('.mv-folder[data-mv-folder]');
    if (!row) return;
    if (row.classList.contains('mv-noselect')) { _mvToggleCollapsed(`${row.dataset.mvAcc}\n${row.dataset.mvFolder}`); return; }
    _mvSelectFolder(row.dataset.mvAcc, row.dataset.mvFolder);
  });
  folders.addEventListener('contextmenu', e => {
    const row = e.target.closest('.mv-folder[data-mv-folder]');
    const head = e.target.closest('[data-mv-account]');
    if (!row && !head) return;
    e.preventDefault();
    e.stopPropagation();
    if (row) _mvFolderMenu(e, row.dataset.mvAcc, row.dataset.mvFolder);
    else _mvAccountMenu(e, head.dataset.mvAccount);
  });

  // Drag messages / folders onto folders
  let dragData = null;
  list.addEventListener('dragstart', e => {
    const ext = e.target.closest('[data-mv-ext-uid]');
    if (ext) {   // message of another folder (open conversation): moves with its replies
      dragData = { kind: 'ext', accountId: _mvAccountId, folder: ext.dataset.mvExtFolder, items: [{ id: ext.dataset.mvExtUid, folder: ext.dataset.mvExtFolder }] };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ext.querySelector('.card-text')?.textContent || '');
      _mvDragStart(e, ext, [ext], 1);
      return;
    }
    const row = e.target.closest('[data-mv-msg]');
    if (!row) return;
    const id = row.dataset.mvMsg;
    // Dragging a row of a multi-selection moves the whole selection (a collapsed conversation: all its messages)
    const ids = _mvChecked.size > 1 && _mvChecked.has(id) ? _mvSelectedIds() : _mvRowIds(id);
    dragData = { kind: 'msg', accountId: _mvAccountId, folder: _mvFolder, ids };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', row.querySelector('.card-text')?.textContent || '');
    const idSet = new Set(ids);
    const rows = [...list.querySelectorAll('[data-mv-msg]')].filter(r => idSet.has(r.dataset.mvMsg));
    _mvDragStart(e, row, rows.includes(row) ? rows : [row, ...rows], ids.length);
  });
  folders.addEventListener('dragstart', e => {
    const row = e.target.closest('.mv-folder[draggable="true"]');
    if (!row) return;
    dragData = { kind: 'folder', accountId: row.dataset.mvAcc, path: row.dataset.mvFolder };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', row.dataset.mvFolder);
    _mvDragStart(e, row, [row], 1);
  });
  document.addEventListener('dragend', () => {
    dragData = null;
    document.querySelectorAll('.mv-dragging').forEach(el => el.classList.remove('mv-dragging'));
    folders.querySelectorAll('.mv-drop-target').forEach(el => el.classList.remove('mv-drop-target'));
  });
  const dropTarget = e => {
    if (!dragData) return null;
    const row = e.target.closest('.mv-folder[data-mv-folder], [data-mv-account]');
    if (!row) return null;
    const accountId = row.dataset.mvAcc || row.dataset.mvAccount;
    const path = row.dataset.mvFolder ?? '';
    if (accountId !== dragData.accountId) return null;
    if (dragData.kind === 'msg' || dragData.kind === 'ext') return path && path !== dragData.folder && !row.classList.contains('mv-noselect') ? { row, path } : null;
    const delim = _mvDelimiter(accountId, dragData.path);
    if (path === dragData.path || path.startsWith(dragData.path + delim) || path === _mvParentPath({ path: dragData.path, delimiter: delim })) return null;
    return { row, path };
  };
  folders.addEventListener('dragover', e => {
    const t = dropTarget(e);
    folders.querySelectorAll('.mv-drop-target').forEach(el => { if (el !== t?.row) el.classList.remove('mv-drop-target'); });
    if (!t) return;
    e.preventDefault();
    t.row.classList.add('mv-drop-target');
  });
  folders.addEventListener('drop', e => {
    const t = dropTarget(e);
    if (!t) return;
    e.preventDefault();
    const d = dragData;
    dragData = null;
    t.row.classList.remove('mv-drop-target');
    if (d.kind === 'ext') _mvMoveItems(d.items, t.path);
    else if (d.kind === 'msg') _mvMoveMessages(d.ids, t.path, d.accountId, d.folder);
    else _mvMoveFolder(d.accountId, d.path, t.path);
  });

  // Message list
  list.addEventListener('click', e => {
    if (e.target.closest('[data-mv-more]')) { _mvLoadList(_mvPage + 1); return; }
    if (e.target.closest('[data-mv-all]'))  { _mvApplyListOpts({ loadAll: true }); return; }
    const chev = e.target.closest('[data-mv-tchev]');
    if (chev) { _mvToggleThread(chev.dataset.mvTchev); return; }
    const ext = e.target.closest('[data-mv-ext-uid]');
    if (ext) { _mvOpenMessage(ext.dataset.mvExtUid, ext.dataset.mvExtFolder); return; }
    const row = e.target.closest('[data-mv-msg]');
    // A conversation's row is its first message: a click opens it; only the chevron expands / collapses
    if (row) _mvClickMessage(e, row.dataset.mvMsg);
  });
  _mvWireSwipe(list);
  // Shift+click must not select text
  list.addEventListener('mousedown', e => { if (e.shiftKey && e.target.closest('[data-mv-msg]')) e.preventDefault(); });
  list.addEventListener('contextmenu', e => {
    const conv = e.target.closest('.mv-thread:not(.mv-thread--open)');
    const group = conv ? _mvThreadOwnIds(conv.dataset.mvThread) : [];
    if (group.length) {   // collapsed conversation: acts on all its messages here
      e.preventDefault();
      e.stopPropagation();
      _mvMessageMenu(e, conv.dataset.mvMsg || group[0], group);
      return;
    }
    const ext = e.target.closest('[data-mv-ext-uid]');
    if (ext) {   // message of another folder: open it there or in the reader
      e.preventDefault();
      e.stopPropagation();
      const { mvExtUid: id, mvExtFolder: folder } = ext.dataset;
      openContextMenu(e, [
        { labelHtml: `<span class="ctx-icon">${SVGICONS.email()}</span>Open`, action: () => _mvOpenMessage(id, folder) },
        { labelHtml: `<span class="ctx-icon">${SVGICONS.folder()}</span>Show in folder`, action: () => _mvShowInFolder(id, folder) },
        { labelHtml: `<span class="ctx-icon">${SVGICONS.moveTo()}</span>Move to…`, action: () => _mvPickAndMoveItem(id, folder) },
      ]);
      return;
    }
    const row = e.target.closest('[data-mv-msg]');
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    _mvMessageMenu(e, row.dataset.mvMsg);
  });

  // Reader + compose
  reader.addEventListener('click', e => {
    const back = e.target.closest('[data-mv-back]');
    if (back) { _mvSetPane(back.dataset.mvBack); return; }
    const tnav = e.target.closest('[data-mv-tnav]');
    if (tnav) { _mvThreadStep(Number(tnav.dataset.mvTnav)); return; }
    if (e.target.closest('[data-mv-ttoggle]')) { _mvToggleThreadStrip(); return; }
    const topen = e.target.closest('[data-mv-topen]');
    if (topen) {
      const folder = topen.dataset.mvTfolder;
      const th = _mvThreadOf(topen.dataset.mvTopen, folder);
      if (folder !== _mvFolder && th && !_mvThreadOpen(th)) _mvSetThreadOpen(th.id, true);
      _mvOpenMessage(topen.dataset.mvTopen, folder);
      _mvScrollToRow({ id: topen.dataset.mvTopen, folder });
      return;
    }
    if (e.target.closest('[data-mv-showfolder]') && _mvMsg) { e.preventDefault(); _mvShowInFolder(_mvMsg.id, _mvMsg.folder); return; }
    const act = e.target.closest('[data-mv-act]');
    if (act && _mvMsg && _mvMsg.folder && _mvMsg.folder !== _mvFolder && ['unread', 'flag', 'move', 'delete'].includes(act.dataset.mvAct)) {
      _mvExtAction(act.dataset.mvAct, act);
      return;
    }
    if (act && _mvMsg) {
      const id = _mvMsg.id;
      if (act.dataset.mvAct === 'reply')    _mvOpenCompose('reply');
      if (act.dataset.mvAct === 'replyall') _mvOpenCompose('replyall');
      if (act.dataset.mvAct === 'forward')  _mvOpenCompose('forward');
      if (act.dataset.mvAct === 'unread')   _mvSetUnread([id], !_mvMsgs.find(m => m.id === id)?.unread);
      if (act.dataset.mvAct === 'flag')     _mvFlagMenuAt(act, [id]);
      if (act.dataset.mvAct === 'move')     _mvPickAndMoveMessages([id]);
      if (act.dataset.mvAct === 'delete')   _mvDeleteMessages([id]);
      if (act.dataset.mvAct === 'source')   _mvOpenSource();
      if (act.dataset.mvAct === 'format')   _mvToggleFormat();
      if (act.dataset.mvAct === 'theme')    _mvToggleLight();
      return;
    }
    const view = e.target.closest('[data-mv-att-view]');
    if (view && _mvMsg) { _mvOpenAttachment(_mvMsg.attachments[+view.dataset.mvAttView]); return; }
    const cal = e.target.closest('[data-mv-att-cal]');
    if (cal && _mvMsg) { _mailAddIcsToCalendar(_mvAccountId, _mvMsg.id, _mvMsg.folder || _mvFolder, _mvMsg, _mvMsg.attachments[+cal.dataset.mvAttCal]); return; }
    const dl = e.target.closest('[data-mv-att-dl]');
    if (dl && _mvMsg) { _mvDownloadAttachment(_mvMsg.attachments[+dl.dataset.mvAttDl]); return; }
    const toggle = e.target.closest('.dash-addr-toggle');
    if (toggle) {
      e.preventDefault();
      const rest = toggle.previousElementSibling;
      rest.hidden = !rest.hidden;
      rest.previousElementSibling.hidden = !rest.hidden;
      toggle.textContent = rest.hidden ? 'more' : 'less';
      return;
    }
    // Emoji picker: closes on any click outside it
    if (!e.target.closest('.mv-emoji-pop, [data-mv-emoji-toggle]')) _mvToggleEmojiPop(false);
    if (e.target.closest('[data-mv-emoji-toggle]')) { _mvToggleEmojiPop(); return; }
    const emTab = e.target.closest('[data-mv-emoji-tab]');
    if (emTab) { _mvEmojiTab = emTab.dataset.mvEmojiTab; _mvRenderEmojiPop(emTab.closest('.mv-emoji-pop')); return; }
    const em = e.target.closest('[data-mv-emoji]');
    if (em) { _mvInsertEmoji(em.dataset.mvEmoji); _mvToggleEmojiPop(e.shiftKey); return; }   // Shift+click keeps the picker open
    // Font / size / colour menus: close on any click outside them
    if (!e.target.closest('.mv-fmt-pop, [data-mv-fmt-toggle]')) _mvToggleFontPop(null);
    const fmtToggle = e.target.closest('[data-mv-fmt-toggle]');
    if (fmtToggle) { _mvToggleFontPop(fmtToggle.dataset.mvFmtToggle); return; }
    const fmt = e.target.closest('[data-mv-fmt]');
    if (fmt) { _mvApplyFont(fmt.dataset.mvFmt, fmt.dataset.value || null); _mvToggleFontPop(null); return; }
    const cmd = e.target.closest('[data-mv-cmd]');
    if (cmd) { _mvExecCmd(cmd.dataset.mvCmd); return; }
    if (e.target.closest('[data-mv-bcc]')) {
      reader.querySelectorAll('.mv-bcc').forEach(el => { el.hidden = false; });
      e.target.closest('[data-mv-bcc]').hidden = true;
      reader.querySelector('[name="bcc"]').focus();
      return;
    }
    if (e.target.closest('[data-mv-attach]')) { reader.querySelector('.mv-file-input').click(); return; }
    const unf = e.target.closest('[data-mv-unforward]');
    if (unf && _mvCompose?.forward) { _mvCompose.forward.atts.splice(+unf.dataset.mvUnforward, 1); _mvMarkDirty(); _mvRenderComposeFiles(); return; }
    const un = e.target.closest('[data-mv-unattach]');
    if (un && _mvCompose) { _mvCompose.files.splice(+un.dataset.mvUnattach, 1); _mvMarkDirty(); _mvRenderComposeFiles(); return; }
    const und = e.target.closest('[data-mv-undraft]');
    if (und && _mvCompose?.draft) { _mvCompose.draft.atts.splice(+und.dataset.mvUndraft, 1); _mvMarkDirty(); _mvRenderComposeFiles(); return; }
    const dc = e.target.closest('[data-mv-draft-continue]');
    if (dc) { e.preventDefault(); _mvResumeDraft(dc.dataset.account, dc.dataset.mvDraftContinue, dc.dataset.folder, dc.dataset.reply ? _mvMsg : null); return; }
    const dd = e.target.closest('[data-mv-draft-delete]');
    if (dd) { e.preventDefault(); _mvDeleteDraftFromHint(dd.dataset.account, dd.dataset.mvDraftDelete); return; }
    if (e.target.closest('[data-mv-discard]')) _mvDiscardCompose();
  });
  // Right-click on an address in the header: trust / untrust
  reader.addEventListener('contextmenu', e => {
    const a = e.target.closest('.mv-headers a[href^="mailto:"]');
    const addr = a && _mvMailtoAddr(a.getAttribute('href'));
    if (!addr) return;
    e.preventDefault();
    e.stopPropagation();
    _mvAddressMenu(e, addr, _mvMailtoDisplay(a.getAttribute('href')) || addr);
  });
  // Toolbar buttons must not steal the editor selection
  reader.addEventListener('mousedown', e => { if (e.target.closest('[data-mv-cmd], [data-mv-emoji-toggle], .mv-emoji-pop, [data-mv-fmt-toggle], .mv-fmt-pop')) e.preventDefault(); });

  // Folder picker
  const picker = document.getElementById('mailViewPicker');
  picker.addEventListener('click', e => {
    if (e.target === picker || e.target.closest('[data-mv-pick-cancel]')) { _mvClosePicker(null); return; }
    const item = e.target.closest('[data-mv-pick]');
    if (item) _mvClosePicker(item.dataset.mvPick);
  });
  picker.querySelector('.mv-picker-filter').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    picker.querySelectorAll('.mv-picker-item').forEach(el => {
      el.hidden = !!q && !el.dataset.mvPick.toLowerCase().includes(q);
    });
    picker.querySelectorAll('.ctx-separator').forEach(el => { el.hidden = !!q; });
  });
  picker.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _mvClosePicker(null); }
    if (e.key === 'Enter') {
      const first = [...picker.querySelectorAll('.mv-picker-item')].find(el => !el.hidden);
      if (first) { e.preventDefault(); _mvClosePicker(first.dataset.mvPick); }
    }
  });

  // Capture phase: runs before modal handlers, so a modal that closes itself on Escape
  // is still visible here and the view stays open
  _mvKeydown = e => {
    if (!_mvIsOpen()) return;
    // Leave keys to dialogs / menus stacked above the view
    if (document.querySelector('dialog[open]')) return;
    // Any modal above the view (card / inbox modal, confirm dialog, mail detail, attachment viewer)
    if ([...document.querySelectorAll('.modal-backdrop')].some(m => getComputedStyle(m).display !== 'none')) return;
    if (!picker.hidden) return;
    if (document.querySelector('#mailViewReader .mv-from-list:not([hidden])')) return;   // sender list handles its keys
    if (document.querySelector('#mailViewReader .mv-emoji-pop:not([hidden])')) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _mvToggleEmojiPop(false); }
      return;
    }
    if ([...document.querySelectorAll('.context-menu')].some(m => getComputedStyle(m).display !== 'none')) return;
    if (!optsPop.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); _mvToggleListOpts(false); optsBtn.focus(); }
      return;
    }
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) {
      if (e.key === 'Escape' && _mvCompose && e.target.closest('.mv-compose')) { e.preventDefault(); _mvDiscardCompose(); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a' && !_mvCompose && (_mvSelId || _mvChecked.size) && _mvMsgs.length) {
      e.preventDefault();
      _mvSelectAll();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z' && !_mvCompose && _mvUndo) {
      e.preventDefault();
      _mvUndoLast();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (_mvCompose) _mvDiscardCompose();
      else if (_mvChecked.size > 1) { _mvChecked = new Set(_mvSelId ? [_mvSelId] : []); _mvAnchor = _mvSelId; _mvRenderListSelection(); }
      else closeMailView();
    } else if (_mvCompose) {
      return;
    } else if ((e.key === 'Delete' || e.key === 'Backspace' || e.key === '#') && _mvSelectedIds().length) { e.preventDefault(); _mvDeleteMessages(_mvSelectedIds()); }
    else if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); _mvMoveSelection(1); }
    else if (e.key === 'ArrowUp'   || e.key === 'k') { e.preventDefault(); _mvMoveSelection(-1); }
    else if (e.key === 'Home') { e.preventDefault(); _mvJumpSelection('first'); }
    else if (e.key === 'End')  { e.preventDefault(); _mvJumpSelection('last'); }
    else if (e.key === 'ArrowRight' && _mvOpts.threads) { e.preventDefault(); _mvExpandCurrent(true); }
    else if (e.key === 'ArrowLeft'  && _mvOpts.threads) { e.preventDefault(); _mvExpandCurrent(false); }
    else if (e.key === ']' && _mvMsg) _mvThreadStep(1);
    else if (e.key === '[' && _mvMsg) _mvThreadStep(-1);
    else if (e.key === 'r' && _mvMsg) _mvOpenCompose('reply');
    else if (e.key === 'a' && _mvMsg) _mvOpenCompose('replyall');
    else if (e.key === 'f' && _mvMsg) _mvOpenCompose('forward');
    else if (e.key === 'c') _mvOpenCompose('new');
    else if (e.key === 'u' && _mvSelectedIds().length) {
      const ids = _mvSelectedIds();
      _mvSetUnread(ids, !_mvMsgs.find(m => m.id === ids[0])?.unread);
    }
    else if (e.key === 's' && _mvSelectedIds().length) _mvToggleFlag(_mvSelectedIds());
    else if (e.key === '/') { e.preventDefault(); _mvSetPane('list'); search.focus(); }
  };
  window.addEventListener('keydown', _mvKeydown, true);

  // System switches between light and dark: the open mail follows (and the background button comes / goes)
  try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (_mvIsOpen()) _mvRerenderBody(); }); } catch { /* ignore */ }

  window.addEventListener('popstate', () => {
    if (!_isOverlayHostPage()) return;
    if (!_mvParseUrl(window.location.search)) { _mvPushed = false; if (_mvIsOpen()) _mvHide(); return; }
    _mvInitFromUrl();
  });
});
