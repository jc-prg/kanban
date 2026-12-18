'use strict'
/**
 * Notes tree unit tests — section 2.4 (NT-1 … NT-9)
 *
 * Tests the notes module the app loads: features/notes/frontend/notes.js (index.html → /notes-webdav/notes.js).
 * It is one closure, initNotes(cfg); its internals are reached through the `_test` handle of the returned API.
 * Runs in the real board page in JSDOM (tests/setup/boardDom.js); no apiBase → database mode without network.
 */

const { loadBoardPage } = require('../setup/boardDom')

let page, api, t

// The board page in JSDOM (real index.html + scripts); the notes module created like the board page does
// (_createNotesModule in settings.js). apiBase null → database mode, saves go nowhere.
beforeAll(() => {
  page = loadBoardPage({ route: 'board' })
  api = page.run('_createNotesModule({ apiBase: null })')
  t = api._test
})
afterAll(() => page.close())

const items = () => api.getNotesState().items

beforeEach(() => t.setNotesState({ items: [], schemaVersion: 2 }))

// ---------------------------------------------------------------------------
// NT-1: addNotePage — the new page waits until its first save, then goes into the tree
// ---------------------------------------------------------------------------
describe('addNotePage() / first save', () => {
  it('NT-1: a new page is pending (unique n- id) and not in the tree until saved', async () => {
    await api.addNotePage(null)
    const p1 = t.pendingNewPage()
    expect(p1.page).toMatchObject({ type: 'page', title: 'New Page' })
    expect(p1.page.id).toMatch(/^n-[0-9a-f]{12}$/)
    expect(items()).toHaveLength(0)
    await api.addNotePage(null)
    expect(t.pendingNewPage().page.id).not.toBe(p1.page.id)
  })

  it('NT-1: first save puts the page at the top level, into a folder, or at the top level when parentId is a page', async () => {
    await t.addNoteFolder(null)
    const folderId = items()[0].id
    t.insertPage({ type: 'page', id: 'n-1', title: 'A' }, null)
    t.insertPage({ type: 'page', id: 'n-2', title: 'B' }, folderId)
    t.insertPage({ type: 'page', id: 'n-3', title: 'C' }, 'n-1')   // pages cannot contain pages
    expect(items().map(i => i.id)).toEqual([folderId, 'n-1', 'n-3'])
    expect(items()[0].children.map(i => i.id)).toEqual(['n-2'])
  })
})

// ---------------------------------------------------------------------------
// NT-2: addNoteFolder — top level, nested, any depth
// ---------------------------------------------------------------------------
describe('addNoteFolder()', () => {
  it('creates a top-level folder with a unique f- id and no children', async () => {
    await t.addNoteFolder(null)
    expect(items()).toHaveLength(1)
    expect(items()[0]).toMatchObject({ type: 'folder', children: [] })
    expect(items()[0].id).toMatch(/^f-[0-9a-f]{12}$/)
  })

  it('NT-2: folders can be nested arbitrarily deep', async () => {
    await t.addNoteFolder(null)
    await t.addNoteFolder(items()[0].id)
    await t.addNoteFolder(items()[0].children[0].id)
    const grandchildren = items()[0].children[0].children
    expect(grandchildren).toHaveLength(1)
    expect(grandchildren[0].type).toBe('folder')
  })
})

// ---------------------------------------------------------------------------
// NT-3: deleteNoteItem — removes items and their children
// ---------------------------------------------------------------------------
describe('deleteNoteItem()', () => {
  it('NT-3: removes a top-level page', async () => {
    t.insertPage({ type: 'page', id: 'n-1', title: 'P' }, null)
    await t.deleteNoteItem('n-1')
    expect(items()).toHaveLength(0)
  })

  it('NT-3: removes a folder with everything in it', async () => {
    await t.addNoteFolder(null)
    const folderId = items()[0].id
    t.insertPage({ type: 'page', id: 'n-1', title: 'P' }, folderId)
    await t.deleteNoteItem(folderId)
    expect(items()).toHaveLength(0)
  })

  it('NT-3: removes a nested page, keeps the folder', async () => {
    await t.addNoteFolder(null)
    const folderId = items()[0].id
    t.insertPage({ type: 'page', id: 'n-1', title: 'P' }, folderId)
    await t.deleteNoteItem('n-1')
    expect(items()).toHaveLength(1)
    expect(items()[0].children).toHaveLength(0)
  })

  it('deleteNotePage alias works the same way', async () => {
    t.insertPage({ type: 'page', id: 'n-1', title: 'P' }, null)
    await t.deleteNotePage('n-1')
    expect(items()).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// NT-4: buildNotesPatch — structural vs content changes
// ---------------------------------------------------------------------------
describe('buildNotesPatch()', () => {
  it('NT-4a: unchanged notes returns empty patch {}', () => {
    const notes = { items: [{ type: 'page', id: 'n-1', title: 'Page', description: '' }], schemaVersion: 2 }
    const patch = t.buildNotesPatch(notes, JSON.parse(JSON.stringify(notes)))
    expect(patch).toEqual({})
  })

  it('NT-4b: description change captured in updatedPages', () => {
    const base    = { items: [{ type: 'page', id: 'n-1', title: 'Page', description: 'old' }], schemaVersion: 2 }
    const current = { items: [{ type: 'page', id: 'n-1', title: 'Page', description: 'new' }], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch.updatedPages).toHaveLength(1)
    expect(patch.updatedPages[0].description).toBe('new')
  })

  it('NT-4c: adding a page → returns null (caller should PUT)', () => {
    const base    = { items: [], schemaVersion: 2 }
    const current = { items: [{ type: 'page', id: 'n-new', title: 'New Page' }], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })

  it('NT-4c: adding a folder → returns null (caller should PUT)', () => {
    const base    = { items: [], schemaVersion: 2 }
    const current = { items: [{ type: 'folder', id: 'f-1', title: 'Folder', children: [] }], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })

  it('NT-4d: linkedCards change captured', () => {
    const base    = { items: [{ type: 'page', id: 'n-1', title: 'T', linkedCards: [] }], schemaVersion: 2 }
    const current = { items: [{ type: 'page', id: 'n-1', title: 'T', linkedCards: ['card-x'] }], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch.updatedPages[0].linkedCards).toEqual(['card-x'])
  })

  it('NT-4e: page inside folder — description change captured', () => {
    const base = { items: [{ type: 'folder', id: 'f-1', title: 'Folder', children: [
      { type: 'page', id: 'n-1', title: 'P', description: 'old' }
    ]}], schemaVersion: 2 }
    const current = { items: [{ type: 'folder', id: 'f-1', title: 'Folder', children: [
      { type: 'page', id: 'n-1', title: 'P', description: 'new' }
    ]}], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch.updatedPages).toHaveLength(1)
    expect(patch.updatedPages[0].description).toBe('new')
  })

  it('NT-4f: moving a page to a different folder → returns null (PUT required)', () => {
    const base = { items: [
      { type: 'folder', id: 'f-1', title: 'A', children: [{ type: 'page', id: 'n-1', title: 'P' }] },
      { type: 'folder', id: 'f-2', title: 'B', children: [] },
    ], schemaVersion: 2 }
    const current = { items: [
      { type: 'folder', id: 'f-1', title: 'A', children: [] },
      { type: 'folder', id: 'f-2', title: 'B', children: [{ type: 'page', id: 'n-1', title: 'P' }] },
    ], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })

  it('NT-7: page at root immediately after folder moved into that folder (same DFS type:id sequence) → returns null', () => {
    // This was the exact bug: [folder(empty), page] and [folder(page)] produced
    // identical DFS sequences ["f:f-1","p:n-1"], causing buildNotesPatch to return {}
    // and scheduleSaveNotes to skip the save entirely.
    const base = { items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [] },
      { type: 'page',   id: 'n-1', title: 'P', description: '', linkedCards: [] },
    ], schemaVersion: 2 }
    const current = { items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [
        { type: 'page', id: 'n-1', title: 'P', description: '', linkedCards: [] },
      ]},
    ], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })

  it('NT-8: folder title changed, page content unchanged → returns null (PATCH cannot update folders)', () => {
    const base = { items: [
      { type: 'folder', id: 'f-1', title: 'Old Name', children: [
        { type: 'page', id: 'n-1', title: 'P', description: 'x' },
      ]},
    ], schemaVersion: 2 }
    const current = { items: [
      { type: 'folder', id: 'f-1', title: 'New Name', children: [
        { type: 'page', id: 'n-1', title: 'P', description: 'x' },
      ]},
    ], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })

  it('NT-9: page moved from inside folder to root, landing in same DFS slot → returns null', () => {
    // Mirror of NT-7: [folder(page)] → [folder(empty), page] produced identical
    // DFS sequences and was silently not saved before the parent-context fix.
    const base = { items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [
        { type: 'page', id: 'n-1', title: 'P', description: '', linkedCards: [] },
      ]},
    ], schemaVersion: 2 }
    const current = { items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [] },
      { type: 'page',   id: 'n-1', title: 'P', description: '', linkedCards: [] },
    ], schemaVersion: 2 }
    const patch = t.buildNotesPatch(base, current)
    expect(patch).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// findNoteItem / findNotePage helpers
// ---------------------------------------------------------------------------
describe('findNoteItem() / findNotePage()', () => {
  it('finds a root-level page', () => {
    t.setNotesState({ items: [{ type: 'page', id: 'n-1', title: 'P' }], schemaVersion: 2 })
    const found = api.findNoteItem('n-1', items())
    expect(found).not.toBeNull()
    expect(found.id).toBe('n-1')
  })

  it('finds a page nested inside a folder', () => {
    t.setNotesState({ items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [{ type: 'page', id: 'n-2', title: 'P' }] }
    ], schemaVersion: 2 })
    const found = api.findNotePage('n-2', items())
    expect(found).not.toBeNull()
    expect(found.id).toBe('n-2')
  })

  it('findNotePage returns null for a folder id', () => {
    t.setNotesState({ items: [
      { type: 'folder', id: 'f-1', title: 'F', children: [] }
    ], schemaVersion: 2 })
    const found = api.findNotePage('f-1', items())
    expect(found).toBeNull()
  })
})
