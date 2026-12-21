# REST API

All endpoints under `/api`. Keep in sync with the routes in `app/backend/routes/`.

All `/api/*` routes require authentication via one of:
- **Session token** (browser): `x-auth-token: <token>` — obtained via `POST /api/auth`
- **API key** (external tools): `x-api-key: <key>` or `Authorization: Bearer <key>` — requires `API_KEY` set in `.env`

Outside `/api`, no auth: `GET /app-build.json` → `{ build, version }` (`Cache-Control: no-store`) — the build id also in `index.html` `<meta name="app-build">`; the frontend reloads when they differ (`app-update.js`, `backend/spa.js`).

## Auth & global

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/auth` | Login; body: `{ "password" }`; returns `{ ok, token }` |
| `GET` | `/api/auth/verify` | Check if the current session token is valid |
| `GET` | `/api/auth/key-info` | Rights of the caller: `{ type: "scoped", id, label, boards, access, scopes }` for an access key, else `{ type: "env" \| "session", boards: "*", access: "readwrite", scopes }` (the MCP server offers only the tools these allow) |
| `GET` | `/api/api-keys` | Access keys `{ keys: [{ id, label, prefix, boards, access, scopes, enabled, created, updated?, lastUsedAt? }], scopes, access }` — never the key or its hash |
| `POST` | `/api/api-keys` | Create: body `{ label, boards: "*" \| [names], access?: "read" \| "readwrite", scopes: ["cards","notes"], enabled? }` (`validateApiKey`) → the key **plus `key`: the plain key, returned only here** |
| `PUT` | `/api/api-keys/:id` | Change label / boards / access / scopes / enabled (takes effect at once) |
| `POST` | `/api/api-keys/:id/regenerate` | New plain key (returned once); the old one stops working |
| `DELETE` | `/api/api-keys/:id` | Delete an access key |
| `GET` | `/api/settings` | `{ apiKeyConfigured, version, branch, repository }` |
| `GET` | `/api/prompts` | All prompts as `{ key: text }` (format read by external tools); `?fields=1` → `{ fields: [{ key, label, value }] }` (order kept) |
| `GET` | `/api/prompts/:key` | One prompt `{ key, label, value }` (key case-sensitive); `?format=text` → the text as `text/plain`; unknown key 404 |
| `GET` | `/api/appearance` | `{ skin, skins }` — active skin (`default` when nothing / an unknown one is stored) |
| `PUT` | `/api/appearance` | Body `{ skin }` (one of `skins`, else 400); returns `{ ok, skin }`. Set in Settings → Appearance (`#appearanceSection`, global only); `loadAppearance()` in `afterAuth` applies the server value (`applySkin` in `settings.js`, cached for `skin.js`) |
| `PUT` | `/api/prompts` | Body `{ fields: [{ key, label?, value? }] }` replaces the list (adds / deletes fields; key `^[A-Za-z][A-Za-z0-9_-]{0,63}$`, unique case-insensitive, ≤ 50 fields, label ≤ 80, value ≤ 100 000 chars, else 400; empty label = key) → `{ ok, fields }`. An old flat body `{ key: text, … }` updates / adds those keys and keeps the rest |

**Access keys** (Settings → MCP & API, `api-keys.js`): besides the session and the `.env` `API_KEY` (full access), requests may carry a scoped access key (`jck_…`, as `x-api-key` or `Bearer`). Stored as SHA-256 only (`jc-config-apikeys`); `authenticate` (auth.js) looks it up (`findKey`) and checks it with `authorize` — an **allowlist** (`ROUTES`): cards = `/:board/board`, `/card/:id(/move)`, `/move-to/:name`, `/inbox`, `/all-columns`, `/column/:name`, `/cards/attachments…`; notes = `/:board/notes`, `/notes/sync` (counts as read), `/notes/pages…`, `/notes/folders…`, `/notes/attachments…`; global kinds, not tied to the key's boards (`GLOBAL_ROUTES`): stickies = `/stickies`, `/stickies/:id` (categories, import, export stay closed), weather = `GET /today/weather` (always read); plus `GET /boards` (filtered to the key's boards) and `GET /auth/key-info`. Any other route, a board / data kind the key lacks, or a write (not GET / HEAD) with a read-only key → 403 `{ error: "API key not allowed: …" }` (security log `authz.denied`, `user: api-key:<id>`); a disabled / unknown key → 401. Key management routes are reachable only by the session and the `.env` key. Board rename / delete update the keys' board lists (`renameBoardInKeys`). API AK-1 … AK-14, AK-21 … AK-23, E2E E-B-26.

## Board management

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/boards` | List all boards with card counts and metadata |
| `POST` | `/api/boards/:name` | Create a board (name: lowercase alphanumeric + hyphens, ≤ 64 chars, not `inbox`) |
| `POST` | `/api/boards/:name/rename` | Rename a board; body: `{ "newName" }` (≤ 12 chars) |
| `DELETE` | `/api/boards/:name` | Delete a board and all its data |

## Board data (`:board` = board name)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/:board/board` | Load full board state |
| `PUT` | `/api/:board/board` | Full replace of board state |
| `PATCH` | `/api/:board/board` | Partial update; body: `{ columnOrder?, updatedColumns?, columnPatches?, removedColumnIds?, settings? }` — `columnPatches: [{ id, title, color?, actions?, cardOrder?, upserts? }]` = card-level form of a changed column (`applyColumnPatches` in features/boards/backend/board-router.js: `cardOrder` resolved from `upserts`, else the stored cards of any column; without it the stored order with `upserts` swapped in; an unknown column / card id → 409). The browser sends it for columns ≥ 20 cards when fewer than half the cards changed (`columnPatchOf` / `columnsPatch` in state.js, also used by `_dashPatchCard` / `_dashMoveCard` / `_dashDeleteCard`); API PF-8 / PF-9, unit PFU-2 |
| `GET` | `/api/:board/all-columns` | All columns as `{ "Title": [cards], … }` |
| `GET` | `/api/:board/column/:name` | Cards in a named column (case-insensitive) |
| `GET` | `/api/:board/card/:id` | Card history: `{ created, moves, column }` |
| `PATCH` | `/api/:board/card/:id` | Change one card (`validateCardUpdate`): `text`, `description`, `color`, `link`, `priority`, `startDate`, `endDate` (`YYYY-MM-DD`), `location` (`null` / `""` removes the field), `appendDescription` (appended to the description after a blank line, in the same atomic write; not together with `description`), `done` (sets / removes `doneAt`), `unread` (boolean; `false` is stored, never removed); sets `lastModified`. Returns `{ success, card, column }`; 404 unknown card |
| `DELETE` | `/api/:board/card/:id` | Delete one card. Returns `{ success, card, column }`; 404 unknown card |
| `POST` | `/api/:board/card/:id/move` | Move one card by id: body `{ column, position?: "top" \| "bottom", under?, startDate?, endDate? }` — `column` = column id or title (case-insensitive); `under` = separator card (text starting with `#`) of the target column by id or title (`"# Interview"` / `"interview"`): the card goes directly below it, also within the same column (not with `position`; a separator itself can't be moved under one → 400); dates `YYYY-MM-DD`, `null` / `""` clears, set in the same write. Move history + target column `markDone` / `markUndone` when the column changes. Returns `{ success, card, fromColumn, toColumn, toColumnId }`; 404 unknown card / column (lists `id (title)`) / separator (lists the column's separators) |
| `POST` | `/api/:board/move-to/:name` | Move a card to the named column (see below) |
| `POST` | `/api/:board/inbox` | Add one card object or an array (`validateInboxCards`) to the Inbox column (top, `unread`; text already on the board → still inserted with `duplicate: true`). Returns `{ added, added_items, duplicates, duplicate_items }`; dry run — see Inbox endpoint below |
| `GET` | `/api/:board/notes` | Load notes document. WebDAV boards: answered from the index at once (`revalidating: true` while the server is checked in the background, `error` if unreachable); `?wait=1` waits for the check |
| `PUT` | `/api/:board/notes` | Replace notes document; body: full notes object (ignored on WebDAV boards — the tree is derived from the files) |
| `GET` | `/api/:board/notes/export` | Download notes as a ZIP archive (Markdown + attachments; WebDAV boards: the files as they are on the server) |
| `POST` | `/api/:board/notes/sync` | WebDAV boards: check the server now (`{ full: true }` lists everything again) |
| `GET` | `/api/:board/notes/pages/:id/content` | WebDAV boards: `{ content, etag, link, linkedCards, properties, … }` (conditional GET; `stale: true` = cached copy, server slower than 2.5 s) |
| `PATCH` | `/api/:board/notes/pages/:id` | Update `title` (renames the file), `description`, `link`, `linkedCards`; WebDAV boards: header `If-Match: <etag>` → 412 `{ server }` when changed elsewhere, `force: true` overwrites |
| `POST` | `/api/:board/notes/migrate` | WebDAV boards: one-time migration from the old DB tree; reports only, `?dry_run=0` runs it |
| `GET` | `/api/:board/attachment-stats` | Returns `{ count, size }` for all attachments on the board |
| `GET` | `/api/:board/webdav-config` | Load WebDAV config: `{ enabled, url, user, hasPassword }` |
| `PUT` | `/api/:board/webdav-config` | Save WebDAV config; body: `{ enabled, url, user, password? }` |
| `POST` | `/api/:board/webdav-config/test` | Test WebDAV connectivity; returns `{ ok, message?, error? }` |
| `GET` | `/api/:board/webhook-config` | Load webhook config: `{ enabled, name, url, method }` |
| `PUT` | `/api/:board/webhook-config` | Save webhook config; body: `{ enabled, name, url, method }` |
| `POST` | `/api/:board/webhook/trigger` | Fire the configured webhook server-side; returns `{ ok, status?, error? }` |

WebDAV config is stored globally in `jc-config-webdav`, with each board's config as a separate document keyed by board name. When enabled, the Markdown files on the WebDAV server (e.g. Nextcloud, also edited with Obsidian or the CV-App) are the only source of truth; see "Notes on WebDAV" below. Credentials are stored server-side and never sent to the browser.

Webhook config is stored as a separate CouchDB document (`_id: "webhook-config"`) per board. The configured button name appears in the board menu; clicking it fires `POST /:board/webhook/trigger` which makes a server-side HTTP request (GET/POST/PUT/PATCH) to the URL and returns the result in a dialog.

## Notes attachments (`:pageId` format: `n-<alphanumeric>`)

Boards without WebDAV: local files `<ATTACHMENTS_DIR>/<board>/<folder>/_attachments/<pageId>_<name>` (`features/boards/backend/attachments-router.js`). WebDAV boards (notes router, before that): files in `<folder>/_attachments/` next to the note on the server, listed in the note's front matter `attachments:`; upload returns `{ name, size, link, etag }` and the link goes into the text; the list returns `{ name, size, link, scope: 'page' | 'folder' }` — see "Notes on WebDAV".

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/:board/notes/attachments/:pageId` | List attachments; returns `[{ name, size }]` |
| `POST` | `/api/:board/notes/attachments/:pageId` | Upload file (multipart `file` field, max 50 MB); returns `{ name, size }` |
| `GET` | `/api/:board/notes/attachments/:pageId/:filename` | Download attachment file |
| `DELETE` | `/api/:board/notes/attachments/:pageId/:filename` | Delete attachment; returns `{ ok: true }` |

## Card attachments (`:cardId` format: `id-<alphanumeric>`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/:board/cards/attachments` | List all card IDs that have at least one attachment |
| `GET` | `/api/:board/cards/attachments/:cardId` | List attachments for a card; returns `[{ name, size }]` |
| `POST` | `/api/:board/cards/attachments/:cardId` | Upload file (multipart `file` field, max 50 MB); returns `{ name, size }` |
| `GET` | `/api/:board/cards/attachments/:cardId/:filename` | Download attachment file |
| `DELETE` | `/api/:board/cards/attachments/:cardId/:filename` | Delete attachment; returns `{ ok: true }` |

## Today page (global)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/today/config` | `{ showBar, refreshMinutes (0–60, default 1), disabled: [widget id], collapsed?: { xl?, lg?, md?, sm?: [widget id] }, widgets: { agenda?: { days: 2 | 7 }, stickies?: { rhythm: 0 | 10 | 30 | 60 | 120 | 240 | 480 | 1440, filter?: 'all' | category id }, weather?: { lat, lon, label, days?: 1 | 7 }, cvapp?: { apiUrl, publicUrl, hasApiKey }, map?: { home?: { label, lat, lon } }, quickaccess?: { visible (0–50), size: 's' | 'm' | 'l', showTitles? (default true), items: [{ id: 'qa-…', url, title?, icon: { type: 'image', file, invertDark? } | { type: 'emoji', value } }] } }, layouts: { xl?, lg?, md?, sm? } }`; defaults when nothing is stored (doc `today-config` in `jc-config-dashboard`) |
| `PUT` | `/api/today/config` | Partial update — top-level keys sent replace the stored ones. Layout: `{ columns: [{ width: 1–3 }] (1–4), tiles: [{ id, col, order, size }] }`; 400 for a tile outside the columns, twice, or a second `available` tile in one column (sizes `1/1 · 2/3 · 1/2 · 1/3 · container · available`). `cvapp.apiKey` kept when omitted, cleared with `hasApiKey: false`. Returns `{ ok, config }` |
| `PUT` | `/api/today/collapsed` | Body `{ bp: 'xl' \| 'lg' \| 'md' \| 'sm', tiles: [widget id] (≤ 50) }` — replaces only that breakpoint's list of collapsed widgets (`collapsed` in the Today config; not accepted by `PUT /api/today/config`). Returns `{ ok, collapsed }` |
| `POST` | `/api/today/config/reset-layouts` | Restore the default layouts (widget settings kept) |
| `GET` | `/api/today/widgets/:id` | Widget data: `cards` (`?date=YYYY-MM-DD`, the client's local day), `weather`, `cvapp`, `notes`. 400 = not configured, 502 = upstream error, 404 = unknown widget |
| `GET` | `/api/today/search` | Sources the Find widget / dialog can use: `{ types: ['cards', 'notes', 'events'?, 'mail'?, 'applications'?], mailAccounts: [{ id, label, color, webInterfaceUrl }], calendarAccounts: [{ id, label, color }] }` (events / mail when accounts exist, applications when the CV-App URL is set) |
| `GET` | `/api/today/search/:type?q=&full=1[&account=][&from=&to=][&folder=]` | Search one source (`cards`, `notes`, `events`, `mail` — needs `account`, `applications`); `q` 3–200 chars (else 400). Find dialog filters: `from` / `to` (YYYY-MM-DD, inclusive, `from` ≤ `to`, else 400) for events and mail; `account` for events (one calendar, unknown 404); `folder` for mail (only that folder). Events without a range: today ± 1 year, one hit per UID; with a range every occurrence in it, earliest first (window ≤ 3 years, 400 beyond; one open end is clamped — `eventRange`). Mail range = IMAP `SENTSINCE` / `SENTBEFORE`; unknown type / mail account 404, CV-App not configured 400, upstream error 502. Returns `{ items (≤ 50), total, truncated?, errors? }` — items: cards `{ board, column, card }`, notes `{ board, id, title, path, lastModified? }`, events = event + `accountId, label, color, webUrl`, mail = message summary + `folder`, applications like the cvapp widget (`url` = CV-App deep link) |
| `GET` | `/api/stickies` | Stickies widget: `{ items: [{ id: 's-<12 hex>', text, source, color, category, created, updated, pos? }] (by `stickyOrderKey`: newest first unless moved), categories: [{ id, label }] }` (db `jc-config-stickies`; categories default Note / Quote / Intervention / Other) |
| `POST` | `/api/stickies/categories` | Body `{ label }` (1–40 chars, unique case-insensitive, ≤ 30 categories) → 201 `{ category: { id, label }, categories }`; id = label slug (accents folded, never `all`), else `c-<6 hex>`; 409 duplicate |
| `PUT` | `/api/stickies/categories` | Body `{ order: [id] }` — every category exactly once (else 400) → `{ ok, categories }` (drag & drop of the fullscreen packs) |
| `PATCH` | `/api/stickies/categories/:id` | Body `{ label }` (1–40 chars, unique case-insensitive) → `{ ok, category, categories }`; the id stays, so the stickies keep their category; 404 unknown, 409 duplicate |
| `DELETE` | `/api/stickies/categories/:id` | `?to=` target (default: the first remaining category); its stickies move there (`updated` kept) → `{ ok, moved, to, categories }`; 404 unknown, 400 last category / unknown target |
| `GET` | `/api/stickies/export` | All stickies as Markdown download (`stickies-YYYY-MM-DD.md`, format: `stickies-md.js`). Settings → Dashboard → Stickies "Export" (`_stkExportMd`) |
| `POST` | `/api/stickies/import` | Body `{ markdown }` (≤ 5 MB) — merged: known ids updated, others added (valid ids kept, else new), categories matched by id, then label, else created; invalid colours → palette. Returns `{ ok, added, updated, skipped, categoriesAdded, categories }`; 400 nothing found. Settings "Import…" (`_stkImportMd`, reloads the tile) |
| `POST` | `/api/stickies` | Body `{ text (1–5000, not blank), source? (≤ 500, trimmed, '' = none), color? (#rrggbb, default random from the palette), category? (an existing category id; default note, else the first one) }` → 201 `{ item }`; 400 unknown category |
| `PUT` | `/api/stickies/:id` | Partial `{ text?, source?, color?, category?, pos? }` (at least one; `pos` = sort key from drag & drop in the fullscreen grid — a change of `pos` and / or `category` only keeps `updated`) → `{ item }`; 404 unknown, 400 invalid id / fields |
| `DELETE` | `/api/stickies/:id` | `{ ok: true }`; 404 unknown |
| `GET` | `/api/today/geocode?q=` | Place search for the weather location (Open-Meteo geocoding) |
| `GET` | `/api/today/weather` | Forecast for the MCP tool `get_weather` (open to `weather` access keys): no params = the widget's location (400 none set); `?place=` (2–100 chars) = first Open-Meteo geocoding hit, answer adds `place: { name, admin1, country, lat, lon }` and `label` "name, region, country" (404 not found); `?lat=&lon=` = that point (400 invalid). Same shape as `/today/widgets/weather` (`fetchWeather`, 15-min cache per location). API TD-24 / TD-25 |
| `GET` | `/api/today/route/geocode?q=&limit=` | Map widget place search (also the home address in the settings) (Nominatim): `q` 2–200 chars, `limit` 1–10 (default 5) → `{ results: [{ label, lat, lon }] }` |
| `GET` | `/api/today/route/reverse?lat=&lon=` | Address of a position (browser location) → `{ label }` |
| `GET` | `/api/today/route?from=lat,lon&to=lat,lon&mode=car\|bike\|foot\|transit[&depart=ISO]` | Route → `{ mode, airKm, km, min, geometry }` (road modes, GeoJSON LineString) or `{ mode, airKm, itineraries: [{ min, transfers, departure, arrival, km, legs: [{ mode, line, headsign, from, to, departure, arrival, min, km }], geometry }] }` (transit; `depart` default now); 400 invalid input, 404 no route / connection, 502 upstream error |
| `POST` | `/api/today/quickaccess/icon` | Body `{ url }` → finds, downloads and stores the site's best icon; returns `{ file }` (502 = no icon found) |
| `POST` | `/api/today/quickaccess/icon/upload` | Multipart `file` (≤ 512 KB, PNG / JPEG / GIF / WebP / ICO / SVG, checked by magic bytes) → `{ file }` |
| `GET` | `/api/today/quickaccess/icon/:file` | Stored icon (`qa-<16 hex>.<ext>`), `Cache-Control: immutable`, `nosniff`, sandbox CSP |
| `GET` | `/api/link-icon/:host` | Site icon for card link badges (`host[:port]`, else 400): looked up and downloaded on the first request, then cached on disk (`link-icons.js`); `Cache-Control: private, max-age=86400`, `nosniff`, sandbox CSP; no icon → 404 (`max-age=3600`) |

## Dashboard (global)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/dashboard/config` | Load dashboard config: `{ mailAccounts, calendarAccounts, defaultTimezone? }` (settings of the removed Focus view — `cardSources`, `autoRefreshMs`, `recentLimit`, `panel*`, `cardGrouped`, `calendarGrouped` — are dropped on read and write) |
| `PUT` | `/api/dashboard/config` | Save dashboard config |
| `GET` | `/api/dashboard/mail` | Summaries from all mail accounts: per account `{ accountId, label, color, webInterfaceUrl, folder, messages (latest `maxMessages`), flagged (every flagged message of the account folder, any age, newest ≤ 50 — IMAP `SEARCH FLAGGED`), flaggedTotal, error }` — Needs attention lists unread and flagged mails |
| `GET` | `/api/dashboard/mail-check` | Change signatures for the Today new-mail poll (every 10 s): `{ [accountId]: sig \| null }` from one IMAP `STATUS` per account folder (no SELECT / FETCH; `null` = account unreachable); `?view=<accountId>&folder=<path>` adds `view` (the open mail view's folder). `sig` is opaque — it moves with new mail, deletions, read state (UNSEEN) and flag changes (HIGHESTMODSEQ) |
| `GET` | `/api/dashboard/mail/:accountId` | Messages for one account |
| `GET` | `/api/dashboard/mail/:accountId/messages` | One page of a folder for the mail view: `?folder=&page=&q=&sort=&since=&before=&attachments=1&all=1` (50/page; `sort` = `date` (default, latest first — Date header, else arrival time), `date-asc` (oldest first) or `from` (sender name, else address, A–Z, accent / case-insensitive; same sender latest first) — `MAIL_SORTS`; `since` (inclusive) / `before` (exclusive) = ISO 8601 dates / times; `attachments=1` = only messages with attachments (same rule as `hasAttachments`; one `bodyStructure` scan of the folder, cached like the index); `duplicates=1` = only duplicate copies (`findDuplicateUids`, computed with the index — same rule as `…/duplicates`); every returned message carries `duplicate` (copy anywhere in the folder — the list's "duplicate" label, `_mvDuplicateIds` among the loaded ones is only the fallback); `all=1` = every message from `page` on ("Load all", fetched in UID sets of 500); `threads=1` = conversations: `{ threads: [{ id, messages }], messages (this folder's, conversation order), total (conversations), totalMessages, page, pageSize }` — a conversation is listed when ≥ 1 of its messages here passes the filters, ordered by its first such message, paged by conversation; `messages` in tree order from every folder except trash / spam, each with `folder`, `node`, `parent`, `depth`, `foreign` (other folder), `match` (filtered lists, this folder) or `{ placeholder: true }` for a missing ancestor with ≥ 2 replies; invalid sort / dates or `since` ≥ `before` → 400. The folder index `{ uid, t, from }` + duplicate set is fetched once (`_folderIndex`, cached per folder while UIDVALIDITY / UIDNEXT / EXISTS are unchanged), filtered and ordered by `orderFolderIndex` (pure) and paged by UID; `q` = IMAP search in subject/from/to/body); returns `{ messages, total, page, pageSize }` |
| `GET` | `/api/dashboard/mail/:accountId/thread/:uid` | `?folder=` → `{ id, messages }`: the message's conversation (same message format as `messages?threads=1`); 404 when the message is not in the folder. Used by the reader for messages with In-Reply-To / References or `\Answered` outside conversation mode |
| `GET` | `/api/dashboard/mail/:accountId/duplicates` | `?folder=` → `{ messages, uids }`: duplicate copies in the folder — same sender, To, subject, exact date / time (Date header, else arrival time) and Message-ID; size only for messages without one (copies of one mail often differ in size: headers added on delivery / move, attachments stripped or re-encoded) — `findDuplicateUids` in `features/mail/backend/mail.js`; the largest copy of each group is kept (ties: lowest UID), `uids` are the others. Deleted by the mail view's folder menu "Delete duplicates" via `DELETE …/message/:uids` |
| `GET` | `/api/dashboard/mail/:accountId/mailbox-size` | Whole mailbox: `{ folders, size (bytes), limit (bytes, null), source }` — the server's storage quota (`source: 'quota'`, IMAP QUOTA on INBOX) when reported, else the sum of the message sizes of every selectable folder (`'sum'`); cached 10 min per account (`fetchMailboxSize`), `?fresh=1` skips the cache. Account row tooltip in the mail view; API MVA-54 |
| `GET` | `/api/dashboard/mail/:accountId/folder-size` | `?folder=` → `{ size, messages }`; size = sum of `RFC822.SIZE` (no `STATUS=SIZE` in imapflow). Shown in the mail view's folder-column footer |
| `GET` | `/api/dashboard/mail/:accountId/message/:uid` | Full message (envelope + body, `messageId`, `inReplyTo`, `references`, `replyTo`, `bcc`, `draft` (`\Draft` flag), `draftReply` / `draftForward` `{ uid, folder }` of drafts saved by the mail view, `attachments: [{ part, name, type, size, cid? }]` — `cid` = Content-ID without `<>`; inline images without a file name are listed as `image-<part>.<ext>`, a nameless `text/calendar` part (invitation) as `invite.ics` — only when the mail has no named calendar file, Google sends both) |
| `GET` | `/api/dashboard/mail/:accountId/message/:uid/source` | Raw RFC 822 source as `text/plain` (`nosniff`); shown by the reader's (i) button in the attachment viewer, downloadable as `.eml` |
| `GET` | `/api/dashboard/mail/:accountId/message/:uid/attachment/:part` | Download one attachment (transfer-decoded: base64 / quoted-printable) |
| `GET` | `/api/dashboard/mail/:accountId/message/:uid/attachment/:part/event` | Events of a calendar attachment (text/calendar, application/ics, `*.ics` — `_isIcsAttachment`; ≤ 1 MB; `parseEvents` from `features/calendar/backend/calendar.js`, no recurrence expansion) → `{ method (METHOD of the file, e.g. REQUEST / CANCEL), events: [{ uid, title, start, end, allDay, location, description, organizer, timezone, rruleStr }] }`; 422 not a calendar file / unreadable / no event |
| `POST` | `/api/dashboard/mail/:accountId/test` | Test IMAP connectivity; returns `{ ok, error? }` |
| `GET` | `/api/dashboard/mail/:accountId/folders` | List IMAP folders; returns `{ folders: [{ path, name, delimiter, parent, specialUse, noselect }] }`; `?status=1` adds `messages`, `unseen` |
| `POST` | `/api/dashboard/mail/:accountId/folders` | Create folder; body: `{ path }` |
| `POST` | `/api/dashboard/mail/:accountId/folders/rename` | Rename or move a folder; body: `{ from, to }` (INBOX refused) |
| `DELETE` | `/api/dashboard/mail/:accountId/folders?path=` | Delete folder (INBOX refused) |
| `POST` | `/api/dashboard/mail/:accountId/folders/mark-read` | Mark all messages of a folder read (`\Seen` on `1:*`); body: `{ path }`; returns `{ ok, messages }` |
| `POST` | `/api/dashboard/mail/:accountId/folders/empty` | Permanently delete all messages of a trash / spam folder; body: `{ path }`. Only folders with special use `\Trash` / `\Junk`, the configured `trashFolder` or a well-known name (Trash, Spam, Junk, Junk-E-Mail, Gelöschte Elemente, Deleted Items, Papierkorb, …) — others 400. Returns `{ ok, deleted }` |
| `POST` | `/api/dashboard/mail/:accountId/draft` | Save the message being written as a draft — multipart like `/send`, recipients optional; `draftUid` (+ `draftFolder`, `draftAccount` when it was another account) = the previous version: its attachments listed in `draftParts` are taken over, then it is deleted. Returns `{ ok, uid, folder, messageId, attachments }` (the new draft's attachments). Own rate limit (`mailDraftRateLimit`, 400 / 15 min), separate from `/send` (`mailSendRateLimit`, 30 / 15 min) — MVA-55 |
| `DELETE` | `/api/dashboard/mail/:accountId/draft/:uid` | Delete a draft (drafts folder, only messages flagged `\Draft`) → `{ ok, deleted }` |
| `GET` | `/api/dashboard/mail/:accountId/drafts?inReplyTo=<Message-ID>` | Drafts answering that message → `{ folder, drafts: [{ id, subject, date }] }` (newest first; 400 for an invalid Message-ID) |
| `POST` | `/api/dashboard/mail/:accountId/send` | (`draftUid` / `draftFolder` / `draftAccount` / `draftParts`: continues a draft — its attachments taken over, the draft deleted after sending.) Send via the account's SMTP server; multipart: `payload` (JSON `{ from?, to, cc?, bcc?, subject, html, text, inReplyTo?, references?, replyUid?, replyFolder?, forwardUid?, forwardFolder?, forwardParts?, forwardAccount? }`) + `files` (≤ 10 × 25 MB, all attachments ≤ 50 MB). `from` = one of the account's sender addresses (default: the first; others 400). `forwardParts` = IMAP parts of the original that the server attaches itself (from `forwardAccount`, default the sending account). Copy appended to the sent folder; replied message gets `\Answered`, forwarded one `$Forwarded` (same account only). Returns `{ ok, messageId, warning? }` |
| `PATCH` | `/api/dashboard/mail/:accountId/message/:uid` | Mark read/unread and / or flag; body: `{ seen?: bool, flag?: 'red' \| 'orange' \| 'yellow' \| 'green' \| 'blue' \| 'purple' \| 'gray' \| null }` (at least one; `null` clears). Flags follow Apple Mail: `\Flagged` + colour index in the keywords `$MailFlagBit0..2` (red = no bit; `flagColor` / `flagChanges` / `MAIL_FLAG_COLORS` in `features/mail/backend/mail.js`; servers without custom keywords keep just `\Flagged`). Message summaries and full messages carry `flagged` + `flagColor` |
| `GET` | `/api/dashboard/mail-hidden-folders` | Folders hidden in the mail view's tree: `{ folders: { [accountId]: [path] } }` (doc `mail-hidden-folders` in `jc-config-dashboard`) |
| `PUT` | `/api/dashboard/mail-hidden-folders` | Body `{ accountId, folders: [path] }` (≤ 500, deduplicated) replaces that account's list (empty = none); unknown account 404, invalid paths 400. Returns `{ ok, folders }`. Listed in Settings → Sources → Mail ("Hidden folders", `loadMailHidden` in `settings.js`, eye button = show again) |
| `GET` | `/api/dashboard/mail-trusted-senders` | Senders whose remote images the mail views load: `{ senders: [lower-case address] }` (doc `mail-trusted-senders` in `jc-config-dashboard`) |
| `PUT` | `/api/dashboard/mail-trusted-senders` | Trust / untrust a sender; body: `{ address, trusted: bool }`; returns `{ ok, senders }`. Managed in Settings → Sources → Mail ("Trusted senders", `loadMailTrusted` in `settings.js`) and via the toggle on each mail |
| `POST` | `/api/dashboard/mail/:accountId/message/:uid/cards` | Link a kanban card to the mail; body: `{ board, cardId }` (`?folder=`). Stored in `jc-config-dashboard` doc `mail-card-links` under the message's Message-ID (422 if it has none). Returns `{ ok, messageId, unchanged? }` |
| `GET` | `/api/dashboard/mail/:accountId/locate` | `?messageId=&folder=&scope=` → `{ folder, uid }`: IMAP `SEARCH HEADER Message-ID` (skipping `\Deleted` copies) in the hint folder, the account folder, then every selectable folder; `scope=hint` searches only the hint folder. 404 if gone. The frontend tries `scope=hint` first, then searches everything behind a cancellable `showProgress` dialog |
| `POST` | `/api/dashboard/mail/:accountId/message/:uid/move` | Move to folder; body: `{ folder: string }`. Returns `{ ok, folder, uids }` — `uids` = `{ oldUid: newUid }` in the target (COPYUID, UIDPLUS), null when the server gives none (mail view undo) |
| `DELETE` | `/api/dashboard/mail/:accountId/message/:uid` | Move to trash (`trashFolder` account config, else the server's `\Trash` folder, else `'Trash'`); inside the trash it deletes permanently. Returns `{ ok, permanent }`, plus `folder` (the trash) and `uids` (as `…/move`) when moved |
| `GET` | `/api/dashboard/calendar` | Events from all calendar accounts |
| `GET` | `/api/dashboard/calendar/:accountId` | Events for one account; `?days=n` (lookahead from today) or `?from=YYYY-MM-DD&to=YYYY-MM-DD` (explicit range, `to` exclusive, ≤ 62 days — used by the calendar view) |
| `GET` | `/api/dashboard/calendar/:accountId/event/:uid` | Full event detail |
| `POST` | `/api/dashboard/calendar/:accountId/event/:uid/cards` | Link a kanban card to the event; body: `{ board, cardId, href? }`. Adds a hidden `X-JC-KANBAN-CARD:<board>/<cardId>` property to every VEVENT of the stored ICS (everything else kept; `If-Match` with one retry on 412). CalDAV only. Returns `{ ok, unchanged? }` |
| `POST` | `/api/dashboard/calendar/:accountId/test` | Test CalDAV/iCal connectivity; returns `{ ok, error? }` |

All mail message routes accept an optional `?folder=<path>` (default: the account's `folder` or `INBOX`). `PATCH`, `…/move` and `DELETE` on `message/:uid` also accept a UID set (`3,7,9`, ≤ 500) for bulk actions from the mail view's multi-selection.

**Mail ↔ card links:** same principle — mails are immutable, so the hidden ID is the Message-ID (stable across folder moves, unlike IMAP UIDs). The card gets `mailRef: { accountId, messageId, folder?, subject }` (folder = search hint); the server keeps `{ [accountId]: { [messageId]: [{ board, cardId }] } }` and adds `cardRefs` to messages in all mail list/message responses. The card opens the mail via `/today?mail=<acc>&folder=<hint>&mid=<Message-ID>` (`openMailViewMessage` → `…/locate`).

**Calendar ↔ card links:** "Create card" in the event context menu (dashboard calendar panel and calendar view) opens the add-to-inbox modal prefilled from the event; the card gets `calEvent: { accountId, uid }`, the event a hidden `X-JC-KANBAN-CARD` property. Both sides use stable IDs (CalDAV UID, card ID), so moving/editing the event keeps the link. Events expose links as `cardRefs: [{ board, cardId }]`; full-rebuild PUTs (non-recurring edits, calendar-view drags) must pass `cardRefs` through — series patches and occurrence overrides keep them server-side.

Dashboard config is stored in `jc-config-dashboard`. Card sources reference board names and column titles. Mail and calendar credentials are stored server-side and never sent to the browser. Mail accounts may carry `sentFolder`, `trashFolder` and `smtp: { host, port, secure (true | false | 'auto'), user?, password?, fromName?, fromAddress? }` — `fromAddress` may list several comma-separated senders (`a@x, Name <b@x>`, first = default; `senderAddresses` in `features/mail/backend/mail.js`); SMTP user/password fall back to the IMAP credentials; `smtp.password` is stripped like `password` (`smtp.hasPassword` instead) and preserved on PUT when omitted.

## Move-to endpoint

**Single-card writes** (`PATCH` / `DELETE /api/:board/card/:id`, `POST …/card/:id/move`, used by the MCP server): `mutateBoard` in features/boards/backend/board-router.js reads the board, changes just that card and saves with the revision it read; on a CouchDB 409 (concurrent write) it re-reads and applies the change again (up to 5 times), so cards and columns changed meanwhile are kept. API D-18 … D-31. Notes writes on DB boards work the same way (`mutateNotes` in notes-router.js, API N-18 … N-21); on WebDAV boards the server's ETag protects each file.

`POST /api/:board/move-to/:name` — finds a card by composite text and moves it to the named column.

Body: `{ "job-title": "…", "company": "…", "location": "…" }` — card is looked up as `job-title | company | location`.

Returns `{ toBeMoved, moved, toColumn, success }`.

## Inbox endpoint

`POST /api/:board/inbox` — the only card import endpoint (external tools such as n8n, and the card info dialog's Copy / Move to board). The old `POST /api/:board/import` (relevant / excluded buckets, job-application objects) was removed in v1.25.5 — callers must send `text` themselves.

Body: one card object or an array (`validateInboxCards`, unknown fields → 400): `text` (required), `color`, `priority` (1–5), `description`, `link`, `startDate`, `endDate`, `location`, `done`, `doneAt`, `lastModified`, `moves` (move history, `_moveSchema` — kept when a card is copied / moved to another board).

New cards are prepended to the "Inbox" column (created at position 0 if absent; the column name includes today's date when `inboxWithDate` is enabled in settings), marked `unread`. A card whose text already exists on the board — or earlier in the same request — is still inserted, flagged `duplicate: true`.

Returns `{ added, added_items, duplicates, duplicate_items }`.

**Dry run:** `?dryRun=1` (alias `dry_run`, also `true` / `yes`) simulates the import — same response plus `dryRun: true`, nothing saved, no `admin.change` in the security log (`isDryRun` in features/boards/backend/board-router.js sets `res.locals.dryRun`). Real imports log `admin.change` "cards imported" (`seclog-admin.js`). API I-11..I-17, I-19, SL-API-11. Documented for users in board Settings → API Import — keep that text in sync when the endpoint changes.

## MCP server

Tool definitions in `app/integrations/tools/` (one file per data kind; `index.js`: `TOOL_RIGHTS`, `toolAllowed`, `toolsFor`, `registerTools(server, { z, api, perms })`) — transport-agnostic, so a chatbot can reuse them; tests `tests/api/mcp-tools.test.js` (mocked `fetch`). (The former local stdio server `mcp/` was removed — network only.)

**Over the network — `POST /api/mcp`** (`routes/mcp.js`, Streamable HTTP, stateless: a new `McpServer` + `StreamableHTTPServerTransport` per request, JSON responses; GET / DELETE → 405). Auth only by API key (`Authorization: Bearer <key>` or `x-api-key`): the `.env` key gets all tools, an access key the tools its rights allow (`permsOf`); a browser session alone → 401 (no tool calls through a logged-in browser). Requests with an `Origin` header must come from the app's own origin or `MCP_ALLOWED_ORIGINS` (DNS rebinding, MCP spec) → else 403. The tools call the REST API over loopback (`http://127.0.0.1:<port the request came in on><BASE_PATH>`) with the caller's key, so the access key allowlist stays the only enforcement (`/mcp` is a global entry in `ROUTES`/`classify`); their writes share the write rate limit of 127.0.0.1. Clients: Claude Code `claude mcp add --transport http kanban <app>/api/mcp --header "Authorization: Bearer <key>"`; Claude Desktop via `npx mcp-remote <url> --header "Authorization:${KANBAN_AUTH}"` (`--allow-http` for plain http). claude.ai connectors (public HTTPS + OAuth) are not supported. The server sends `instructions` on initialize (`INSTRUCTIONS` in `mcp-tools.js`): work search → id → act (find with `search_cards` / `search_notes`, read single items, write by id, mark processed cards `unread:false`; stickies via `get_stickies`, weather via `get_weather` summary first). `list_boards` is offered only to keys with cards or notes. Board arguments are resolved first (`resolveBoard`: `Jobs` / `My Board` → `jobs` / `my-board`; unknown → tool error listing the board names). API AK-16 … AK-20, AK-24, E2E E-B-26.

**Tools → endpoints** (answers are kept small to save tokens: compact JSON, empty fields left out — `prune`; overviews carry ids and titles, details come from single-item tools):

| Tool | Endpoint | Answer |
|---|---|---|
| `list_boards` | `GET /api/boards` | `[{ name, description, cards, archived? }]` — archived only with `include_archived` |
| `get_board` | `GET /api/:board/board` | `{ board, columns: [{ id, title, count, cards: [{ id, text, p, done, due }] }], next_offset?, total? }` — done cards only with `include_done`; `column` filter; `fields` adds `description` (≤ 150 chars), `link`, dates, `location`, `color`, `created`, `lastModified`; `limit` (default 100) / `offset` page over all cards (`cardBrief`) |
| `get_card` | `GET /api/:board/board` + `GET /api/:board/cards/attachments/:id` | `{ column, …all card fields, unread? (only when true), attachments: [{ name, size }], moves: { count, last } }` without `duplicate` / `collapsed`; `fields` = only these fields (+ id, column; attachments only fetched when asked for), `"moves"` in `fields` = the full history |
| `search_cards` | `GET /api/boards` + `GET /api/:board/board` per board (+ `GET /api/:board/cards/attachments` only with `has_attachments`) | `{ hits: [{ board, column, id, text, p, done, due, unread?, att?, snippet? }], total, next_offset? }` — `query`: all words, case- / accent-insensitive (`text-match.js`, same rules as the Today search); `match` `title` (text + column) / `full` (default, + description, link, location); filters `board`, `column`, `priority` (list), `status` open (default) / done / all, `unread`, `date { field: due / start / created / moved, from?, to? }` (inclusive; moved = last `moves[].at`), `has_attachments`; query or a filter required; `sort` board (default) / due / created / priority; `fields` as `get_board`; `limit` (default 30) / `offset`; `#` cards skipped; only the key's non-archived boards |
| `get_card_attachments` | `GET /api/:board/cards/attachments/:id` (+ `…/:filename`) | `{ attachments: [{ name, size }] }`; with `name`: `{ name, size, type, content, total_chars, next_offset? }` for text files (`isTextType`: text MIME types or a text extension; ≤ 2 MB; `max_chars` default 4000, `offset`), `{ name, size, type, binary: true }` otherwise |
| `add_card` | `POST /api/:board/inbox` | `{ ok, card_id, duplicate? }` |
| `move_card` | `card_id` → `POST /api/:board/card/:id/move` (`to_column` id or title, `position` or `under` = separator id / title, `start_date` / `end_date`); else `card_text` → `POST /api/:board/move-to/:name` (top only, column title) | `{ ok, card_id, from?, to, to_id? }` |
| `update_card` | `PATCH /api/:board/card/:id` (only the given fields; `""` / priority `0` → `null` = clear; `start_date` / `end_date` → `startDate` / `endDate`; `append_description` → `appendDescription`; `unread: false` marks as read) | `{ ok, card_id, column }` |
| `delete_card` | `DELETE /api/:board/card/:id` | `{ ok }` |
| `get_notes` | `GET /api/:board/notes?wait=1` | `{ source, stale, warning?, outdatedPages?, items }` — tree only: `{ folder, id, items }` / `{ page, id, link? }` (`noteTree`; texts via `get_note`) |
| `search_notes` | `GET /api/boards` + `GET /api/:board/notes?wait=1` per board | `{ hits: [{ board, id, title, path ("Folder/Sub"), modified (date), att?, snippet? }], total, next_offset?, stale?: [boards], warning?, unindexed? }` — `query` / `match` as `search_cards` (`title` = title + folder names, `full` = + text, link); filters `board`, `folder_id` (with subfolders), `date { from?, to? }` on `lastModified`, `has_attachments`, `linked_card`; query or a filter required; `sort` modified (default, newest first) / title; `limit` / `offset`. WebDAV: texts come from the index (no file reads); a board whose server did not answer in time → listed in `stale` + warning; `unindexed` = pages whose text is not in the index yet (full text could not check them) |
| `get_weather` | `GET /api/today/weather` (`?place=` / `?lat=&lon=`) | `view` summary (default): `{ location, time, now: { temp, sky }, today: { date, min, max, sky, rain, sunrise, sunset }, tomorrow, next_rain?: { time, rain } }` (first hour ≥ 50 %); `hours`: `{ hours: [{ time (HH:MM), temp, rain, sky }] }` (next 12 h); `week`: `{ days: [{ date, min, max, sky, rain }] }`. `sky` = text from `weatherLabel` (no WMO codes), °C, rain = precipitation probability % |
| `get_stickies` | `GET /api/stickies` | `{ hits: [{ id, text (≤ 300 chars unless `full`), source?, category, updated (date) }], total, next_offset?, categories: [{ id, label }] (first page only) }` — `query` (all words in text + source, accent-insensitive, `text-match.js`), `category`, `updated { from?, to? }`, `sort` updated (default, newest first) / created / order (grid order: `pos`, else −created); `limit` (default 50) / `offset`; no colours |
| `add_sticky` | `POST /api/stickies` (given fields only) | `{ ok, sticky_id }` |
| `update_sticky` | `PUT /api/stickies/:id` (given fields only; no fields → error without request) | `{ ok, sticky_id }` |
| `delete_sticky` | `DELETE /api/stickies/:id` | `{ ok }` |
| `get_note_attachments` | `GET /api/:board/notes/attachments/:pageId` (+ `…/:filename`) | like `get_card_attachments`; list entries carry `scope: "folder"` for the folder's other files (WebDAV) |
| `add_card_attachment` / `add_note_attachment` | `POST /api/:board/cards/attachments/:cardId` / `…/notes/attachments/:pageId` (multipart `file`) | `board`, `card_id` / `page_id`, `name`, exactly one of `url` / `text` / `base64` (≤ 10 MB; `name` optional with `url`) → `{ name, size, link?, linked }`; afterwards the file is **linked into the description / note text with the same schema as drag & drop** (`attach-list.js` `_attachmentEdit`, via `withAttachmentLink` in `integrations/tools/answer.js`: images `![n](attachment:n)` / `![n](<link>)` above the trailing list, other files as `- [n](…)` after a `---` line; already linked → skipped); `link:false` (cards) / `insert:false` (notes) = upload only; tests MCP-L1/L2. `url` = http(s) URL or `workspace:<path>` (file of the chat bot's workspace) that the **server** downloads (`backend/url-fetch.js`: public hosts only, no redirects, ≤ 10 MB) — so large files such as generated images need not pass through the model (`link` on WebDAV boards); REST rules apply (blocked extensions, rate limit) |
| `delete_card_attachment` / `delete_note_attachment` | `DELETE …/attachments/:id/:filename` | `{ ok: true }` |

`get_card_attachments` / `get_note_attachments` with `base64: true` and `name`: `{ name, size, type, base64 }` for any file ≤ 5 MB (images — png / jpeg / gif / webp — additionally as an MCP `image` content block).

Filtering and searching happen in the tool after the REST call (internal traffic — only the result reaches the model), so the access key checks stay in one place. Card tools never write back whole columns — the server changes the single card (see single-card writes above). `get_notes`: database boards → `source: "database"`; WebDAV boards → the server is checked first (`source: "webdav"`); if it is unreachable or the check does not finish in time (`error` / `revalidating` in the response) the result is the copy from CouchDB, `source: "database-copy"`, `stale: true` and a `warning` that it may be outdated. `outdatedPages` = page titles whose text was not re-read since the file changed on the server (`be` ≠ `etag`).

## Chat bot (`/api/chat/*`)

Forwarded to the shared chatbot service by `features/chatbot/backend/router.js` (session or `.env` key; access keys 403). Service API (chatbot repo `CLAUDE.md`): `GET /chat/history?rev=N` (shared conversation, `{rev, unchanged}` while nothing changed), `POST /chat/message` `{message, app_url, context}` → `{job_id, session_id}` (409 while a request runs, 503 when switched off), `DELETE /chat/job/:id` (cancel), `POST /chat/reset`, `GET/PUT /chat/model` (`sonnet` / `opus`), `GET/PUT /chat/config` (`{enabled, claude_enabled, proxy, timeout, mcp_url}`; `claude_enabled: false` only while Ollama is active, else 400; PUT logged as `admin.change`), `POST /chat/config/test` and `GET /chat/status` (stages container / proxy / claude / mcp), `GET /chat/system-prompt`, `GET /chat/log`. Ollama backend (second model backend, chatbot repo `docs/ollama-concept.md`): `GET /chat/models`, `PUT /chat/think`, config field `ollama` (`{enabled, url, model, timeout, tools, skills, file_mode}`; keys only from env), `GET /chat/file?path=` (workspace download, `Content-Disposition` / nosniff / CSP passed through), `POST /chat/upload?name=` (raw body, limit `CHATBOT_UPLOAD_MAX_BYTES` → 413; the bridge reads it itself because `express.json` ignores it), `GET /chat/sessions`, `PATCH|DELETE /chat/sessions/:id` (logged as `admin.change`), `GET /chat/export` (Markdown). Without login: only `GET /chat/widget.js` / `widget.css`. `CHATBOT_URL` unset → widget files 404, everything else 503. API CB-1..CB-13.
