'use strict';
/**
 * E2E — chat bot widget (features/chatbot): the shared widget from the chatbot repo in the Kanban app.
 *
 * The widget files come from the chatbot repo checkout (CHATBOT_SRC, default ../../../../chatbot next to the
 * kanban checkout) and every /api/chat/* call is mocked with page.route — no chatbot container, no Claude.
 * Skipped when the chatbot repo is not checked out.
 *
 * Scenarios: E-CB-1 … E-CB-10
 */
const { test, expect } = require('@playwright/test');
const fs   = require('fs');
const path = require('path');

const AUTH_STATE  = path.join(__dirname, '.auth-state.json');
const CHATBOT_SRC = process.env.CHATBOT_SRC || path.resolve(__dirname, '../../../../chatbot');
const WIDGET_JS   = path.join(CHATBOT_SRC, 'widget', 'chat-widget.js');
const WIDGET_CSS  = path.join(CHATBOT_SRC, 'widget', 'chat-widget.css');
const SETTINGS_JS = path.join(CHATBOT_SRC, 'widget', 'chat-settings.js');

test.skip(!fs.existsSync(WIDGET_JS), `chatbot repo not found at ${CHATBOT_SRC} (set CHATBOT_SRC)`);

/** Mocks the chatbot service behind /api/chat/*; `state` collects the requests and holds the history. */
async function mockChat(page, state) {
  state.history = state.history || [];
  state.rev = state.rev || 1;
  state.sent = [];
  await page.route('**/api/chat/**', async r => {
    const url = new URL(r.request().url());
    const p = url.pathname.replace(/^.*\/api\/chat\//, '');
    const json = body => r.fulfill({ json: body });
    if (p === 'widget.js')  return r.fulfill({ body: fs.readFileSync(WIDGET_JS),  contentType: 'text/javascript' });
    if (p === 'widget.css') return r.fulfill({ body: fs.readFileSync(WIDGET_CSS), contentType: 'text/css' });
    if (p === 'settings.js') return r.fulfill({ body: fs.readFileSync(SETTINGS_JS), contentType: 'text/javascript' });
    if (p === 'config' && r.request().method() === 'PUT') {
      state.put = JSON.parse(r.request().postData());
      return json({ ...(state.config || {}), enabled: true });
    }
    if (p === 'config')     return json(state.config || { enabled: true, proxy: '', timeout: 180, mcp_url: '', mcp: true, profile: 'kanban' });
    if (p === 'status')     return json({ enabled: true, ok: true, checks: [] });
    if (p === 'model')      return json({ model: 'sonnet' });
    if (p === 'history') {
      const rev = url.searchParams.get('rev');
      if (rev && Number(rev) === state.rev) return json({ rev: state.rev, unchanged: true });
      return json({ rev: state.rev, session_id: state.history.length ? 's-1' : null, history: state.history, usage: null,
                    idle_ms: state.history.length ? 1000 : null, pending: null, timeout_s: 1800 });
    }
    if (p === 'message') {
      const body = JSON.parse(r.request().postData());
      state.sent.push(body);
      // answered at once: the next history sync shows question + answer
      state.history.push({ role: 'user', text: body.message, ts: 1 });
      state.history.push({ role: 'assistant', text: state.answer || 'Done.', ts: 2, meta: { session_id: 's-1', elapsed_ms: 1200, total_tokens: 2000 } });
      state.rev += 1;
      return json({ job_id: 'j-1', session_id: 's-1' });
    }
    if (p === 'reset') { state.history = []; state.rev += 1; return json({ rev: state.rev, history: [], pending: null, timeout_s: 1800 }); }
    if (p === 'log') return json({ entries: [] });
    if (p === 'system-prompt') return json({ template: 'You help with {{app_url}}.', values: { app_url: 'http://x/' }, chars: 22 });
    if (p === 'config/test') {
      state.test = JSON.parse(r.request().postData());
      return json({ ok: true, checks: [{ key: 'container', label: 'Container', ok: true, detail: 'running' },
                                      { key: 'ollama_proxy', label: 'Ollama proxy', ok: false, detail: 'refused', hint: 'Start `ollama`' }] });
    }
    return r.fulfill({ status: 404, json: { detail: 'not mocked' } });
  });
}

test.describe('chat bot widget', () => {
  test.use({ storageState: AUTH_STATE });

  test('E-CB-1 widget in the Kanban look: app panel classes, English texts, theme tokens, own storage prefix', async ({ page }) => {
    const state = {};
    await mockChat(page, state);
    await page.goto('/today');
    const bubble = page.locator('#cv-chat-bubble');
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveAttribute('title', 'Open assistant');
    await bubble.click();
    const panel = page.locator('#cv-chat-panel');
    await expect(panel).toHaveClass(/\bpanel\b/);
    await expect(panel).toHaveClass(/\bopen\b/);
    await expect(page.locator('#cv-chat-header')).toHaveClass(/\bpanel-hdr\b/);
    await expect(page.locator('#cv-chat-send')).toHaveText('Send');
    await expect(page.locator('#cv-chat-input')).toHaveAttribute('placeholder', 'Type a message…');
    await expect(page.locator('#cv-chat-header .cv-chat-brand')).toHaveText('Assistant');
    const look = await page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('cv-chat-panel'));
      const root = getComputedStyle(document.documentElement);
      return {
        primary: root.getPropertyValue('--chat-primary').trim(),
        accent: root.getPropertyValue('--accent').trim(),
        font: cs.fontFamily,
        ui: localStorage.getItem('kb_chat_ui'),
        cvUi: localStorage.getItem('cv_chat_ui'),
      };
    });
    expect(look.primary).toBe(look.accent);   // styles/chatbot.css maps the widget tokens to the app's
    expect(look.primary).not.toBe('#1B3A5C'); // not the CV-App default
    expect(look.font).toMatch(/DM Mono/);
    expect(JSON.parse(look.ui)).toMatchObject({ open: true });
    expect(look.cvUi).toBeNull();
  });

  test('E-CB-2 send: context + app URL go along, the answer is rendered as Markdown with a link into the app', async ({ page }) => {
    const state = { answer: 'You have **2** boards: [jobs](http://localhost/board/jobs).' };
    await mockChat(page, state);
    await page.goto('/today');
    await page.locator('#cv-chat-bubble').click();
    await page.locator('#cv-chat-input').fill('How many boards?');
    await page.locator('#cv-chat-send').click();
    await expect(page.locator('.cv-msg.assistant')).toContainText('You have 2 boards');
    await expect(page.locator('.cv-msg.assistant strong')).toHaveText('2');
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ message: 'How many boards?', context: { view: 'today', area: 'Today' } });
    expect(state.sent[0].app_url).toMatch(/^http:\/\/localhost:\d+\/$/);
    expect(state.sent[0].context.url).toMatch(/^http:\/\/localhost:\d+\/today/);   // page URL (no card / note open)
    // "New" clears the conversation for everyone (POST /reset); default width 360 px < 455: in the burger menu
    await expect(page.locator('.cv-chat-hactions #cv-chat-clear')).toBeAttached();
    await page.locator('#cv-chat-burger').click();
    await page.locator('#cv-chat-clear').click();
    await expect(page.locator('.cv-msg.assistant')).toHaveCount(0);
  });

  test('E-CB-3 docked column (wide window): at most a third of the window, the page makes room via --chat-dock-r', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockChat(page, {});
    // stored width wider than allowed: the column is limited to a third of the window
    await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true, dock: true, dockW: 900 })));
    await page.goto('/today');
    await expect(page.locator('#cv-chat-panel')).toHaveClass(/cv-docked/);
    const r = await page.evaluate(() => ({
      pad: parseFloat(getComputedStyle(document.body).paddingRight),
      w: document.getElementById('cv-chat-panel').getBoundingClientRect().width,
      top: document.getElementById('cv-chat-panel').getBoundingClientRect().top,
      hdr: document.querySelector('body > header').getBoundingClientRect(),
    }));
    expect(Math.round(r.pad)).toBe(Math.round(r.w));
    expect(r.w).toBeLessThanOrEqual(Math.floor(1600 / 3));
    // the column starts below the app header, which keeps the full window width above it
    expect(r.hdr.bottom).toBeGreaterThan(0);
    expect(Math.round(r.top)).toBe(Math.round(r.hdr.bottom));
    expect(Math.round(r.hdr.right)).toBe(1600);
  });

  test('E-CB-10 event dialog open: the docked chat stays usable (non-modal dialog + own backdrop), page blocked, Escape closes', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const state = {};
    await mockChat(page, state);
    await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true, dock: true, dockW: 480 })));
    await page.goto('/today');
    await expect(page.locator('#cv-chat-panel')).toHaveClass(/cv-docked/);
    await page.evaluate(() => openCalEventModal('ca-x', null, { accountId: 'ca-x' }));
    const modal = page.locator('#calEventModal');
    await expect(modal).toBeVisible();
    await expect(page.getByTestId('cal-event-backdrop')).toBeVisible();
    await page.fill('#calEventTitle', 'Dentist');

    // the page behind is blocked by the backdrop, the chat is not; dialog beside the column
    const r = await page.evaluate(() => {
      const chat = document.getElementById('cv-chat-panel').getBoundingClientRect();
      const dlg = document.getElementById('calEventModal').getBoundingClientRect();
      const behind = document.elementFromPoint(40, 600);
      const input = document.getElementById('cv-chat-input').getBoundingClientRect();
      return { dlgRight: dlg.right, chatLeft: chat.left, behind: behind?.id,
        chatHit: document.elementFromPoint(input.left + 10, input.top + 10)?.id };
    });
    expect(r.behind).toBe('calEventBackdrop');
    expect(r.chatHit).toBe('cv-chat-input');
    expect(r.dlgRight).toBeLessThanOrEqual(r.chatLeft);

    // typing and sending in the chat while the dialog stays open
    await page.locator('#cv-chat-input').click();
    await page.keyboard.type('Which day is free?');
    await page.keyboard.press('Enter');
    await expect.poll(() => state.sent.length).toBe(1);
    expect(state.sent[0].message).toBe('Which day is free?');
    await expect(modal).toBeVisible();
    await expect(page.locator('#calEventTitle')).toHaveValue('Dentist');

    // Escape in the dialog closes it together with its backdrop
    await page.locator('#calEventTitle').press('Escape');
    await expect(modal).toBeHidden();
    await expect(page.getByTestId('cal-event-backdrop')).toBeHidden();
  });

  test('E-CB-9 docked chat + notes sidebar on a board: both start below the app header with equally high headers', async ({ page, request }) => {
    const board = 'e2e-chatnotes';
    await request.post(`/api/boards/${board}`);
    try {
      await page.setViewportSize({ width: 1800, height: 900 });
      await mockChat(page, {});
      await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true, dock: true, dockW: 500 })));
      await page.goto(`/board/${board}`);
      await expect(page.locator('#cv-chat-panel')).toHaveClass(/cv-docked/);
      const toggle = page.locator('#notesToggleBtn');
      await toggle.waitFor({ state: 'visible' });
      if (!(await page.locator('#notesSidebar').evaluate(el => el.classList.contains('notes-sidebar--open')))) await toggle.click();
      await expect(page.locator('#notesSidebar')).toHaveClass(/notes-sidebar--open/);
      const r = await page.evaluate(() => {
        const box = sel => document.querySelector(sel).getBoundingClientRect();
        return { hdr: box('body > header'), chat: box('#cv-chat-header'), notes: box('.notes-sidebar-header') };
      });
      expect(Math.round(r.chat.top)).toBe(Math.round(r.hdr.bottom));
      expect(Math.round(r.notes.top)).toBe(Math.round(r.hdr.bottom));
      expect(Math.round(r.notes.height)).toBe(Math.round(r.chat.height));
    } finally {
      await request.delete(`/api/boards/${board}`).catch(() => {});
    }
  });

  test('E-CB-7 phone: fullscreen chat, only model + burger in the header, hidden while a modal is open', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await mockChat(page, {});
    await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true })));
    await page.goto('/today');
    const panel = page.locator('#cv-chat-panel');
    await expect(panel).toHaveClass(/cv-compact/);
    // fullscreen: the whole visible area
    const box = await panel.boundingBox();
    expect(Math.round(box.width)).toBe(390);
    expect(Math.round(box.height)).toBe(740);
    // header: model selection and burger visible; the actions only in the menu
    await expect(page.locator('#cv-chat-model')).toBeVisible();
    await expect(page.locator('#cv-chat-burger')).toBeVisible();
    await expect(page.locator('#cv-chat-clear')).toBeHidden();
    await page.locator('#cv-chat-burger').click();
    await expect(page.locator('#cv-chat-clear')).toBeVisible();
    await expect(page.locator('#cv-chat-close')).toBeVisible();
    await page.locator('#cv-chat-clear').click();
    await expect(page.locator('#cv-chat-clear')).toBeHidden();   // menu closed after an action
    // a modal (here: settings) hides bubble and panel; they return when it closes
    await page.evaluate(() => { document.getElementById('settingsBackdrop').style.display = 'flex'; });
    await expect(panel).toBeHidden();
    await expect(page.locator('#cv-chat-bubble')).toBeHidden();
    await page.evaluate(() => { document.getElementById('settingsBackdrop').style.display = 'none'; });
    await expect(panel).toBeVisible();
  });
});

test.describe('chat bot widget — open dialogs', () => {
  test.use({ storageState: AUTH_STATE });

  test('E-CB-5 typing / Enter / Esc in the chat never reach the app\'s shortcuts: an open dialog stays open', async ({ page }) => {
    const state = {};
    await mockChat(page, state);
    await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true })));
    await page.goto('/today');
    await page.evaluate(() => openSettings());
    await expect(page.locator('#settingsBackdrop')).toBeVisible();
    await page.locator('#cv-chat-input').click();
    await page.keyboard.type('Status?');
    await page.keyboard.press('Enter');
    await expect(page.locator('.cv-msg.assistant')).toHaveCount(1);
    expect(state.sent.map(m => m.message)).toEqual(['Status?']);
    await page.locator('#cv-chat-input').press('Escape');
    await expect(page.locator('#settingsBackdrop')).toBeVisible();   // Esc in the chat is the chat's
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');                              // outside the chat it still closes the dialog
    await expect(page.locator('#settingsBackdrop')).toBeHidden();
  });

  test('E-CB-6 Settings → Chat bot: collapsed groups with green check, Ollama key hint, Save sends claude_enabled + ollama', async ({ page }) => {
    const state = { config: { enabled: true, claude_enabled: true, proxy: '', timeout: 180, mcp_url: '', mcp: true, profile: 'kanban',
      ollama_available: true, ollama_key_set: false, ollama_mcp_key_set: true, ollama_default_url: 'http://llm:8098',
      ollama_timeout_min: 30, ollama_timeout_max: 900,
      ollama: { enabled: false, url: '', model: '', timeout: 300, tools: true, skills: true, file_mode: 'session' } } };
    await mockChat(page, state);
    await page.goto('/today');
    await page.evaluate(() => openSettings());
    await page.getByRole('navigation').getByRole('button', { name: 'Chat bot' }).click();
    const claude = page.getByTestId('chatbot-claude');
    const ollama = page.getByTestId('chatbot-ollama');
    await expect(ollama).toBeVisible();
    // collapsed by default; Claude is enabled → green check, Ollama is off and lacks a key → none
    await expect(claude).not.toHaveAttribute('open', '');
    await expect(ollama).not.toHaveAttribute('open', '');
    await expect(page.getByTestId('chatbot-claude-ok')).toBeVisible();
    await expect(page.getByTestId('chatbot-ollama-ok')).toBeHidden();
    await ollama.locator('summary').click();
    await expect(page.getByTestId('chatbot-ollama-url')).toHaveAttribute('placeholder', 'http://llm:8098');
    await expect(page.getByTestId('chatbot-ollama-keys')).toContainText('OLLAMA_PROXY_KEY');
    await expect(page.getByTestId('chatbot-ollama-keys')).not.toContainText('OLLAMA_MCP_KEY');
    await page.locator('#chatbotOllamaEnabled + .settings-toggle-track').click();
    await expect(page.getByTestId('chatbot-ollama-ok')).toBeHidden();   // enabled but the key is missing → not configured
    await claude.locator('summary').click();
    await page.locator('#chatbotClaudeEnabled + .settings-toggle-track').click();
    await expect(page.getByTestId('chatbot-claude-ok')).toBeHidden();
    await page.getByTestId('chatbot-save').click();
    await expect.poll(() => state.put).toMatchObject({ claude_enabled: false, ollama: { enabled: true, timeout: 300, tools: true, file_mode: 'session' } });
    // form from the chatbot service (/api/chat/settings.js): the app's classes, prompt from the template, per-group test
    await expect(page.getByTestId('chatbot-save')).toHaveClass(/\bbtn-accent\b/);
    await expect(page.getByTestId('chatbot-prompt')).toHaveValue('You help with http://x/.');
    await page.getByTestId('chatbot-ollama-test').click();
    await expect(page.getByTestId('chatbot-ollama-result')).toContainText('Ollama proxy');
    await expect(page.getByTestId('chatbot-ollama-result')).not.toContainText('Container');
    await expect(page.getByTestId('chatbot-ollama-result')).toHaveClass(/settings-webdav-result--err/);
    expect(state.test).toMatchObject({ ollama_url: '' });
  });
});

test.describe('chat bot widget — signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('E-CB-4 not logged in: no chat over the login dialog', async ({ page }) => {
    await mockChat(page, {});
    await page.goto('/today');
    await expect(page.locator('#loginBackdrop')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/cv-chat-host-hidden/);
    await expect(page.locator('#cv-chat-bubble')).toBeHidden();
  });

  test('E-CB-8 2FA dialog shown (e.g. after an automatic logout): no chat either', async ({ page }) => {
    await mockChat(page, {});
    await page.addInitScript(() => localStorage.setItem('kb_chat_ui', JSON.stringify({ open: true })));
    await page.goto('/today');
    await page.evaluate(() => {
      document.getElementById('loginBackdrop').style.display = 'none';
      document.getElementById('twoFactorBackdrop').style.display = 'flex';
    });
    await expect(page.locator('body')).toHaveClass(/cv-chat-host-hidden/);
    await expect(page.locator('#cv-chat-bubble')).toBeHidden();
    await expect(page.locator('#cv-chat-panel')).toBeHidden();
    await page.evaluate(() => { document.getElementById('twoFactorBackdrop').style.display = 'none'; });
    await expect(page.locator('body')).not.toHaveClass(/cv-chat-host-hidden/);
  });
});
