# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **Single-user application.** There is no per-user access control: the session and the `.env` `API_KEY` grant full access to all boards. Only **access keys** (Settings → MCP & API, `app/backend/api-keys.js`) are limited — to boards, data kinds (`API_KEY_SCOPES`) and read / read-write, by an allowlist of routes (`ROUTES`; global kinds stickies / weather / mail / calendar — not tied to boards — in `GLOBAL_ROUTES`). A new board-data or sticky / weather / mail / calendar route must be added there, otherwise access keys get 403. MCP tools live in `app/integrations/tools/` (one file per data kind, shared registry for MCP and future clients such as a chatbot), served by `POST /api/mcp` (`routes/mcp.js`); they only call the REST API with the caller's key. Do not add multi-user features without first implementing per-user authorization.

## Reference docs — read the relevant one before changing an area

| Doc | Contents |
|---|---|
| [docs/backend.md](docs/backend.md) | Every file in `app/backend/` (caches, mail / calendar helpers, security log, Today providers …) |
| [docs/frontend-js.md](docs/frontend-js.md) | Every script in `app/frontend/` — functions, state, `localStorage` keys, test IDs |
| [docs/frontend-css.md](docs/frontend-css.md) | Every stylesheet in `app/frontend/styles/` |
| [docs/frontend-patterns.md](docs/frontend-patterns.md) | State / render / auto-save, routes, in-place editing on Today |
| [docs/api.md](docs/api.md) | All REST endpoints incl. Inbox import and move-to |
| [docs/data-model.md](docs/data-model.md) | Board / notes / sticky documents, notes on WebDAV, config documents |
| [docs/configuration.md](docs/configuration.md) | CouchDB naming + startup, all `.env` variables |
| `concepts/` | Design concepts, `test-concept.md` (test IDs per layer), `performance-report.md`, `security-report.md` |

**Keep them current:** a change to a file, endpoint, document field or env var updates the matching doc in the same commit (short — what it does, key function names, test IDs). The board Settings → API Import text must match the Inbox endpoint in `docs/api.md`.

## Commands

```bash
cd app
npm install
npm start               # http://localhost:3000 (= node backend/server.js)
npm test                # Vitest: unit + API (+ deterministic perf guards PF / SH / PFU)
npm run test:e2e        # Playwright, needs a running server
npm run test:perf       # timing benchmarks, budgets in tests/perf/budgets.json, results tests/perf/results/latest.json
```

Docker (project root): `docker compose up -d --build`. The `kanban` container only mounts `./data`; all code is baked into the image — **after any code change rebuild** (`docker compose up -d --build kanban`), otherwise the app keeps the old frontend or calls routes the running backend doesn't know (plain `HTTP 404`). Build via compose (the git branch for Settings → About comes from the `git` build context).

No build step, no linter. Perf setup: Vitest project `perf` (in-memory CouchDB `tests/setup/fakeCouch.js`, `tests/setup/perfApp.js`, JSDOM `tests/setup/boardDom.js`, fixtures `tests/perf/fixtures.js`) and Chrome (`playwright.perf.config.js`, port 3105, boards `e2e-perf-jobs` / `e2e-perf-org`); numbers before the 2026-12 fixes in `tests/perf/baseline-2026-12-09.json`.

## Architecture

- **`app/backend/`** — the **core**: Express 5 (`server.js` entry, mounts core routers from `routes/` and the feature routers), auth, `db.js` / `global-db.js` (CouchDB via `nano`: one `jc-kanban-<name>` database per board with docs `board`, `notes`; global `jc-config-<name>` databases), config, security log, access keys, schemas, shared reads, backup. **Credentials never reach the browser** (passwords stripped on GET, kept on PUT when omitted).
- **`app/features/<name>/`** — one folder per feature, backend under `backend/` (routers named `*router.js`, mounted in `server.js`; tests mount them in `tests/setup/createApp.js` / `perfApp.js`): `boards` (cards, columns, attachments, recurring tasks, templates, link icons), `notes` (DB + WebDAV notes, also its frontend), `mail` (IMAP / SMTP), `calendar` (CalDAV / iCal), `stickies`, `today` (Today page config + widget providers: cards, weather, CV-App, quick access, route, search), `chatbot` (auth bridge `/api/chat/*` to the shared chatbot service — separate repo `chatbot`, compose service `chatbot` (profile); Claude uses the app only through `POST /api/mcp` with the memory-only `internalKey()`; frontend `frontend/chatbot-host.js` + `styles/chatbot.css`). A new feature = a new folder + one `site.use` line in `server.js` (+ the test apps); the Dockerfile copies `features/` as a whole. Mail + calendar accounts config stays in core (`routes/dashboard.js`).
- **`app/frontend/`** — vanilla JS, classic scripts in `index.html` order (no bundler, globals shared across files; only `editor.js` is an ES module). Pages: `/today` (start page: widget grid, calendar / mail views as overlays) and `/board/<name>`. Today tiles: one file per tile, `today-<id>.js`, registering `TODAY_TILES.<id>` (loaded after `today.js`; a new one also goes into the script loaders in `tests/setup/boardDom.js` and `tests/unit/today.test.js`).
- **`app/integrations/`** — clients of the REST API: `tools/` = tool registry (`registerTools`, `toolsFor`); new tools go into the file of their data kind with `scope` / `write`, a new data kind also needs `API_KEY_SCOPES` + access-key routes. Copied into the image by the Dockerfile.
- **`app/features/notes/`** — the notes feature: frontend module (`app/features/notes/frontend/notes.js`, `initNotes(cfg)`, created by `_createNotesModule` in settings.js) and backend (notes router for DB and WebDAV boards). On WebDAV boards the files on the server are the only source of truth.

## Rules and pitfalls

**Frontend**
- One `state` object; mutate, then `render()` + `schedulesSave()` (600 ms debounce, `PATCH` with changed columns only). `render()` reuses unchanged column elements — any new DOM-only state a column shows must go into `_colUiKey` (render.js), else it won't update.
- Card `unread` is set to `false`, never deleted (`mergeStates` needs the key).
- `BASE_PATH`: use app-absolute `/api/…` (the fetch interceptor prefixes it) and `appUrl(path)` / `${BASE_PATH}` for navigation links.
- Startup code needing `editor.js` globals awaits `editorReady` (the ES module runs after the classic scripts).
- CodeMirror: scroll via its own effects (`EditorView.scrollIntoView`), never `scrollTop` from outside.
- Header dropdown entries: change a label via its span, never the button's `textContent`.
- No inline event handlers (CSP).
- Icons: reuse existing ones (`ICONS` / `SVGICONS` in `icons.js`, inline SVGs in `index.html`); new icons as SVG.

**CSS**
- `panel.css` (widget / header format) loads after the component stylesheets — don't re-add header backgrounds / colours there. Skins only override, scoped to `:root[data-skin="…"]`.
- The app header is `position: fixed` and flat (iOS status-bar blur — `concepts/ios-statusbar-blur.md`, E2E E-T-93). Full-screen top bars keep their normal look and only put their content below `--statusbar-band` (`statusbar.css`; add new ones there and to E2E E-T-54).
- Dialog heights never use a percentage of the backdrop (WebKit) — see `overlay.css` in `docs/frontend-css.md`.

**Backend**
- Access keys: never store or log the plain key (`jck_…`) — only its SHA-256 (`jc-config-apikeys`); it is returned once by create / regenerate.
- `cachedGet` (`shared-reads.js`) returns deep-frozen shared objects — never mutate them.
- Security log (`seclog.js`): **never** put card / note content, file names or secrets into `msg` / `data`. A new security-relevant admin route = one row in `ADMIN_ACTIONS` (`seclog-admin.js`).
- Mail / calendar caches are cleared by non-GET routes of that account (`invalidateMailSummary`, `clearCalendarEventCache`) — keep new write routes under those paths.
- Calendar full-rebuild PUTs must pass `cardRefs` through.
- Nominatim: generic User-Agent, one request at a time ≥ 1.1 s apart, no autocomplete.

**Tests:** write them alongside the feature (`concepts/test-concept.md`, skill `check-tests`); test IDs per feature are listed in the docs above.
