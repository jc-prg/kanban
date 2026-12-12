# CouchDB and configuration

Database layout, startup seeding and all `.env` variables.

**Database naming convention:**
- `jc-kanban-<name>` — one database per board (e.g. `jc-kanban-cards`)
- `jc-config-<name>` — global/shared config databases (e.g. `jc-config-dashboard`, `jc-config-prompts`, `jc-config-stickies` — one doc per sticky)

The board state is stored as a single document (`_id: "board"`) in the `jc-kanban-cards` database. On startup `db.js#initDb`:
1. Retries the CouchDB connection up to 15 times (2 s apart)
2. Creates the `jc-kanban-cards` database if absent
3. Seeds the `board` document from `data/data.json` (or built-in defaults) if absent

All configuration is via `.env` (forwarded to both containers by `docker-compose.yml`):

| Variable | Default | Description |
|---|---|---|
| `APP_PASSWORD` | `kanban-pwd` | Password for the web UI login |
| `API_KEY` | _(empty)_ | Static key for external API access; if unset, only session tokens are accepted |
| `PORT` | `3000` | HTTP port the server listens on |
| `HOST` | `localhost` | Bind address logged on startup |
| `COUCHDB_USER` | `kanban` | CouchDB admin username |
| `COUCHDB_PASSWORD` | `kanban-pwd` | CouchDB admin password |
| `COUCHDB_HOST` | `localhost` | CouchDB hostname (set to `couchdb` by compose) |
| `COUCHDB_PORT` | `5984` | CouchDB port |
| `BACKUP_DIR` | `data/` | Directory for JSON backups (`kanban-<name>-board.json`, `kanban-<name>-notes.json`, `extension-prompts.json`, `stickies.json`, `stickies-categories.json`); also holds `attachments/`, the Quick access icons (`today-icons/`) and the card link badge icons (`link-icons/`) |
| `BACKUP_INTERVAL_MS` | `600000` | How often backups run (ms); default 10 min |
| `BASE_PATH` | _(empty)_ | URL prefix when served from a subdirectory (e.g. `/folder`). Routes are mounted both under the prefix and at `/`, so proxies may forward or strip it. `index.html` asset URLs are rewritten server-side; frontend code uses app-absolute paths (`/api/…`, `/board/…`) — the fetch interceptor in `state.js` prefixes `/api/` calls, and navigation links must use `appUrl(path)` / `${BASE_PATH}` |
| `FIX_PERMISSIONS` | _(unset = off)_ | Docker build only (build arg via `docker-compose.yml`): `1` runs `mkdir -p /app/data && chmod 700 && chown -R node:node /app` in the image — slow (node_modules). The `./data` bind mount hides the image's `/app/data`, so its permissions come from the host directory (must be writable by uid 1000) either way |
| `TEST_INSTANCE` | _(unset)_ | `1` shows an amber "Test" label in the app header (injected into `index.html` by `sendSpa` in `server.js`; a small tag on the header's top edge above the start of the title, on every screen size — `.test-instance-label` in `layout.css`; beyond 767 px it also shows the app version from `package.json` — `.test-instance-version`) and "[TEST] " before the page title (`<meta name="test-instance">`; a MutationObserver in `state.js` keeps the prefix whenever the frontend sets `document.title`; E2E E-T-63) |
| `TRUST_PROXY` | _(unset)_ | Number of trusted reverse-proxy hops (`1` = proxy → app, `2` = proxy → nginx → app; `trustProxyHops` in `config.js`, `true` / `*` ignored); enables correct `req.ip` from `X-Forwarded-For` for rate limiting, the 2FA intranet bypass and the security log's `src_ip` |
| `SECLOG_APP` | `kanban` | Security log app name; events go to `/var/log/seclog/<app>.jsonl` in the container (`seclog.js`); `off` disables the log |
| `SECLOG_FILE` / `SECLOG_HOST` | _(derived / container hostname)_ | Override the log file / the `host` field (e.g. `srv41`) |
| `SECLOG_DIR` / `SECLOG_GID` | `./data/seclog` / `1500` | docker-compose only: host directory mounted at `/var/log/seclog` (production `/var/log/seclog/apps/kanban`, `root:seclog` mode `2775`) and the `seclog` group id added to the container |

The Fauxton admin UI is available at `http://localhost:5984/_utils`.
