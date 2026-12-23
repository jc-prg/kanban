# Test Concept — Kanban App

## Overview

This document proposes an automated test suite for the kanban application. The app has no existing test framework, so this concept covers the recommended tooling, test organization, and specific test cases across all functional areas.

The backend is Express 5 with CouchDB (via `nano`). The frontend is vanilla JS with no bundler. Tests should be practical to run in CI without a browser where possible, falling back to browser-based tests only for frontend-specific behavior.

---

## Recommended Tooling

| Layer | Tool | Reason |
|---|---|---|
| Backend API | **Vitest** or **Jest** + **supertest** | Fast, no browser needed; tests real HTTP routes |
| CouchDB isolation | **pouchdb-adapter-memory** (in-process) or Docker CouchDB | Avoids contaminating real data |
| Frontend units | **Vitest** + **jsdom** | Tests pure JS functions without a browser |
| End-to-end (E2E) | **Playwright** | Cross-browser, reliable, covers UI flows |
| Snapshot / regression | Playwright screenshot snapshots | Catches unintended visual regressions |

Suggested directory layout:

```
tests/
  api/          # supertest API integration tests
  unit/         # pure-function unit tests (state.js, render.js helpers)
  e2e/          # Playwright end-to-end tests
  fixtures/     # sample boards, notes, import payloads
  setup/        # CouchDB mock/seed helpers
```

---

## Running the Tests

```bash
cd app
npm test          # run all tests once
npm run test:watch  # watch mode (re-runs on file change)
```

Individual projects can be filtered with `--project`:

```bash
npx vitest run --project api   # API integration tests only
npx vitest run --project unit  # frontend unit tests only
```

No external services are required — CouchDB is fully mocked.

---

## 1. Backend API Tests (`tests/api/`)

All tests use supertest against a running Express app wired to an in-memory or isolated CouchDB instance. Each test suite seeds its own board document and tears it down after.

### 1.1 Authentication (`auth.test.js`)

| # | Test | Expected |
|---|---|---|
| A-1 | `POST /api/auth` with correct password | 200 `{ ok: true, token: <hex> }` |
| A-2 | `POST /api/auth` with wrong password | 401 |
| A-3 | 5 consecutive wrong passwords trigger lockout | 6th attempt returns 429 regardless of password |
| A-4 | Lockout clears after 15 minutes (mock `Date.now`) | Correct password returns 200 again |
| A-5 | 10 failed attempts in 15-min window trigger rate limit | 429 before consecutive-5 lockout |
| A-6 | `GET /api/auth/verify` with valid token | 200 `{ ok: true }` |
| A-7 | `GET /api/auth/verify` with invalid/expired token | 401 |
| A-8 | `x-api-key` header with configured `API_KEY` | Any protected route returns 200 |
| A-9 | `Authorization: Bearer <key>` with correct API key | Any protected route returns 200 |
| A-10 | Request with no auth | Any protected route returns 401 |
| A-11 | `INSTANCE_NAME=b`: login | Sets `kanban-session-b`, not `kanban-session` (`instance-name.test.js`) |
| A-12 | `INSTANCE_NAME=b`: verify / protected route with the other instance's cookie name | `ok: false` / 401; own cookie passes |
| A-13 | `INSTANCE_NAME=b`: logout | Clears `kanban-session-b` / `kanban-2fa-b` only |
| A-14 | Invalid `INSTANCE_NAME` | `config.js` throws at startup |

### 1.2 Board Management (`boards.test.js`)

| # | Test | Expected |
|---|---|---|
| B-1 | `GET /api/boards` (authenticated) | Array with stats (totalCards, inboxCount, etc.) |
| B-2 | `POST /api/boards/my-board` — valid name | 201, board created |
| B-3 | `POST /api/boards/My Board` — uppercase / spaces | 400 |
| B-4 | `POST /api/boards/inbox` — reserved name | 400 |
| B-5 | `POST /api/boards/a` — single char name | 400 (min 2 chars) |
| B-6 | `POST /api/boards/<65-char-name>` — exceeds max | 400 |
| B-7 | `POST /api/boards/existing-board` — duplicate | 409 |
| B-8 | `POST /api/boards/my-board/rename` `{ newName: "new" }` | 200, board accessible under new name |
| B-9 | Rename to existing name | 409 |
| B-10 | Rename to "inbox" | 400 |
| B-11 | `DELETE /api/boards/my-board` | 200, board and CouchDB database gone |
| B-12 | `DELETE /api/boards/nonexistent` | 404 |
| B-13 | `GET /api/achievements/today` (no `?date`) | 200 `{ created, moved, done, createdBoards, movedBoards, doneBoards, hasPast }` with correct counts |
| B-14 | `GET /api/achievements/today?date=2024-01-01` — seeded cards with that date | Correct counts for the specified date |
| B-15 | `GET /api/achievements/today` — archived boards excluded | Archived board's cards not counted |

### 1.3 Board Data — Load & Save (`board-data.test.js`)

| # | Test | Expected |
|---|---|---|
| D-1 | `GET /api/:board/board` — fresh board | 200, valid board schema with columns array |
| D-2 | `PUT /api/:board/board` — valid full replacement | 200 |
| D-3 | `PUT /api/:board/board` — missing `columns` field | 400 (AJV validation) |
| D-4 | `PUT /api/:board/board` — card with priority outside 1–5 | 400 |
| D-5 | `PUT /api/:board/board` — card with invalid link (not http/https) | 400 |
| D-6 | `PATCH /api/:board/board` — add column | 200, column present in subsequent GET |
| D-7 | `PATCH /api/:board/board` — remove column by id | 200, column absent in subsequent GET |
| D-8 | `PATCH /api/:board/board` — update card text | 200, new text returned |
| D-9 | `PATCH /api/:board/board` — update settings | 200, settings persisted |
| D-10 | `GET /api/:board/all-columns` | Object keyed by column title |
| D-11 | `GET /api/:board/column/:name` — case-insensitive match | 200, cards array |
| D-12 | `GET /api/:board/column/nonexistent` | 404 |
| D-13 | `GET /api/:board/card/:id` — card with move history | 200, `{ created, moves, column }` |
| D-14 | `GET /api/:board/card/:id` — unknown id | 404 |
| D-18 | `PATCH /api/:board/card/:id` — some fields, `null` removes | Only that card changed, other cards / columns untouched |
| D-19 | `PATCH /api/:board/card/:id` — `done` true / false | `doneAt` set / removed |
| D-20 | `PATCH /api/:board/card/:id` — unknown id, empty / invalid body | 404 / 400, nothing saved |
| D-21 | `PATCH /api/:board/card/:id` — CouchDB 409 on save | Re-read + re-applied; the concurrent change survives |
| D-25 | `PATCH /api/:board/card/:id` — `unread` true / false / non-boolean | Stored (false kept as key, never removed) / 400 |
| D-22 | `DELETE /api/:board/card/:id` | Only that card removed; unknown → 404 |
| D-23 | `POST /api/:board/card/:id/move` — `position: bottom` | Moved, move history, `markDone` action applied |
| D-24 | `POST /api/:board/card/:id/move` — unknown column / card, no column | 404 / 404 / 400, nothing saved |
| D-26 | `POST /api/:board/card/:id/move` — column by id, `under` separator by id / title (with / without `#`) | Card directly below the separator, `toColumnId` returned |
| D-27 | `POST /api/:board/card/:id/move` — `under` within the same column | Reordered, no move history entry |
| D-28 | `POST /api/:board/card/:id/move` — unknown separator, non-separator id, `under` + `position`, separator under separator | 404 (lists separators) / 404 / 400 / 400, nothing saved |
| D-29 | `POST /api/:board/card/:id/move` — `startDate` / `endDate` | Set / cleared in the same write, `lastModified`; bad format 400 |
| D-30 | `PATCH /api/:board/card/:id` — `appendDescription` | Appended after a blank line / set when empty; with `description` or empty → 400 |
| D-31 | `PATCH /api/:board/card/:id` — `startDate` / `endDate` | `YYYY-MM-DD` set, `""` / `null` clear, other formats 400 |

### 1.4 Import, Move-to & Quick-add (`import.test.js`)

| # | Test | Expected |
|---|---|---|
| ~~I-1~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| ~~I-2~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| ~~I-3~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| ~~I-4~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| ~~I-5~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| ~~I-6~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |
| I-7 | `POST /api/:board/move-to/:name` — match by title | 200, card in target column |
| I-8 | `POST /api/:board/move-to/nonexistent-column` | 404 |
| I-9 | `POST /api/:board/move-to` — card not found | 404 |
| I-10 | Move-to with `location: "test-city"` Easter egg | 200, `success: true`, card not actually moved |
| I-11 | `POST /api/:board/inbox` — single card object | 200 `{ added: 1, added_items, duplicates: 0 }`, card in Inbox column |
| I-12 | `POST /api/:board/inbox` — array of cards | All non-duplicate cards added |
| I-13 | `POST /api/:board/inbox` — card with text already in any column | `duplicates: 1`, card still inserted but flagged `duplicate: true` |
| I-14 | `POST /api/:board/inbox` — `inboxWithDate: true` | Inbox column title includes today's date |
| I-15 | `POST /api/:board/inbox` — invalid body (missing `text`) | 400 |
| I-16 | `POST /api/:board/inbox?dryRun=1` — existing + new + repeated text | `dryRun: true`, same `added` / `duplicate_items` as a real import, board unchanged |
| I-17 | `POST /api/:board/inbox?dry_run=true` / `?dryRun=0` | alias accepted (nothing saved); `0` imports normally |
| I-19 | `POST /api/:board/inbox` with `moves` (card copied / moved from another board) | move history kept; invalid move entries → 400 |
| ~~I-18~~ | removed — `POST /api/:board/import` dropped in v1.25.5 (use `/inbox`) | — |

### 1.5 Notes API (`notes.test.js`)

| # | Test | Expected |
|---|---|---|
| N-1 | `GET /api/:board/notes` — no notes yet | 200, empty `{ items: [], schemaVersion: 2 }` |
| N-2 | `PUT /api/:board/notes` — valid v2 structure (`items` with folders and pages) | 200 |
| N-3 | `PUT /api/:board/notes` — depth 3 nesting | 200 — depth limit is UI-only; backend accepts any nesting |
| N-4 | `PUT /api/:board/notes` — missing `items` field | 400 |
| N-5 | `PUT /api/:board/notes` — page with invalid id (not `n-`) | 400 |
| N-6 | `POST /api/:board/notes/attachments/:pageId` — upload file | 200 `{ name, size }` |
| N-7 | `GET /api/:board/notes/attachments/:pageId` | Array with uploaded file |
| N-8 | `GET /api/:board/notes/attachments/:pageId/:filename` | 200, correct file content |
| N-9 | `DELETE /api/:board/notes/attachments/:pageId/:filename` | 200 `{ ok: true }`, file gone |
| N-10 | Upload file > 50 MB | 413 |
| N-11 | Upload to invalid pageId (path traversal attempt) | 400 |
| N-12 | `GET /api/:board/notes/export` | 200, ZIP stream with markdown files |
| N-13 | `PATCH /api/:board/notes` — `{ updatedPages: [{ id, description }] }` — page exists | 200 `{ ok: true }`, page description updated; response includes `ETag` header |
| N-14 | `PATCH /api/:board/notes` — `If-Match` header matches current `_rev` | 200, update applied |
| N-15 | `PATCH /api/:board/notes` — `If-Match` header stale (rev mismatch) | 409 conflict |
| N-16 | `PATCH /api/:board/notes` — `updatedPages` references unknown page id | 200, no-op (unknown ids silently skipped) |
| N-17 | `GET /api/db-size` | 200 `{ size }` in bytes |
| N-18 | Page update, CouchDB 409 once on save | Re-read + re-applied; other page's concurrent change kept; ETag = new rev |
| N-19 | Create / move / delete page, create / rename / delete folder, `PATCH /notes` — each with a 409 once | All succeed, concurrent change kept |
| N-20 | `PATCH /notes` with `If-Match`, 409 at save | 409, not retried |
| N-21 | Page delete with local attachment: 409 five times → 500, file kept; 409 once → file deleted after the save | Side effects only after a successful save |

### 1.7 Notes per-operation API — v2 endpoints (`notes-ops.test.js`)

These endpoints were added in the v2 implementation (routes in
`features/notes/backend/notes-router.js`). WebDAV is mocked; the tests verify CouchDB mutations and
the correct WebDAV primitive is called.

#### WebDAV config

| # | Test | Expected |
|---|---|---|
| WC-1 | `GET /:board/webdav-config` | 200 `{ enabled, url, user, hasPassword }` — no password in response |
| WC-2 | `PUT /:board/webdav-config` — save credentials | 200; re-GET confirms values stored |
| WC-3 | `POST /:board/webdav-config/test` — mock returns 207 | 200 `{ ok: true }` |
| WC-4 | `POST /:board/webdav-config/test` — mock returns 401 | 200 `{ ok: false, error: "Authentication failed…" }` |
| WC-5 | `POST /:board/webdav-config/test` — connection timeout | 200 `{ ok: false, error: "Connection timed out" }` |

#### Page operations

| # | Test | Expected |
|---|---|---|
| NP-1 | `POST /:board/notes/pages` — create at root | 201, page in `data.notes.items`; WebDAV PUT called |
| NP-2 | `POST /:board/notes/pages` — create inside folder (`parentId`) | Page appears in folder's `children` |
| NP-3 | `POST /:board/notes/pages` — duplicate `page.id` | 409 |
| NP-4 | `PATCH /:board/notes/pages/:id` — update title | WebDAV MOVE called; new title in returned notes |
| NP-5 | `PATCH /:board/notes/pages/:id` — update content only (same title) | WebDAV PUT called (no MOVE); content in returned notes |
| NP-6 | `PATCH /:board/notes/pages/:id` — unknown id | 404 |
| NP-7 | `DELETE /:board/notes/pages/:id` | Page removed from notes; WebDAV DELETE called |
| NP-8 | `DELETE /:board/notes/pages/:id` — WebDAV DELETE fails | 500; page NOT removed from CouchDB |
| NP-9 | `POST /:board/notes/pages/:id/move` — move to folder | Page appears in target folder; WebDAV MOVE called |
| NP-10 | `POST /:board/notes/pages/:id/move` — move to root (`folderId: null`) | Page at root level |
| NP-11 | `POST /:board/notes/pages/:id/move` — with `targetId` + `position: "before"` | Page inserted before target in array |
| NP-12 | `GET /:board/notes/pages/:id/content` — WebDAV enabled | 200 `{ content, lastModified }` |
| NP-13 | `GET /:board/notes/pages/:id/content` — WebDAV disabled | 400 |
| NP-14 | `GET /:board/notes/pages/:id/meta` | 200 `{ lastModified, size }` |

#### Folder operations

| # | Test | Expected |
|---|---|---|
| NF-1 | `POST /:board/notes/folders` — create at root | Folder in `items`; WebDAV MKCOL called |
| NF-2 | `POST /:board/notes/folders` — create nested (`parentId`) | Folder in parent's `children` |
| NF-3 | `PATCH /:board/notes/folders/:id` — rename | WebDAV MOVE called; `wdPath` updated on folder and all descendants |
| NF-4 | `DELETE /:board/notes/folders/:id` | Folder removed; WebDAV DELETE called |
| NF-5 | `DELETE /:board/notes/folders/:id` — WebDAV DELETE fails | 500; folder NOT removed from CouchDB |
| NF-6 | `POST /:board/notes/folders/:id/move` — move to new parent | Folder and children appear under new parent |
| NF-7 | `POST /:board/notes/folders/:id/sync` | Returns updated subtree; saves if changed |

#### Sync

| # | Test | Expected |
|---|---|---|
| NS-1 | `POST /:board/notes/sync` no body — full scan | `syncFromWebdav` called; new WD files added to tree |
| NS-2 | `POST /:board/notes/sync` `{ folderIds: [] }` — lazy | `syncRootFromWebdav` only |
| NS-3 | `POST /:board/notes/sync` — file absent from WD | Item marked `orphaned: true` |
| NS-4 | `POST /:board/notes/sync` — WebDAV disabled | 200 `{ ok: true, changed: false }` |

### 1.8 Webhook config (`webhook.test.js`)

| # | Test | Expected |
|---|---|---|
| WH-1 | `GET /:board/webhook-config` — no doc yet | 200 `{ enabled: false, name: '', url: '', method: 'POST' }` |
| WH-2 | `PUT /:board/webhook-config` — valid config | 200 `{ ok: true }`; re-GET returns saved values |
| WH-3 | `PUT /:board/webhook-config` — URL without http/https scheme | 400 |
| WH-4 | `PUT /:board/webhook-config` — invalid method (e.g. `DELETE`) | 200; method silently falls back to previous/default |
| WH-5 | `POST /:board/webhook/trigger` — webhook not configured (no url) | 400 `{ ok: false, error: "…" }` |
| WH-6 | `POST /:board/webhook/trigger` — webhook disabled (`enabled: false`) | 400 |
| WH-7 | `POST /:board/webhook/trigger` — mock target returns 200 | 200 `{ ok: true, status: 200 }` |
| WH-8 | `POST /:board/webhook/trigger` — mock target returns 500 | 200 `{ ok: false, error: "Webhook returned HTTP 500" }` |
| WH-9 | `POST /:board/webhook/trigger` — mock target times out (>10 s) | 200 `{ ok: false, error: "Webhook timed out (10 s)" }` |
| WH-10 | `POST /:board/webhook/trigger` with `method: 'GET'` — no body sent | Mock receives GET request with no Content-Type |

### 1.6 Card Attachments (`card-attachments.test.js`)

| # | Test | Expected |
|---|---|---|
| CA-1 | Upload file to card — valid cardId | 200 `{ name, size }` |
| CA-2 | `GET /api/:board/cards/attachments` | Array of card IDs with attachments |
| CA-3 | `GET /api/:board/cards/attachments/:cardId` | Array of `{ name, size }` |
| CA-4 | Download card attachment | 200, correct file |
| CA-5 | Delete card attachment | 200, gone from list |
| CA-6 | Upload with invalid cardId (`../../etc/passwd`) | 400 |
| CA-7 | `GET /api/:board/attachment-stats` | `{ count, size }` |

### 1.9 Access keys — Settings → MCP & API (`api-keys.test.js`)

| # | Test | Expected |
|---|---|---|
| AK-1 | Create key | Plain `jck_…` only in the create response; stored as hash; list without key / hash |
| AK-2 | Invalid body (no label / scopes, unknown scope, bad board name, extra field) | 400, nothing stored |
| AK-3 | Update access, regenerate, delete | Rights change at once; old key 401 after regenerate; deleted key 401 |
| AK-4 | Scoped key calls `/api/api-keys` | 403 |
| AK-5 | Key for board alpha reads beta | 403 |
| AK-6 | Read-only key writes (card PATCH / DELETE, inbox, notes page) | 403, nothing saved; Bearer works too |
| AK-7 | Cards-only key on notes, notes-only key on cards | 403 |
| AK-8 | Routes outside the allowlist (dashboard, today, notes export / migrate, webdav-config, boards create / delete, settings) | 403 |
| AK-9 | `GET /api/boards` with a scoped key | Only its boards |
| AK-10 | Disabled / unknown `jck_` key | 401 |
| AK-11 | `.env` `API_KEY` | Full access unchanged |
| AK-12 | `GET /api/auth/key-info` | Scoped key → its rights; `.env` key → full rights |
| AK-13 | Board rename / delete | Keys' board lists follow |
| AK-14 | `notes/sync` with a read-only notes key | Allowed (counts as read) |
| AK-15 | `GET /api/settings` | no `mcpServerPath` (local stdio server removed) |
| AK-16 | MCP over HTTP (`POST /api/mcp`, SDK client) with the `.env` key | 16 tools; `get_board` returns the board overview |
| AK-17 | MCP over HTTP with a read-only cards key for one board | Only `list_boards` / `get_board`; `list_boards` filtered; other board → tool error |
| AK-18 | MCP over HTTP with a read-write notes key | Note tools, no card tools |
| AK-19 | `/api/mcp` without key, with session cookie only, invalid key, foreign `Origin`, own `Origin`, GET | 401 / 401 / 401 / 403 / 200 / 405 |
| AK-21 | Stickies key with `boards: []` (read-write): list / add / change / delete; categories, import, export; a board route | 200 / 201 / 200 / 200; 403 ×3; 403 |
| AK-22 | Read-only stickies key writes; cards key on stickies / weather | 403; 403 / 403 |
| AK-23 | Weather key (read-write): `GET /today/weather`, other Today routes, PUT config | 200; 403; 403 |
| AK-24b | Map key (read-write): `GET /today/route`, `/route/geocode`, `/route/reverse`; POST, `/today/config`, weather key on `/today/route` | open; refused |
| MCP map | `find_place`, `get_route` (names, ambiguous, lat,lon, transit legs, depart, errors), `compare_modes` (failing mode `unavailable`), `get_distance`, scope / read-only (`mcp-tools.test.js` "map tools") | links `today#map=…`, no geometry |
| TU-40 | `_rtParseMapHash`: route / place links (coordinates or plain texts), default mode, invalid input | object / `null` |
| TU-42 | `_todayWindowWidth`: layout breakpoint from the window width minus the docked chat column (not when undocked / hidden) |
| TU-41 | `_rtHistAdd`: Map widget history — max 10, all kept after going back, new ones appended at the end, oldest drop off at the start, an entry already in the list is selected not duplicated | entries / idx |
| MCP open_connections | selected departures (several requests) → one `sel=` link, duplicates dropped, invalid / empty → error, no routing request (TU-40: `sel` parsing, `_rtFindConnection`) | `today#map=route…&sel=…` |
| RT-9 / RT-10 | Map push: POST stores the hash, `GET ?after=` delivers it once, no `after` = baseline only; invalid links 400; older than 10 min not delivered | `{ id, hash }` |
| MCP map times | transit answers: `departure_local` / `arrival_local` (door to door) vs `train_departs` / `train_arrives`, legs `departs` / `arrives` local (winter +1 h, summer +2 h), ISO `departure` kept; a `depart` / `departures` value without zone = local `MAP_TZ` time | UTC never shown as clock time |
| MCP map push default | `find_place` / `get_route` / `get_distance` / `open_in_map` / `open_connections` / `compare_modes`: the answer's `link` is also posted to `/today/map/push` (`shown`), `show: false` = no push, a failing push (read-only key) leaves the answer intact, transit link = the pushed one; no bahn.de link | 1 extra REST call |
| MCP show_in_map | link (also inside a full URL) → `POST /today/map/push`, foreign links refused, write right needed; AK-24b: push route read-write `map` keys only | 1 REST call |
| MCP open_in_map | `open_in_map`: place or from + to as texts → link, no REST call; both / neither → error | `today#map=…` |
| AK-25 | Mail key: read / mark / move / delete / draft routes; send, source, folder admin, card links, attachments, calendar | open; 403 |
| AK-26 | Calendar key: events read / create / change / delete; test, card links, mail | open; 403 |
| AK-27 | Read-only mail / calendar key writes; cards key on mail / calendar | 403 `read-only key` / `no access to …` |
| AK-28 | `GET /dashboard/accounts` per key scope; `/dashboard/config` | ids + labels only, filtered; no hosts / passwords; config 403 |
| AK-24 | Stickies + weather key over `/api/mcp` | Exactly the 5 tools (no `list_boards`); `add_sticky` → `get_stickies` finds it |
| AK-20 | `get_card_attachments` over HTTP with a read cards key (real files in a temp `BACKUP_DIR`) | List; text file content; PDF only `binary` + type (`api.raw` in routes/mcp.js) |

### 1.10 Chat bot — auth bridge to the chatbot service (`chatbot.test.js`)

A local HTTP server plays the chatbot service (records method, URL, headers, body). The service itself (profiles, MCP hand-over, widget delivery) and the Claude proxy are tested in the chatbot repo (`service/tests/`).

| # | Test | Expected |
|---|---|---|
| CB-1 | No `CHATBOT_URL` | `widget.js` 404, `/api/chat/config` 503 (`CHATBOT_URL` in detail), service not called |
| CB-2 | Widget files without login | 200 from the service, no `X-Api-Key` / `X-Chat-Mcp-Key` sent, ETag / Cache-Control passed, 304 on `If-None-Match`; `settings.js` public too (404 without `CHATBOT_URL`, CB-1); other chat routes 401 |
| CB-3 | Chat request with app key + forged `X-Chat-Mcp-Key` / `Authorization` | Service gets `CHATBOT_API_KEY` and the real `internalKey()`; no Authorization / cookie; query kept |
| CB-4 | `POST /chat/message` | JSON body forwarded; service status + JSON (409) passed back |
| CB-5 | `DELETE /chat/job/:id`, `PUT /chat/config` | Same method + path at the service, DELETE without body |
| CB-6 | Not logged in | 401, nothing reaches the service |
| CB-7 | Access key (the internal one) on `/api/chat/*` | 403 "route not available" |
| CB-8 | Service unreachable | 502 `{ detail }` |

**View context (`tests/unit/chatbot-context.test.js`, real Today page in JSDOM via `tests/setup/boardDom.js`)**

| ID | Case | Expected |
|---|---|---|
| CBH-1 | Nothing open | `area` Today, page URL, no `record` / `details` |
| CBH-2 | Event in the detail dialog; closed; sticky in the same dialog | `record` event (uid, title), `calendar account …` with several accounts, `event start`; nothing after `_closeDetail` / `_setDetailItem(null)` |
| CBH-3 | Mail / card / note in the detail dialog | mail: subject + `mail folder`, no account with one, URL `today?mail=&folder=&mid=`; card: `record`, `board`, `#card:` link; note: `note` "title (id)", `#note:` link |
| CBH-4 | Event edit dialog above the detail dialog | its event + `editing the entire series`; gone once the dialog is closed |
| CBH-5 | Calendar view + event opened | `area` Today › Calendar + `record` event |
| CB-9 | `internalKey()` | `jck_…`, stable, all boards / scopes, read-write, survives `reloadApiKeys`, not listed, authorised for `/mcp` and board writes |
| CB-10 | `PUT /api/chat/config` | `admin.change` row "chat bot config changed" |

MCP tools (`tests/api/mcp-tools.test.js`, `integrations/tools/` with a mocked `fetch`): every tool's URL / method / body, small answers (compact JSON, `get_board` overview / filters / paging, `get_card` (unread, attachments, `fields`, moves shortened), `search_cards` (all words / accents, `match`, every filter: priority list, status, unread, date fields due / start / created / moved, has_attachments → one attachments call per board; sort, paging, query-or-filter required), `search_notes` (folder path, `match`, folder_id subtree, date, has_attachments, linked_card, WebDAV stale + `unindexed`, sort, paging), `get_card_attachments` / `get_note_attachments` (list, text paged, binary type only, `isTextType`; MCP-D1/D2 `download` → whole file to the workspace via `api.saveToWorkspace`, answer only the path, errors as tool errors, no `base64` input; `url-fetch.test.js` UF-W1/W2 `saveToWorkspace` raw POST + key + error detail), `update_card unread:false` / dates / `append_description`, `move_card` `under` + dates + column id (one request; errors before sending), `get_board` column by id + `sep` flag, `instructions` on initialize, `get_weather` (summary / hours / week, sky text, place / lat+lon params), `get_stickies` (query on text + source, category, updated range, sort incl. grid order, shortened text / `full`, categories on the first page, paging), sticky writes (bodies, short answers, no-fields error, 400 passed on), tools per key incl. stickies / weather keys (no `list_boards`), `list_boards`, short write answers, notes tree without texts), `get_notes` / `get_note` in DB and WebDAV mode (stale copy marked), tools offered per permissions (read-only / per data kind). E2E E-B-26 (board.spec.js): the three info blocks (and the two client variants under MCP over the network) start collapsed and open singly, Access keys stays visible; create a key in Settings → MCP & API, shown once, limited to board / data / read; edit to read & write; delete → 401; a Stickies-only key saves without a board (row lists no boards), reads `/api/stickies`, board route 403. Today route (`tests/api/today.test.js`): TD-24 `/today/weather` widget location / none 400 / lat+lon / invalid 400, TD-25 `place` geocoded (place + label) / unknown 404 / too short 400, TD-26 `weatherLabel` table.

---

## 2. Frontend Unit Tests (`tests/unit/`)

Pure-function tests using Vitest + jsdom. No network calls.

### 2.1 State mutations (`state.test.js`)

| # | Test | Expected |
|---|---|---|
| S-1 | `addColumn()` increments column count, assigns color from rotation | State reflects new column |
| S-2 | `deleteColumn(id)` removes column and all its cards | Column absent, no orphaned cards |
| S-3 | `addCard(colId, text)` sets `created` to today (ISO), generates unique `id` | Card present with correct fields |
| S-4 | `addCard` with priority=6 | Clamped or rejected (check boundary) |
| S-5 | `moveCardToColumn(cardId, fromColId, toColId)` updates `moves` array | Move recorded `{ at, from, to }` |
| S-6 | Column with `actions: ["markDone"]` applied on card drop | Card `done: true` and `doneAt` set to ISO timestamp after move |
| S-7 | Column with `actions: ["markUndone"]` applied on card drop | Card `done: false` and `doneAt` deleted |
| S-7b | Column with `actions: ["setEndDate"]` | Card `endDate` set to today |
| S-8 | `buildPatch(base, local, remote)` — remote structural change + local card edit | Both preserved in result |
| S-9 | `buildPatch` — same card edited both locally and remotely | Remote wins (documented behaviour) |
| S-10 | `uid()` returns unique value on repeated calls | No duplicates across 1000 calls |

### 2.2 Rendering helpers (`render.test.js`)

| # | Test | Expected |
|---|---|---|
| R-1 | `escHtml('<script>alert(1)</script>')` | Entities escaped, no raw `<` |
| R-2 | `safeLink('javascript:alert(1)')` | Returns `null` or `''` |
| R-3 | `safeLink('https://example.com')` | Returns input unchanged |
| R-4 | `safeLink('http://example.com')` | Returns input unchanged |
| R-5 | `fmtDate('2024-01-05')` | Returns locale-friendly string |
| R-6 | `getLinkBadgeHtml` for a LinkedIn URL | Returns LinkedIn SVG badge |
| R-7 | Card text starting with `#` renders as label (no edit button) | DOM contains label class |
| R-8 | Card past `endDate` renders overdue class | DOM element has overdue indicator |

### 2.3 Search logic (`search.test.js`)

| # | Test | Expected |
|---|---|---|
| SR-1 | Search "café" matches card "Cafe" (diacritic-insensitive) | Result includes card |
| SR-2 | All-words filter: "foo bar" matches "foo in bar" but not "foo" alone | Correct filter |
| SR-3 | Priority filter: select priority 1 only | Returns only priority-1 cards |
| SR-4 | Column filter: uncheck a column | Cards from that column excluded |
| SR-5 | Date range: cards with endDate outside range | Excluded from results |
| SR-6 | Page search returns breadcrumb path for nested pages | Path reflects tree hierarchy |
| SR-7 | Empty query returns all cards | No filtering applied |

### 2.4 Notes helpers (`notes.test.js`)

Runs the live module `features/notes/frontend/notes.js` in the JSDOM board page (`tests/setup/boardDom.js`, `_createNotesModule({ apiBase: null })`); internals via the module's `_test` handle. NT-1's first save = `_insertPage` (top level, folder, or top level when the parent is a page).

| # | Test | Expected |
|---|---|---|
| NT-1 | `addNotePage(parentId=null)` creates page at root with unique `n-` id and `type:"page"` | Page appears in `items` |
| NT-2 | `addNoteFolder(parentId)` creates folder with unique `f-` id and `type:"folder"` | Folder in `items` or parent's `children` |
| NT-3 | `deleteNoteItem(id)` on a page removes it; `deleteNoteItem(id)` on a folder removes folder and all contained pages | No orphaned items |
| NT-4 | Linked card appears in page; unlinking removes it | `linkedCards` array updated |
| NT-5 | `buildNotesPatch` — page content change, same tree structure | Returns `{ updatedPages: [changedPage] }` |
| NT-6 | `buildNotesPatch` — page moved between folders (structure change) | Returns `null` (caller falls back to PUT) |
| NT-7 | `buildNotesPatch` — page at root adjacent to folder; same page moved inside that folder (same DFS id sequence, different parent) | Returns `null` |
| NT-8 | `buildNotesPatch` — folder title changed, all page content unchanged | Returns `null` (PATCH cannot express folder renames) |
| NT-9 | `buildNotesPatch` — page moved from inside folder to root, landing in same DFS slot | Returns `null` |

### 2.5 Analytics computations (`analytics.test.js`)

> **Status: not yet implemented.** `analytics.js` is a frontend-only IIFE that closes over the global `state`. Tests require a jsdom environment with a mock `state` injected, similar to `state.test.js`.

The `run()` functions in `analytics.js` are pure computations over card/state data and should be tested in isolation by injecting a mock `state` object.

| # | Test | Expected |
|---|---|---|
| AN-1 | `done-per-month` — card with `doneAt` | Counted in correct month and week bucket |
| AN-2 | `done-per-month` — card moved to a `done*` column, no `doneAt` | Counted using move date |
| AN-3 | `done-per-month` — card with both `doneAt` and a move to done* column | Counted exactly once (doneAt takes priority) |
| AN-4 | `done-per-month` — card with no `doneAt` and no move to done* column | Not counted |
| AN-5 | `done-per-month` — move to non-done column is ignored | Only done* moves count |
| AN-6 | `moved-to-column` — card moved multiple times | Each move produces one entry per destination |
| AN-7 | `moved-to-column` — column filter (selColumns) restricts destination columns | Only selected destination columns included |
| AN-8 | `moved-to-column` — columns ordered by board column order | Output columns match board order, not insertion order |
| AN-9 | `word-freq` — common short words filtered by minLength | Words below threshold excluded |
| AN-10 | `split-position` — card text with delimiter `\|` at position 1 | Correct field extracted and counted |
| AN-11 | `date-duration` — card with `startDate` and `endDate` | Duration in days computed correctly |
| AN-12 | `date-duration` — card with only `startDate` | Appears in startOnly bucket |

---

## 3. End-to-End Tests (`tests/e2e/`)

Run against a live server (local or CI Docker Compose). Each test file gets a fresh board created via API before the suite and deleted after.

### 3.1 Authentication flow (`auth.spec.js`)

| # | Scenario |
|---|---|
| E-A-1 | Visit app → login prompt shown → enter password → board visible |
| E-A-2 | Wrong password → error message → fields still shown |
| E-A-3 | Reload page with valid token in sessionStorage → no login prompt |
| E-A-4 | Clear sessionStorage → redirect to login |
| E-A-5 | Session expires while Settings is open | Settings hidden while the login shows, back after signing in (`hideDialogsForLogin` / `afterLoginRestore`) |

### 3.2 Board overview (`overview.spec.js`)

| # | Scenario |
|---|---|
| E-O-1 | Overview shows all boards with card counts |
| E-O-2 | Create new board from overview → navigates to empty board |
| E-O-3 | Archived board hidden from overview (unless toggled) |

### 3.3 Column & card CRUD (`board.spec.js`)

| # | Scenario |
|---|---|
| E-B-1 | Add a column → column appears with title input |
| E-B-2 | Rename column (blur title input) → title persists after reload |
| E-B-3 | Delete column (context menu) → column gone, confirm dialog |
| E-B-4 | Add card via + button → modal opens → fill title → submit → card visible |
| E-B-5 | Edit card → change title, description, priority, dates → save → card updated |
| E-B-6 | Delete card (context menu) → card removed with confirmation |
| E-B-7 | Card with `#` prefix renders as label (no edit button, not counted) |
| E-B-8 | Card with `endDate` in past shows overdue badge |
| E-B-9 | "Mark as done" → card shows done checkmark |
| E-B-10 | Load more: board with 31+ cards in one column shows "Load more" button |

### 3.4 Drag and drop (`drag.spec.js`)

| # | Scenario |
|---|---|
| E-D-1 | Drag card from column A to column B → card in correct position |
| E-D-2 | Drop into column with `markDone` action → card.done becomes true |
| E-D-3 | Drag column to reorder → new order persists after reload |
| E-D-4 | Drag card to linked note page → confirmation → card linked to page |

### 3.5 Search (`search.spec.js`)

| # | Scenario |
|---|---|
| E-S-1 | Ctrl+F opens search dialog |
| E-S-2 | Type query → matching cards appear |
| E-S-3 | Click result → edit modal opens for that card |
| E-S-4 | Filter by column checkbox → cards from other columns hidden |
| E-S-5 | Toggle to Pages mode → note page results shown |
| E-S-6 | Escape closes search |

### 3.6 Notes sidebar (`notes.spec.js`)

| # | Scenario |
|---|---|
| E-N-1 | Open notes sidebar → tree renders |
| E-N-2 | Add top-level page → appears in tree at root |
| E-N-3 | Add folder → add page inside folder → page nested under folder |
| E-N-4 | Add subfolder inside folder → add page inside it; attempt to add third-level subfolder → button absent (UI depth limit = 2 folder levels) |
| E-N-5 | Edit page → markdown description previewed |
| E-N-6 | Upload attachment to page → file listed |
| E-N-7 | Insert attachment as markdown → `![name](url)` appears in editor |
| E-N-8 | Link card to page (via search) → card listed in page |
| E-N-9 | Drag card to page → linked |
| E-N-10 | Reorder pages by drag → new order persists |
| E-N-11 | Export notes → ZIP downloaded |
| E-N-12 | Rename folder → reload → new name persists (regression: was reverting before fix) |
| E-N-13 | Drag page into adjacent folder → reload → page nested inside folder (regression: move was lost before fix) |
| E-N-14 | `[[Page Title]]` in note description → preview renders clickable link → click opens target page |
| E-N-16 | × in the notes sidebar header (`#notesCloseBtn`) closes the sidebar like the toggle button |

### 3.7 Attachment uploads (`attachments.spec.js`)

| # | Scenario |
|---|---|
| E-AT-1 | Open card edit modal → upload file → file listed in attachment panel |
| E-AT-2 | Upload file to card → markdown reference (`attachment:filename`) auto-inserted in description |
| E-AT-3 | Card upload indicator: label shows `Uploading…` while POST is in-flight; restores to `+ Upload` after |
| E-AT-4 | Upload file to note page → markdown image reference (`![...](\_attachments/...)`) auto-inserted in description |
| E-AT-5 | Note page upload indicator: label shows `Uploading…` while POST is in-flight; restores to `+ Upload` after |
| E-AT-6 | Card modal paste image from clipboard → uploaded as `pasted-<ts>.png`, image markdown auto-inserted in description |
| E-AT-7 | Note page modal paste image from clipboard → uploaded as `pasted-<ts>.png`, image markdown auto-inserted in description |
| E-AT-14 | Card `.md` attachment: list Preview button and the description's `attachment:` link open `#attachViewer` with the rendered Markdown (`.attach-viewer-md`), external link `target=_blank`, no script runs; in dark mode + docked chat: light colours, description font, viewer box = full window width, a wide table scrolls in its wrapper |
| E-AT-15 | Same for a note page `.md` attachment (list button + `_attachments/` link) |

### 3.8 Settings & board management (`settings.spec.js`)

| # | Scenario |
|---|---|
| E-ST-1 | Change board description → shown in overview grid |
| E-ST-2 | Archive board → disappears from active overview |
| E-ST-3 | Enable `inboxWithDate` → imported inbox column has today's date |
| E-ST-4 | Enable `persistCollapse` → collapse a column → reload → still collapsed |
| E-ST-5 | Export board JSON → valid JSON downloaded |
| E-ST-6 | Import board JSON → board state replaced |
| E-ST-7 | Rename board → URL changes, redirected to new board |
| E-ST-8 | Delete board → redirect to overview, board gone |
| E-ST-9 | Enable `trackedColumns` for a column title → overview card shows that column's count |
| E-ST-10 | Configure webhook (name + URL) → webhook button appears in board menu → click it → result dialog shown |
| E-ST-11 | Enable `autoSaveDialogs` → open card modal → wait for auto-save interval → modal saves automatically |

### 3.9 Markdown rendering (`markdown.spec.js`)

| # | Scenario |
|---|---|
| E-M-1 | Description with `**bold**` → `<strong>` in preview |
| E-M-2 | Description with `<script>` → stripped by DOMPurify |
| E-M-3 | Task list `- [ ] item` → interactive checkbox in preview |
| E-M-4 | Code block → copy button present |
| E-M-5 | `[toc]` in note description → table of contents rendered |
| E-M-6 | ~~`[subpages]` in note → child page titles rendered~~ — **removed**: pages no longer have children in v2; only folders contain items |

### 3.10 Import flow (`import.spec.js`)

> Planned against the removed `/import` endpoint (v1.25.5) — E-I-2 no longer applies; E-I-1 / E-I-3 would target `POST /api/:board/inbox`.

| # | Scenario |
|---|---|
| E-I-1 | POST plain array via API → cards appear in Inbox column |
| E-I-2 | POST `{ relevant, excluded }` → relevant (green) and excluded (red) cards in Inbox |
| E-I-3 | Re-import same cards → no duplicates added |

---

## 4. Security Tests (`tests/api/security.test.js`)

| # | Test | Expected |
|---|---|---|
| SEC-1 | Path traversal in filename: `../../etc/passwd` | 400, file not accessed |
| SEC-2 | Path traversal in pageId: `n-../../secret` | 400 |
| SEC-3 | Path traversal in cardId: `id-../../../../secret` | 400 |
| SEC-4 | Board name with `../` | 400 |
| SEC-5 | XSS via card title stored, retrieved, rendered | Entities escaped in JSON; DOMPurify in preview |
| SEC-6 | Upload HTML file with `<script>` → download → verify no execution context | Served with correct Content-Type |
| SEC-7 | Timing-safe auth: measure time diff between wrong-user vs wrong-password | Negligible difference (< 1ms threshold on repeated sampling) |
| SEC-8 | Session token not accepted after new login (token reuse) | Depends on implementation — document behaviour |

---

## 5. Concurrency & Edge-case Tests

| # | Test | Expected |
|---|---|---|
| C-1 | Two simultaneous PATCHes to same board | Neither is silently lost (one wins; log or retry on `_rev` conflict) |
| C-2 | Load board while save is in flight | No corrupted state (debounce + merge handles it) |
| C-3 | Empty board (`columns: []`) renders without errors | Blank board shown, add-column button visible |
| C-4 | Board with 500 cards across columns | All columns render; load-more paging works |
| C-5 | Column with 0 cards | Renders, drop target active |
| C-6 | Card with all optional fields missing | Renders with no badges/dates |
| C-7 | Card with all optional fields set | All metadata shown correctly |
| C-8 | CouchDB unreachable on startup | Server retries 15× then exits with clear error |
| C-9 | CouchDB connection drops mid-session | PATCH returns 503; auto-save indicator shows error |

---

## 6. CI Integration

```yaml
# Suggested GitHub Actions workflow structure
jobs:
  unit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm install && npx vitest run tests/unit

  api:
    runs-on: ubuntu-latest
    services:
      couchdb:
        image: couchdb:3
        env:
          COUCHDB_USER: kanban
          COUCHDB_PASSWORD: kanban-pwd
        ports: ["5984:5984"]
    steps:
      - uses: actions/checkout@v4
      - run: npm install && npx vitest run tests/api

  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: docker compose up -d --build
      - run: npx playwright install --with-deps
      - run: npx playwright test tests/e2e
      - uses: actions/upload-artifact@v4
        with:
          name: playwright-report
          path: playwright-report/
```

---

## 7. Priority & Phasing

Implement in this order to get coverage fastest:

**Phase 1 — Foundation (high value, low effort)** ✓ complete
- [x] Backend API tests: auth (A-1,2,6–10), board CRUD (B-1–12), board data (D-1–14) — 38 tests
- [x] Unit tests: state mutations (S-1–10, 23 tests), render helpers (R-1–6, 13 tests) — 36 tests

**Phase 2 — Core flows** ✓ complete
- [x] Backend: import, notes, attachments (sections 1.4–1.6) — 39 tests
- [x] Unit: search logic, notes helpers (sections 2.3–2.4) — 31 tests
- [x] Security tests (section 4) — 15 tests

**Phase 2.5 — Notes v2 per-operation API** ✓ complete
- [x] WebDAV config endpoints (WC-1–5)
- [x] Page operations (NP-1–14)
- [x] Folder operations (NF-1–7)
- [x] Sync (NS-1–4)
- [x] Unit: `buildNotesPatch` structural vs. content changes (NT-5–6, covered as NT-4e/4f)

**Phase 3 — E2E** ✓ complete
- [x] Auth, board CRUD, drag-drop, search E2E (sections 3.1–3.5)
- [x] Notes E2E (section 3.6)
- [x] Attachment upload indicator + description auto-insert E2E (section 3.7, E-AT-1..E-AT-5)
- [x] Clipboard paste image upload E2E (section 3.7, E-AT-6..E-AT-7)
- [x] Markdown attachment preview — unit MDA-1..MDA-4 (`tests/unit/md-attachment.test.js`: `_attachType` 'md', sanitising + link handling, > 1 MB plain text, table scroll wrapper), E2E E-AT-14..E-AT-15

**Phase 3.5 — Missing API coverage** (identified after Phase 3)
- [x] Webhook config tests (section 1.8, WH-1..WH-10) — new `webhook.test.js`
- [x] Quick-add inbox endpoint (I-11..I-15, add to `import.test.js`)
- [x] Achievements API (B-13..B-15, add to `boards.test.js`)
- [x] PATCH /notes + ETag (N-13..N-17, add to `notes.test.js`)
- [x] `doneAt` field on markDone/markUndone actions (S-6, S-7 — update `state.test.js`)
- [x] Analytics unit tests (section 2.5, AN-1..AN-12) — new `analytics.test.js`

**Phase 3.6 — Notes tree structural save + wiki-links** ✓ complete
- [x] Unit: `buildNotesPatch` parent-context and folder-rename detection (NT-7, NT-8, NT-9)
- [x] E2E: folder rename persists (E-N-12), page drag-into-folder persists (E-N-13), `[[wiki-link]]` in note preview (E-N-14)

**Phase 4 — Reliability**
- [ ] Concurrency and edge cases (section 5)
- [ ] Settings and import E2E (sections 3.8–3.10) including webhook trigger and trackedColumns
- [ ] Visual regression snapshots

---

## 8. Test Data & Fixtures

Create `tests/fixtures/` with:

- `board-minimal.json` — one column, one card, no optional fields
- `board-full.json` — multiple columns, cards with all fields, settings
- `notes-simple.json` — flat pages at root, no folders (`schemaVersion: 2`)
- `notes-nested.json` — folders containing pages, one level of nesting (`schemaVersion: 2`)
- `import-plain.json` — plain array for import
- `import-classified.json` — `{ relevant, excluded }` format
- `import-jobs.json` — job-application objects

Each fixture should be self-contained and stable (no dynamic dates unless test injects them).

---

## 9. Keeping Coverage Current

### 9.1 Update this doc before coding

Treat `concepts/test-concept.md` as a spec, not a retrospective. When planning a new feature, add the test case rows here *first* — even as stubs. This makes gaps visible during review and forces thinking about the contract before the implementation.

### 9.2 Write tests alongside the feature, not after

Each feature commit should include both the implementation and its tests. The gaps found during Phase 3.5 (webhook config, achievements endpoint, `/inbox` endpoint) all share the same root cause: the code shipped in one phase and tests were deferred to a later one that never had the same priority. Treat tests as part of the definition of done.

### 9.3 Run the full suite before every release

Before cutting a version tag, always run `/test` to confirm the full suite (unit + E2E) passes. The `/release` skill asks this as a first step. If tests fail, fix them before bumping the version — a tagged release should be a known-good state.

### 9.4 Use this doc as a release checklist

Before tagging, scan the phasing section for any `[ ]` items related to the changes being released. If a feature is shipping, its corresponding test rows should be checked. A 30-second scan is enough; no automation required.

### 9.5 Keep the test skill in sync

When new spec files are added or selectors change, update `.claude/skills/test/SKILL.md` (the E2E file table and key selectors section) at the same time. The skill drives test failure diagnosis — stale docs cause unnecessary debugging time.
