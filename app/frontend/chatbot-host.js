// Chat bot host (features/chatbot): configures the shared chat widget (chatbot repo, served by the chatbot service as
// /api/chat/widget.js + widget.css, loaded right after this file) for the Kanban app — window.ChatbotHost.
// Look: the widget's --chat-* tokens are mapped to the app's in styles/chatbot.css; the panel gets the app's
// .panel / .panel-hdr classes, so skins apply. Without CHATBOT_URL the service files answer 404 → no widget.
(function () {
  const $ = id => document.getElementById(id);
  const shown = el => !!el && el.style.display !== 'none' && el.offsetParent !== null;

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

  /** Open note page (notes module) as "folder/…/title", or ''. */
  function openNote() {
    const nm = window._notesModule;
    const id = nm?.getOpenNoteId?.();
    if (!id || !shown($('noteModal'))) return '';
    const ns = nm.getNotesState?.() || {};
    const page = nm.findNotePage?.(id, ns.items || ns.pages || []);
    return page ? `${page.title || id} (${id})` : id;
  }

  /** What is open: Today or a board, plus open card / note and the calendar / mail overlay. */
  function viewContext() {
    const board = typeof BOARD_NAME !== 'undefined' ? BOARD_NAME : null;
    const isBoard = typeof ROUTE !== 'undefined' && ROUTE === 'board';
    const ctx = { view: isBoard ? 'board' : 'today', area: isBoard ? 'Board' : 'Today' };
    if (shown($('calView'))) ctx.area += ' › Calendar';
    else if (shown($('mailView'))) ctx.area += ' › Mail';
    if (board) ctx.board = board;
    const card = openCard();
    if (card) ctx.record = { type: 'card', ...card };
    const note = openNote();
    if (note) ctx.note = note;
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
  function onAiActivity() {
    if (typeof ROUTE !== 'undefined' && ROUTE === 'board') {
      if (typeof checkForUpdates === 'function') checkForUpdates();
      window._notesModule?.loadNotes?.();
    } else if (typeof loadToday === 'function') {
      loadToday({ quiet: true });
    }
  }

  // Not logged in (login dialog shown): no chat — body.kb-chat-hidden hides bubble and panel (styles/chatbot.css)
  function syncLoginState() {
    const login = $('loginBackdrop');
    document.body.classList.toggle('kb-chat-hidden', !!login && login.style.display !== 'none');
  }
  const loginEl = $('loginBackdrop');
  if (loginEl) new MutationObserver(syncLoginState).observe(loginEl, { attributes: true, attributeFilter: ['style'] });
  syncLoginState();

  // Links from the chat to a card / note of the open board only change the hash — open it like a deep link
  window.addEventListener('hashchange', () => {
    if (/^#(card|note):/.test(location.hash) && typeof handleUrlHash === 'function') handleUrlHash();
  });

  window.ChatbotHost = {
    apiBase: '/api/',          // the fetch interceptor (state.js) adds BASE_PATH
    storagePrefix: 'kb_chat',
    lang: 'en',
    brandHtml: 'Assistant',
    classes: { panel: 'panel', header: 'panel-hdr', title: 'panel-hdr-title' },
    settingsPath: 'Settings › Chat bot',
    composeDir: 'kanban',
    appUrl: () => location.origin + (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '') + '/',
    viewContext,
    idPattern: /\bid-[0-9a-f]{12}\b/,
    lookupIds,
    idTypeLabels: { card: 'Card' },
    onAiActivity,
    confirm: msg => (typeof showConfirm === 'function' ? showConfirm(msg, { okLabel: 'Cancel request', cancelLabel: 'Keep waiting', danger: true }) : Promise.resolve(window.confirm(msg))),
    dock: {
      minViewport: 1280,
      reserve: 640,
      extraReserve: () => $('notesSidebar')?.offsetWidth || 0,
    },
  };
})();

// ---- Settings → Chat bot (section #chatbotSection in index.html; loaded by applySettingsScope in settings.js) ----
// The config lives in the chatbot service (GET / PUT /api/chat/config); diagnosis POST /api/chat/config/test.
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let _loaded = false;

  function showResult(html, ok) {
    const el = $('chatbotResult');
    el.innerHTML = html;
    el.className = 'settings-webdav-result chatbot-checks' + (ok === false ? ' settings-webdav-result--err' : ok ? ' settings-webdav-result--ok' : '');
    el.style.display = html ? '' : 'none';
  }

  /** Diagnosis stages (container / proxy / Claude / MCP) with the service's hints. */
  function renderChecks(d) {
    const icon = ok => (ok === true ? '✓' : ok === false ? '✗' : '–');
    const rows = (d.checks || []).map(c => `
      <div class="chatbot-check chatbot-check--${c.ok === true ? 'ok' : c.ok === false ? 'err' : 'na'}" data-testid="chatbot-check-${esc(c.key)}">
        <span class="chatbot-check-icon">${icon(c.ok)}</span>
        <span class="chatbot-check-label">${esc(c.label)}</span>
        <span class="chatbot-check-detail">${esc(c.detail || '')}</span>
        ${c.ok === false && c.hint && window.cvChatHintHtml ? `<div class="chatbot-check-hint">${window.cvChatHintHtml(c.hint)}</div>` : ''}
      </div>`).join('');
    return (d.ok ? '' : `<div class="chatbot-check-msg">${esc(d.message || 'Not reachable.')}</div>`) + rows;
  }

  async function loadPrompt() {
    try {
      const r = await fetch('/api/chat/system-prompt?app_url=' + encodeURIComponent(location.origin + (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '') + '/'));
      if (!r.ok) return;
      const d = await r.json();
      let text = d.template || '';
      for (const [k, v] of Object.entries(d.values || {})) text = text.split('{{' + k + '}}').join(v);
      $('chatbotPrompt').value = text;
      $('chatbotPromptInfo').textContent = `(${(d.chars || text.length).toLocaleString('en-GB')} characters, sent with the first message of a session)`;
    } catch (_) { /* service down: the fold stays empty */ }
  }

  async function loadChatbotSettings() {
    const unavailable = $('chatbotUnavailable');
    const fields = $('chatbotFields');
    if (!unavailable) return;
    showResult('');
    try {
      const r = await fetch('/api/chat/config');
      if (!r.ok) {
        const detail = (await r.json().catch(() => ({}))).detail;
        unavailable.textContent = r.status === 503 && /CHATBOT_URL/.test(detail || '')
          ? 'Not set up: set CHATBOT_URL (and the chatbot service) in .env / docker-compose — see docs/configuration.md.'
          : `The chatbot service does not answer (HTTP ${r.status}). Start it: docker compose up -d chatbot`;
        unavailable.style.display = '';
        fields.style.display = 'none';
        _loaded = false;
        return;
      }
      const cfg = await r.json();
      unavailable.style.display = 'none';
      fields.style.display = '';
      $('chatbotEnabled').checked = cfg.enabled !== false;
      $('chatbotProxy').value = cfg.proxy || '';
      $('chatbotProxy').placeholder = cfg.default_proxy || '';
      $('chatbotTimeout').value = cfg.timeout || '';
      $('chatbotTimeout').min = cfg.timeout_min || 90;
      $('chatbotTimeout').max = cfg.timeout_max || 600;
      $('chatbotTimeout').placeholder = cfg.timeout_default || 180;
      $('chatbotMcpUrl').value = cfg.mcp_url || '';
      $('chatbotMcpUrl').placeholder = cfg.default_mcp_url || 'http://127.0.0.1:<port>/api/mcp';
      _loaded = true;
      loadPrompt();
    } catch (_) {
      unavailable.textContent = 'The chatbot service is not reachable.';
      unavailable.style.display = '';
      fields.style.display = 'none';
    }
  }
  window.loadChatbotSettings = loadChatbotSettings;

  $('chatbotSaveBtn')?.addEventListener('click', async () => {
    if (!_loaded) return;   // never overwrite the service's config with unknown form values
    const timeout = $('chatbotTimeout').value.trim();
    const body = {
      enabled: $('chatbotEnabled').checked,
      proxy: $('chatbotProxy').value.trim(),
      mcp_url: $('chatbotMcpUrl').value.trim(),
      ...(timeout ? { timeout: Number(timeout) } : {}),
    };
    try {
      const r = await fetch('/api/chat/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showResult(`✗ ${esc(d.detail || d.error || 'HTTP ' + r.status)}`, false); return; }
      showResult('');
      window.cvChatSetEnabled?.(d.enabled !== false);
      if (typeof flashIndicator === 'function') flashIndicator(`${window.ICONS?.done || ''} saved`);
      loadPrompt();
    } catch (_) { showResult('✗ Connection error', false); }
  });

  $('chatbotTestBtn')?.addEventListener('click', async () => {
    const btn = $('chatbotTestBtn');
    btn.disabled = true;
    showResult('Checking …');
    try {
      const proxy = $('chatbotProxy').value.trim();
      const r = await fetch('/api/chat/config/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) showResult(`✗ ${esc(d.detail || d.error || 'HTTP ' + r.status)}`, false);
      else { showResult(renderChecks(d), d.ok); window.cvChatCheckReachable?.(true); }
    } catch (_) { showResult('✗ Connection error', false); }
    btn.disabled = false;
  });
})();
