# Data model

CouchDB documents, notes on WebDAV and per-board config documents.

## Board document (`_id: "board"`)

```jsonc
{
  "columns": [
    {
      "id": "string",
      "title": "string",
      "color": "string",        // optional, drives the column dot color
      "actions": [],            // optional, auto-applied when a card is moved into this column
                                // values: "markDone" | "markUndone" | "setStartDate" | "setEndDate"
      "cards": [
        {
          "id": "string",
          "text": "string",
          "color": "string",    // optional
          "priority": 1,        // optional, 1 (highest) – 5 (lowest)
          "description": "string", // optional, rendered as Markdown
          "link": "string",     // optional, http/https only
          "startDate": "YYYY-MM-DD", // optional
          "endDate": "YYYY-MM-DD",   // optional
          "location": "string",      // optional, ≤ 500 chars — address / place; card dialog map, detail panel, card meta
          "done": false,        // optional boolean, set via "Mark as done"
          "collapsed": true,    // optional; separator cards (text starting with "#") only — their group is collapsed (false once expanded)
          "unread": true,       // optional; true for cards created via API (/inbox), recurring tasks or the scheduler.
                                // Opening (board / Edit dialog — not the Today detail panel) or moving the card sets it to false (never deleted — mergeStates needs the key)
          "created": "YYYY-MM-DD",   // set automatically on card creation
          "calEvent": { "accountId": "ca-…", "uid": "…" }, // optional; calendar event the card was created from
          "mailRef": { "accountId": "ma-…", "messageId": "<…>", "folder": "…", "subject": "…" }, // optional; mail the card was created from
          "moves": [            // optional, appended on every column move
            { "at": "ISO-8601", "from": "column title", "to": "column title" }
          ]
        }
      ]
    }
  ],
  "settings": {                 // optional, board-level configuration
    "description": "string",   // shown as the board tooltip on Today
    "archived": false,          // moves the board to "Archived boards" on Today
    "inboxWithDate": false,     // prefix imported inbox columns with today's date
    "persistCollapse": false,   // save collapsed column state across sessions
    "collapsedColumnIds": [],   // persisted when persistCollapse is true
    "trackedColumns": [],       // column titles shown as card counts on Today
    "autoSaveDialogs": false,   // auto-save card/note dialogs on a timer
    "autoSaveIntervalMin": 5,   // interval in minutes for autoSaveDialogs (default 5, omitted when 5)
    "cardsPerPage": 50          // cards a column shows at first and per "load more": 30 | 50 | 100 | 200 | 500
                                // (default 30, omitted when 30; Settings → Behavior "Cards per column", `cardsPerPage()` in state.js)
  }
}
```

## Notes document (`_id: "notes"`)

Stored as a separate CouchDB document per board. Schema version 2 — older v1 documents (with a `pages` array) are migrated automatically on read. On WebDAV boards the document is the index of the files (`source: "webdav"`, see "Notes on WebDAV"); the Today page, search and backups read it the same way.

```jsonc
{
  "schemaVersion": 2,
  "items": [
    // folder — may contain any mix of pages and sub-folders
    {
      "type":     "folder",
      "id":       "string",
      "title":    "string",
      "children": []         // recursive — same item structure
    },
    // page
    {
      "type":         "page",
      "id":           "string",
      "title":        "string",
      "description":  "string",   // optional, rendered as Markdown
      "link":         "string",   // optional, http/https only
      "linkedCards":  [],         // optional, card IDs linked to this page
      "hasAttachments": false,    // optional, true when files have been uploaded
      "lastModified": "ISO-8601"  // optional, set on save
    }
  ]
}
```

## Access key document (`jc-config-apikeys`, `_id` = `ak-<12 hex>`)

```jsonc
{
  "label": "Claude Desktop",
  "hash": "<sha256 hex of the key>",   // the plain key (jck_…) is never stored
  "prefix": "jck_Ab12Cd",              // display only
  "boards": "*",                       // or ["work", "private"]
  "access": "read",                    // read | readwrite
  "scopes": ["cards", "notes"],        // API_KEY_SCOPES (schemas.js)
  "enabled": true,
  "created": "2026-12-17T10:00:00.000Z",
  "updated": "…", "lastUsedAt": "…"   // optional
}
```

## Sticky document (`jc-config-stickies`, `_id` = `s-<12 hex>`)

```jsonc
{
  "text":     "string",          // 1–5000 chars, plain text
  "source":   "string",          // author, book, URL …; '' = none (≤ 500)
  "color":    "#fde68a",         // paper colour; default random from STICKY_COLORS
  "category": "note",            // id of a category (doc `categories` in jc-config-stickies, default note | quote | intervention | other)
  "created":  "ISO-8601",
  "updated":  "ISO-8601",
  "pos":      -1762941600000.5   // optional sort key, set by drag & drop (stickyOrderKey: else -created)
}
```

## Notes on WebDAV (`app/features/notes/backend/`)

**The files on the server are the only source of truth.** The board's notes document is a cache of them (`notes-index.js`), rebuilt from the file listing — nothing is matched by heuristics, so there are no orphans. Before the first index is written, an old DB tree is kept as `notes-legacy` for the migration.

- `store.js` — WebDAV client (Node fetch, keep-alive): PROPFIND with `getetag` + `oc:fileid`, GET with `If-None-Match`, PUT with `If-Match` / `If-None-Match: *`, MOVE with `Overwrite: F`, MKCOL, DELETE. Writes answered with 423 Locked (Nextcloud: file in use by another request or a sync client) are retried after `LOCK_RETRY_MS` (0.3 / 1 / 2.5 s); a lock that stays is looked up (`lockInfo`: Nextcloud files_lock `nc:lock-*` / DAV lockdiscovery — owner, app lock, since) and reported by `lockMessage` with what to do (a Nextcloud Text lock is not released when the file is closed there), `lock.since` goes along for the browser's local time (API NP-8b / NP-8c). Upload file names: multer passes UTF-8 bytes as Latin-1 — `uploadName` decodes them (API NA-6).
- `notes-index.js` — `BoardNotesIndex`: Nextcloud/ownCloud (detected by `oc:fileid`) propagate folder ETags, so an unchanged root ETag = one PROPFIND Depth:0; otherwise only changed folders are listed again. Other servers: one Depth:infinity. Checks run in the background at most every 5 s; front matter fields and bodies (`description`, for search) of files with a new ETag are read afterwards (3 at a time). Ids: a page keeps the `id` from its front matter, otherwise `n-<hash of path>`; folders `f-<hash of path>`; `pathOf()` resolves all of them, so an id handed out before the front matter was read keeps working. Order: folders first, then alphabetical; dot folders (`.obsidian`, `.trash`) and `_attachments/` are not in the tree.
- `frontmatter.js` — round trip with the `yaml` package: Obsidian properties (`tags`, `aliases`, …), order and comments are kept; the app writes only `id`, `link`, `linkedCards`, `attachments`. Writing a note also removes the legacy keys `title`, `lastModified`, `source`.
- **Attachments of a page** = its front matter `attachments:` list (`"[name](_attachments/name)"`, `fmAttachments` / `setFmAttachments` in `webdav-handlers.js`) plus the files its text links (`noteAttachments`). Upload adds the file to the list, delete removes it (both write the note with `If-Match` = the editor's ETag and return the new `etag`, so the next save does not conflict; changed elsewhere → the note is left alone, `etag: null`), saving adds files the text newly links. Moving a page takes them along (copied when another note of the folder lists / links them; list and links rewritten), deleting a page deletes the ones no other note has. The list (`GET …/attachments/:pageId`) marks each file `scope: 'page'` or `'folder'` (the folder's other files) — the note dialog shows them as "Attachments" and "Attachments (Folder)" (`#noteAttachFolderField`), the detail panel only the page's (API NA-4 / NA-5 / NP-7b / NP-9b, E2E E-AT-8 / E-AT-9).
- `notes-router.js` — DB boards: every notes write (`PATCH /notes`, pages / folders create, update, move, delete) goes through `mutateNotes`: read the notes document with its revision (`loadNotesWithRev`), apply the change, save with that revision (`adapter.saveNotesAtRev` — CouchDB 409 when someone saved meanwhile) and on 409 re-read and apply again (up to 5 times), so concurrent changes to other pages are kept. With `If-Match` (browser) a conflict answers 409 instead (the client reloads and merges). File side effects (local attachments of a deleted / moved page) run once, after the save (`after`). API N-18 … N-21.
- `webdav-handlers.js` — the routes of WebDAV boards (`notes-router.js` dispatches by board mode). Writes go to the server first and are never swallowed into a DB-only state. `freshenWebdavNotes(boards, { waitMs, frontmatter })` lets other readers of the notes documents check WebDAV boards first (≤ 3 s): Today's Notes widget (`features/today/backend/notes.js`) and the Find widget's notes search (`features/today/backend/search.js`, full text also waits for the texts) — so notes added / changed in Nextcloud or Obsidian show up without opening the board (API NS-9).
- `migrate.js` — `POST /:board/notes/migrate`: writes pages whose text exists only in the old DB tree (unless the same text is in another file = moved outside the app), uploads local attachment copies, cleans the front matter; idempotent.

**Directory layout / file format:**
```
<webdav-root>/
  My Note.md                 # file name = title
  Folder/
    Child.md
    _attachments/            # files linked from notes in this folder
      picture.png
```
```markdown
---
id: n-abc123                 # stable id (card links, deep links)
link: "https://example.com"  # optional
linkedCards:                 # optional — "[title](url/board#card:id-xxx)"
  - "[Some card](https://host/board#card:id-abc123)"
attachments:                 # the page's files in _attachments/ (uploaded for it or linked in it)
  - "[picture.png](_attachments/picture.png)"
tags: [any, obsidian, property]   # kept as is
---
Markdown body … ![picture](_attachments/picture.png)
```

The frontend (`features/notes/frontend/notes.js`) sends the ETag a note was loaded with as `If-Match`; on 412 it shows a conflict dialog with a line diff (overwrite / load theirs / save mine as a copy). `submitNote` / `_submitNote` return whether the note was saved: Save closes the dialog only then (also crumb / page-link navigation); errors use the `showMessage` hook (OK only — `_showMessage`, `_saveErrorText`: 423 adds "Locked since" in local time). Uploading to a WebDAV page not saved yet asks "Save now" first (`_handleAttachUpload`). Upload buttons (notes + cards) while uploading: `btn-accent` + `.loading-dots` (layout.css) (E2E E-AT-10..E-AT-12). Tests: `tests/api/notes-ops.test.js` against an in-memory WebDAV server (`tests/setup/fakeDav.js`, optional Nextcloud-style ETag propagation).

## WebDAV config document

Stored in the global `jc-config-webdav` database, one document per board (`_id` = board name). Never exposed to the browser (password stays server-side).

```jsonc
{
  "enabled": true,
  "url":     "https://dav.example.com/notes/",
  "user":    "alice",
  "password": "s3cr3t"           // stored on the server, never returned to the frontend
}
```

## Webhook config document (`_id: "webhook-config"`)

Stored as a separate CouchDB document per board.

```jsonc
{
  "enabled": true,
  "name":    "Deploy",           // label shown as the board menu button
  "url":     "https://hooks.example.com/…",
  "method":  "POST"              // GET | POST | PUT | PATCH
}
```
