# KeePass Widget — Concept

A Today widget that opens a KeePass database (`.kdbx`) stored on a WebDAV server, unlocked
with a **master password and a key file**. The database is decrypted **in the browser only**
(option B): the server passes the encrypted file through and never sees the password, the
key file or any decrypted data.

The widget is the first one to live in its own folder, **`app/widgets/keepass/`** — the
pattern intended for all widgets later (see [Widget folder](#widget-folder)).

---

## Scope

### In scope
- Read-only access to one KDBX 3.1 / 4.x database per configuration
- Composite key: master password + key file (key file optional in the config, but the
  intended setup uses both)
- Group tree, entry list, keyword search inside the unlocked database
- Entry detail: title, user name, password (hidden, reveal toggle), URL, notes, custom
  string fields; copy buttons with clipboard auto-clear
- Auto-lock (idle timeout, tab hidden, manual Lock button, page unload)
- Configuration in Settings → Dashboard (WebDAV account + file path, lock timeout)

### Out of scope (for now)
- Writing / editing entries, saving the database back to WebDAV (conflict risk with
  KeePassXC / Strongbox syncing the same file — later, via PUT with `If-Match`)
- TOTP codes, attachments of entries, entry history, auto-type
- Several databases at once
- Entries in the global Find widget / dialog (no decrypted data may reach server-side
  search caches)
- KeeShare, YubiKey challenge-response

---

## Security model

| Secret | Where it lives | Never |
|---|---|---|
| Encrypted `.kdbx` | WebDAV server; streamed through the backend | cached on the kanban server or in the browser (`Cache-Control: no-store`) |
| WebDAV credentials | `jc-config-webdav` (existing WebDAV accounts) | sent to the browser |
| **Master password** | typed at every unlock, held only in the unlock call's local variables / the `kdbxweb.Credentials` object | **stored anywhere** — not on the server, not in `localStorage` / `sessionStorage` / IndexedDB, not in the Today config, not in a cookie, not in URL / history state |
| Key file | per browser in IndexedDB (`keepass-keyfile`, raw bytes + file name), chosen once via file picker; "Forget key file" in the widget settings | sent to the server |
| Decrypted database | in memory of the open tab while unlocked | persisted, logged, sent anywhere |

Consequences:
- A stolen API key / session token / CouchDB backup yields only the encrypted file and the
  WebDAV credentials — both factors are still missing.
- A stolen browser profile yields the key file, but not the password.
- The password field is `type="password"`, `autocomplete="off"` (no `current-password`, so
  the browser's own password manager does not offer to store it), not inside a `<form>`
  that could be submitted, and cleared (`value = ''`) right after the key is derived — also
  when unlocking fails.
- After unlocking, the password string is dropped; only the derived key material inside
  the `kdbxweb.Kdbx` object remains in memory until lock. Lock = drop the `Kdbx` object and
  every reference to entries, clear the rendered DOM of the tile and the detail panel.
- Protected fields (passwords, fields marked protected) stay `ProtectedValue`s and are
  decrypted (`getText()`) only at the moment they are shown or copied; the revealed text
  is removed from the DOM again when the entry is closed or hidden.
- Clipboard: copied values are cleared after 30 s (only if the clipboard still holds that
  value — `navigator.clipboard.readText` where permitted, else overwrite unconditionally).
- No error message, log line or telemetry ever contains the password or decrypted values.
  Wrong password / key file → generic "Wrong password or key file".

---

## Unlock / lock flow

1. Tile shows the locked state: database name (file name), last-modified time of the file,
   key-file status ("Key file: name.key" / "No key file — choose…"), password field,
   Unlock button.
2. Unlock:
   1. `GET /api/keepass/file` → `ArrayBuffer` (+ `ETag`, `Last-Modified`)
   2. key file bytes from IndexedDB
   3. `new kdbxweb.Credentials(ProtectedValue.fromString(pw), keyFileBytes)`; password
      field cleared immediately
   4. `kdbxweb.Kdbx.load(buffer, credentials)` — busy state ("Unlocking…"), Argon2 may
      take 1–3 s on phones
3. Unlocked: group tree / search / entries. The file buffer is dropped after loading.
4. Lock triggers:
   - idle `lockMinutes` (default 5; no pointer / key activity in the tile or the KeePass
     detail panel)
   - `visibilitychange` → hidden (configurable: lock immediately / keep until idle)
   - Lock button in the tile header
   - `pagehide`
   - a different WebDAV file configured
5. Today auto-refresh (`loadToday({ quiet })`) does **nothing** for this tile while
   unlocked — no refetch, no re-render; while locked it may refresh only the file metadata
   (`HEAD`, see API).

---

## Widget folder

New layout for self-contained widgets:

```
app/widgets/keepass/
  README.md              # short description, links back to this concept
  backend/
    index.js             # exports { id: 'keepass', router, configSchema? }
    route.js             # GET /api/keepass/file, HEAD /api/keepass/file
  frontend/
    keepass.js           # TODAY_TILES.keepass + tile logic (IIFE, globals prefixed _kp)
    keepass.css          # tile + detail styles (.today-kp-*), skin-agnostic via panel.css vars
    settings.html        # [data-wset="keepass"] block, injected into #todayWidgetSettings
  vendor/
    kdbxweb.min.js       # pinned version, licence file next to it
    argon2.min.js        # hash-wasm argon2 build (or argon2-browser)
    LICENSES.md
  tests/
    keepass.api.test.js  # Vitest project "api"
    keepass.unit.test.js # Vitest project "unit"
    keepass.spec.js      # Playwright
    fixtures/test.kdbx, test.key   # throw-away database, password documented in the test
```

Integration points (generic, so later widgets only add a folder):

| Where | Change |
|---|---|
| `backend/server.js` | load `widgets/*/backend/index.js` (explicit list `WIDGETS = ['keepass']` in `config.js`, no directory scan magic), mount each `router` under `/api` behind `authenticate`; serve `widgets/<id>/frontend` and `widgets/<id>/vendor` statically under `/widgets/<id>/` |
| `frontend/index.html` | `<link>` / `<script>` tags for `/widgets/keepass/keepass.css` / `keepass.js` after `today-stickies.js` (load order matters, no bundler); vendor scripts **not** in `index.html` — loaded on demand by `keepass.js` on the first unlock (`_kpLoadVendor()` inserts `<script>` tags, cached promise) |
| `BASE_PATH` | static widget URLs go through the `index.html` rewrite like other assets; `keepass.js` uses app-absolute `/api/…` and `appUrl()` for script URLs |
| `Dockerfile` (`app/` and root) | `COPY widgets/ ./widgets/` |
| `vitest.config.js` | include `widgets/**/tests/*.test.js` in the matching projects |
| `playwright.config.js` | `testMatch` also `widgets/**/tests/*.spec.js` |
| `CLAUDE.md`, `docs/*.md` | widget folder convention (CLAUDE.md) + KeePass rows in the file / API tables (`docs/`) |

---

## Backend

### Config

`widgets.keepass` in the Today config (`routes/today.js`, schema in `schemas.js`):

```jsonc
{
  "accountId": "wa-…",        // existing WebDAV account (jc-config-webdav)
  "path": "Passwords/main.kdbx", // relative to the account URL, no "..", ends in .kdbx
  "lockMinutes": 5,           // 1–60
  "lockOnHide": true
}
```

No password, no key file, no derived key — the schema rejects unknown properties
(`additionalProperties: false`), so nothing secret can be stored by mistake.

### API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/keepass/file` | Streams the configured file from WebDAV (`wdGetBinary` from `notes-webdav/backend/webdav-core.js`, using the account's credentials). Headers: `Content-Type: application/octet-stream`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `ETag` / `Last-Modified` passed through. 400 = not configured, 404 = account or file missing, 502 = WebDAV error, 413 = file > 20 MB |
| `HEAD` | `/api/keepass/file` | Metadata only (`wdGetMeta`): size, `Last-Modified`, `ETag` — for the locked tile ("changed 2 h ago") |

- Rate limit: reuse `writeRateLimit`-style limiter (e.g. 30 / min) — the endpoint hands
  out the encrypted DB, an offline brute-force target.
- The file is never written to disk, `BACKUP_DIR` or CouchDB; the response is piped.
- Path validation: no `..` segments, no absolute URL, must end in `.kdbx`.
- Server logs: path and status only.

---

## Frontend

### Tile (`TODAY_TILES.keepass`)

- `title: 'KeePass'`, `settings: true`, actions: Lock (unlocked only), search toggle,
  settings gear (`_todayOpenWidgetSettings`).
- `load()`: locked → `HEAD` metadata; unlocked → returns the in-memory state (no request).
- Locked view: see unlock flow; key-file picker (`<input type="file">`, bytes →
  IndexedDB). Enter in the password field = Unlock.
- Unlocked view: search field (all words, accent-insensitive over title, user name, URL,
  tags — never over passwords / notes of protected fields), collapsible group tree
  (open groups in memory only — group names are database content and must not go to
  `localStorage`), entry rows (icon letter, title, user name).
- Entry click → detail panel (`#dashboardDetail`, `.panel` format) with copy buttons
  (user, password, URL), reveal toggle for the password, "Open URL" (new tab, http(s) only
  via `safeLink`). `_detailCloseHook` clears revealed values.
- Recycle bin group hidden.

### Vendor loading & CSP

- Argon2 (KDBX 4 default KDF) via WebAssembly needs `'wasm-unsafe-eval'` in `script-src`
  (`helmet` config in `server.js`; currently `scriptSrc: ["'self'"]`). This allows WASM
  compilation only, not `eval()` / `new Function`. Alternative without CSP change: pure-JS
  Argon2 — several seconds on phones; decide during implementation, preferably WASM.
- `kdbxweb` needs `crypto.subtle` → secure context (HTTPS or localhost). Over plain HTTP
  on the LAN the tile shows "KeePass needs HTTPS".

---

## Tests

IDs: `KP-` (API), `KPU-` (unit), `E-KP-` (E2E).

| ID | Layer | What |
|---|---|---|
| KP-1 | API | `GET /api/keepass/file` streams the WebDAV bytes unchanged, `no-store` + `nosniff`, ETag passed through (fetch stubbed) |
| KP-2 | API | 400 not configured, 404 unknown account / file, 502 WebDAV error |
| KP-3 | API | path validation: `..`, absolute URL, wrong extension → 400 |
| KP-4 | API | Today config PUT rejects extra properties in `widgets.keepass` (e.g. `password`) |
| KP-5 | API | `HEAD` returns metadata without body |
| KPU-1 | unit | unlock with fixture DB + key file → group tree model; wrong password → generic error, password field cleared |
| KPU-2 | unit | search filter (words, accents, protected fields excluded) |
| KPU-3 | unit | lock clears state; idle timer fires after `lockMinutes` |
| E-KP-1 | E2E | configure, choose key file, unlock, copy password, auto-clear clipboard (`page.clock`) |
| E-KP-2 | E2E | after unlock + lock: no password in `localStorage`, `sessionStorage`, IndexedDB (only the key file), cookies, Today config PUT payloads, or any request body |
| E-KP-3 | E2E | quiet auto-refresh while unlocked sends no `/api/keepass/file` request and keeps the open entry |
| E-KP-4 | E2E | tab hidden → locked (`lockOnHide`) |

---

## Open questions

- WASM Argon2 (`'wasm-unsafe-eval'`) vs. pure JS — measure unlock time on the iPhone.
- Key file: also offer "don't remember key file" (pick it at every unlock)?
- Later write support: merge strategy when the file changed on WebDAV (`kdbxweb` `merge`)
  and `If-Match` on PUT.
