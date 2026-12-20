// Chat bot host (features/chatbot): configures the shared chat widget (chatbot repo, served by the chatbot service as
// /api/chat/widget.js + widget.css, loaded right after this file) for the Kanban app — window.ChatbotHost.
// Look: the widget's --chat-* tokens are mapped to the app's in styles/chatbot.css; the panel gets the app's
// .panel / .panel-hdr classes, so skins apply. Without CHATBOT_URL the service files answer 404 → no widget.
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

  /** What is open: Today or a board, open card / note (id + title), the calendar / mail overlay and the URL. */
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
    if (note) ctx.note = note.title ? `${note.title} (${note.id})` : note.id;
    // URL of the open object (deep link, also when its dialog is open on Today), else of the page
    const base = location.origin + (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '');
    if (board && card)      ctx.url = `${base}/board/${encodeURIComponent(board)}#card:${card.id}`;
    else if (board && note) ctx.url = `${base}/board/${encodeURIComponent(board)}#note:${note.id}`;
    else                    ctx.url = location.href;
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

  // Not logged in (login or 2FA dialog shown, e.g. after an automatic logout): no chat — body.kb-chat-hidden hides
  // bubble and panel on every device (styles/chatbot.css)
  const LOGIN_IDS = ['loginBackdrop', 'twoFactorBackdrop'];
  function syncLoginState() {
    document.body.classList.toggle('kb-chat-hidden', LOGIN_IDS.some(id => { const el = $(id); return !!el && el.style.display !== 'none'; }));
  }
  const _loginObs = new MutationObserver(syncLoginState);
  LOGIN_IDS.forEach(id => { const el = $(id); if (el) _loginObs.observe(el, { attributes: true, attributeFilter: ['style'] }); });
  syncLoginState();

  // Any modal open (card, note page, settings, viewer …): body.kb-modal-open — on phones the bubble and panel are hidden
  // meanwhile (styles/chatbot.css). The confirm dialog (#dialogBackdrop) doesn't count: the chat itself uses it.
  function syncModalState() {
    const open = [...document.querySelectorAll('.modal-backdrop')].some(el => el.id !== 'dialogBackdrop' && shown(el))
      || !!document.querySelector('dialog[open]');
    document.body.classList.toggle('kb-modal-open', open);
    document.body.classList.toggle('kb-settings-open', shown($('settingsBackdrop')));
  }
  const _modalObs = new MutationObserver(syncModalState);
  document.querySelectorAll('.modal-backdrop').forEach(el => _modalObs.observe(el, { attributes: true, attributeFilter: ['style', 'class'] }));
  document.querySelectorAll('dialog').forEach(el => _modalObs.observe(el, { attributes: true, attributeFilter: ['open'] }));
  syncModalState();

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
    dock: {
      minViewport: 1280,
      reserve: 640,
      maxFraction: 1 / 3,   // the docked column takes at most a third of the window width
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

  function showResult(html, ok, id = 'chatbotResult') {
    const el = $(id);
    el.innerHTML = html;
    el.className = 'settings-webdav-result chatbot-checks' + (ok === false ? ' settings-webdav-result--err' : ok ? ' settings-webdav-result--ok' : '');
    el.style.display = html ? '' : 'none';
  }

  /** Diagnosis stages (container / proxy / Claude / MCP) with the service's hints. */
  function renderChecks(d, keep) {
    const icon = ok => (ok === true ? '✓' : ok === false ? '✗' : '–');
    const rows = (d.checks || []).filter(c => !keep || keep(c.key)).map(c => `
      <div class="chatbot-check chatbot-check--${c.ok === true ? 'ok' : c.ok === false ? 'err' : 'na'}" data-testid="chatbot-check-${esc(c.key)}">
        <span class="chatbot-check-icon">${icon(c.ok)}</span>
        <span class="chatbot-check-label">${esc(c.label)}</span>
        <span class="chatbot-check-detail">${esc(c.detail || '')}</span>
        ${c.ok === false && c.hint && window.cvChatHintHtml ? `<div class="chatbot-check-hint">${window.cvChatHintHtml(c.hint)}</div>` : ''}
      </div>`).join('');
    return (d.ok || keep ? '' : `<div class="chatbot-check-msg">${esc(d.message || 'Not reachable.')}</div>`) + rows;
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

  /** Green check right of a group heading: configured and enabled. */
  function updateBadges() {
    const ok = !!$('chatbotClaudeEnabled')?.checked;
    if ($('chatbotClaudeOk')) $('chatbotClaudeOk').hidden = !ok;
    const o = $('chatbotOllama');
    if (!o || o.style.display === 'none') return;
    const configured = !!($('chatbotOllamaUrl').value.trim() || $('chatbotOllamaUrl').placeholder.startsWith('http'))
      && !$('chatbotOllamaKeys').dataset.missing;
    $('chatbotOllamaOk').hidden = !($('chatbotOllamaEnabled').checked && configured);
  }
  ['chatbotClaudeEnabled', 'chatbotOllamaEnabled', 'chatbotOllamaUrl'].forEach(id => {
    $(id)?.addEventListener('input', updateBadges);
    $(id)?.addEventListener('change', updateBadges);
  });

  /** Ollama block (second backend): filled from cfg.ollama; the keys themselves never reach the browser. */
  function loadOllama(cfg) {
    const box = $('chatbotOllama');
    if (!box) return;
    box.style.display = cfg.ollama_available ? '' : 'none';
    if (!cfg.ollama_available) { updateBadges(); return; }
    const o = cfg.ollama || {};
    $('chatbotOllamaEnabled').checked = !!o.enabled;
    $('chatbotOllamaUrl').value = o.url || '';
    $('chatbotOllamaUrl').placeholder = cfg.ollama_default_url || 'http://host:8098';
    $('chatbotOllamaModel').value = o.model || '';
    $('chatbotOllamaTimeout').value = o.timeout || '';
    $('chatbotOllamaTimeout').min = cfg.ollama_timeout_min || 30;
    $('chatbotOllamaTimeout').max = cfg.ollama_timeout_max || 900;
    $('chatbotOllamaFileMode').value = o.file_mode === 'directory' ? 'directory' : 'session';
    $('chatbotOllamaTools').checked = o.tools !== false;
    $('chatbotOllamaSkills').checked = o.skills !== false;
    const missing = [];
    if (!cfg.ollama_key_set) missing.push('OLLAMA_PROXY_KEY');
    if (!cfg.ollama_mcp_key_set) missing.push('OLLAMA_MCP_KEY');
    $('chatbotOllamaKeys').textContent = missing.length ? `Not set in .env: ${missing.join(', ')} (then rebuild the chatbot container).` : 'Keys set in .env.';
    $('chatbotOllamaKeys').dataset.missing = missing.join(',');
    updateBadges();
  }

  function ollamaBody() {
    if ($('chatbotOllama').style.display === 'none') return null;
    const timeout = $('chatbotOllamaTimeout').value.trim();
    return {
      enabled: $('chatbotOllamaEnabled').checked,
      url: $('chatbotOllamaUrl').value.trim(),
      model: $('chatbotOllamaModel').value.trim(),
      tools: $('chatbotOllamaTools').checked,
      skills: $('chatbotOllamaSkills').checked,
      file_mode: $('chatbotOllamaFileMode').value,
      ...(timeout ? { timeout: Number(timeout) } : {}),
    };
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
      $('chatbotClaudeEnabled').checked = cfg.claude_enabled !== false;
      $('chatbotExportLink').href = (typeof BASE_PATH !== 'undefined' ? BASE_PATH : '') + '/api/chat/export';
      $('chatbotProxy').value = cfg.proxy || '';
      $('chatbotProxy').placeholder = cfg.default_proxy || '';
      $('chatbotTimeout').value = cfg.timeout || '';
      $('chatbotTimeout').min = cfg.timeout_min || 90;
      $('chatbotTimeout').max = cfg.timeout_max || 600;
      $('chatbotTimeout').placeholder = cfg.timeout_default || 180;
      $('chatbotMcpUrl').value = cfg.mcp_url || '';
      $('chatbotMcpUrl').placeholder = cfg.default_mcp_url || 'http://127.0.0.1:<port>/api/mcp';
      loadOllama(cfg);
      updateBadges();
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
      claude_enabled: $('chatbotClaudeEnabled').checked,
      proxy: $('chatbotProxy').value.trim(),
      mcp_url: $('chatbotMcpUrl').value.trim(),
      ...(timeout ? { timeout: Number(timeout) } : {}),
    };
    const ollama = ollamaBody();
    if (ollama) body.ollama = ollama;
    try {
      const r = await fetch('/api/chat/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showResult(`✗ ${esc(d.detail || d.error || 'HTTP ' + r.status)}`, false, 'chatbotResult'); return; }
      showResult('');
      showResult('', null, 'chatbotOllamaResult');
      window.cvChatSetEnabled?.(d.enabled !== false);
      if (typeof flashIndicator === 'function') flashIndicator(`${window.ICONS?.done || ''} saved`);
      loadPrompt();
    } catch (_) { showResult('✗ Connection error', false); }
  });

  /** Test connection of one group: shows only that group's diagnosis stages. */
  function bindTest(btnId, resultId, build, keep) {
    $(btnId)?.addEventListener('click', async () => {
      const btn = $(btnId);
      btn.disabled = true;
      showResult('Checking …', null, resultId);
      try {
        const r = await fetch('/api/chat/config/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(build()) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) showResult(`✗ ${esc(d.detail || d.error || 'HTTP ' + r.status)}`, false, resultId);
        else {
          const ok = (d.checks || []).filter(c => keep(c.key)).every(c => c.ok !== false);
          showResult(renderChecks(d, keep), ok, resultId);
          window.cvChatCheckReachable?.(true);
        }
      } catch (_) { showResult('✗ Connection error', false, resultId); }
      btn.disabled = false;
    });
  }
  bindTest('chatbotTestBtn', 'chatbotResult', () => ({ proxy: $('chatbotProxy').value.trim(), claude_test: true }), k => !k.startsWith('ollama_'));
  bindTest('chatbotOllamaTestBtn', 'chatbotOllamaResult', () => ({ proxy: $('chatbotProxy').value.trim(), ollama_url: $('chatbotOllamaUrl').value.trim() }), k => k.startsWith('ollama_'));
})();
