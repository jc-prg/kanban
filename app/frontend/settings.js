// ---- Title char animation ----
function initTitleChars() {
  const h1 = document.getElementById('appTitle');
  const chars = [];
  h1.childNodes.forEach(node => {
    const accent = node.nodeType === Node.ELEMENT_NODE;
    [...(node.textContent)].forEach(ch => chars.push({ ch, accent }));
  });
  h1.innerHTML = chars.map((c, i) =>
    `<span class="title-char${c.accent ? ' title-char-accent' : ''}" style="animation-delay:${i * 80}ms">${c.ch.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</span>`
  ).join('');
}

// ---- Remote change polling ----
let _pollWasOffline = false;

async function checkForUpdates() {
  if (!API) return;
  // Today: the board context only matters while its card dialog is open
  if (ROUTE !== 'board' && document.getElementById('modal').style.display === 'none') return;
  try {
    const headers = boardEtag ? { 'If-None-Match': boardEtag } : {};
    const r = await fetch(API, { headers });
    if (_pollWasOffline) {
      _pollWasOffline = false;
      // Reconnected — immediately verify the session token
      fetch('/api/auth/verify').then(vr => vr.json()).then(({ ok }) => {
        if (!ok) handleSessionExpired();
      }).catch(() => {});
    }
    if (r.status === 304) return;
    if (!r.ok) return;
    boardEtag = r.headers.get('ETag');
    const remote = await r.json();
    if (JSON.stringify(remote) === JSON.stringify(state)) return;
    if (saveTimer) {
      state = mergeStates(baseState, remote, state);
      baseState = JSON.parse(JSON.stringify(remote));
      render();
      schedulesSave();
    } else {
      state = remote;
      baseState = JSON.parse(JSON.stringify(remote));
      render();
    }
  } catch (e) { _pollWasOffline = true; }
}

setInterval(checkForUpdates, 5000);

document.getElementById('appTitle').addEventListener('click', async () => {
  if (ROUTE === 'board') await load();
});

// ---- Dialogs open while the login shows ----
// Open overlays (settings, card / note editors, detail panel …) and modal <dialog>s would cover the login /
// 2FA form: they are hidden while it shows and come back as they were after signing in (afterLoginRestore).
const _LOGIN_IDS = new Set(['loginBackdrop', 'twoFactorBackdrop']);
let _hiddenForLogin = [];   // [{ el, display }] / [{ dialog }]
function hideDialogsForLogin() {
  for (const el of document.querySelectorAll('.modal-backdrop')) {
    if (_LOGIN_IDS.has(el.id) || el.id === 'calEventBackdrop' || el.style.display === 'none' || getComputedStyle(el).display === 'none') continue;   // that one follows its <dialog>
    _hiddenForLogin.push({ el, display: el.style.display });
    el.style.display = 'none';
  }
  // a <dialog> would cover the login too (a modal one sits in the top layer) — close it (its fields keep their values)
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    _hiddenForLogin.push({ dialog });
    dialog.close();
  }
}
function afterLoginRestore() {
  // a login that finishes late (afterAuth still running) must not bring them back over a newer login prompt
  if ([..._LOGIN_IDS].some(id => document.getElementById(id)?.style.display !== 'none')) return;
  const list = _hiddenForLogin;
  _hiddenForLogin = [];
  for (const h of list) {
    if (h.dialog) {
      if (!h.dialog.isConnected || h.dialog.open) continue;
      if (h.dialog.id === 'calEventModal' && typeof _calShowEventModal === 'function') _calShowEventModal();   // non-modal + own backdrop
      else h.dialog.showModal();
    }
    else if (h.el.isConnected && h.el.style.display === 'none') h.el.style.display = h.display || 'flex';
  }
}

// ---- Session expiry ----
function handleSessionExpired() {
  // Close 2FA form if open — session expired so 2FA is moot
  document.getElementById('twoFactorBackdrop').style.display = 'none';
  // Avoid triggering multiple times while the login modal is already open
  if (document.getElementById('loginBackdrop').style.display !== 'none') return;
  hideDialogsForLogin();
  const msg = document.getElementById('loginSessionMsg');
  if (msg) msg.style.display = '';
  document.getElementById('loginBackdrop').style.display = 'flex';
  setTimeout(() => document.getElementById('loginPassword').focus(), 50);
}

// ---- 2FA form ----
function show2FAForm(autoSend = false) {
  // Avoid showing multiple times
  if (document.getElementById('twoFactorBackdrop').style.display !== 'none') return;
  document.getElementById('loginBackdrop').style.display = 'none';
  document.getElementById('twoFactorSendStep').style.display = '';
  document.getElementById('twoFactorVerifyStep').style.display = 'none';
  document.getElementById('twoFactorSendError').style.display = 'none';
  document.getElementById('twoFactorBackdrop').style.display = 'flex';
  if (autoSend) _send2FACode();
}

// Periodically verify the session is still valid (every 60 s)
setInterval(async () => {
  if (document.getElementById('loginBackdrop').style.display !== 'none') return;
  try {
    const r = await fetch('/api/auth/verify');
    const { ok } = await r.json();
    if (!ok) handleSessionExpired();
  } catch { /* ignore network errors */ }
}, 60000);

// ---- Auth ----
async function tryLogin(password) {
  const r = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = await r.json();
  if (r.status === 429) {
    document.getElementById('loginError').textContent = data.error || 'Too many attempts. Try again later.';
    document.getElementById('loginError').style.display = 'block';
    return false;
  }
  const { ok } = data;
  if (ok) {
    document.getElementById('loginError').textContent = 'Wrong password.';
    const checkR = await fetch('/api/auth/check');
    const checkData = await checkR.json();
    if (checkData.twoFactorRequired) {
      show2FAForm(checkData.autoSend);
      return true;
    }
    document.getElementById('loginBackdrop').style.display = 'none';
    await afterAuth();
    afterLoginRestore();
  }
  return ok;
}

async function checkAuth() {
  const r = await fetch('/api/auth/verify');
  const { ok } = await r.json();
  if (!ok) { handleSessionExpired(); return; }
  const checkR = await fetch('/api/auth/check');
  const checkData = await checkR.json();
  if (checkData.twoFactorRequired) { show2FAForm(checkData.autoSend); return; }
  afterAuth();
}

document.getElementById('loginForm').addEventListener('submit', async () => {
  const pwd = document.getElementById('loginPassword').value;
  document.getElementById('loginError').textContent = 'Wrong password.';
  const ok = await tryLogin(pwd);
  if (!ok) {
    document.getElementById('loginError').style.display = 'block';
    document.getElementById('loginPassword').value = '';
    document.getElementById('loginPassword').focus();
  }
});

document.getElementById('loginPassword').addEventListener('keydown', () => {
  const msg = document.getElementById('loginSessionMsg');
  if (msg) msg.style.display = 'none';
  document.getElementById('loginError').style.display = 'none';
});

// ---- 2FA event handlers ----
let _2faChallengeId = null;
let _2faSending = false;

async function _send2FACode(resend = false) {
  if (_2faSending) return;
  _2faSending = true;
  const sendBtn = document.getElementById('twoFactorSendBtn');
  const errEl   = document.getElementById('twoFactorSendError');
  sendBtn.disabled = true;
  sendBtn.textContent = 'Sending…';
  errEl.style.display = 'none';
  try {
    const r    = await fetch('/api/auth/2fa/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resend }),
    });
    const data = await r.json();
    if (!r.ok) {
      errEl.textContent = data.error || 'Failed to send code.';
      errEl.style.display = 'block';
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send verification code';
      return;
    }
    _2faChallengeId = data.challengeId;
    document.getElementById('twoFactorSendStep').style.display = 'none';
    document.getElementById('twoFactorVerifyStep').style.display = '';
    document.getElementById('twoFactorError').style.display = 'none';
    document.getElementById('twoFactorCode').value = '';
    setTimeout(() => document.getElementById('twoFactorCode').focus(), 50);
  } catch (e) {
    errEl.textContent = 'Network error. Try again.';
    errEl.style.display = 'block';
    sendBtn.disabled = false;
    sendBtn.textContent = 'Send verification code';
  } finally {
    _2faSending = false;
  }
}

document.getElementById('twoFactorSendBtn').addEventListener('click', () => _send2FACode());
document.getElementById('twoFactorBackdrop').addEventListener('keydown', e => {
  if (e.key === 'Enter' && document.getElementById('twoFactorSendStep').style.display !== 'none') {
    e.preventDefault();
    _send2FACode();
  }
});
document.getElementById('twoFactorResendBtn').addEventListener('click', () => {
  document.getElementById('twoFactorVerifyStep').style.display = 'none';
  document.getElementById('twoFactorSendStep').style.display = '';
  const sendBtn = document.getElementById('twoFactorSendBtn');
  sendBtn.disabled = false;
  sendBtn.textContent = 'Send verification code';
  _send2FACode(true);
});

document.getElementById('twoFactorForm').addEventListener('submit', async () => {
  const code    = document.getElementById('twoFactorCode').value.trim();
  const errEl   = document.getElementById('twoFactorError');
  const verBtn  = document.getElementById('twoFactorVerifyBtn');
  errEl.style.display = 'none';
  if (!code || !_2faChallengeId) return;
  verBtn.disabled = true;
  verBtn.textContent = 'Verifying…';
  let r;
  try {
    r = await fetch('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: _2faChallengeId, code }),
    });
  } catch (e) {
    errEl.textContent = 'Network error. Try again.';
    errEl.style.display = 'block';
    verBtn.disabled = false;
    verBtn.textContent = 'Verify';
    return;
  }
  // Non-JSON bodies (e.g. a proxy error page) must not be reported as a network error
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    errEl.textContent = data.error
      || (r.status >= 500 ? `Server error (${r.status}). Try again.` : 'Invalid or expired code.');
    errEl.style.display = 'block';
    document.getElementById('twoFactorCode').value = '';
    document.getElementById('twoFactorCode').focus();
    verBtn.disabled = false;
    verBtn.textContent = 'Verify';
    return;
  }
  document.getElementById('twoFactorBackdrop').style.display = 'none';
  _2faChallengeId = null;
  await afterAuth();
  afterLoginRestore();
});

// ---- Settings dialog ----
(function () {
  const backdrop = document.getElementById('settingsBackdrop');

  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
  const dbSection = document.getElementById('dbSection');
  if (isLocal) {
    document.getElementById('fauxton-link').href =
      `${window.location.protocol}//${window.location.hostname}:5984/_utils`;
  } else {
    dbSection.style.display = 'none';
  }

  // Board settings only on board pages; on Today API_BASE may point at a board edited in place.
  const _isBoard = ROUTE === 'board';

  // One "Settings" dialog with two scopes: on a board page a Board | Global switch in the header (starts with
  // Board); elsewhere only the global sections
  const BOARD_SECTIONS  = ['boardRenameSection', 'importSection', 'webdavSection', 'webhookSection', 'boardApiSection', 'recurringSection',
                           'boardExportSection', 'archiveSection', 'boardDeleteSection'];
  const GLOBAL_SECTIONS = ['dbSection', 'appearanceSection', 'todaySection', 'templatesSection', 'accountsSection',
                           'apiKeySection', 'chatbotSection', 'colorPaletteSection', 'iconLibrarySection', 'promptsSection', 'aboutSection'];
  let _settingsScope = _isBoard ? 'board' : 'global';

  if (_isBoard) {
    document.getElementById('menuScheduled').style.display = '';
    document.getElementById('settingsScope').hidden = false;
  }

  // ---- Accounts tabs (overview only) ----
  const accountsSection = document.getElementById('accountsSection');
  accountsSection.querySelectorAll('.prompts-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      accountsSection.querySelectorAll('.prompts-tab').forEach(t => t.classList.remove('active'));
      accountsSection.querySelectorAll('.prompts-panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      accountsSection.querySelector(`.prompts-panel[data-panel="${tab.dataset.tab}"]`).classList.add('active');
    });
  });

  // ---- Prompts: a list of { key, label, value } fields, each readable at /api/prompts/<key> ----
  let _promptFields = [];
  let _promptActive = 0;
  const _pEl = id => document.getElementById(id);

  function _promptsMsg(text, isError = false) {
    const el = _pEl('promptsSaveMsg');
    el.textContent = text;
    el.classList.toggle('prompts-save-msg-error', isError);
  }

  function _promptUrl(key) {
    return location.origin + appUrl('/api/prompts/' + encodeURIComponent(key || '<key>'));
  }

  function _renderPromptTabs() {
    const tabs = _pEl('promptsTabs');
    tabs.innerHTML = _promptFields.map((f, i) =>
      `<button type="button" class="prompts-tab${i === _promptActive ? ' active' : ''}" role="tab" data-prompt-idx="${i}">${escHtml(f.label.trim() || f.key || 'Untitled')}</button>`
    ).join('') + '<button type="button" class="prompts-tab prompts-tab--add" id="promptAddBtn" title="Add prompt" aria-label="Add prompt">+</button>';
  }

  function _renderPromptPanel() {
    const f = _promptFields[_promptActive];
    _pEl('promptsPanel').hidden = !f;
    _pEl('promptsEmpty').hidden = !!f;
    if (!f) return;
    _pEl('promptLabel').value = f.label;
    _pEl('promptKey').value   = f.key;
    _pEl('promptValue').value = f.value;
    _syncPromptKey();
  }

  // Key check in the browser — same rules as the server (promptFieldsError)
  function _promptKeyError(key, idx) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) return 'Key: letters, digits, "-" and "_", starting with a letter';
    if (_promptFields.some((f, i) => i !== idx && f.key.toLowerCase() === key.toLowerCase())) return `Key "${key}" is used twice`;
    return null;
  }

  function _syncPromptKey() {
    const f = _promptFields[_promptActive];
    if (!f) return;
    const err = _promptKeyError(f.key, _promptActive);
    _pEl('promptKey').classList.toggle('prompt-key--invalid', !!err);
    _pEl('promptUrl').textContent = 'GET ' + _promptUrl(f.key);
    _pEl('promptUrlCopy').disabled = !!err;
    _promptsMsg(err || '', !!err);
  }

  function _renderPrompts() { _renderPromptTabs(); _renderPromptPanel(); }

  // camelCase key from a label ("Search profile" → searchProfile), made unique
  function _promptKeyFrom(label) {
    const words = label.normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[A-Za-z0-9]+/g) || [];
    let base = words.map((w, i) => i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join('').slice(0, 56);
    if (!/^[A-Za-z]/.test(base)) base = 'prompt' + base;
    let key = base, n = 2;
    while (_promptFields.some((f, i) => i !== _promptActive && f.key.toLowerCase() === key.toLowerCase())) key = base + n++;
    return key;
  }

  async function loadPrompts() {
    const urlEl = _pEl('promptsApiUrl');
    if (urlEl) urlEl.textContent = 'GET ' + location.origin + appUrl('/api/prompts');
    _promptsMsg('');
    try {
      const r = await fetch('/api/prompts?fields=1');
      if (!r.ok) return;
      const data = await r.json();
      _promptFields = (data.fields || []).map(f => ({ ...f, autoKey: false }));
      _promptActive = Math.min(_promptActive, Math.max(0, _promptFields.length - 1));
      _renderPrompts();
    } catch {}
  }

  _pEl('promptsTabs').addEventListener('click', e => {
    if (e.target.closest('#promptAddBtn')) {
      _promptActive = _promptFields.length;
      _promptFields.push({ key: '', label: '', value: '', autoKey: true });
      _promptFields[_promptActive].key = _promptKeyFrom('New prompt');
      _renderPrompts();
      _pEl('promptLabel').focus();
      return;
    }
    const tab = e.target.closest('[data-prompt-idx]');
    if (!tab) return;
    _promptActive = Number(tab.dataset.promptIdx);
    _renderPrompts();
  });

  _pEl('promptLabel').addEventListener('input', e => {
    const f = _promptFields[_promptActive];
    if (!f) return;
    f.label = e.target.value;
    if (f.autoKey) { f.key = _promptKeyFrom(f.label || 'New prompt'); _pEl('promptKey').value = f.key; }
    _renderPromptTabs();
    _syncPromptKey();
  });
  _pEl('promptKey').addEventListener('input', e => {
    const f = _promptFields[_promptActive];
    if (!f) return;
    f.key = e.target.value.trim();
    f.autoKey = false;
    _renderPromptTabs();
    _syncPromptKey();
  });
  _pEl('promptValue').addEventListener('input', e => {
    const f = _promptFields[_promptActive];
    if (f) f.value = e.target.value;
  });

  _pEl('promptUrlCopy').addEventListener('click', async () => {
    const f = _promptFields[_promptActive];
    if (!f || typeof _mvCopyText !== 'function') return;
    if (await _mvCopyText(_promptUrl(f.key))) flashIndicator(`${ICONS.done} URL copied`);
  });

  _pEl('promptDeleteBtn').addEventListener('click', async () => {
    const f = _promptFields[_promptActive];
    if (!f) return;
    const name = f.label.trim() || f.key || 'this prompt';
    const ok = await showConfirm(`Delete the prompt "${name}"? Its URL stops working once you save.`, { okLabel: 'Delete', danger: true });
    if (!ok) return;
    _promptFields.splice(_promptActive, 1);
    _promptActive = Math.max(0, Math.min(_promptActive, _promptFields.length - 1));
    _renderPrompts();
    _promptsMsg('Deleted — save to apply');
  });

  _pEl('promptsSaveBtn').addEventListener('click', async () => {
    // Invalid keys block the save: stay on the shown field when it is one of them, else show the first
    const bad = _promptFields.map((f, i) => (_promptKeyError(f.key, i) ? i : -1)).filter(i => i >= 0);
    if (bad.length) {
      if (!bad.includes(_promptActive)) { _promptActive = bad[0]; _renderPrompts(); }
      else _syncPromptKey();
      return;
    }
    const fields = _promptFields.map(({ key, label, value }) => ({ key, label: label.trim(), value }));
    try {
      const r = await fetch('/api/prompts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { _promptsMsg(data.error || `Save failed (HTTP ${r.status})`, true); return; }
      _promptFields = data.fields.map(f => ({ ...f, autoKey: false }));
      _renderPrompts();
      _promptsMsg('');
      flashIndicator(`${ICONS.done} saved`);
    } catch { _promptsMsg('Save failed', true); }
  });

  // ---- Nav (desktop) & accordion (mobile) ----

  function selectSettingsSection(id) {
    document.querySelectorAll('#settingsContent > .settings-section').forEach(s => {
      const active = s.id === id;
      s.classList.toggle('settings-section--active', active);
      if (active) s.classList.remove('settings-section--collapsed');
    });
    document.querySelectorAll('.settings-nav-item').forEach(btn => {
      btn.classList.toggle('settings-nav-item--active', btn.dataset.target === id);
    });
  }

  function buildSettingsNav() {
    const navList = document.getElementById('settingsNavList');
    const search  = document.getElementById('settingsSearch');
    navList.innerHTML = '';
    search.value = '';

    document.querySelectorAll('#settingsContent > .settings-section').forEach(s => {
      s.classList.remove('settings-section--active');
    });

    const visible = [...document.querySelectorAll('#settingsContent > .settings-section')]
      .filter(s => s.style.display !== 'none' && s.dataset.settingsLabel);

    visible.forEach(section => {
      const btn = document.createElement('button');
      btn.className = 'settings-nav-item';
      btn.textContent = section.dataset.settingsLabel;
      btn.dataset.target = section.id;
      btn.dataset.keywords = section.dataset.settingsKeywords || '';
      btn.addEventListener('click', () => selectSettingsSection(section.id));
      navList.appendChild(btn);
    });

    const isDesktop = window.matchMedia('(min-width: 640px)').matches;
    if (isDesktop) {
      if (visible.length > 0) selectSettingsSection(visible[0].id);
    } else {
      visible.forEach(s => s.classList.add('settings-section--collapsed'));
    }
  }

  document.getElementById('settingsSearch').addEventListener('input', function () {
    const q = this.value.toLowerCase().trim();
    let firstMatch = null;
    document.querySelectorAll('.settings-nav-item').forEach(btn => {
      const match = !q || btn.textContent.toLowerCase().includes(q) || (btn.dataset.keywords || '').toLowerCase().includes(q);
      btn.style.display = match ? '' : 'none';
      if (match && !firstMatch) firstMatch = btn.dataset.target;
    });
    if (firstMatch) selectSettingsSection(firstMatch);
  });

  // Mobile accordion — toggle button collapses/expands section body
  document.querySelectorAll('.settings-section-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.closest('.settings-section').classList.toggle('settings-section--collapsed');
    });
  });

  async function loadApiKey() {
    const input = document.getElementById('apiKeyDisplay');
    try {
      const r = await fetch('/api/settings');
      const { apiKeyConfigured, version, branch, repository } = await r.json();
      input.value = '';
      input.placeholder = apiKeyConfigured ? 'configured — full access (see .env)' : 'not configured — set API_KEY in .env';
      if (version) document.getElementById('appVersion').textContent = version;
      if (branch) document.getElementById('appBranch').textContent = branch;
      if (repository) {
        const a = document.getElementById('appGithub');
        a.href = repository;
        a.textContent = repository;
      }
    } catch {
      input.placeholder = 'failed to load';
    }
    _renderMcpConfig();
    loadApiKeysSettings();
  }

  // ---- MCP & API: scoped access keys (/api/api-keys) ----

  const AK_SCOPE_LABELS = { cards: 'Cards', notes: 'Notes', stickies: 'Stickies', weather: 'Weather', mail: 'Mail', calendar: 'Calendar', map: 'Map' };
  const AK_BOARD_SCOPES = ['cards', 'notes'];   // the others (stickies, weather, mail, calendar) are not tied to boards
  let _akKeys = [], _akScopes = ['cards', 'notes', 'stickies', 'weather', 'mail', 'calendar'], _akBoardNames = [];

  function _renderMcpConfig() {
    document.getElementById('mcpHttpUrl').textContent = _mcpHttpUrl();
    document.getElementById('mcpHttpCli').textContent = _mcpHttpCli();
    document.getElementById('mcpHttpDesktop').textContent = _mcpHttpDesktop();
  }

  // MCP over the network: POST <app>/api/mcp (routes/mcp.js)
  function _mcpHttpUrl() { return location.origin + (typeof BASE_PATH === 'string' ? BASE_PATH : '') + '/api/mcp'; }
  function _mcpHttpCli() {
    return `claude mcp add --transport http kanban ${_mcpHttpUrl()} \\\n  --header "Authorization: Bearer <access key>"`;
  }
  function _mcpHttpDesktop() {
    const args = ['-y', 'mcp-remote', _mcpHttpUrl(), '--header', 'Authorization:${KANBAN_AUTH}'];
    if (location.protocol === 'http:') args.push('--allow-http');
    return JSON.stringify({ mcpServers: { kanban: {
      command: 'npx', args, env: { KANBAN_AUTH: 'Bearer <access key>' },
    } } }, null, 2);
  }
  for (const [btn, text] of [['mcpHttpUrlCopy', _mcpHttpUrl], ['mcpHttpCliCopy', _mcpHttpCli], ['mcpHttpDesktopCopy', _mcpHttpDesktop]])
    document.getElementById(btn).addEventListener('click', async () => {
      if (await _mvCopyText(text())) flashIndicator(`${ICONS.done} copied`);
    });

  function _akSummary(k) {
    const onBoards = (k.scopes || []).some(s => AK_BOARD_SCOPES.includes(s));
    const boards = k.boards === '*' ? 'all boards' : (k.boards.length ? k.boards.join(', ') : 'no boards');
    const scopes = (k.scopes || []).map(s => AK_SCOPE_LABELS[s] || s).join(' + ');
    const used = k.lastUsedAt ? `used ${new Date(k.lastUsedAt).toLocaleDateString()}` : 'never used';
    return `${k.prefix}… · ${onBoards ? `${boards} · ` : ''}${scopes} · ${k.access === 'readwrite' ? 'read & write' : 'read only'} · ${used}`;
  }

  function _renderAkList() {
    const list = document.getElementById('akList');
    if (!_akKeys.length) {
      list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No access keys yet.</p>';
      return;
    }
    list.innerHTML = _akKeys.map((k, i) => `
      <div class="calendar-account-row${k.enabled === false ? ' ak-row--off' : ''}" data-testid="apikey-row">
        <div class="calendar-account-info">
          <strong>${escHtml(k.label || '(no label)')}${k.enabled === false ? ' (inactive)' : ''}</strong>
          <span class="settings-item-desc">${escHtml(_akSummary(k))}</span>
        </div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-ak-edit="${i}" title="Edit">${SVGICONS.edit(14, 14)}</button>
          <button class="btn btn--icon" data-ak-regen="${i}" title="New key (the old one stops working)">${SVGICONS.sync(14, 14)}</button>
          <button class="btn btn--icon" data-ak-del="${i}" title="Delete">${_svgDelete()}</button>
        </div>
      </div>`).join('');
    list.querySelectorAll('[data-ak-edit]').forEach(btn => btn.addEventListener('click', () => _openAkForm(+btn.dataset.akEdit)));
    list.querySelectorAll('[data-ak-regen]').forEach(btn => btn.addEventListener('click', async () => {
      const k = _akKeys[+btn.dataset.akRegen];
      if (!k || !await showConfirm(`Create a new key for "${k.label}"? The current key stops working at once.`, { okLabel: 'New key', danger: true })) return;
      const r = await fetch(`/api/api-keys/${encodeURIComponent(k.id)}/regenerate`, { method: 'POST' });
      if (!r.ok) { flashIndicator(' error'); return; }
      _showNewKey((await r.json()).key);
      await loadApiKeysSettings(true);
    }));
    list.querySelectorAll('[data-ak-del]').forEach(btn => btn.addEventListener('click', async () => {
      const k = _akKeys[+btn.dataset.akDel];
      if (!k || !await showConfirm(`Delete the access key "${k.label}"? Tools using it lose access.`, { okLabel: 'Delete', danger: true })) return;
      const r = await fetch(`/api/api-keys/${encodeURIComponent(k.id)}`, { method: 'DELETE' });
      if (!r.ok) { flashIndicator(' error'); return; }
      await loadApiKeysSettings(true);
      flashIndicator(`${ICONS.done} deleted`);
    }));
  }

  function _showNewKey(plain) {
    document.getElementById('akNewKeyValue').value = plain;
    document.getElementById('akNewKey').style.display = '';
  }
  function _hideNewKey() {
    document.getElementById('akNewKeyValue').value = '';
    document.getElementById('akNewKey').style.display = 'none';
  }
  document.getElementById('akNewKeyCopy').addEventListener('click', async () => {
    if (await _mvCopyText(document.getElementById('akNewKeyValue').value)) flashIndicator(`${ICONS.done} key copied`);
  });
  document.getElementById('akNewKeyClose').addEventListener('click', _hideNewKey);

  function _akSyncBoardChecks() {
    const all = document.getElementById('akAllBoards').checked;
    document.querySelectorAll('#akBoards input').forEach(cb => { cb.disabled = all; });
  }
  document.getElementById('akAllBoards').addEventListener('change', _akSyncBoardChecks);

  function _openAkForm(idx) {
    const k = idx >= 0 ? _akKeys[idx] : { boards: [], access: 'read', scopes: ['cards'], enabled: true };
    document.getElementById('akEditId').value = k.id || '';
    document.getElementById('akLabel').value = k.label || '';
    document.getElementById('akAllBoards').checked = k.boards === '*';
    const chosen = new Set(Array.isArray(k.boards) ? k.boards : []);
    // Boards of the key that no longer exist stay listed, so saving does not silently drop them
    const names = [...new Set([..._akBoardNames, ...chosen])].sort();
    document.getElementById('akBoards').innerHTML = names.length
      ? names.map(n => `<label class="ak-check"><input type="checkbox" value="${escHtml(n)}"${chosen.has(n) ? ' checked' : ''}> ${escHtml(n)}</label>`).join('')
      : '<span class="settings-item-desc">No boards yet.</span>';
    document.querySelectorAll('input[name="akAccess"]').forEach(r => { r.checked = r.value === k.access; });
    document.getElementById('akScopes').innerHTML = _akScopes.map(s =>
      `<label class="ak-check"><input type="checkbox" value="${escHtml(s)}"${(k.scopes || []).includes(s) ? ' checked' : ''}> ${escHtml(AK_SCOPE_LABELS[s] || s)}</label>`).join('');
    document.getElementById('akEnabled').checked = k.enabled !== false;
    document.getElementById('akFormError').style.display = 'none';
    _akSyncBoardChecks();
    document.getElementById('akForm').style.display = '';
    document.getElementById('akLabel').focus();
  }
  function _closeAkForm() { document.getElementById('akForm').style.display = 'none'; }

  async function loadApiKeysSettings(keepNewKey = false) {
    try {
      const [keys, boards] = await Promise.all([
        fetch('/api/api-keys').then(r => r.json()),
        fetch('/api/boards').then(r => r.json()).catch(() => []),
      ]);
      _akKeys = keys.keys || [];
      if (keys.scopes?.length) _akScopes = keys.scopes;
      _akBoardNames = Array.isArray(boards) ? boards.map(b => b.name) : [];
    } catch { _akKeys = []; }
    _renderAkList();
    _closeAkForm();
    if (!keepNewKey) _hideNewKey();
  }

  document.getElementById('akAddBtn').addEventListener('click', () => _openAkForm(-1));
  document.getElementById('akCancelBtn').addEventListener('click', _closeAkForm);

  document.getElementById('akSaveBtn').addEventListener('click', async () => {
    const id = document.getElementById('akEditId').value;
    const errEl = document.getElementById('akFormError');
    const body = {
      label:   document.getElementById('akLabel').value.trim(),
      boards:  document.getElementById('akAllBoards').checked ? '*'
        : [...document.querySelectorAll('#akBoards input:checked')].map(cb => cb.value),
      access:  document.querySelector('input[name="akAccess"]:checked')?.value || 'read',
      scopes:  [...document.querySelectorAll('#akScopes input:checked')].map(cb => cb.value),
      enabled: document.getElementById('akEnabled').checked,
    };
    const problem = !body.label ? 'Enter a label.'
      : !body.scopes.length ? 'Choose at least one kind of data.'
      : body.boards !== '*' && !body.boards.length && body.scopes.some(s => AK_BOARD_SCOPES.includes(s))
        ? 'Choose at least one board or "All boards" (needed for Cards and Notes).' : '';
    if (problem) { errEl.textContent = problem; errEl.style.display = ''; return; }
    try {
      const r = await fetch(id ? `/api/api-keys/${encodeURIComponent(id)}` : '/api/api-keys', {
        method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) { errEl.textContent = data.details || data.error || 'Save failed'; errEl.style.display = ''; return; }
      if (data.key) _showNewKey(data.key);
      await loadApiKeysSettings(!!data.key);
      flashIndicator(`${ICONS.done} saved`);
    } catch { errEl.textContent = 'Save failed'; errEl.style.display = ''; }
  });

  // ---- Appearance (skin) ----
  function syncSkinOptions() {
    document.querySelectorAll('#skinOptions input[name="appSkin"]').forEach(r => { r.checked = r.value === currentSkin(); });
  }
  document.querySelectorAll('#skinOptions input[name="appSkin"]').forEach(radio => {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      const previous = currentSkin();
      applySkin(radio.value);
      try {
        const r = await fetch('/api/appearance', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skin: radio.value }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        flashIndicator(`${ICONS.done} saved`);
      } catch {
        applySkin(previous);
        syncSkinOptions();
      }
    });
  });

  window.openSettings = openSettings;

  /** Show the sections of one scope ('board' — board pages only — or 'global'), load their data, rebuild the nav. */
  function applySettingsScope(scope) {
    _settingsScope = _isBoard && scope === 'board' ? 'board' : 'global';
    const shown = new Set(_settingsScope === 'board' ? BOARD_SECTIONS : GLOBAL_SECTIONS);
    if (!isLocal) shown.delete('dbSection');
    [...BOARD_SECTIONS, ...GLOBAL_SECTIONS].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = shown.has(id) ? '' : 'none';
    });
    document.getElementById('settingsTitle').textContent = _settingsScope === 'board' ? `Settings: ${BOARD_NAME}` : 'Settings';
    document.querySelectorAll('#settingsScope [data-scope]').forEach(btn => {
      const on = btn.dataset.scope === _settingsScope;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on);
    });
    if (_settingsScope === 'board') {
      _renderBoardApiSection();
      loadWebdavSettings();
      loadWebhookSettings();
      if (typeof renderRecurringList === 'function') renderRecurringList();
    } else {
      loadApiKey();
      window.loadChatbotSettings?.();   // chatbot-host.js
      syncSkinOptions();
      loadPrompts(); renderColorPalette(); renderIconLibrary(); loadWebdavAccountsSettings(); loadMailSettings(); loadCalendarSettings(); _loadTodaySettingsSection();
      if (typeof renderTemplatesList === 'function') renderTemplatesList();
    }
    buildSettingsNav();
    document.getElementById('settingsContent').scrollTop = 0;
  }

  // Board → API Import: usage of POST /api/<board>/inbox with this board's URL (static text in index.html)
  const _BOARD_API_BODIES = {
    inbox:  '[{"text":"Call Anna","priority":2},{"text":"Write report","endDate":"2026-12-31"}]',
  };
  function _boardApiUrl(kind) {
    return location.origin + appUrl(`/api/${encodeURIComponent(BOARD_NAME)}/${kind}`);
  }
  function _renderBoardApiSection() {
    const sec = document.getElementById('boardApiSection');
    for (const kind of Object.keys(_BOARD_API_BODIES)) {
      sec.querySelector(`[data-api-url="${kind}"]`).textContent = 'POST ' + _boardApiUrl(kind);
      sec.querySelector(`[data-api-example="${kind}"]`).textContent =
        `curl -X POST '${_boardApiUrl(kind)}' \\\n  -H 'x-api-key: <key>' -H 'Content-Type: application/json' \\\n  -d '${_BOARD_API_BODIES[kind]}'`;
    }
  }
  document.getElementById('boardApiSection').addEventListener('click', async e => {
    const btn = e.target.closest('[data-api-copy]');
    if (btn && await _mvCopyText(_boardApiUrl(btn.dataset.apiCopy))) flashIndicator(`${ICONS.done} URL copied`);
  });

  document.querySelectorAll('#settingsScope [data-scope]').forEach(btn => {
    btn.addEventListener('click', () => { if (btn.dataset.scope !== _settingsScope) applySettingsScope(btn.dataset.scope); });
  });

  /**
   * Open the settings dialog and navigate to a specific section / account tab.
   * section: 'calendar-accounts' | any settings-section id
   */
  window.openSettingsDialog = function openSettingsDialog(section) {
    openSettings(BOARD_SECTIONS.includes(section) ? 'board' : 'global');
    if (section === 'calendar-accounts' || section === 'mail-accounts') {
      const tab    = section === 'mail-accounts' ? 'mail' : 'calendar';
      const anchor = section === 'mail-accounts' ? 'mail-accounts' : 'calendar-accounts';
      selectSettingsSection('accountsSection');
      const accountsSection = document.getElementById('accountsSection');
      accountsSection.querySelectorAll('.prompts-tab').forEach(t => t.classList.remove('active'));
      accountsSection.querySelectorAll('.prompts-panel').forEach(p => p.classList.remove('active'));
      const selTab   = accountsSection.querySelector(`.prompts-tab[data-tab="${tab}"]`);
      const selPanel = accountsSection.querySelector(`.prompts-panel[data-panel="${tab}"]`);
      if (selTab)   selTab.classList.add('active');
      if (selPanel) selPanel.classList.add('active');
      requestAnimationFrame(() => {
        const el = document.getElementById(anchor);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } else if (section) {
      selectSettingsSection(section);
    }
  };

  /** Open the settings dialog — on a board page with the board settings unless `scope` is 'global'. */
  function openSettings(scope = _isBoard ? 'board' : 'global') {
    if (_isBoard) {
      document.getElementById('boardDescription').value = state.settings?.description || '';
      document.getElementById('boardRenameInput').value = BOARD_NAME;
      document.getElementById('boardRenameError').style.display = 'none';
      document.getElementById('inboxDateToggle').checked       = state.settings?.inboxWithDate     ?? false;
      document.getElementById('persistCollapseToggle').checked  = state.settings?.persistCollapse   ?? false;
      document.getElementById('boardArchivedToggle').checked    = state.settings?.archived           ?? false;
      document.getElementById('autoSaveDialogsToggle').checked    = state.settings?.autoSaveDialogs     ?? false;
      document.getElementById('autoSaveIntervalInput').value      = state.settings?.autoSaveIntervalMin  ?? 5;
      document.getElementById('cardsPerPageSelect').value         = String(cardsPerPage());
      document.getElementById('hideDoneInOverviewToggle').checked = state.settings?.hideDoneInOverview   ?? true;
      renderTrackedCols();
    }
    applySettingsScope(scope);
    backdrop.style.display = 'flex';
  }

  // Settings → Today lives in today.js (loaded later)
  function _loadTodaySettingsSection() {
    if (typeof initTodaySettings !== 'function') return;
    initTodaySettings();
    loadTodaySettings();
  }

  function closeSettings() { backdrop.style.display = 'none'; }

  // ---- WebDAV Notes config (board-only, references a global account) ----

  function _webdavFieldsVisible(show) {
    document.getElementById('webdavFields').style.display = show ? '' : 'none';
  }

  async function _populateWebdavAccountDropdown(selectedId) {
    const sel = document.getElementById('webdavAccount');
    try {
      const accounts = await fetch('/api/webdav-accounts').then(r => r.json());
      sel.innerHTML = '<option value="">— select account —</option>' +
        accounts.map(a => `<option value="${escHtml(a.id)}"${a.id === selectedId ? ' selected' : ''}>${escHtml(a.label || a.url || a.id)}</option>`).join('');
    } catch {
      sel.innerHTML = '<option value="">Could not load accounts</option>';
    }
  }

  async function loadWebdavSettings() {
    try {
      const r = await fetch(`/api/${BOARD_NAME}/webdav-config`);
      if (!r.ok) return;
      const cfg = await r.json();
      document.getElementById('webdavEnabledToggle').checked = cfg.enabled;
      await _populateWebdavAccountDropdown(cfg.accountId || '');
      document.getElementById('webdavSubfolder').value = cfg.subfolder || '';
      _webdavFieldsVisible(cfg.enabled);
      window.WEBDAV_CFG = cfg.enabled && cfg.accountId ? { enabled: true } : null;
      window._notesModule?.updateWebdavEnabled(cfg.enabled && !!cfg.accountId);
    } catch (_) {}
  }

  function flashIndicator(text) {
    const el = document.getElementById('settingsSaveIndicator');
    if (!el) return;
    el.textContent = text;
    el.classList.add('settings-save-indicator--visible');
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.textContent = ''; el.classList.remove('settings-save-indicator--visible'); }, 2000);
  }

  document.getElementById('webdavEnabledToggle').addEventListener('change', function () {
    _webdavFieldsVisible(this.checked);
  });

  function _showWebdavTestResult(ok, message) {
    const el = document.getElementById('webdavTestResult');
    el.textContent = (ok ? '✓ ' : '✗ ') + message;
    el.className   = 'settings-webdav-result ' + (ok ? 'settings-webdav-result--ok' : 'settings-webdav-result--err');
    el.style.display = '';
  }

  document.getElementById('webdavTestBtn').addEventListener('click', async () => {
    const btn       = document.getElementById('webdavTestBtn');
    const resultEl  = document.getElementById('webdavTestResult');
    const accountId = document.getElementById('webdavAccount').value;
    const subfolder = document.getElementById('webdavSubfolder').value.trim();

    if (!accountId) {
      _showWebdavTestResult(false, 'Select an account first.');
      return;
    }
    btn.disabled    = true;
    btn.textContent = 'Testing…';
    resultEl.style.display = 'none';
    try {
      const r    = await fetch(`/api/${BOARD_NAME}/webdav-config/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, subfolder }),
      });
      const data = await r.json();
      _showWebdavTestResult(data.ok, data.ok ? data.message : data.error);
    } catch (e) {
      _showWebdavTestResult(false, 'Request failed: ' + e.message);
    } finally {
      btn.disabled    = false;
      btn.textContent = 'Test connection';
    }
  });

  document.getElementById('webdavSaveBtn').addEventListener('click', async () => {
    const enabled   = document.getElementById('webdavEnabledToggle').checked;
    const accountId = document.getElementById('webdavAccount').value;
    const subfolder = document.getElementById('webdavSubfolder').value.trim();
    try {
      const r = await fetch(`/api/${BOARD_NAME}/webdav-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, accountId, subfolder }),
      });
      if (!r.ok) { flashIndicator(' error'); return; }
      await loadWebdavSettings();
      flashIndicator(`${ICONS.done} saved`);
    } catch (_) { flashIndicator(' error'); }
  });

  // Expose global loader so afterAuth can prime window.WEBDAV_CFG at startup
  window.loadWebdavSettings = loadWebdavSettings;

  // ---- WebDAV Accounts (global settings) ----

  let _wdaAccounts = [];
  let _wdaEditIdx  = -1;

  function _renderWdaList() {
    const list = document.getElementById('webdavAccountsList');
    if (!_wdaAccounts.length) {
      list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No WebDAV accounts configured.</p>';
      return;
    }
    list.innerHTML = _wdaAccounts.map((acc, i) => `
      <div class="calendar-account-row">
        <div class="calendar-account-info">
          <strong>${escHtml(acc.label || '(no label)')}</strong>
          <span class="settings-item-desc">${escHtml(acc.url || '')} · ${escHtml(acc.user || '')}</span>
        </div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-wda-edit="${i}" title="Edit">${SVGICONS.edit(14, 14)}</button>
          <button class="btn btn--icon" data-wda-del="${i}" title="Delete">${_svgDelete()}</button>
        </div>
      </div>`).join('');

    list.querySelectorAll('[data-wda-edit]').forEach(btn => {
      btn.addEventListener('click', () => _openWdaForm(parseInt(btn.dataset.wdaEdit, 10)));
    });
    list.querySelectorAll('[data-wda-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = parseInt(btn.dataset.wdaDel, 10);
        const id  = _wdaAccounts[idx]?.id;
        if (!id) return;
        await fetch(`/api/webdav-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
        _wdaAccounts.splice(idx, 1);
        _renderWdaList();
        flashIndicator(`${ICONS.done} deleted`);
      });
    });
  }

  function _openWdaForm(idx) {
    _wdaEditIdx = idx;
    const acc = idx >= 0 ? _wdaAccounts[idx] : {};
    document.getElementById('wdaEditId').value   = acc.id    || '';
    document.getElementById('wdaLabel').value    = acc.label || '';
    document.getElementById('wdaUrl').value      = acc.url   || '';
    document.getElementById('wdaUser').value     = acc.user  || '';
    document.getElementById('wdaPass').value     = '';
    document.getElementById('wdaPass').placeholder = acc.hasPassword ? '••••••••' : 'password';
    document.getElementById('wdaTestResult').style.display = 'none';
    document.getElementById('webdavAccountForm').style.display = '';
  }

  function _closeWdaForm() {
    document.getElementById('webdavAccountForm').style.display = 'none';
    _wdaEditIdx = -1;
  }

  async function loadWebdavAccountsSettings() {
    try {
      _wdaAccounts = await fetch('/api/webdav-accounts').then(r => r.json());
    } catch { _wdaAccounts = []; }
    _renderWdaList();
    _closeWdaForm();
  }

  document.getElementById('webdavAccountAddBtn').addEventListener('click', () => _openWdaForm(-1));
  document.getElementById('wdaCancelBtn').addEventListener('click', _closeWdaForm);

  document.getElementById('wdaSaveBtn').addEventListener('click', async () => {
    const id    = document.getElementById('wdaEditId').value;
    const label = document.getElementById('wdaLabel').value.trim();
    const url   = document.getElementById('wdaUrl').value.trim();
    const user  = document.getElementById('wdaUser').value.trim();
    const pass  = document.getElementById('wdaPass').value;
    const body  = { label, url, user };
    if (pass) body.password = pass;
    try {
      let r;
      if (id) {
        r = await fetch(`/api/webdav-accounts/${encodeURIComponent(id)}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
      } else {
        r = await fetch('/api/webdav-accounts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const data = await r.json();
        if (data.id) document.getElementById('wdaEditId').value = data.id;
      }
      if (!r.ok) { flashIndicator(' error'); return; }
      await loadWebdavAccountsSettings();
      flashIndicator(`${ICONS.done} saved`);
    } catch { flashIndicator(' error'); }
  });

  document.getElementById('wdaTestBtn').addEventListener('click', async () => {
    const btn      = document.getElementById('wdaTestBtn');
    const resultEl = document.getElementById('wdaTestResult');
    const id       = document.getElementById('wdaEditId').value;
    if (!id) {
      resultEl.textContent = '✗ Save the account first to test connectivity.';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
      resultEl.style.display = '';
      return;
    }
    btn.disabled    = true;
    btn.textContent = 'Testing…';
    resultEl.style.display = 'none';
    try {
      const r = await fetch(`/api/webdav-accounts/${encodeURIComponent(id)}/test`, { method: 'POST' });
      const d = await r.json();
      resultEl.textContent = d.ok ? `✓ ${d.message || 'Connection successful'}` : `✗ ${d.error || 'Failed'}`;
      resultEl.className   = 'settings-webdav-result ' + (d.ok ? 'settings-webdav-result--ok' : 'settings-webdav-result--err');
    } catch {
      resultEl.textContent = '✗ Request failed';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
    }
    resultEl.style.display = '';
    btn.disabled    = false;
    btn.textContent = 'Test connection';
  });

  // ---- Webhook config (board-only, stored server-side) ----

  function _updateWebhookMenuItem(cfg) {
    const btn = document.getElementById('menuWebhook');
    if (cfg.enabled && cfg.name && cfg.url) {
      btn.querySelector('.header-dd-label').textContent = cfg.name;
      btn.style.display = '';
    } else {
      btn.style.display = 'none';
    }
  }

  async function loadWebhookSettings() {
    if (!API_BASE) return;
    try {
      const r = await fetch(`/api/${BOARD_NAME}/webhook-config`);
      if (!r.ok) return;
      const cfg = await r.json();
      document.getElementById('webhookEnabledToggle').checked = cfg.enabled;
      document.getElementById('webhookName').value            = cfg.name   || '';
      document.getElementById('webhookUrl').value             = cfg.url    || '';
      document.getElementById('webhookMethod').value          = cfg.method || 'POST';
      _updateWebhookMenuItem(cfg);
    } catch (_) {}
  }

  window.loadWebhookSettings = loadWebhookSettings;

  document.getElementById('webhookSaveBtn').addEventListener('click', async () => {
    const enabled = document.getElementById('webhookEnabledToggle').checked;
    const name    = document.getElementById('webhookName').value.trim();
    const url     = document.getElementById('webhookUrl').value.trim();
    const method  = document.getElementById('webhookMethod').value;
    const resultEl = document.getElementById('webhookSaveResult');
    resultEl.style.display = 'none';
    try {
      const r = await fetch(`/api/${BOARD_NAME}/webhook-config`, {
        method:  'PUT',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ enabled, name, url, method }),
      });
      const data = await r.json();
      if (!r.ok) {
        resultEl.textContent = '✗ ' + (data.error || 'Failed to save');
        resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
        resultEl.style.display = '';
        return;
      }
      _updateWebhookMenuItem({ enabled, name, url });
      flashIndicator(`${ICONS.done} saved`);
    } catch (_) { flashIndicator(' error'); }
  });

  function renderColorPalette() {
    const swatchHtml = colors => colors.map(c => `
      <div class="color-palette-item">
        <div class="color-palette-swatch" style="background:${c}"></div>
        <span class="color-palette-hex">${c}</span>
      </div>`).join('');
    document.getElementById('colorPaletteGrid').innerHTML =
      `<div class="color-palette-row">${swatchHtml(COLORS)}</div>` +
      `<p class="settings-item-desc" style="margin:15px 0 0">Used for notes:</p>` +
      `<div class="color-palette-row">${swatchHtml(COLORS_NEUTRAL)}</div>`;
  }

  // ---- Mail accounts (global / dashboard view) ----

  let _mailAccounts = [];
  let _mailEditIdx  = -1;
  let _mailDragIdx  = null;
  let _mailColor    = COLORS[0];

  function _renderMailColorRow() {
    document.getElementById('mailColorRow').innerHTML = COLORS.map(c =>
      `<div class="color-swatch${c === _mailColor ? ' selected' : ''}" style="background:${c}" data-mail-color="${c}"></div>`
    ).join('');
  }

  document.getElementById('mailColorRow').addEventListener('click', e => {
    const swatch = e.target.closest('[data-mail-color]');
    if (!swatch) return;
    _mailColor = swatch.dataset.mailColor;
    _renderMailColorRow();
  });

  function _renderMailList() {
    const list = document.getElementById('mailAccountsList');
    if (!_mailAccounts.length) {
      list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No mail accounts configured.</p>';
      return;
    }
    list.innerHTML = _mailAccounts.map((acc, i) => `
      <div class="calendar-account-row cs-source-row" draggable="true" data-mail-idx="${i}">
        <span class="cs-drag-handle" title="Drag to reorder">${_svgDragHandle()}</span>
        <div class="calendar-account-info">
          <strong>${escHtml(acc.label || '(no label)')}</strong>
          <span class="settings-item-desc">${escHtml(acc.host || '')}:${escHtml(String(acc.port || 993))} · ${escHtml(acc.user || '')}</span>
        </div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-mail-edit="${i}" title="Edit">${SVGICONS.edit(14, 14)}</button>
          <button class="btn btn--icon" data-mail-del="${i}" title="Delete">${_svgDelete()}</button>
        </div>
      </div>`).join('');

    list.querySelectorAll('[data-mail-edit]').forEach(btn => {
      btn.addEventListener('click', () => _openMailForm(parseInt(btn.dataset.mailEdit, 10)));
    });
    list.querySelectorAll('[data-mail-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        _mailAccounts.splice(parseInt(btn.dataset.mailDel, 10), 1);
        _renderMailList();
        _saveMailConfig();
      });
    });

    list.querySelectorAll('.cs-source-row').forEach(row => {
      const i = parseInt(row.dataset.mailIdx, 10);

      row.addEventListener('dragstart', e => {
        _mailDragIdx = i;
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => row.classList.add('cs-row-dragging'), 0);
      });
      row.addEventListener('dragend', () => {
        _mailDragIdx = null;
        list.querySelectorAll('.cs-source-row').forEach(r => r.classList.remove('cs-row-dragging', 'cs-row-drag-over'));
      });
      row.addEventListener('dragover', e => {
        if (_mailDragIdx === null || _mailDragIdx === i) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        list.querySelectorAll('.cs-source-row').forEach(r => r.classList.remove('cs-row-drag-over'));
        row.classList.add('cs-row-drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('cs-row-drag-over'));
      row.addEventListener('drop', e => {
        e.preventDefault();
        if (_mailDragIdx === null || _mailDragIdx === i) return;
        const [moved] = _mailAccounts.splice(_mailDragIdx, 1);
        _mailAccounts.splice(i, 0, moved);
        _renderMailList();
        _saveMailConfig();
      });
    });
  }

  function _openMailForm(idx) {
    _mailEditIdx = idx;
    const acc = idx >= 0 ? _mailAccounts[idx] : {};
    document.getElementById('mailEditId').value      = acc.id || '';
    document.getElementById('mailLabel').value       = acc.label || '';
    document.getElementById('mailHost').value        = acc.host || '';
    document.getElementById('mailPort').value        = acc.port ?? 993;
    document.getElementById('mailTls').checked       = acc.tls !== false;
    document.getElementById('mailUser').value        = acc.user || '';
    document.getElementById('mailPass').value        = '';
    document.getElementById('mailPass').placeholder  = acc.hasPassword ? '••••••••' : 'password';
    document.getElementById('mailFolder').value      = acc.folder || '';
    document.getElementById('mailMaxMessages').value = acc.maxMessages ?? 20;
    document.getElementById('mailWebUrl').value      = acc.webInterfaceUrl || '';
    document.getElementById('mailSentFolder').value  = acc.sentFolder || '';
    document.getElementById('mailTrashFolder').value = acc.trashFolder || '';
    const smtp = acc.smtp || {};
    document.getElementById('mailSmtpHost').value    = smtp.host || '';
    document.getElementById('mailSmtpPort').value    = smtp.port || '';
    document.getElementById('mailSmtpSecure').value  = smtp.secure === true ? 'ssl' : smtp.secure === false ? 'starttls' : 'auto';
    document.getElementById('mailSmtpUser').value    = smtp.user || '';
    document.getElementById('mailSmtpPass').value    = '';
    document.getElementById('mailSmtpPass').placeholder = smtp.hasPassword ? '••••••••' : 'same as IMAP';
    document.getElementById('mailFromName').value    = smtp.fromName || '';
    document.getElementById('mailFromAddress').value = smtp.fromAddress || '';
    _mailColor = acc.color || COLORS[0];
    _renderMailColorRow();
    document.getElementById('mailTestResult').style.display = 'none';
    document.getElementById('mailAccountForm').style.display = '';
  }

  function _closeMailForm() {
    document.getElementById('mailAccountForm').style.display = 'none';
    _mailEditIdx = -1;
  }

  async function _saveMailConfig() {
    try {
      const cfg = await fetch('/api/dashboard/config').then(r => r.json());
      await fetch('/api/dashboard/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...cfg, mailAccounts: _mailAccounts }),
      });
      flashIndicator(`${ICONS.done} saved`);
    } catch { flashIndicator(' error'); }
  }

  // ---- Trusted senders (remote images allowed; shared with dashboard.js `_mailTrusted`) ----

  function _renderMailTrusted(senders, error) {
    const list = document.getElementById('mailTrustedList');
    document.getElementById('mailTrustedCount').textContent = error ? '' : `(${senders.length})`;
    if (error) { list.innerHTML = `<p class="settings-item-desc mail-trusted-error">${escHtml(error)}</p>`; return; }
    if (!senders.length) {
      list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No trusted senders yet — tick "Load images" and then "Trust sender" on a mail, or add an address below.</p>';
      return;
    }
    list.innerHTML = [...senders].sort().map(addr => `
      <div class="calendar-account-row mail-trusted-row">
        <div class="calendar-account-info"><span class="mail-trusted-addr">${escHtml(addr)}</span></div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-trusted-del="${escHtml(addr)}" title="Remove ${escHtml(addr)}" aria-label="Remove ${escHtml(addr)}">${_svgDelete()}</button>
        </div>
      </div>`).join('');
  }

  async function loadMailTrusted() {
    try {
      const r = await fetch('/api/dashboard/mail-trusted-senders');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const senders = (await r.json()).senders || [];
      _mailTrusted = new Set(senders);   // refresh the mail views' cache too
      _mailSyncTrustedBadges();
      _renderMailTrusted(senders);
    } catch (err) {
      _renderMailTrusted([], `Could not load trusted senders: ${err.message}`);
    }
  }

  async function _changeMailTrusted(addr, trusted) {
    try {
      await _mailSetTrusted(addr, trusted);
      _renderMailTrusted([..._mailTrusted]);
      flashIndicator(`${ICONS.done} saved`);
      return true;
    } catch {
      flashIndicator(' error');
      return false;
    }
  }

  document.getElementById('mailTrustedList').addEventListener('click', e => {
    const del = e.target.closest('[data-trusted-del]');
    if (del) _changeMailTrusted(del.dataset.trustedDel, false);
  });

  document.getElementById('mailTrustedForm').addEventListener('submit', async e => {
    e.preventDefault();
    const input = document.getElementById('mailTrustedInput');
    // Accepts "a@b" as well as a pasted "Name <a@b>"
    const addr = _mailSenderAddr({ from: input.value });
    if (!addr) { input.setCustomValidity('Enter an e-mail address'); input.reportValidity(); return; }
    input.setCustomValidity('');
    if (await _changeMailTrusted(addr, true)) input.value = '';
  });
  document.getElementById('mailTrustedInput').addEventListener('input', e => e.target.setCustomValidity(''));

  // ---- Hidden folders (mail view tree; shared with mailview.js `_mvHidden`) ----

  function _renderMailHidden(folders, error) {
    const list = document.getElementById('mailHiddenList');
    const rows = [];
    for (const [accId, paths] of Object.entries(folders || {})) {
      const acc = _mailAccounts.find(a => a.id === accId);
      for (const p of paths || []) rows.push({ accId, path: p, label: acc ? (acc.label || acc.user || accId) : accId });
    }
    document.getElementById('mailHiddenCount').textContent = error ? '' : `(${rows.length})`;
    if (error) { list.innerHTML = `<p class="settings-item-desc mail-trusted-error">${escHtml(error)}</p>`; return; }
    if (!rows.length) { list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No hidden folders.</p>'; return; }
    rows.sort((a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path));
    list.innerHTML = rows.map(r => `
      <div class="calendar-account-row mail-trusted-row">
        <div class="calendar-account-info"><span class="mail-trusted-addr">${escHtml(r.path)}</span><span class="settings-item-desc">${escHtml(r.label)}</span></div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-hidden-show="${escHtml(r.accId)}" data-hidden-path="${escHtml(r.path)}" title="Show ${escHtml(r.path)} again" aria-label="Show ${escHtml(r.path)} again">${_svgEye()}</button>
        </div>
      </div>`).join('');
  }

  let _mailHiddenFolders = {};
  async function loadMailHidden() {
    try {
      const r = await fetch('/api/dashboard/mail-hidden-folders');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      _mailHiddenFolders = (await r.json()).folders || {};
      _renderMailHidden(_mailHiddenFolders);
    } catch (err) {
      _renderMailHidden({}, `Could not load hidden folders: ${err.message}`);
    }
  }

  document.getElementById('mailHiddenList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-hidden-show]');
    if (!btn) return;
    const accountId = btn.dataset.hiddenShow, path = btn.dataset.hiddenPath;
    try {
      const r = await fetch('/api/dashboard/mail-hidden-folders', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, folders: (_mailHiddenFolders[accountId] || []).filter(p => p !== path) }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      _mailHiddenFolders = (await r.json()).folders || {};
      _renderMailHidden(_mailHiddenFolders);
      // An open mail view shows the folder right away
      if (typeof _mvHidden !== 'undefined') { _mvHidden.delete(`${accountId}\n${path}`); _mvRenderTree(); }
      flashIndicator(`${ICONS.done} saved`);
    } catch { flashIndicator(' error'); }
  });

  async function loadMailSettings() {
    try {
      const cfg = await fetch('/api/dashboard/config').then(r => r.json());
      _mailAccounts = (cfg.mailAccounts || []).map(a => ({ ...a }));
    } catch {
      _mailAccounts = [];
    }
    _renderMailList();
    _closeMailForm();
    loadMailTrusted();
    loadMailHidden();
  }

  document.getElementById('mailAddBtn').addEventListener('click', () => _openMailForm(-1));
  document.getElementById('mailCancelAccountBtn').addEventListener('click', _closeMailForm);

  document.getElementById('mailSaveAccountBtn').addEventListener('click', () => {
    const id   = document.getElementById('mailEditId').value || ('ma-' + Math.random().toString(36).slice(2, 10));
    const pass = document.getElementById('mailPass').value;
    const acc  = {
      id,
      label:          document.getElementById('mailLabel').value.trim(),
      host:           document.getElementById('mailHost').value.trim(),
      port:           parseInt(document.getElementById('mailPort').value, 10) || 993,
      tls:            document.getElementById('mailTls').checked,
      user:           document.getElementById('mailUser').value.trim(),
      folder:         document.getElementById('mailFolder').value.trim() || undefined,
      maxMessages:    parseInt(document.getElementById('mailMaxMessages').value, 10) || 20,
      webInterfaceUrl: document.getElementById('mailWebUrl').value.trim() || undefined,
      sentFolder:     document.getElementById('mailSentFolder').value.trim() || undefined,
      trashFolder:    document.getElementById('mailTrashFolder').value.trim() || undefined,
      color:          _mailColor,
    };
    if (pass) acc.password = pass;
    const smtpHost = document.getElementById('mailSmtpHost').value.trim();
    if (smtpHost) {
      const secure   = document.getElementById('mailSmtpSecure').value;
      const smtpPass = document.getElementById('mailSmtpPass').value;
      acc.smtp = {
        host:        smtpHost,
        port:        parseInt(document.getElementById('mailSmtpPort').value, 10) || undefined,
        secure:      secure === 'ssl' ? true : secure === 'starttls' ? false : 'auto',
        user:        document.getElementById('mailSmtpUser').value.trim() || undefined,
        fromName:    document.getElementById('mailFromName').value.trim() || undefined,
        fromAddress: document.getElementById('mailFromAddress').value.trim() || undefined,
      };
      if (smtpPass) acc.smtp.password = smtpPass;
    }

    if (_mailEditIdx >= 0) {
      _mailAccounts[_mailEditIdx] = acc;
    } else {
      _mailAccounts.push(acc);
    }
    _closeMailForm();
    _renderMailList();
    _saveMailConfig();
  });

  document.getElementById('mailTestAccountBtn').addEventListener('click', async () => {
    const btn      = document.getElementById('mailTestAccountBtn');
    const resultEl = document.getElementById('mailTestResult');
    const id = document.getElementById('mailEditId').value;
    if (!id) {
      resultEl.textContent = '✗ Save the account first to test connectivity.';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
      resultEl.style.display = '';
      return;
    }
    btn.disabled    = true;
    btn.textContent = 'Testing…';
    resultEl.style.display = 'none';
    try {
      const r = await fetch(`/api/dashboard/mail/${encodeURIComponent(id)}/test`, { method: 'POST' });
      const d = await r.json();
      resultEl.textContent = d.ok ? '✓ Connection successful' : `✗ ${d.error || 'Failed'}`;
      resultEl.className   = 'settings-webdav-result ' + (d.ok ? 'settings-webdav-result--ok' : 'settings-webdav-result--err');
    } catch {
      resultEl.textContent = '✗ Request failed';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
    }
    resultEl.style.display = '';
    btn.disabled    = false;
    btn.textContent = 'Test connection';
  });

  // ---- Calendar accounts (global / dashboard view) ----

  let _calAccounts  = [];   // in-memory list while settings modal is open
  let _calEditIdx   = -1;   // index of account being edited, -1 = new
  let _calDragIdx   = null;
  let _calColor    = COLORS[0];

  function _renderCalColorRow() {
    document.getElementById('calColorRow').innerHTML = COLORS.map(c =>
      `<div class="color-swatch${c === _calColor ? ' selected' : ''}" style="background:${c}" data-cal-color="${c}"></div>`
    ).join('');
  }

  document.getElementById('calColorRow').addEventListener('click', e => {
    const swatch = e.target.closest('[data-cal-color]');
    if (!swatch) return;
    _calColor = swatch.dataset.calColor;
    _renderCalColorRow();
  });

  function _renderCalendarList() {
    const list = document.getElementById('calendarAccountsList');
    if (!_calAccounts.length) {
      list.innerHTML = '<p class="settings-item-desc" style="margin:4px 0 8px">No calendar accounts configured.</p>';
      return;
    }
    list.innerHTML = _calAccounts.map((acc, i) => `
      <div class="calendar-account-row cs-source-row" draggable="true" data-cal-idx="${i}">
        <span class="cs-drag-handle" title="Drag to reorder">${_svgDragHandle()}</span>
        <div class="calendar-account-info">
          <strong>${escHtml(acc.label || '(no label)')}</strong>
          <span class="settings-item-desc">${escHtml(acc.type === 'ical-url' ? 'iCal URL' : 'CalDAV')} · ${escHtml(acc.url || '')}</span>
        </div>
        <div class="calendar-account-actions">
          <button class="btn btn--icon" data-cal-edit="${i}" title="Edit">${SVGICONS.edit(14, 14)}</button>
          <button class="btn btn--icon" data-cal-del="${i}" title="Delete">${_svgDelete()}</button>
        </div>
      </div>`).join('');

    list.querySelectorAll('[data-cal-edit]').forEach(btn => {
      btn.addEventListener('click', () => _openCalForm(parseInt(btn.dataset.calEdit, 10)));
    });
    list.querySelectorAll('[data-cal-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        _calAccounts.splice(parseInt(btn.dataset.calDel, 10), 1);
        _renderCalendarList();
        _saveCalendarConfig();
      });
    });

    list.querySelectorAll('.cs-source-row').forEach(row => {
      const i = parseInt(row.dataset.calIdx, 10);
      row.addEventListener('dragstart', e => {
        _calDragIdx = i;
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => row.classList.add('cs-row-dragging'), 0);
      });
      row.addEventListener('dragend', () => {
        _calDragIdx = null;
        list.querySelectorAll('.cs-source-row').forEach(r => r.classList.remove('cs-row-dragging', 'cs-row-drag-over'));
      });
      row.addEventListener('dragover', e => {
        if (_calDragIdx === null || _calDragIdx === i) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        list.querySelectorAll('.cs-source-row').forEach(r => r.classList.remove('cs-row-drag-over'));
        row.classList.add('cs-row-drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('cs-row-drag-over'));
      row.addEventListener('drop', e => {
        e.preventDefault();
        if (_calDragIdx === null || _calDragIdx === i) return;
        const [moved] = _calAccounts.splice(_calDragIdx, 1);
        _calAccounts.splice(i, 0, moved);
        _renderCalendarList();
        _saveCalendarConfig();
      });
    });
  }

  function _openCalForm(idx) {
    _calEditIdx = idx;
    const acc = idx >= 0 ? _calAccounts[idx] : {};
    document.getElementById('calEditId').value        = acc.id || '';
    document.getElementById('calLabel').value         = acc.label || '';
    document.getElementById('calType').value          = acc.type || 'caldav';
    document.getElementById('calUrl').value           = acc.url || '';
    document.getElementById('calCalendarName').value  = acc.calendarName || '';
    document.getElementById('calUser').value          = acc.user || '';
    document.getElementById('calPass').value          = '';
    document.getElementById('calPass').placeholder    = acc.hasPassword ? '••••••••' : 'password';
    document.getElementById('calWebUrl').value        = acc.webInterfaceUrl || '';
    document.getElementById('calLookahead').value     = acc.lookaheadDays ?? 7;
    _calColor = acc.color || COLORS[0];
    _renderCalColorRow();
    document.getElementById('calTestResult').style.display = 'none';
    document.getElementById('calendarAccountForm').style.display = '';
  }

  function _closeCalForm() {
    document.getElementById('calendarAccountForm').style.display = 'none';
    _calEditIdx = -1;
  }

  async function _saveCalendarConfig() {
    try {
      const cfg = await fetch('/api/dashboard/config').then(r => r.json());
      const tzSel = document.getElementById('dashDefaultTimezone');
      const defaultTimezone = tzSel ? tzSel.value : undefined;
      const groupedEl = document.getElementById('calGroupedToggle');
      const patch = { ...cfg, calendarAccounts: _calAccounts };
      if (defaultTimezone !== undefined) patch.defaultTimezone = defaultTimezone;
      if (groupedEl) patch.calendarGrouped = groupedEl.checked;
      await fetch('/api/dashboard/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      flashIndicator(`${ICONS.done} saved`);
    } catch { flashIndicator(' error'); }
  }

  async function loadCalendarSettings() {
    try {
      const cfg = await fetch('/api/dashboard/config').then(r => r.json());
      _calAccounts = (cfg.calendarAccounts || []).map(a => ({ ...a }));

      const groupedEl = document.getElementById('calGroupedToggle');
      if (groupedEl) groupedEl.checked = cfg.calendarGrouped !== false;

      // Populate defaultTimezone selector
      const tzSel = document.getElementById('dashDefaultTimezone');
      if (tzSel) {
        tzSel.innerHTML = '';
        const blankOpt = document.createElement('option');
        blankOpt.value = ''; blankOpt.textContent = '\u2014 Browser timezone (default) \u2014';
        tzSel.appendChild(blankOpt);
        try {
          const tzs = Intl.supportedValuesOf('timeZone');
          const groups = {};
          for (const tz of tzs) {
            const region = tz.includes('/') ? tz.split('/')[0] : 'Other';
            if (!groups[region]) groups[region] = [];
            groups[region].push(tz);
          }
          for (const [region, tzList] of Object.entries(groups).sort()) {
            const og = document.createElement('optgroup');
            og.label = region;
            for (const tz of tzList) {
              const opt = document.createElement('option');
              opt.value = tz; opt.textContent = tz;
              og.appendChild(opt);
            }
            tzSel.appendChild(og);
          }
        } catch { /* Intl.supportedValuesOf not available */ }
        tzSel.value = cfg.defaultTimezone || '';

        tzSel.onchange = () => _saveCalendarConfig();
      }
    } catch {
      _calAccounts = [];
    }
    _renderCalendarList();
    _closeCalForm();
  }

  document.getElementById('calGroupedToggle').addEventListener('change', _saveCalendarConfig);
  document.getElementById('calendarAddBtn').addEventListener('click', () => _openCalForm(-1));
  document.getElementById('calCancelAccountBtn').addEventListener('click', _closeCalForm);

  document.getElementById('calSaveAccountBtn').addEventListener('click', () => {
    const id    = document.getElementById('calEditId').value || ('ca-' + Math.random().toString(36).slice(2, 10));
    const pass  = document.getElementById('calPass').value;
    const acc   = {
      id,
      label:          document.getElementById('calLabel').value.trim(),
      type:           document.getElementById('calType').value,
      url:            document.getElementById('calUrl').value.trim(),
      calendarName:   document.getElementById('calCalendarName').value.trim() || undefined,
      user:           document.getElementById('calUser').value.trim(),
      webInterfaceUrl: document.getElementById('calWebUrl').value.trim() || undefined,
      lookaheadDays:  parseInt(document.getElementById('calLookahead').value, 10) || 7,
      color:          _calColor,
    };
    if (pass) acc.password = pass;
    // else omit — server merges existing password

    if (_calEditIdx >= 0) {
      _calAccounts[_calEditIdx] = acc;
    } else {
      _calAccounts.push(acc);
    }
    _closeCalForm();
    _renderCalendarList();
    _saveCalendarConfig();
  });

  document.getElementById('calTestAccountBtn').addEventListener('click', async () => {
    const btn      = document.getElementById('calTestAccountBtn');
    const resultEl = document.getElementById('calTestResult');
    const id = document.getElementById('calEditId').value;
    if (!id) {
      resultEl.textContent = '✗ Save the account first to test connectivity.';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
      resultEl.style.display = '';
      return;
    }
    btn.disabled    = true;
    btn.textContent = 'Testing…';
    resultEl.style.display = 'none';
    try {
      const r = await fetch(`/api/dashboard/calendar/${encodeURIComponent(id)}/test`, { method: 'POST' });
      const d = await r.json();
      resultEl.textContent = d.ok
        ? `✓ ${d.detail || 'Connection successful'}`
        : `✗ ${d.error || 'Failed'}`;
      resultEl.className   = 'settings-webdav-result ' + (d.ok ? 'settings-webdav-result--ok' : 'settings-webdav-result--err');
    } catch {
      resultEl.textContent = '✗ Request failed';
      resultEl.className   = 'settings-webdav-result settings-webdav-result--err';
    }
    resultEl.style.display = '';
    btn.disabled    = false;
    btn.textContent = 'Test connection';
  });

  document.getElementById('menuSettings').addEventListener('click', () => {
    hideMenu();
    openSettings();
  });
  document.getElementById('settingsCloseBtn').addEventListener('click', closeSettings);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeSettings(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && backdrop.style.display !== 'none') closeSettings();
  });

  if (_isBoard) {
    document.getElementById('boardRenameBtn').addEventListener('click', async () => {
      const input  = document.getElementById('boardRenameInput');
      const errEl  = document.getElementById('boardRenameError');
      const newName = input.value.trim().toLowerCase();
      errEl.style.display = 'none';
      if (!newName || newName === BOARD_NAME) return;
      if (!/^[a-z0-9][a-z0-9-]*$/.test(newName)) {
        errEl.textContent = 'Only lowercase letters, digits and hyphens.';
        errEl.style.display = 'block';
        return;
      }
      if (newName === 'inbox') {
        errEl.textContent = '"inbox" is a reserved name.';
        errEl.style.display = 'block';
        return;
      }
      backdrop.style.display = 'none';
      if (!await showConfirm(`Rename board "${BOARD_NAME}" to "${newName}"?`, { okLabel: 'Rename' })) {
        backdrop.style.display = 'flex';
        return;
      }
      try {
        const r = await fetch(`/api/boards/${encodeURIComponent(BOARD_NAME)}/rename`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newName }),
        });
        const data = await r.json();
        if (!r.ok) { backdrop.style.display = 'flex'; errEl.textContent = data.error || 'Failed to rename.'; errEl.style.display = 'block'; return; }
        window.location.replace(`${BASE_PATH}/board/${newName}`);
      } catch (e) {
        backdrop.style.display = 'flex'; errEl.textContent = 'Failed to rename.'; errEl.style.display = 'block';
      }
    });

    document.getElementById('boardDeleteBtn').addEventListener('click', async () => {
      backdrop.style.display = 'none';
      if (await showConfirm(`Delete board "${BOARD_NAME}" and all its cards? This cannot be undone.`, { okLabel: 'Delete', danger: true })) {
        await fetch(`/api/boards/${encodeURIComponent(BOARD_NAME)}`, { method: 'DELETE' });
        window.location.href = appUrl('/');
      } else {
        backdrop.style.display = 'flex';
      }
    });

    function flashSaved() {
      const el = document.getElementById('settingsSaveIndicator');
      if (!el) return;
      el.textContent = `${ICONS.done} saved`;
      el.classList.add('settings-save-indicator--visible');
      clearTimeout(el._t);
      el._t = setTimeout(() => el.classList.remove('settings-save-indicator--visible'), 1500);
    }

    let descTimer = null;
    document.getElementById('boardDescription').addEventListener('input', () => {
      clearTimeout(descTimer);
      descTimer = setTimeout(() => {
        (state.settings ??= {}).description = document.getElementById('boardDescription').value.trim() || undefined;
        schedulesSave();
        flashSaved();
      }, 600);
    });

    document.getElementById('dateEditToggle').addEventListener('change', e => {
      dateEditMode = e.target.checked;
    });

    document.getElementById('inboxDateToggle').addEventListener('change', e => {
      (state.settings ??= {}).inboxWithDate = e.target.checked || undefined;
      schedulesSave();
      flashSaved();
    });

    document.getElementById('boardArchivedToggle').addEventListener('change', e => {
      (state.settings ??= {}).archived = e.target.checked || undefined;
      schedulesSave();
      flashSaved();
    });

    document.getElementById('persistCollapseToggle').addEventListener('change', e => {
      (state.settings ??= {}).persistCollapse = e.target.checked || undefined;
      if (!e.target.checked) state.settings.collapsedColumnIds = undefined;
      persistCollapseState();
      schedulesSave();
      flashSaved();
    });

    document.getElementById('autoSaveDialogsToggle').addEventListener('change', e => {
      (state.settings ??= {}).autoSaveDialogs = e.target.checked || undefined;
      schedulesSave();
      flashSaved();
    });

    document.getElementById('hideDoneInOverviewToggle').addEventListener('change', e => {
      // default is true — only store explicitly when false
      (state.settings ??= {}).hideDoneInOverview = e.target.checked ? undefined : false;
      schedulesSave();
      flashSaved();
    });

    document.getElementById('autoSaveIntervalInput').addEventListener('change', e => {
      const val = Math.max(1, Math.min(60, parseInt(e.target.value) || 5));
      e.target.value = val;
      (state.settings ??= {}).autoSaveIntervalMin = val === 5 ? undefined : val;
      schedulesSave();
      flashSaved();
    });

    document.getElementById('cardsPerPageSelect').addEventListener('change', e => {
      const val = parseInt(e.target.value, 10);
      (state.settings ??= {}).cardsPerPage = CARDS_PER_PAGE_STEPS.includes(val) && val !== CARDS_PER_PAGE ? val : undefined;
      for (const id of Object.keys(colVisible)) delete colVisible[id];
      for (const id of Object.keys(colLoadedGroups)) delete colLoadedGroups[id];
      render();
      schedulesSave();
      flashSaved();
    });

    document.getElementById('boardExportBtn').addEventListener('click', async () => {
      const r = await fetch(API);
      const data = await r.json();
      const dt = new Date().toISOString().replace(/:/g, '-').replace('T', '_').slice(0, 19);
      const filename = `jc-kanban-${BOARD_NAME}-${dt}.json`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    });

    document.getElementById('boardImportBtn').addEventListener('click', () => {
      // Open file picker synchronously inside the user-gesture handler — any await
      // before input.click() causes Firefox to revoke the file reference.
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;

        let rawText;
        try {
          rawText = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload  = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsText(file, 'utf-8');
          });
        } catch (err) {
          alert(
            'The file could not be read.\n\n' +
            'This is usually a browser permission issue — your browser may not have access to files in this location.\n\n' +
            'Try copying the file to your home directory or Downloads folder and importing from there.'
          );
          return;
        }

        let data;
        try { data = JSON.parse(rawText); }
        catch (err) { alert('Invalid JSON file: ' + err.message); return; }

        if (isTrelloExport(data)) {
          const listCount = (data.lists || []).filter(l => !l.closed).length;
          const cardCount = (data.cards || []).filter(c => !c.closed).length;
          if (!await showConfirm(
            `Trello export detected: ${listCount} lists, ${cardCount} cards. Convert and import?`,
            { okLabel: 'Import' }
          )) return;
          data = convertTrelloExport(data);
        } else {
          if (!await showConfirm(
            `Import will overwrite all data in "${BOARD_NAME}". This cannot be undone.`,
            { okLabel: 'Import', danger: true }
          )) return;
        }

        const r = await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        if (!r.ok) { alert('Server error: ' + await r.text()); return; }
        closeSettings();
        await load();
      });
      input.click();
    });

    document.getElementById('settingsNotesExportBtn').addEventListener('click', async () => {
      if (!API_BASE) return;
      const r = await fetch(`${API_BASE}/notes/export`);
      if (!r.ok) { console.error('Export failed', r.status); return; }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `notes-${BOARD_NAME}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    });

    function renderTrackedCols() {
      const list    = document.getElementById('trackedColsList');
      const tracked = new Set(state.settings?.trackedColumns || []);
      const defaultCol = t => /inbox/i.test(t) || /^todo$/i.test(t) || /^in.?progress$/i.test(t) || /^doing$/i.test(t);
      list.innerHTML = state.columns.filter(col => !defaultCol(col.title)).map(col => `
        <label class="tracked-col-item">
          <input type="checkbox" class="tracked-col-cb" value="${escHtml(col.title)}"${tracked.has(col.title) ? ' checked' : ''}>
          <span class="tracked-col-dot" style="background:${escHtml(col.color || 'var(--text-muted)')}"></span>
          <span class="tracked-col-name">${escHtml(col.title)}</span>
        </label>`).join('');
      list.querySelectorAll('.tracked-col-cb').forEach(cb => {
        cb.addEventListener('change', () => {
          const selected = [...list.querySelectorAll('.tracked-col-cb:checked')].map(c => c.value);
          (state.settings ??= {}).trackedColumns = selected.length ? selected : undefined;
          schedulesSave();
          flashSaved();
        });
      });
    }

  }
})();

// ---- Trello import ----
function isTrelloExport(data) {
  return Array.isArray(data.lists) && Array.isArray(data.cards) && !Array.isArray(data.columns);
}

function convertTrelloExport(trello) {
  const COLOR_MAP = {
    yellow: '#f59e0b', blue: '#3b82f6', green: '#10b981', orange: '#f97316',
    purple: '#7c6af7', red: '#ef4444', pink: '#ec4899', sky: '#06b6d4',
    lime: '#84cc16', black: '#374151',
  };

  const cardsByList = {};
  for (const card of (trello.cards || [])) {
    if (card.closed) continue;
    (cardsByList[card.idList] ??= []).push(card);
  }

  const columns = [...(trello.lists || [])]
    .filter(l => !l.closed)
    .sort((a, b) => a.pos - b.pos)
    .map(list => ({
      id:    'id-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join(''),
      title: list.name,
      cards: [...(cardsByList[list.id] || [])]
        .sort((a, b) => a.pos - b.pos)
        .map(card => {
          const created = new Date(parseInt(card.id.slice(0, 8), 16) * 1000)
            .toISOString().slice(0, 10);
          const color = card.labels?.[0]?.color
            ? COLOR_MAP[card.labels[0].color] || null : null;
          const c = { id: 'id-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join(''), text: card.name, created };
          if (card.desc)                c.description = card.desc;
          if (card.due)                 c.endDate     = card.due.slice(0, 10);
          if (card.dueComplete)         c.done        = true;
          if (color)                    c.color       = color;
          if (card.url && !c.text.startsWith('#')) c.link = card.url;
          return c;
        }),
    }));

  return { columns };
}

// ---- URL hash routing ----
/** `?find=<phrase>` of a deep link (/board/<b>?find=…#card:<id>) — read once and removed from the URL. */
function _takeFindParam() {
  const u = new URL(location.href);
  const q = u.searchParams.get('find');
  if (q === null) return '';
  u.searchParams.delete('find');
  history.replaceState(null, '', u.pathname + u.search + u.hash);
  return q;
}

async function handleUrlHash() {
  const hash = location.hash.slice(1);
  if (!hash) return;
  if (hash.startsWith('card:')) {
    const cardId = hash.slice(5);
    for (const col of state.columns) {
      const card = col.cards.find(c => c.id === cardId);
      if (card) {
        const find = _takeFindParam();
        openEditModal(col.id, card);
        if (find) window.openModalFind?.('cardDesc', find);
        return;
      }
    }
  } else if (hash === 'settings') {
    history.replaceState(null, '', location.pathname + location.search);
    openSettings();
  } else if (hash.startsWith('note:')) {
    const noteId = hash.slice(5);
    const ns = window._notesModule?.getNotesState() || {};
    if (window._notesModule?.findNotePage(noteId, ns.items || ns.pages || [])) {
      const find = _takeFindParam();
      await window._notesModule.openNoteModal(noteId, false, { openSidebar: true });
      if (find) window.openModalFind?.('notePageDesc', find);
    } else {
      document.getElementById('noteModal').style.display = 'none';
      const loadingEl = document.getElementById('noteModalLoading');
      if (loadingEl) loadingEl.style.display = 'none';
    }
  }
}

// ---- Notes module wiring ----

function _createCardInInbox(text) {
  if (!text?.trim()) return null;
  const withDate = state.settings?.inboxWithDate ?? false;
  const now = new Date();
  const title = withDate
    ? `Inbox ${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.`
    : 'Inbox';
  let inbox = state.columns.find(c => c.title === title);
  if (!inbox) {
    const inboxCols = state.columns.filter(c => /^inbox/i.test(c.title));
    if (inboxCols.length) {
      const parseDate = t => {
        const m = t.match(/(\d{2})\.(\d{2})\./);
        if (!m) return new Date(0);
        const d = new Date(now.getFullYear(), +m[2] - 1, +m[1]);
        if (d - now > 7 * 86400000) d.setFullYear(d.getFullYear() - 1);
        return d;
      };
      inbox = inboxCols.reduce((a, b) => parseDate(b.title) > parseDate(a.title) ? b : a);
    }
  }
  if (!inbox) {
    inbox = { id: uid(), title, cards: [], color: '#06b6d4' };
    state.columns.unshift(inbox);
    render();
  }
  const cardId = uid();
  inbox.cards.unshift({ id: cardId, text: text.trim(), color: inbox.color || '#06b6d4', created: new Date().toISOString().slice(0, 10) });
  schedulesSave();
  render();
  return cardId;
}

// ---- After-auth routing ----
// ---- Skin (Settings → Appearance) ----
// <html data-skin="<id>"> activates styles/skin-<id>.css; 'default' = no attribute. Cached in localStorage
// so skin.js can apply it before the first paint; the server value wins after login.
function currentSkin() { return document.documentElement.dataset.skin || 'default'; }

function applySkin(skin) {
  if (!skin || skin === 'default') delete document.documentElement.dataset.skin;
  else document.documentElement.dataset.skin = skin;
  try { localStorage.setItem('app-skin', skin || 'default'); } catch { /* storage blocked */ }
}

async function loadAppearance() {
  try {
    const r = await fetch('/api/appearance');
    if (r.ok) applySkin((await r.json()).skin);
  } catch { /* keep the cached skin */ }
}

async function afterAuth() {
  loadAppearance();
  if (typeof loadTemplates === 'function') await loadTemplates();
  if (ROUTE !== 'board') { await initToday(); return; }
  if (location.hash.startsWith('#note:')) {
    document.getElementById('noteModal').style.display = 'flex';
    const loadingEl = document.getElementById('noteModalLoading');
    if (loadingEl) loadingEl.style.display = 'flex';
  }
  // Prime WebDAV, webhook config and recurring tasks (board only) — independent requests, in
  // parallel; the card attachment set is fetched alongside, so the first render already has it
  const attachSet = typeof fetchCardAttachSet === 'function' ? fetchCardAttachSet() : null;
  await Promise.all([
    typeof loadWebdavSettings  === 'function' ? loadWebdavSettings()  : null,
    typeof loadWebhookSettings === 'function' ? loadWebhookSettings() : null,
    typeof loadRecurringTasks  === 'function' ? loadRecurringTasks()  : null,
  ]);
  document.title = `jc://${BOARD_NAME}/`;
  document.getElementById('boardSwitchWrap').style.display = '';
  document.getElementById('notesToggleBtn').style.display = '';
  document.getElementById('todayBtn').style.display = '';   // dashboard (Today) link, all screen sizes
  // Mail and calendar: their views cover the board (overlay host, dashboard.js); on small screens they move
  // from the header to the menu. The open view's icon is hidden (_syncViewHeader) — close / Escape return to the board
  for (const [id, menuId, open] of [
    ['dashboardCalBtn',  'menuCalendar', () => openCalView()],
    ['dashboardMailBtn', 'menuMail',     () => openMailView()],
  ]) {
    const btn = document.getElementById(id);
    btn.classList.add('header-menu-btn--hide-mobile');
    btn.style.display = '';
    btn.onclick = async () => { await _initOverlayHost(); open(); };
    const item = document.getElementById(menuId);
    item.classList.add('is-enabled');
    item.onclick = async () => { window.hideMenu?.(); await _initOverlayHost(); open(); };
  }
  if (window.matchMedia('(min-width: 640px)').matches) document.getElementById('schedToggleBtn').style.display = '';
  // ?cal= / ?mail= on a board URL (reload, back / forward, card links): the view first, then the board behind it
  await _overlayViewsFromUrl();
  // New mail in the mail view (open over the board): the same check as on Today (today.js)
  if (typeof _todayMailWatch === 'function') _todayMailWatch();
  if (attachSet) cardAttachMap = await attachSet;
  await load();
  if (typeof ensureScheduledColumn === 'function' && state.settings?.scheduledColumnId && state.columns.find(c => c.id === state.settings.scheduledColumnId)) ensureScheduledColumn();
  await editorReady;   // the notes module creates its Markdown editor right away (editor.js globals)
  window._notesModule = _createNotesModule();
  // If the sidebar was open on last visit, open it immediately and show a
  // loading indicator so the panel is visible while notes are being fetched.
  if (state.settings?.notesSidebarOpen) {
    window._notesModule.restoreNotesSidebar();
    const treeBody = document.getElementById('notesTreeBody');
    if (treeBody) treeBody.innerHTML = '<p class="notes-empty notes-loading">Loading\u2026</p>';
  }
  await window._notesModule.loadNotes();
  if (!attachSet) loadCardAttachSet();
  handleUrlHash();
}

/**
 * Create the notes module for the current board context. Board pages create it once
 * on load; Today creates it lazily (in-place note editing) and switches its board via
 * setBoard(). Never call twice — initNotes wires listeners on singleton DOM elements.
 */
function _createNotesModule(extra = {}) {
  return initNotes({
    apiBase:      API_BASE,
    boardName:    BOARD_NAME,
    webdavEnabled: !!(window.WEBDAV_CFG?.enabled),
    ...extra,
    hooks: {
      scheduleSave:       () => schedulesSave(),
      // Linked notes changed (load, link / unlink): only a different set of linked cards changes the board
      render:             () => { if (_noteLinkedKey() !== _renderedNoteLinkedKey) render(); },
      showConfirm:        (msg, opts) => showConfirm(msg, opts),
      showMessage:        msg => showMessage(msg),
      escHtml:            s => escHtml(s),
      openEditModal:      (colId, card) => openEditModal(colId, card),
      uid:                () => uid(),
      getColumns:         () => state.columns,
      getSettings:        () => state.settings,
      getCardAttachCount: id => cardAttachMap.get(id) ?? null,
      createCard:         text => _createCardInInbox(text),
      ...(extra.hooks || {}),
    },
    icons: {
      collapse:         ICONS.collapse,
      expand:           ICONS.expand,
      done:             ICONS.done,
      svgNetworkFolder: _svgNetworkFolder,
      svgFolder:        _svgFolder,
      svgDelete:        _svgDelete,
      svgClose:         _svgClose,
      svgAttachment:    _svgAttachment,
      svgAttachmentSm:  (w, h) => _svgAttachment(w, h),
      svgDownload:      _svgDownload,
      svgFullscreen:    _svgFullscreen,
      svgOpenLink:      _svgOpenLink,
      svgFileImage:     _svgFileImage,
      svgFilePdf:       _svgFilePdf,
      svgFileWeb:       _svgFileWeb,
      svgLink:          _svgLink,
      svgLinkedCards:   _svgLinkedCards,
      svgSync:          _svgSync,
    },
    markdown: { render: text => DOMPurify.sanitize(marked.parse(text)), fileView: text => _mdAttachmentElement(text) },
    editor: {
      create:         (id, opts) => createMarkdownEditor(id, opts),
      setValue:       (id, text) => setEditorValue(id, text),
      getValue:       id => getEditorValue(id),
      isActive:       id => isEditorActive(id),
      focus:          id => focusEditor(id),
      applyFormat:    (id, fmt, text) => applyEditorFormat(id, fmt, text),
      insertAtCursor: (id, text) => insertAtCursor(id, text),
      addAttachment:  (id, md, image) => addAttachmentLink(id, md, image),
    },
    print: {
      buildItem: _buildPrintItem,
      trigger:   _triggerPrint,
      fmtDate:   _fmtPrintDate,
    },
  });
}

function cardsTooltip(cards) {
  const lines = cards.slice(0, 8).map(({ board, text }) => {
    const short = text.length > 35 ? text.slice(0, 35) + '…' : text;
    return `${board}: ${short}`;
  });
  if (cards.length > 8) lines.push(`${cards.length - 8} further cards …`);
  return lines.join('\n');
}

/**
 * Create a board and open it (Today Boards tile).
 * Returns an error message, or null after navigating to the new board.
 */
async function createBoardAndOpen(rawName) {
  const name = String(rawName || '').trim().toLowerCase();
  if (!name) return 'Enter a board name.';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return 'Use only lowercase letters, digits and hyphens.';
  if (name === 'inbox') return '"inbox" is a reserved name.';
  try {
    const r = await fetch(`/api/boards/${encodeURIComponent(name)}`, { method: 'POST' });
    const data = await r.json();
    if (!r.ok) return data.error || 'Failed to create board.';
    window.location.href = `${BASE_PATH}/board/${name}`;
    return null;
  } catch {
    return 'Failed to create board.';
  }
}

// ---- Board switcher click menu ----
(function () {
  const wrap = document.getElementById('boardSwitchWrap');
  const btn  = document.getElementById('headerHomeBtn');
  const menu = document.getElementById('boardSwitchMenu');

  async function toggleBoardMenu(e) {
    e.preventDefault();
    if (menu.classList.contains('open')) { closeBoardMenu(); return; }
    try {
      const boards = await fetch('/api/boards').then(r => r.json());
      // All active boards; only on a board page the current one is left out (on Today BOARD_NAME is just the
      // context of the last in-place edit)
      const others = boards.filter(b => !b.archived && !(ROUTE === 'board' && b.name === BOARD_NAME));
      // A calendar / mail view covering the board: the board itself comes first — a click closes the view
      const covered = ROUTE === 'board' && document.body.classList.contains('view-open');
      const current = covered
        ? `<a class="board-switch-item board-switch-item--current" href="${BASE_PATH}/board/${encodeURIComponent(BOARD_NAME)}" data-board-current title="Close the view, back to this board">${escHtml(BOARD_NAME)}</a>` : '';
      // The dashboard has its own header icon (#todayBtn) — the menu lists boards only
      menu.innerHTML = current + (others
        .map(b => `<a class="board-switch-item" href="${BASE_PATH}/board/${encodeURIComponent(b.name)}">${escHtml(b.name)}</a>`)
        .join('') || (current ? '' : '<span class="board-switch-item board-switch-empty">No other boards</span>'));
    } catch { return; }
    menu.classList.add('open');
    btn.classList.add('open');
  }

  function closeBoardMenu() { menu.classList.remove('open'); btn.classList.remove('open'); }

  btn.addEventListener('click', toggleBoardMenu);
  menu.addEventListener('click', e => {
    if (!e.target.closest('[data-board-current]') || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    e.preventDefault();
    closeBoardMenu();
    if (_mvIsOpen()) closeMailView();
    if (_cvIsOpen()) closeCalView();
  });

  // Capture phase: other menu buttons stop propagation, but opening their menu must close this one
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) closeBoardMenu(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeBoardMenu(); });
})();
