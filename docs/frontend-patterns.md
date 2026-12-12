# Frontend patterns

State, rendering, saving, routes and in-place editing on Today.

The frontend maintains a single `state` object (`{ columns: [...] }`). After every mutation, `render()` wipes and rebuilds the board DOM from scratch (React-style, but vanilla JS).

**Auto-save:** mutations call `scheduleSave()` which debounces 600 ms then sends a `PATCH /api/:board/board` with only the changed columns/settings (falls back to `PUT` before the first successful load). A header indicator shows "saving…" / "✓ saved".

**Drag and drop:** uses the HTML5 Drag and Drop API. `dragState` tracks source column/card. `getDropIndex()` computes target insertion point from the pointer Y coordinate.

**Modal:** one reusable modal handles both add and edit card actions. `modalMode` (`'add'` | `'edit'`) controls behaviour; `openModal(colId)` resets all fields, `openEditModal(colId, card)` pre-fills them. Enter submits (except inside the description textarea); Escape closes.

**Entry point & routes:** `/today` is the start page. The server redirects `/`, `/index.html`, `/focus`, `/dashboard` (302, query kept — old `?cal=` / `?mail=` deep links still work) and `/inbox` (→ `/today?inbox[&board=…]`, opens the add-to-inbox modal) there. The only other page is `/board/<name>`.

**In-place editing on Today:** "Edit" on a card (context menu, detail panel, search result) or Edit in the note detail panel (Notes tile / search open `_openNoteDetail` first; linked notes in the card detail open the dialog directly) opens the normal card / note dialog on Today without rendering the board (`_todayEditCard`, `_todayEditNote` in `today.js`, serialised by `_todayEditSerial`). Edit from the detail panel passes `{ fullscreen }` (the panel's mode, `_detailFullscreen`): the card dialog via `toggleCardFullscreen` (cards.js), the note dialog via `setNoteFullscreen` of the notes module (`app/notes-webdav/frontend/notes.js` — the module actually loaded; `app/frontend/notes.js` is not referenced by `index.html`). It flushes pending saves, calls `setBoardContext(board)` + `load()` (board JSON only; `render()` is a no-op unless `ROUTE === 'board'`), and for notes creates the notes module once (`_createNotesModule({ headless: true, goToBoard, onClose })` — no sidebar, no `#note:` hash) and switches it with `setBoard()`. Saves go through the usual `schedulesSave` / notes save paths of that board. **Go to board** (`#modalGoBoardBtn`, `#noteModalGoBoardBtn`) closes the dialog like Close (asks about unsaved changes), flushes the save and navigates to `/board/<b>#card:<id>` / `#note:<id>`, which reopens the dialog there. Closing refreshes the Today tiles. New pages in place: `_todayNewNote(board, { title, description, onCreated })` (Stickies → Note page) calls the module's `addNotePage(parentId, prefill)` — the prefilled page counts as unsaved (closing asks), `onCreated(pageId)` fires after its first save.
