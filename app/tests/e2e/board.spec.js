'use strict';
/**
 * E2E — 3.3 Column & card CRUD
 *
 * Each test resets the board to a known seed state before running.
 * Scenarios: E-B-1 … E-B-13, UR-E-1 … UR-E-5 (unread state)
 */
const { test, expect } = require('@playwright/test');
const path = require('path');
const fs   = require('fs');

const AUTH_STATE = path.join(__dirname, '.auth-state.json');
const BASE_URL   = process.env.E2E_BASE_URL;
const BOARD      = 'e2e-board';
const BOARD_URL  = `/board/${BOARD}`;

test.use({ storageState: AUTH_STATE });

// ---------------------------------------------------------------------------
// Authenticated API helpers
// ---------------------------------------------------------------------------
function authHeaders(extra = {}) {
  const state  = JSON.parse(fs.readFileSync(AUTH_STATE, 'utf8'));
  const cookie = state.cookies.find(c => c.name === 'kanban-session');
  return { Cookie: cookie ? `kanban-session=${cookie.value}` : '', ...extra };
}
/**
 * Resolves when the board autosave (debounced PATCH / PUT /api/:board/board) has been answered.
 * Call BEFORE the action that triggers the save, await it before reloading.
 */
function waitForBoardSave(page) {
  return page.waitForResponse(r =>
    ['PATCH', 'PUT'].includes(r.request().method()) &&
    new URL(r.url()).pathname.endsWith(`/api/${BOARD}/board`) && r.ok());
}

async function apiPost(urlPath, body) {
  return fetch(`${BASE_URL}${urlPath}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
async function apiPut(urlPath, body) {
  return fetch(`${BASE_URL}${urlPath}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
}
async function apiDelete(urlPath) {
  return fetch(`${BASE_URL}${urlPath}`, { method: 'DELETE', headers: authHeaders() });
}

// ---------------------------------------------------------------------------
// Board seed helpers
// ---------------------------------------------------------------------------
const SEED_STATE = {
  columns: [
    {
      id: 'col-todo',
      title: 'To Do',
      cards: [
        { id: 'id-card1', text: 'First Card',   created: '2024-01-01' },
        { id: 'id-card2', text: 'Second Card',  created: '2024-01-01', endDate: '2020-01-01' },
        { id: 'id-lab1',  text: '# Section Label', created: '2024-01-01' },
      ],
    },
  ],
};

async function resetBoard() {
  await apiPut(`/api/${BOARD}/board`, SEED_STATE);
}

// ---------------------------------------------------------------------------

test.describe('3.3 Column & card CRUD', () => {
  test.beforeAll(async () => {
    await apiPost(`/api/boards/${BOARD}`);
  });

  test.afterAll(async () => {
    await apiDelete(`/api/boards/${BOARD}`).catch(() => {});
  });

  test.beforeEach(async ({ page }) => {
    await resetBoard();
    await page.goto(BOARD_URL);
    await expect(page.locator('.column')).toHaveCount(1, { timeout: 10_000 });
  });

  // E-B-1 ------------------------------------------------------------------
  test('E-B-1: add column via button → column appears with title input', async ({ page }) => {
    await page.click('.add-column-btn');
    await expect(page.locator('.column')).toHaveCount(2);
    const newCol = page.locator('.column').nth(1);
    await expect(newCol.locator('.column-title')).toBeVisible();
  });

  // E-B-2 ------------------------------------------------------------------
  test('E-B-2: rename column → title persists after reload', async ({ page }) => {
    const titleInput = page.locator('.column-title').first();
    const saved = waitForBoardSave(page);
    await titleInput.fill('Renamed Column');
    await titleInput.blur();
    await saved;   // autosave answered (a fixed delay was flaky under load)
    await page.reload();
    await expect(page.locator('.column-title').first()).toHaveValue('RENAMED COLUMN');
  });

  // E-B-3 ------------------------------------------------------------------
  test('E-B-3: delete column via context menu → column removed', async ({ page }) => {
    await page.locator('.column .col-btn').first().click();
    await expect(page.locator('#colContextMenu')).toBeVisible();
    await page.hover('#colCtxSettings');
    await page.click('#colCtxDelete');
    await expect(page.locator('#dialogBackdrop')).toBeVisible();
    await page.click('#dialogOkBtn');
    await expect(page.locator('.column')).toHaveCount(0);
  });

  // E-B-4 ------------------------------------------------------------------
  test('E-B-4: add card via + button → fill title → card visible', async ({ page }) => {
    await page.click('.add-card-btn');
    await expect(page.locator('#modal')).toBeVisible();
    await page.fill('#cardText', 'New Test Card');
    await page.click('#modalSubmitBtn');
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('.card').filter({ hasText: 'New Test Card' })).toBeVisible();
  });

  // E-B-5 ------------------------------------------------------------------
  test('E-B-5: edit card → change title and description → card updated', async ({ page }) => {
    const card = page.locator('.card').filter({ hasText: 'First Card' }).first();
    await card.click();
    await expect(page.locator('#modal')).toBeVisible();
    await page.fill('#cardText', 'Edited Card');
    await page.evaluate(() => window.setEditorValue('cardDesc', '**bold text**'));
    await page.click('#modalSubmitBtn');
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('.card').filter({ hasText: 'Edited Card' })).toBeVisible();
  });

  // E-B-14 -----------------------------------------------------------------
  test('E-B-14: card info "Separator" checkbox follows a "# " title and adds / removes it', async ({ page }) => {
    // Card dialog: the inline card info edits the title field
    await page.locator('.card').filter({ hasText: 'First Card' }).first().click();
    await expect(page.locator('#modal')).toBeVisible();
    await page.click('#cardInfoBtn');
    const box = page.locator('#cardInfoInlineContent [data-ci="separator"]');
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(page.locator('#cardText')).toHaveValue('# First Card');
    await box.uncheck();
    await expect(page.locator('#cardText')).toHaveValue('First Card');
    await page.fill('#cardText', '# Typed');
    await expect(box).toBeChecked();
    await page.fill('#cardText', 'Typed');
    await expect(box).not.toBeChecked();
    await box.check();
    await page.click('#modalSubmitBtn');
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('.card.card--label').filter({ hasText: 'Typed' })).toBeVisible();

    // Info dialog: a separator card is ticked; unticking saves the card without "# "
    await page.evaluate(() => openCardInfo(state.columns[0].cards.find(c => c.id === 'id-lab1')));
    const dlgBox = page.locator('#cardInfoContent [data-ci="separator"]');
    await expect(dlgBox).toBeChecked();
    const saved = waitForBoardSave(page);
    await dlgBox.uncheck();
    await expect(page.locator('#cardInfoContent .card-info-title')).toHaveText('Section Label');
    await saved;
    await expect(page.locator('.card:not(.card--label)').filter({ hasText: 'Section Label' })).toBeVisible();
    await page.click('#cardInfoCloseBtn');
    await page.reload();
    await expect(page.locator('.card:not(.card--label)').filter({ hasText: 'Section Label' })).toBeVisible();
  });

  // E-B-6 ------------------------------------------------------------------
  test('E-B-6: delete card via context menu → card removed', async ({ page }) => {
    const card = page.locator('.card').filter({ hasText: 'First Card' }).first();
    await card.click({ button: 'right' });
    await expect(page.locator('#contextMenu')).toBeVisible();
    await page.click('#ctxDelete');
    await expect(page.locator('#dialogBackdrop')).toBeVisible();
    await page.click('#dialogOkBtn');
    await expect(page.locator('.card').filter({ hasText: 'First Card' })).toHaveCount(0);
  });

  // E-B-12 -----------------------------------------------------------------
  test('E-B-12: click into a scrolled preview → editor draws the lines around the cursor, not only the cursor line', async ({ page }) => {
    const desc = Array.from({ length: 150 }, (_, i) => `Sentence number ${i + 1} of the long description. ` + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(6)).join('\n\n');
    const seed = structuredClone(SEED_STATE);
    seed.columns[0].cards[0].description = desc;
    await apiPut(`/api/${BOARD}/board`, seed);
    await page.reload();
    await page.locator('.card').filter({ hasText: 'First Card' }).first().click();
    await expect(page.locator('#modal')).toBeVisible();
    const preview = page.locator('#cardDesc-mount .cm-preview');
    await expect(preview).toContainText('Sentence number 150');
    // Scroll the preview into the middle and click a paragraph in its lower part
    await preview.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
    const target = await preview.evaluate(el => {
      const r = el.getBoundingClientRect();
      const p = [...el.querySelectorAll('p')].find(p => p.getBoundingClientRect().top > r.top + r.height * 0.6);
      const pr = p.getBoundingClientRect();
      return { x: pr.left + 20, y: pr.top + pr.height / 2, text: p.textContent };
    });
    await page.mouse.click(target.x, target.y);
    await expect(page.locator('#cardDesc-mount .cm-editor')).toBeVisible();
    await page.waitForTimeout(300);
    // Every probe point across the editor's visible area lands on a drawn line (undrawn lines are a .cm-gap / blank)
    const probe = await page.locator('#cardDesc-mount .cm-scroller').evaluate(sc => {
      const r = sc.getBoundingClientRect();
      const x = r.left + r.width / 2, misses = [], texts = new Set();
      for (let y = r.top + 14; y < r.bottom - 14; y += 15) {
        const line = document.elementFromPoint(x, y)?.closest('.cm-line');
        if (!line) misses.push(Math.round(y - r.top)); else texts.add(line.textContent.trim());
      }
      return { misses, texts: [...texts] };
    });
    expect(probe.misses).toEqual([]);
    expect(probe.texts).toContain(target.text.trim());
  });

  // E-B-13 -----------------------------------------------------------------
  test('E-B-13: Obsidian footnotes in the card preview — numbers, list at the end, jump + popover', async ({ page }) => {
    const seed = structuredClone(SEED_STATE);
    seed.columns[0].cards[0].description = 'Claim one[^src] and two^[inline note].\n\n[^src]: The **source**\n';
    await apiPut(`/api/${BOARD}/board`, seed);
    await page.reload();
    await page.locator('.card').filter({ hasText: 'First Card' }).first().click();
    const preview = page.locator('#cardDesc-mount .cm-preview');
    await expect(preview.locator('sup.footnote-ref')).toHaveText(['1', '2']);
    await expect(preview.locator('section.footnotes li')).toHaveCount(2);
    await expect(preview).not.toContainText('[^src]');
    await preview.locator('sup.footnote-ref').first().hover();
    await expect(page.locator('.fn-popover')).toBeVisible();
    await expect(page.locator('.fn-popover strong')).toHaveText('source');
    // Clicking a reference jumps to the footnote and does not open the editor
    await preview.locator('sup.footnote-ref a').first().click();
    await expect(preview.locator('section.footnotes li').first()).toHaveClass(/fn-flash/);
    await expect(page.locator('#cardDesc-mount .cm-editor')).toBeHidden();
  });

  // E-B-7 ------------------------------------------------------------------
  test('E-B-7: card with # prefix renders as label with no edit button', async ({ page }) => {
    const label = page.locator('.card--label');
    await expect(label).toBeVisible();
    await expect(label.locator('.more-btn')).toHaveCount(0);
  });

  // E-B-8 ------------------------------------------------------------------
  test('E-B-8: card with past endDate shows overdue indicator', async ({ page }) => {
    await expect(page.locator('.card--overdue').filter({ hasText: 'Second Card' })).toBeVisible();
  });

  // E-B-9 ------------------------------------------------------------------
  test('E-B-9: mark card as done → card shows done style and checkmark', async ({ page }) => {
    const card = page.locator('.card').filter({ hasText: 'First Card' }).first();
    await card.click({ button: 'right' });
    await expect(page.locator('#contextMenu')).toBeVisible();
    await page.click('#ctxDone');
    await expect(page.locator('.card--done').filter({ hasText: 'First Card' })).toBeVisible();
    await expect(page.locator('.card--done .card-done-mark').first()).toBeVisible();
  });

  // E-B-10 -----------------------------------------------------------------
  test('E-B-10: 31+ cards shows load-more button; clicking it reveals all', async ({ page }) => {
    const cards = Array.from({ length: 35 }, (_, i) => ({
      id: `id-lm${String(i).padStart(2, '0')}`,
      text: `Load More Card ${i + 1}`,
      created: '2024-01-01',
    }));
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-big', title: 'Big Column', cards }],
    });
    await page.reload();
    await expect(page.locator('.column')).toHaveCount(1);
    await expect(page.locator('.load-more-btn')).toBeVisible();
    await page.click('.load-more-btn');
    await expect(page.locator('.load-more-btn')).toBeHidden();
  });

  // UR-E-1 … UR-E-4: unread state -------------------------------------------
  async function seedUnread(page) {
    const seed = JSON.parse(JSON.stringify(SEED_STATE));
    seed.columns[0].cards[0].unread = true;
    await apiPut(`/api/${BOARD}/board`, seed);
    await page.reload();
    await expect(page.locator('.card--unread')).toHaveCount(1, { timeout: 10_000 });
  }

  test('UR-E-1: unread card is marked; opening it marks it read (persisted)', async ({ page }) => {
    await seedUnread(page);
    await expect(page.locator('.card--unread').filter({ hasText: 'First Card' })).toBeVisible();
    const saved = waitForBoardSave(page);
    await page.locator('.card').filter({ hasText: 'First Card' }).first().click();
    await expect(page.locator('#modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.card--unread')).toHaveCount(0);
    await saved;
    await page.reload();
    await expect(page.locator('.card').filter({ hasText: 'First Card' })).toBeVisible();
    await expect(page.locator('.card--unread')).toHaveCount(0);
  });

  test('UR-E-2: context menu toggles read / unread', async ({ page }) => {
    await seedUnread(page);
    const card = page.locator('.card').filter({ hasText: 'First Card' }).first();
    await card.click({ button: 'right' });
    await expect(page.locator('#ctxReadLabel')).toHaveText(/Mark as read/);
    await page.click('#ctxRead');
    await expect(page.locator('.card--unread')).toHaveCount(0);

    await page.locator('.card').filter({ hasText: 'First Card' }).first().click({ button: 'right' });
    await expect(page.locator('#ctxReadLabel')).toHaveText(/Mark as unread/);
    await page.click('#ctxRead');
    await expect(page.locator('.card--unread').filter({ hasText: 'First Card' })).toBeVisible();
  });

  test('UR-E-3: reordering within the column marks the card read', async ({ page }) => {
    await seedUnread(page);
    const cards = page.locator('.column .cards').first();
    const box = await cards.boundingBox();
    await page.locator('.card').filter({ hasText: 'First Card' }).first()
      .dragTo(cards, { targetPosition: { x: box.width / 2, y: box.height - 5 } });
    await expect(page.locator('.card--unread')).toHaveCount(0);
  });

  test('UR-E-4: API-imported card shows as unread', async ({ page }) => {
    await apiPost(`/api/${BOARD}/import`, [{ text: 'Imported via API' }]);
    await page.reload();
    await expect(page.locator('.card--unread').filter({ hasText: 'Imported via API' })).toBeVisible({ timeout: 10_000 });
  });

  test('UR-E-5: clicking the card link marks the card read (persisted)', async ({ page, context }) => {
    const seed = JSON.parse(JSON.stringify(SEED_STATE));
    Object.assign(seed.columns[0].cards[0], { unread: true, link: 'https://example.com/' });
    await apiPut(`/api/${BOARD}/board`, seed);
    await page.reload();
    await expect(page.locator('.card--unread')).toHaveCount(1, { timeout: 10_000 });

    const popup = context.waitForEvent('page');
    const saved = waitForBoardSave(page);
    await page.locator('.card').filter({ hasText: 'First Card' }).first().locator('.card-link-badge').click();
    await (await popup).close();
    await expect(page.locator('.card--unread')).toHaveCount(0);
    await expect(page.locator('#modal')).toBeHidden();
    await saved;
    await page.reload();
    await expect(page.locator('.card').filter({ hasText: 'First Card' })).toBeVisible();
    await expect(page.locator('.card--unread')).toHaveCount(0);
  });

  test('E-B-11: one "Settings" menu item; on a board the dialog starts with the board settings and switches to global', async ({ page }) => {
    const navLabels = () => page.locator('#settingsNavList .settings-nav-item').allTextContents();
    await page.click('#headerMenuBtn');
    await expect(page.locator('#menuSettings')).toHaveText('Settings');
    await expect(page.locator('#headerDropdown')).not.toContainText('Global settings');
    await page.click('#menuSettings');
    await expect(page.locator('#settingsBackdrop')).toBeVisible();
    await expect(page.locator('#settingsTitle')).toHaveText(`Settings: ${BOARD}`);
    const scope = page.locator('#settingsScope');
    await expect(scope).toBeVisible();
    await expect(scope.locator('[data-scope="board"]')).toHaveClass(/active/);
    let labels = await navLabels();
    expect(labels).toContain('Danger zone');
    expect(labels).not.toContain('Appearance');

    await scope.locator('[data-scope="global"]').click();
    await expect(page.locator('#settingsTitle')).toHaveText('Settings');
    await expect(scope.locator('[data-scope="global"]')).toHaveClass(/active/);
    labels = await navLabels();
    expect(labels).toEqual(expect.arrayContaining(['Appearance', 'Dashboard', 'Templates', 'Sources', 'About']));
    // Database (local access only) and API Access sit below the Icon Library
    expect(labels.filter(l => ['Icon Library', 'Database', 'API Access', 'Prompts'].includes(l))).toEqual(['Icon Library', 'Database', 'API Access', 'Prompts']);
    expect(labels[0]).toBe('Appearance');
    expect(labels.indexOf('Sources')).toBe(labels.indexOf('Templates') - 1);
    expect(labels).not.toContain('Danger zone');
    expect(labels).not.toContain('Board');

    // Back to the board scope; reopening always starts there
    await scope.locator('[data-scope="board"]').click();
    expect(await navLabels()).toContain('Board');
    await page.click('#settingsBackdrop [data-close-via="settingsCloseBtn"]');
    await expect(page.locator('#settingsBackdrop')).toBeHidden();
    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await expect(scope.locator('[data-scope="board"]')).toHaveClass(/active/);

    // Today: global settings only, no switch
    await page.goto('/today');
    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await expect(page.locator('#settingsTitle')).toHaveText('Settings');
    await expect(scope).toBeHidden();
    expect(await navLabels()).not.toContain('Danger zone');
  });

  // E-B-15 -----------------------------------------------------------------
  // /api/prompts is mocked — the E2E server shares the real prompts database.
  test('E-B-15: Settings → Prompts adds, renames and deletes prompt fields, each with its own URL', async ({ page }) => {
    let stored = [{ key: 'searchProfile', label: 'Search Profile', value: 'dev' }, { key: 'searchRadius', label: 'Radius', value: '50 km' }];
    let putBody = null;
    await page.route(/\/api\/prompts(\?.*)?$/, async route => {
      if (route.request().method() === 'PUT') {
        putBody = route.request().postDataJSON();
        stored = putBody.fields;
        return route.fulfill({ json: { ok: true, fields: stored } });
      }
      return route.fulfill({ json: { fields: stored } });
    });
    await page.goto('/today');
    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await page.locator('#settingsNavList .settings-nav-item', { hasText: 'Prompts' }).click();

    const tabs = page.locator('#promptsTabs [data-prompt-idx]');
    await expect(tabs).toHaveText(['Search Profile', 'Radius']);
    await expect(page.locator('#promptValue')).toHaveValue('dev');
    await expect(page.locator('#promptUrl')).toContainText('/api/prompts/searchProfile');

    // Add: the key follows the name until it is edited
    await page.click('#promptAddBtn');
    await expect(tabs).toHaveCount(3);
    await page.fill('#promptLabel', 'Cover letter tone');
    await expect(page.locator('#promptKey')).toHaveValue('coverLetterTone');
    await expect(page.locator('#promptUrl')).toContainText('/api/prompts/coverLetterTone');
    await page.fill('#promptValue', 'Friendly, short.');
    await expect(tabs.nth(2)).toHaveText('Cover letter tone');

    // Invalid / duplicate key → message, no save
    await page.fill('#promptKey', 'searchprofile');
    await expect(page.locator('#promptsSaveMsg')).toContainText('used twice');
    await page.click('#promptsSaveBtn');
    expect(putBody).toBeNull();
    await page.fill('#promptKey', 'tone');

    // Delete "Radius"
    await tabs.nth(1).click();
    await page.click('#promptDeleteBtn');
    await page.click('#dialogOkBtn');
    await expect(tabs).toHaveText(['Search Profile', 'Cover letter tone']);

    await page.click('#promptsSaveBtn');
    await expect.poll(() => putBody).not.toBeNull();
    expect(putBody.fields).toEqual([
      { key: 'searchProfile', label: 'Search Profile', value: 'dev' },
      { key: 'tone', label: 'Cover letter tone', value: 'Friendly, short.' },
    ]);
  });
});
