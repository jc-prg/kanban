# CouchDB and configuration

Database layout, startup seeding and all `.env` variables.

**Database naming convention:**
- `jc-kanban-<name>` — one database per board (e.g. `jc-kanban-cards`)
- `jc-config-<name>` — global/shared config databases (e.g. `jc-config-dashboard`, `jc-config-prompts`, `jc-config-stickies` — one doc per sticky, `jc-config-apikeys` — scoped access keys, hashes only)

The board state is stored as a single document (`_id: "board"`) in the `jc-kanban-cards` database. On startup `db.js#initDb`:
1. Retries the CouchDB connection up to 15 times (2 s apart)
2. Creates the `jc-kanban-cards` database if absent
3. Seeds the `board` document from `data/data.json` (or built-in defaults) if absent

All configuration is via `.env` (forwarded to both containers by `docker-compose.yml`):

| Variable | Default | Description |
|---|---|---|
| `APP_PASSWORD` | `kanban-pwd` | Password for the web UI login — change it with `./change-password.sh` in the project root (asks twice or `--stdin`; min. 8 characters, no `'`; writes it single-quoted into `.env` / `--env-file`, revokes all sessions via `data/session-revocation.json`, recreates the `kanban` container unless `--no-restart`) |
| `API_KEY` | _(empty)_ | Static key for external API access; if unset, only session tokens are accepted |
| `MCP_ATTACH_URL_HOSTS` | _(empty)_ | Comma-separated host names the MCP attachment tools (`add_*_attachment` with `url`) may download from although they resolve to private addresses (the host of `CHATBOT_URL` is always allowed); all other private / loopback / link-local addresses are refused |
| `MAP_TZ` | `Europe/Berlin` | IANA time zone of the MCP map tools' times: transit answers carry local times (`departure_local`, `train_departs`, …) and a `depart` / `departures` argument without zone ("2026-12-24T12:00") is read in this zone — not in the server's (UTC in a container). Invalid → default |
| `MCP_ALLOWED_ORIGINS` | _(empty)_ | Comma-separated browser origins allowed to call `POST /api/mcp` besides the app's own (MCP clients send no `Origin`; other origins → 403) |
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
| `INSTANCE_NAME` | _(unset)_ | Several instances on one host: suffix for the cookie names (`kanban-session-<name>`, `kanban-2fa-<name>`; `SESSION_COOKIE` / `TWOFA_COOKIE` in `config.js`) — browsers do not separate cookies by port, so without it a login on one instance logs the other out. Letters, digits, `_`, `-`; anything else stops the start. Unset = the plain names (existing sessions stay valid). API A-11..A-14 |
| `KANBAN_PORT` | `3000` | docker-compose only: host port of the app (container port stays 3000) |
| `DOCKER_SUBNET` | `10.10.3.0/24` | docker-compose only: subnet of the compose network (fixed so `INTRANET_CIDR` stays valid); must not overlap between instances |
| `DATA_DIR` | `./data` | docker-compose only: host data directory (app data, `couchdb/`, default `seclog/`) |
| `COUCHDB_DEV_PORT` | `5984` | `docker-compose.override.yml` only: host port of Fauxton (127.0.0.1) |
| `CHATBOT_URL` | _(empty = off)_ | Chat bot: address of the chatbot service for the app (`http://chatbot:3032` in compose). Empty → no widget, `/api/chat/*` 503 |
| `CHATBOT_API_KEY` | _(empty)_ | Chat bot: shared secret app → service (`X-Api-Key`); set a random value (`python3 -c "import secrets; print(secrets.token_hex(32))"`) |
| `COMPOSE_PROFILES` | _(unset)_ | docker-compose only: `chatbot` starts the `chatbot` service with the app |
| `CHATBOT_SRC` | `../chatbot` | docker-compose only: checkout of the chatbot repo (build context of the `chatbot` service) |
| `CLAUDE_PROXY_SOCKET_DIR` | `/tmp/claude-sockets` | docker-compose only: host directory of the Claude proxy's socket, mounted into the `chatbot` container (must match `CLAUDE_PROXY_SOCKET` in `~/.config/claude-proxy/env`) |
| `CHATBOT_MCP_URL` | `http://127.0.0.1:${KANBAN_PORT}${BASE_PATH}/api/mcp` | docker-compose only: where Claude **on the host** reaches this app's MCP endpoint (Settings → Chat bot can override it) |
| `SESSION_TIMEOUT_MINUTES` | `30` | docker-compose only: minutes without a message until a chat conversation ends |
| `OLLAMA_PROXY_URL` | _(empty)_ | Chat bot, Ollama backend: default URL of the mcp.sicher Ollama proxy (`http(s)://host:8098`), overridable in Settings → Chat bot |
| `OLLAMA_PROXY_KEY` | _(empty)_ | Chat bot, Ollama: `PROXY_API_KEY` of the Ollama proxy (env only, never shown) |
| `OLLAMA_MCP_KEY` | _(empty)_ | Chat bot, Ollama: mcp.sicher access key of this app (minimal rights; Kanban data via a Kanban upstream there) |
| `CHATBOT_UPLOAD_MAX_BYTES` | `20971520` | Chat bot: upload limit for files attached in the chat (bridge + service) |

The Fauxton admin UI is available at `http://localhost:5984/_utils`.

## Chat bot

Optional assistant at the bottom right (`features/chatbot`): the shared chatbot service from the separate repo `chatbot` (also used by the CV-App, profile `kanban` here) runs as compose service `chatbot` (profile `chatbot`); Claude runs on the host through the Claude proxy and uses this app only through `POST /api/mcp` with an internal access key (memory only), no shell, no files.

1. Claude proxy on the host (once per host, shared with the CV-App): `proxy/install.sh` in the chatbot repo; check `curl --unix-socket /tmp/claude-sockets/proxy.sock "http://proxy/health?deep=1"`.
2. `.env`: `COMPOSE_PROFILES=chatbot`, `CHATBOT_URL=http://chatbot:3032`, `CHATBOT_API_KEY=<random>`, `CHATBOT_SRC` if the chatbot repo is not at `../chatbot`.
3. `docker compose up -d --build`, then Settings → Chat bot → Test connection (all four stages green).

**Ollama backend (optional):** a second model backend (Ollama proxy of mcp.sicher). Set `OLLAMA_PROXY_URL`, `OLLAMA_PROXY_KEY`, `OLLAMA_MCP_KEY` in `.env` (keys reach only the `chatbot` container), create the key and the Kanban upstream (`kanban__*` tools, own restricted Kanban access key) in the mcp.sicher admin as in `../chatbot/docs/ollama-setup.md`, rebuild `chatbot`, then enable it in Settings → Chat bot → Ollama and run Test connection. The models then appear in the widget's model menu.

After a change in the chatbot repo: `docker compose up -d --build chatbot`. Several instances: each gets its own `chatbot` container (own conversation); `CHATBOT_MCP_URL` follows `KANBAN_PORT` / `BASE_PATH`.

## Several instances on one host

E.g. one instance on port 88 and one on port 89 — each one gets its own directory (checkout) with its own `.env`, data and CouchDB container. Compose reads the `.env` of the directory for both the containers and the variables in `docker-compose.yml`. Per instance set:

```env
COMPOSE_PROJECT_NAME=kanban-b   # own containers / network (else two directories named "kanban" collide)
KANBAN_PORT=89                  # host port
DOCKER_SUBNET=10.10.4.0/24      # no overlap with the other instance; adjust INTRANET_CIDR to match
INSTANCE_NAME=b                 # own cookie names (cookies are shared across ports)
SECLOG_APP=kanban-b             # only when both write into the same SECLOG_DIR
COUCHDB_DEV_PORT=5985           # only with docker-compose.override.yml (development)
```

Then `docker compose up -d --build` in each directory. Both instances in one directory: `docker compose -p kanban-b --env-file .env.b up -d` with `DATA_DIR` set in `.env.b` — the containers still read `.env` (`env_file`), so separate directories are simpler.
