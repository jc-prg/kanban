// Chat bot host (features/chatbot): configures the shared chat widget (chatbot repo, served by the chatbot service as
// /api/chat/widget.js + widget.css, loaded right after this file) for the Kanban app — window.ChatbotHost.
// Look: the widget's --chat-* tokens are mapped to the app's in styles/chatbot.css; the panel gets the app's
// .panel / .panel-hdr classes, so skins apply. Without CHATBOT_URL the service files answer 404 → no widget.
// Generic page-state handling (login / modal / settings → body.cv-chat-host-*, chat links via hashchange) is done by
// the widget from the options below; the settings form comes from the service too (/api/chat/settings.js).
(function () {
  const $ = id => document.getElementById(id);
  // Visible: not display:none and laid out (getClientRects — offsetParent is null for the fixed dialog backdrops)
  const shown = el => !!el && el.style.display !== 'none' && el.getClientRects().length > 0;

  // Last card shown in the read-only card info dialog (openCardInfo, cards.js) — the dialog has no id of its own
  let _infoCard = null;
  if (typeof window.openCardInfo === 'function') {
    const orig = window.openCardInfo;
    window.openCardInfo = function (card, opts) { _infoCard = card || null; return orig.apply(this, arguments); };
  }

  /** Open card: edit modal (editCardId, cards.js) or the info dialog. */
  function openCard() {
    if (shown($('modal')) && typeof modalMode !== 'undefined' && modalMode === 'edit' && editCardId) {
      return { id: editCardId, title: ($('cardText')?.value || '').trim() };
    }
    if (shown($('cardInfoBackdrop')) && _infoCard?.id) return { id: _infoCard.id, title: _infoCard.text || '' };
    return null;
  }

  /** Open note page (notes module): { id, title } or null. */
  function openNote() {
    const nm = window._notesModule;
    const id = nm?.getOpenNoteId?.();
    if (!id || !shown($('noteModal'))) return null;
    const ns = nm.getNotesState?.() || {};
    const page = nm.findNotePage?.(id, ns.items || ns.pages || []);
    return { id, title: page?.title || '' };
  }

  const MAX_SELECTED = 30;   // uids listed of a multi-selection (the service caps each detail at 400 chars)

  /** Mail view (mailViewContext, mailview.js): open message → record { type: 'mail', id: uid, title: subject };
   *  account (only with several accounts), folder and marked uids → details (service: free-form parts of [View: …]). */
  function addMailContext(ctx) {
    const mv = typeof mailViewContext === 'function' ? mailViewContext() : null;
    if (!mv) return;
    const details = [];
    if (mv.account) details.push(`mail account ${mv.account.label} (id ${mv.account.id})`);
    details.push(`mail folder ${mv.folder}`);
    if (mv.message) {
      ctx.record = { type: 'mail', id: mv.message.uid, title: mv.message.subject };
      if (mv.message.folder !== mv.folder) details.push(`open mail in folder ${mv.message.folder}`);
    }
    if (mv.selected?.length > 1) {
      const n = mv.selected.length;
      const more = n > MAX_SELECTED ? ` … (+${n - MAX_SELECTED})` : '';
      details.push(`${n} mails selected, uids ${mv.selected.slice(0, MAX_SELECTED).join(',')}${more}`);
    }
    ctx.details = details;
  }

  /** Account part of a mail / event: only with several accounts of that kind (else the tools take the only one). */
  function accountDetail(kind, list, id) {
    if (!id || !Array.isArray(list) || list.length < 2) return null;
    const label = list.find(a => a.accountId === id)?.label || id;
    return `${kind} account ${label} (id ${id})`;
  }

  /** Item of Today's detail dialog or the event edit dialog (dashboardOpenItem, dashboard.js) → record / note,
   *  board, details (account, folder, start) and the item's deep link where it has one. */
  function addItemContext(ctx, item, base) {
    const details = ctx.details || [];
    const onBoard = () => {
      if (!ctx.board) ctx.board = item.board;
      else if (item.board && item.board !== ctx.board) details.push(`${item.type} on board ${item.board}`);
    };
    if (item.type === 'card') {
      ctx.record = { type: 'card', id: item.id, title: item.title };
      onBoard();
      ctx.url = `${base}/board/${encodeURIComponent(item.board)}#card:${item.id}`;
    } else if (item.type === 'note') {
      ctx.note = item.title ? `${item.title} (${item.id})` : item.id;
      onBoard();
      ctx.url = `${base}/board/${encodeURIComponent(item.board)}#note:${item.id}`;
    } else if (item.type === 'mail') {
      ctx.record = { type: 'mail', id: item.id, title: item.title };
      const acc = accountDetail('mail', typeof _mailAccountsMeta !== 'undefined' ? _mailAccountsMeta : [], item.accountId);
      if (acc) details.push(acc);
      if (item.folder) details.push(`mail folder ${item.folder}`);
      if (item.messageId) ctx.url = `${base}/today?${new URLSearchParams({ mail: item.accountId, folder: item.folder || 'INBOX', mid: item.messageId })}`;
    } else if (item.type === 'event') {
      ctx.record = { type: 'event', id: item.id, title: item.title };
      const acc = accountDetail('calendar', typeof _calAccountsMeta !== 'undefined' ? _calAccountsMeta : [], item.accountId);
      if (acc) details.push(acc);
      if (item.start) details.push(`event start ${item.start}`);
      if (item.editing) details.push(item.scope === 'series' ? 'editing the entire series' : item.scope === 'occurrence' ? 'editing this occurrence' : 'editing the event');
    }
    if (details.length) ctx.details = details;
  }

  /** What is open: Today or a board, the calendar / mail overlay, the open item (topmost first: event edit dialog,
   *  card edit / info dialog, note page, Today's detail dialog — card / note / mail / event —, the mail view's mail)
   *  and the URL (deep link of the open card / note / mail, else the page). */
  function viewContext() {
    const board = typeof BOARD_NAME !== 'undefined' ? BOARD_NAME : null;
    const isBoard = typeof ROUTE !== 'undefined' && ROUTE === 'board';
    const ctx = { view: isBoard ? 'board' : 'today', area: isBoard ? 'Board' : 'Today' };
    if (shown($('calView'))) ctx.area += ' › Calendar';
    else if (shown($('mailView'))) ctx.area += ' › Mail';
    if (board) ctx.board = board;
    const base = location.origin + (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '');
    const item = typeof dashboardOpenItem === 'function' ? dashboardOpenItem() : null;
    const card = item?.editing ? null : openCard();
    const note = item?.editing ? null : openNote();
    if (note) ctx.note = note.title ? `${note.title} (${note.id})` : note.id;
    if (item?.editing) addItemContext(ctx, item, base);
    else if (card) {
      ctx.record = { type: 'card', ...card };
      if (board) ctx.url = `${base}/board/${encodeURIComponent(board)}#card:${card.id}`;
    } else if (note) {
      if (board) ctx.url = `${base}/board/${encodeURIComponent(board)}#note:${note.id}`;
    } else if (item) addItemContext(ctx, item, base);
    else if (shown($('mailView'))) addMailContext(ctx);
    if (!ctx.url) ctx.url = location.href;
    return ctx;
  }

  /** Card ids in answers (id-…) on the open board → links to the card. */
  async function lookupIds(ids) {
    const out = {};
    if (typeof state === 'undefined' || !BOARD_NAME) return out;
    for (const col of state.columns || []) {
      for (const c of col.cards || []) {
        if (ids.includes(c.id)) out[c.id] = { type: 'card', label: c.text || c.id, route: `${BASE_PATH}/board/${encodeURIComponent(BOARD_NAME)}#card:${c.id}` };
      }
    }
    return out;
  }

  /** The AI may have changed cards / notes: pull them now instead of waiting for the next poll. */
  async function onAiActivity() {
    const notes = async () => {
      try { await window._notesModule?.loadNotes?.(); await window._notesModule?.refreshOpenNote?.(); } catch { /* keep the view */ }
    };
    if (typeof ROUTE !== 'undefined' && ROUTE === 'board') {
      await Promise.all([
        typeof checkForUpdates === 'function' ? checkForUpdates() : null,
        notes(),
      ]);
    } else {
      if (typeof loadToday === 'function') loadToday({ quiet: true });
      if (typeof checkForUpdates === 'function') await checkForUpdates();   // board of an open card dialog
      if (window._notesModule?.getOpenNoteId?.()) await notes();
    }
    if (typeof refreshOpenCard === 'function') refreshOpenCard();
  }

  window.ChatbotHost = {
    apiBase: '/api/',          // the fetch interceptor (state.js) adds BASE_PATH
    storagePrefix: 'kb_chat',
    lang: 'en',
    brandHtml: 'Assistant',
    classes: { panel: 'panel', header: 'panel-hdr', title: 'panel-hdr-title' },
    settingsPath: 'Settings › Chat bot',
    // Burger menu "Chatbot settings": global settings dialog, section Chat bot
    openSettings: () => {
      if (typeof window.openSettingsDialog !== 'function') return false;
      window.openSettingsDialog('chatbotSection');
      return true;
    },
    composeDir: 'kanban',
    appUrl: () => location.origin + (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '') + '/',
    viewContext,
    idPattern: /\bid-[0-9a-z]{6,16}\b/,   // card ids: id-<12 hex>, older ones id-<base36>
    lookupIds,
    idTypeLabels: { card: 'Card' },
    onAiActivity,
    confirm: (msg, opts) => (typeof showConfirm === 'function' ? showConfirm(msg, { okLabel: 'Cancel request', cancelLabel: 'Keep waiting', danger: true, ...opts }) : Promise.resolve(window.confirm(msg))),
    // Page state → body classes (widget hostSync; rules in the widget CSS + styles/chatbot.css):
    // login / 2FA shown → cv-chat-host-hidden (no chat); any modal except the confirm dialog (which the chat itself
    // uses) → cv-chat-host-modal (no chat on phones); settings shown → cv-chat-host-overlap (settings above the chat)
    hideWhenVisible: ['#loginBackdrop', '#twoFactorBackdrop'],
    modalSelector: '.modal-backdrop',
    modalExclude: '#dialogBackdrop',
    overlapWhenVisible: ['#settingsBackdrop'],
    // Links from the chat to a card / note of the open board only change the hash — open it like a deep link
    onLinkHash: { pattern: /^#(card|note):/, handler: () => { if (typeof handleUrlHash === 'function') handleUrlHash(); } },
    dock: {
      minViewport: 1280,
      reserve: 640,
      maxFraction: 1 / 3,   // the docked column takes at most a third of the window width
      extraReserve: () => $('notesSidebar')?.offsetWidth || 0,
    },
  };

  // The docked column starts below the app header: its bottom edge → --kb-header-h (styles/chatbot.css →
  // --chat-dock-top). The header's height changes with the viewport / safe area / wrapping, so it is observed.
  const header = document.querySelector('body > header');
  function syncHeaderHeight() {
    const h = header && header.getClientRects().length ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 0;
    document.documentElement.style.setProperty('--kb-header-h', h + 'px');
  }
  if (header) {
    if (typeof ResizeObserver === 'function') new ResizeObserver(syncHeaderHeight).observe(header);
    window.addEventListener('resize', syncHeaderHeight);
  }
  syncHeaderHeight();
})();

// ---- Settings → Chat bot (section #chatbotSection in index.html; loaded by applySettingsScope in settings.js) ----
// The form comes from the chatbot service (/api/chat/settings.js → window.cvChatSettings, chatbot repo
// widget/chat-settings.js) and keeps the ids / test ids chatbot…; the config lives in the service. Here only the
// mount with the app's classes and texts.
(function () {
  const $ = id => document.getElementById(id);
  const base = () => (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '');
  const NOT_SET_UP = 'Not set up: set CHATBOT_URL (and the chatbot service) in .env / docker-compose — see docs/configuration.md.';
  let form = null;

  window.loadChatbotSettings = function loadChatbotSettings() {
    const host = $('chatbotMount');
    if (!host) return;
    // No form script: CHATBOT_URL empty (the service files are 404) or the service was down while the page loaded
    if (!window.cvChatSettings) {
      host.innerHTML = '<p class="settings-item-desc" id="chatbotUnavailable" data-testid="chatbot-unavailable"></p>';
      $('chatbotUnavailable').textContent = NOT_SET_UP;
      return;
    }
    form = form || window.cvChatSettings.mount(host, {
      lang: 'en',
      idPrefix: 'chatbot',
      testIdPrefix: 'chatbot',
      classes: {
        item: 'settings-item', itemInfo: 'settings-item-info', itemLabel: 'settings-item-label', itemDesc: 'settings-item-desc',
        toggle: 'settings-toggle', toggleTrack: 'settings-toggle-track', fieldRow: 'settings-field-row', fieldLabel: 'settings-field-label',
        input: 'new-board-input', btn: 'btn', btnPrimary: 'btn btn-accent', hint: 'settings-hint', actions: 'settings-webdav-actions',
        result: 'settings-webdav-result', resultOk: 'settings-webdav-result--ok', resultErr: 'settings-webdav-result--err',
        fold: 'api-doc-endpoint api-doc-fold', foldSummary: 'settings-item-label', unavailable: 'settings-item-desc',
      },
      strings: {
        enableDesc: 'Assistant at the bottom right: works with your boards, cards, notes and stickies through the app\'s MCP tools (shared chatbot service). Pick the model backends below.',
        toolsDesc: 'Let Ollama call the MCP server\'s tools (incl. the Kanban upstream).',
      },
      unavailableText: (status, detail) => (status === 503 && /CHATBOT_URL/.test(detail) ? NOT_SET_UP : null),
      appUrl: () => location.origin + base() + '/',
      exportHref: base() + '/api/chat/export',
      onSaved: () => { if (typeof flashIndicator === 'function') flashIndicator(`${window.ICONS?.done || ''} saved`); },
    });
    form.load();
  };
})();
