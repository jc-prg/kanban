'use strict';
/**
 * E2E — 3.3 Column & card CRUD
 *
 * Each test resets the board to a known seed state before running.
 * Scenarios: E-B-1 … E-B-24, UR-E-1 … UR-E-5 (unread state)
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

  // E-B-25 -----------------------------------------------------------------
  test('E-B-25: preview checkboxes — Unicode spaces in task prefixes render as tasks, code blocks don\'t; each click toggles its own line', async ({ page }) => {
    // "-\u00a0[x]" / "[\u00a0]" (no-break spaces, e.g. pasted from mails) are tasks; "- [ ]" in a code block is not
    const desc = '- A\n  -\u00a0[x] nbsp one\n  - [\u00a0] nbsp two\n```\n- [ ] in code\n```\n- [ ] real one\n- [ ] real two\n';
    const seed = structuredClone(SEED_STATE);
    seed.columns[0].cards[0].description = desc;
    await apiPut(`/api/${BOARD}/board`, seed);
    await page.reload();
    await expect(page.locator('.card').filter({ hasText: 'First Card' }).first().locator('.task-count')).toHaveText('1/4');
    await page.locator('.card').filter({ hasText: 'First Card' }).first().click();
    const boxes = page.locator('#cardDesc-mount .cm-preview input[type="checkbox"]');
    await expect(boxes).toHaveCount(4);
    await expect(boxes.nth(0)).toBeChecked();
    await boxes.nth(1).click();
    await expect(boxes.nth(1)).toBeChecked();
    await boxes.nth(3).click();
    await expect(boxes.nth(3)).toBeChecked();
    await expect(boxes.nth(2)).not.toBeChecked();
    const text = await page.evaluate(() => getEditorValue('cardDesc'));
    expect(text).toContain('- [x] nbsp two');
    expect(text).toContain('- [x] real two');
    expect(text).toContain('- [ ] real one');
    expect(text).toContain('-\u00a0[x] nbsp one');
    expect(text).toContain('- [ ] in code');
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

  // E-B-16 -----------------------------------------------------------------
  test('E-B-16: Settings → Behavior "Cards per column" sets the initial count and the load-more step', async ({ page }) => {
    const cards = Array.from({ length: 120 }, (_, i) => ({
      id: `id-cp${String(i).padStart(3, '0')}`,
      text: `Paged Card ${i + 1}`,
      created: '2024-01-01',
    }));
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-big', title: 'Big Column', cards }],
    });
    await page.reload();
    const shown = page.locator('.column .card');
    await expect(shown).toHaveCount(30);
    await expect(page.locator('.load-more-btn')).toContainText('load 30 more');

    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await page.click('#settingsNavList .settings-nav-item:has-text("Behavior")');
    const saved = waitForBoardSave(page);
    await page.selectOption('#cardsPerPageSelect', '50');
    await saved;
    await page.click('#settingsBackdrop [data-close-via="settingsCloseBtn"]');

    await expect(shown).toHaveCount(50);
    await expect(page.locator('.load-more-btn')).toContainText('load 50 more');
    await page.click('.load-more-btn');
    await expect(shown).toHaveCount(100);
    await expect(page.locator('.load-more-btn')).toContainText('load 20 more');

    // Persisted with the board
    await page.reload();
    await expect(shown).toHaveCount(50);
  });

  // E-B-17 -----------------------------------------------------------------
  test('E-B-17: separator cards head collapsible groups — count, reduced menu, persisted, group drag with confirm', async ({ page }) => {
    const C = (id, text) => ({ id, text, created: '2024-01-01' });
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-g', title: 'Groups', cards: [
        C('id-ga', '# Group A'), C('id-a1', 'A one'), C('id-a2', 'A two'), C('id-a3', 'A three'),
        C('id-gb', '# Group B'), C('id-b1', 'B one'), C('id-b2', 'B two'),
      ] }],
    });
    await page.reload();
    const order = () => page.locator('.column .card').evaluateAll(els => els.map(el => el.dataset.cardId));
    const groupA = page.locator('.card[data-card-id="id-ga"]');
    await expect(page.locator('.column .card')).toHaveCount(7);

    // Click collapses (no edit dialog), count in brackets
    let saved = waitForBoardSave(page);
    await groupA.click();
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('.column .card')).toHaveCount(4);
    await expect(groupA).toHaveClass(/card--collapsed/);
    await expect(groupA.locator('.card-label-text')).toHaveText('Group A (3)');
    await saved;

    // Persisted with the board
    await page.reload();
    await expect(page.locator('.column .card')).toHaveCount(4);
    await expect(groupA.locator('.card-group-count')).toHaveText('(3)');

    // Reduced context menu
    await groupA.click({ button: 'right' });
    const shown = await page.locator('#contextMenu > .ctx-item').evaluateAll(els =>
      els.filter(el => getComputedStyle(el).display !== 'none').map(el => el.textContent.trim()));
    expect(shown).toEqual(['Expand group', 'Edit', 'Duplicate', 'Delete']);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);

    // Drag the collapsed group below Group B: Cancel keeps the order, confirm moves all of it
    const cardsBox = await page.locator('.column .cards').first().boundingBox();
    const dragBelow = () => groupA.dragTo(page.locator('.column .cards').first(),
      { targetPosition: { x: cardsBox.width / 2, y: cardsBox.height - 5 } });
    await dragBelow();
    await expect(page.locator('#dialogBackdrop')).toBeVisible();
    await expect(page.locator('#dialogMsg')).toContainText('with its 3 cards');
    await page.click('#dialogCancelBtn');
    expect(await order()).toEqual(['id-ga', 'id-gb', 'id-b1', 'id-b2']);

    await expect(page.locator('#dialogBackdrop')).toBeHidden();
    // HTML5 drag & drop right after a re-render can be dropped by Chromium now and then — retry
    await expect(async () => {
      await dragBelow();
      await expect(page.locator('#dialogBackdrop')).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 15_000 });
    saved = waitForBoardSave(page);
    await page.click('#dialogOkBtn');
    await saved;
    expect(await order()).toEqual(['id-gb', 'id-b1', 'id-b2', 'id-ga']);
    await groupA.click();   // expand
    expect(await order()).toEqual(['id-gb', 'id-b1', 'id-b2', 'id-ga', 'id-a1', 'id-a2', 'id-a3']);
  });

  // E-B-18 -----------------------------------------------------------------
  test('E-B-18: Duplicate appends " (copy)"; new and old copies carry the duplicate label', async ({ page }) => {
    const C = (id, text) => ({ id, text, created: '2024-01-01' });
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-d', title: 'Dups', cards: [C('id-orig', 'Original task'), C('id-old', '(copy) Legacy task'), C('id-leg', 'Legacy task')] }],
    });
    await page.reload();
    await page.locator('.card[data-card-id="id-orig"]').click({ button: 'right' });
    await page.click('#ctxDuplicate');
    const texts = await page.locator('.column .card .card-text').allTextContents();
    expect(texts).toEqual(['Original task', 'Original task (copy)', '(copy) Legacy task', 'Legacy task']);

    const copy = page.locator('.column .card').filter({ hasText: 'Original task (copy)' });
    await expect(copy.locator('.card-duplicate-badge')).toHaveText('duplicate');
    await expect(copy.locator('.card-duplicate-badge')).toHaveAttribute('title', /Also in: "Dups"/);
    await expect(page.locator('.card[data-card-id="id-old"] .card-duplicate-badge')).toHaveAttribute('title', /Also in: "Dups"/);
    await expect(page.locator('.card[data-card-id="id-orig"] .card-duplicate-badge')).toHaveCount(0);
    await expect(page.locator('.card[data-card-id="id-leg"] .card-duplicate-badge')).toHaveCount(0);
  });

  // E-B-19 -----------------------------------------------------------------
  test('E-B-19: dropping a card onto a separator puts it first into the group, with an indicator while hovering', async ({ page }) => {
    const C = (id, text, extra = {}) => ({ id, text, created: '2024-01-01', ...extra });
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-g', title: 'Groups', cards: [
        C('id-ga', '# Group A', { collapsed: true }), C('id-a1', 'A one'), C('id-a2', 'A two'),
        C('id-gb', '# Group B'), C('id-b1', 'B one'), C('id-b2', 'B two'),
      ] }],
    });
    await page.reload();
    const order = () => page.locator('.column .card').evaluateAll(els => els.map(el => el.dataset.cardId));
    await expect(page.locator('.column .card')).toHaveCount(4);

    // Hover over the collapsed separator: outlined + line directly below it
    const src = page.locator('.card[data-card-id="id-b2"]');
    const headA = page.locator('.card[data-card-id="id-ga"]');
    const s = await src.boundingBox(), h = await headA.boundingBox();
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2, { steps: 8 });
    await page.mouse.move(h.x + h.width / 2, h.y + h.height * 0.25, { steps: 2 });
    await expect(headA).toHaveClass(/card--drop-into/);
    await expect(page.locator('.drop-indicator.active')).toHaveCount(1);
    const lineIdx = await page.locator('.column .cards > *').evaluateAll(els =>
      els.findIndex(el => el.classList.contains('drop-indicator') && el.classList.contains('active')));
    const headIdx = await page.locator('.column .cards > *').evaluateAll(els =>
      els.findIndex(el => el.dataset.cardId === 'id-ga'));
    expect(lineIdx).toBe(headIdx + 1);
    let saved = waitForBoardSave(page);
    await page.mouse.up();
    await saved;
    await expect(page.locator('.card--drop-into')).toHaveCount(0);
    expect(await order()).toEqual(['id-ga', 'id-gb', 'id-b1']);
    await headA.click();   // expand: the card is the group's first
    expect(await order()).toEqual(['id-ga', 'id-b2', 'id-a1', 'id-a2', 'id-gb', 'id-b1']);

    // Expanded separator: same — first card of Group B
    saved = waitForBoardSave(page);
    await page.locator('.card[data-card-id="id-a2"]').dragTo(page.locator('.card[data-card-id="id-gb"]'));
    await saved;
    expect(await order()).toEqual(['id-ga', 'id-b2', 'id-a1', 'id-gb', 'id-a2', 'id-b1']);
  });

  // E-B-20 -----------------------------------------------------------------
  test('E-B-20: separators beyond the loaded cards are shown collapsed; a click loads their group', async ({ page }) => {
    const cards = [];
    const add = (id, text) => cards.push({ id, text, created: '2024-01-01' });
    for (let i = 0; i < 10; i++) add(`id-l${i}`, `Loose ${i}`);
    add('id-g1', '# G1'); for (let i = 0; i < 15; i++) add(`id-a${i}`, `A ${i}`);
    add('id-g2', '# G2'); for (let i = 0; i < 10; i++) add(`id-b${i}`, `B ${i}`);
    add('id-g3', '# G3'); for (let i = 0; i < 5; i++) add(`id-c${i}`, `C ${i}`);
    await apiPut(`/api/${BOARD}/board`, { columns: [{ id: 'col-p', title: 'Paged', cards }] });
    await page.reload();

    // 30 loaded (up to B 2), plus the G3 separator beyond them — collapsed in the view only
    const g3 = page.locator('.card[data-card-id="id-g3"]');
    await expect(page.locator('.column .card')).toHaveCount(31);
    await expect(g3).toHaveClass(/card--collapsed/);
    await expect(g3.locator('.card-group-count')).toHaveText('(5)');
    await expect(page.locator('.card[data-card-id="id-g2"]')).not.toHaveClass(/card--collapsed/);
    // "load more" right after the last loaded card, above G3
    const seq = () => page.locator('.column .cards > .card, .column .cards > .load-more-btn').evaluateAll(els =>
      els.map(el => el.dataset.cardId || 'more'));
    expect((await seq()).slice(-3)).toEqual(['id-b2', 'more', 'id-g3']);
    await expect(page.locator('.load-more-btn')).toContainText('12 remaining');

    // Context menu offers Expand; a click loads the group without saving anything
    await g3.click({ button: 'right' });
    await expect(page.locator('#ctxToggleGroupLabel')).toHaveText(/Expand group/);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    let patched = false;
    page.on('request', r => { if (r.method() === 'PATCH' && r.url().includes('/board')) patched = true; });
    await g3.click();
    await expect(g3).not.toHaveClass(/card--collapsed/);
    await expect(page.locator('.column .card')).toHaveCount(36);
    await expect(page.locator('.load-more-btn')).toContainText('7 remaining');
    await page.waitForTimeout(900);
    expect(patched).toBe(false);

    // Load more brings the rest of G2
    await page.click('.load-more-btn');
    await expect(page.locator('.column .card')).toHaveCount(43);
    await expect(page.locator('.load-more-btn')).toHaveCount(0);
  });

  // E-B-21 -----------------------------------------------------------------
  test('E-B-21: a collapsed group with overdue cards shows the count in its header', async ({ page }) => {
    const C = (id, text, extra = {}) => ({ id, text, created: '2024-01-01', ...extra });
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-o', title: 'Overdue', cards: [
        C('id-ga', '# Group A', { collapsed: true }),
        C('id-a1', 'Late one', { endDate: '2020-01-01' }), C('id-a2', 'Late two', { endDate: '2021-06-01' }),
        C('id-a3', 'Late but done', { endDate: '2020-01-01', done: true }), C('id-a4', 'Future', { endDate: '2099-01-01' }),
        C('id-gb', '# Group B', { collapsed: true }), C('id-b1', 'Future B', { endDate: '2099-01-01' }),
      ] }],
    });
    await page.reload();
    const headA = page.locator('.card[data-card-id="id-ga"]');
    await expect(headA).toHaveClass(/card--group-overdue/);
    await expect(headA.locator('.card-group-overdue')).toHaveText('2');
    await expect(headA.locator('.card-group-overdue')).toHaveAttribute('title', '2 overdue cards');
    await expect(page.locator('.card[data-card-id="id-gb"] .card-group-overdue')).toHaveCount(0);

    // Expanded: the cards show it themselves, the header doesn't
    await headA.click();
    await expect(headA.locator('.card-group-overdue')).toHaveCount(0);
    await expect(headA).not.toHaveClass(/card--group-overdue/);
    await expect(page.locator('.card--overdue')).toHaveCount(2);
  });

  // E-B-22 -----------------------------------------------------------------
  test('E-B-22: a collapsed group with unread cards shows their count — unless it has overdue ones', async ({ page }) => {
    const C = (id, text, extra = {}) => ({ id, text, created: '2024-01-01', ...extra });
    await apiPut(`/api/${BOARD}/board`, {
      columns: [{ id: 'col-u', title: 'Unread', cards: [
        C('id-ga', '# Only unread', { collapsed: true }), C('id-a1', 'New one', { unread: true }), C('id-a2', 'New two', { unread: true }), C('id-a3', 'Read', { unread: false }),
        C('id-gb', '# Both', { collapsed: true }), C('id-b1', 'New', { unread: true }), C('id-b2', 'Late', { endDate: '2020-01-01' }),
        C('id-gc', '# Neither', { collapsed: true }), C('id-c1', 'Plain'),
      ] }],
    });
    await page.reload();
    const head = id => page.locator(`.card[data-card-id="${id}"]`);
    await expect(head('id-ga')).toHaveClass(/card--group-unread/);
    await expect(head('id-ga').locator('.card-group-unread')).toHaveText('2');
    await expect(head('id-ga').locator('.card-group-unread')).toHaveAttribute('title', '2 unread cards');
    await expect(head('id-ga').locator('.card-group-overdue')).toHaveCount(0);

    // Overdue and unread: only the overdue indicator
    await expect(head('id-gb').locator('.card-group-pill')).toHaveCount(1);
    await expect(head('id-gb').locator('.card-group-overdue')).toHaveText('1');
    await expect(head('id-gb')).not.toHaveClass(/card--group-unread/);

    await expect(head('id-gc').locator('.card-group-pill')).toHaveCount(0);

    // Expanded: no indicator
    await head('id-ga').click();
    await expect(head('id-ga').locator('.card-group-pill')).toHaveCount(0);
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
    await apiPost(`/api/${BOARD}/inbox`, [{ text: 'Imported via API' }]);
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

  test('E-B-23: board settings → API Import documents /inbox with this board\'s URL', async ({ page }) => {
    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await page.locator('#settingsNavList .settings-nav-item', { hasText: 'API Import' }).click();
    const sec = page.locator('#boardApiSection');
    await expect(sec).toBeVisible();
    await expect(sec.locator('[data-api-url="inbox"]')).toHaveText(new RegExp(`^POST https?://[^ ]+/api/${BOARD}/inbox$`));
    await expect(sec.locator('[data-api-url="import"]')).toHaveCount(0);
    await expect(sec).toContainText('?dryRun=1');
    await sec.locator('details.api-doc-example').first().locator('summary').click();
    await expect(sec.locator('[data-api-example="inbox"]')).toContainText(`curl -X POST`);
    // global scope does not list it
    await page.locator('#settingsScope [data-scope="global"]').click();
    await expect(sec).toBeHidden();
  });

  test('E-B-24: card info → Move to board lands the card in the other board\'s Inbox (via /inbox) with its move history', async ({ page }) => {
    const OTHER = 'e2e-board-mv';
    await apiDelete(`/api/boards/${OTHER}`).catch(() => {});
    await apiPost(`/api/boards/${OTHER}`);
    try {
      const inboxReq = page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname.endsWith(`/api/${OTHER}/inbox`));
      await page.evaluate(() => openCardInfo(state.columns[0].cards.find(c => c.text === 'First Card')));
      await page.locator('#cardInfoContent [data-ci="move-board"]').click();
      await page.locator('#_genericCtxMenu .ctx-item', { hasText: OTHER }).click();
      await inboxReq;
      await expect(page.locator('.card').filter({ hasText: 'First Card' })).toHaveCount(0);

      const other = await (await fetch(`${BASE_URL}/api/${OTHER}/board`, { headers: authHeaders() })).json();
      const moved = other.columns.find(c => c.title === 'Inbox')?.cards.find(c => c.text === 'First Card');
      expect(moved).toBeTruthy();
      expect(moved.moves.at(-1)).toMatchObject({ board: BOARD, toBoard: OTHER, to: 'Inbox' });
    } finally {
      await apiDelete(`/api/boards/${OTHER}`).catch(() => {});
    }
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
    // Database (local access only) and MCP & API sit below the Icon Library
    expect(labels.filter(l => ['Icon Library', 'Database', 'MCP & API', 'Prompts'].includes(l))).toEqual(['Icon Library', 'Database', 'MCP & API', 'Prompts']);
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

  test('E-B-26: Settings → MCP & API: info blocks collapsed / open singly; create an access key (shown once), it is limited to its board / data / read, edit, delete', async ({ page }) => {
    const label = `e2e-key-${Date.now()}`;
    await page.click('#headerMenuBtn');
    await page.click('#menuSettings');
    await page.locator('#settingsScope [data-scope="global"]').click();
    await page.locator('#settingsNavList .settings-nav-item', { hasText: 'MCP & API' }).click();
    const sec = page.locator('#apiKeySection');
    // The three info blocks start collapsed and open one by one; Access keys stays visible
    const folds = ['api-fold-envkey', 'api-fold-mcp-http', 'api-fold-rest'];
    for (const id of folds) await expect(sec.getByTestId(id)).not.toHaveAttribute('open', '');
    await expect(sec.getByTestId('api-fold-mcp-stdio')).toHaveCount(0);   // local stdio server removed
    await expect(sec.getByTestId('mcp-http-cli')).toBeHidden();
    await expect(sec.getByTestId('apikey-add')).toBeVisible();
    await sec.getByTestId('api-fold-mcp-http').locator('summary').first().click();
    // Its two client variants are collapsed too and open one by one
    await expect(sec.getByTestId('mcp-http-cli')).toBeHidden();
    await sec.getByTestId('api-fold-mcp-http-cli').locator('summary').click();
    await expect(sec.getByTestId('mcp-http-cli')).toBeVisible();
    await expect(sec.getByTestId('mcp-http-desktop')).toBeHidden();
    await sec.getByTestId('api-fold-mcp-http-desktop').locator('summary').click();
    await expect(sec.getByTestId('mcp-http-desktop')).toBeVisible();
    // Copy icon in the upper right corner of each code box (no Copy button below)
    for (const id of ['mcp-http-cli', 'mcp-http-desktop']) {
      const box = await sec.getByTestId(id).boundingBox();
      const icon = await sec.getByTestId(`${id}-copy`).boundingBox();
      expect(icon.x + icon.width).toBeGreaterThan(box.x + box.width - 12);
      expect(icon.y).toBeLessThan(box.y + 12);
    }
    await expect(sec.getByTestId('api-fold-rest')).not.toHaveAttribute('open', '');
    // MCP over the network: endpoint URL, Claude Code command, mcp-remote config (plain http → --allow-http)
    const mcpUrl = await sec.getByTestId('mcp-http-url').textContent();
    expect(mcpUrl).toMatch(/^http:\/\/[^ ]+\/api\/mcp$/);
    await expect(sec.getByTestId('mcp-http-cli')).toContainText(`claude mcp add --transport http kanban ${mcpUrl}`);
    await expect(sec.getByTestId('mcp-http-cli')).toContainText('--header "Authorization: Bearer <access key>"');
    const desktop = JSON.parse(await sec.getByTestId('mcp-http-desktop').textContent());
    expect(desktop.mcpServers.kanban.args).toEqual(['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${KANBAN_AUTH}', '--allow-http']);

    await sec.getByTestId('apikey-add').click();
    const form = sec.getByTestId('apikey-form');
    await form.locator('#akLabel').fill(label);
    await form.locator(`#akBoards input[value="${BOARD}"]`).check();
    await form.locator('#akScopes input[value="cards"]').check();
    await form.locator('#akScopes input[value="notes"]').uncheck();
    await form.locator('input[name="akAccess"][value="read"]').check();
    await sec.getByTestId('apikey-save').click();

    await expect(sec.getByTestId('apikey-new-value')).toHaveValue(/^jck_/);
    const plain = await sec.getByTestId('apikey-new-value').inputValue();
    const row = sec.getByTestId('apikey-row').filter({ hasText: label });
    await expect(row).toContainText(BOARD);
    await expect(row).toContainText('read only');
    await expect(row).not.toContainText(plain);

    const call = (path, init = {}) => fetch(`${BASE_URL}${path}`, { ...init, headers: { 'x-api-key': plain, 'Content-Type': 'application/json' } });
    try {
      expect((await call(`/api/${BOARD}/board`)).status).toBe(200);
      expect((await call(`/api/${BOARD}/notes`)).status).toBe(403);
      expect((await call(`/api/${BOARD}/inbox`, { method: 'POST', body: '[{"text":"x"}]' })).status).toBe(403);
      expect((await call('/api/dashboard/config')).status).toBe(403);
      expect((await (await call('/api/boards')).json()).map(b => b.name)).toEqual([BOARD]);

      // Edit: read & write → the key may add cards
      await row.locator('[data-ak-edit]').click();
      await form.locator('input[name="akAccess"][value="readwrite"]').check();
      await sec.getByTestId('apikey-save').click();
      await expect(row).toContainText('read & write');
      await expect(sec.getByTestId('apikey-new')).toBeHidden();
      expect((await call(`/api/${BOARD}/inbox?dryRun=1`, { method: 'POST', body: '[{"text":"x"}]' })).status).toBe(200);
    } finally {
      // Delete (confirm dialog) → the key stops working
      await row.locator('[data-ak-del]').click();
      await page.click('#dialogOkBtn');
      await expect(row).toHaveCount(0);
    }
    expect((await call(`/api/${BOARD}/board`)).status).toBe(401);

    // Stickies only: no board needed (stickies / weather are not tied to boards); the row lists no boards
    const sLabel = `${label}-stickies`;
    await sec.getByTestId('apikey-add').click();
    await form.locator('#akLabel').fill(sLabel);
    await form.locator('#akScopes input[value="cards"]').uncheck();
    await form.locator('#akScopes input[value="stickies"]').check();
    await sec.getByTestId('apikey-save').click();
    await expect(sec.getByTestId('apikey-new-value')).toHaveValue(/^jck_/);
    const sPlain = await sec.getByTestId('apikey-new-value').inputValue();
    const sRow = sec.getByTestId('apikey-row').filter({ hasText: sLabel });
    await expect(sRow).toContainText('Stickies');
    await expect(sRow).not.toContainText('no boards');
    const sCall = path => fetch(`${BASE_URL}${path}`, { headers: { 'x-api-key': sPlain } });
    try {
      expect((await sCall('/api/stickies')).status).toBe(200);
      expect((await sCall(`/api/${BOARD}/board`)).status).toBe(403);
    } finally {
      await sRow.locator('[data-ak-del]').click();
      await page.click('#dialogOkBtn');
      await expect(sRow).toHaveCount(0);
    }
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
