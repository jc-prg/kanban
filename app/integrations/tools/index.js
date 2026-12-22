'use strict';
/**
 * Tool registry — transport-agnostic tool definitions over the app's REST API, used by MCP
 * (backend/routes/mcp.js, POST /api/mcp) and meant for a chatbot as well. One file per data kind
 * (cards.js, notes.js, stickies.js, weather.js); each exports `(z, { api }) => [{ name, scope, write,
 * description, input (zod shape), run(args) }]`. Answers: answer.js (compact JSON, paging …).
 *
 * The tools only call the REST API with the caller's key — `api(method, path, body)` (throws with the
 * API's error) and `api.raw(method, path)` → { type, size, text | null } for downloads — so the access
 * key checks of api-keys.js (boards, data kind, read / write) stay the only enforcement.
 * Tests: tests/api/mcp-tools.test.js.
 */
const { z: zod } = require('zod');
const { prune, isTextType } = require('./answer');

const GROUPS = [require('./cards'), require('./notes'), require('./stickies'), require('./weather'), require('./mail'), require('./calendar'), require('./map')];

const BOARD_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Board argument → the board's name. Clients (AI assistants) often pass a display spelling ("Jobs", "My Board",
 * "my_board"); board names are lowercase letters, digits and "-". A valid name passes unchanged without a request;
 * anything else is matched case-insensitively ("-" for spaces / "_") against GET /api/boards, else the tool fails
 * with the list of names — instead of the access key check's "route not available" (api-keys.js).
 */
async function resolveBoard(api, board) {
  if (board === undefined || board === null) return board;
  const raw = String(board).trim();
  if (BOARD_NAME.test(raw)) return raw;
  const names = ((await api("GET", "/api/boards")) || []).map(x => x.name);
  const want = raw.toLowerCase();
  const hit = names.find(n => n === want) || names.find(n => n === want.replace(/[\s_]+/g, "-"));
  if (hit) return hit;
  throw new Error(`Unknown board "${raw}". Board names: ${names.join(", ") || "(none)"}`);
}

/** All tool definitions, bound to `ctx` ({ api }); a `board` argument is resolved first (resolveBoard). */
function allTools(z, ctx) {
  return GROUPS.flatMap(g => g(z, ctx)).map(t => ({
    ...t,
    run: async args => t.run(args && args.board !== undefined ? { ...args, board: await resolveBoard(ctx.api, args.board) } : args),
  }));
}

// Data kind and write flag per tool — tools a key may not use are not offered (GET /api/auth/key-info)
const TOOL_RIGHTS = Object.fromEntries(allTools(zod, { api: null }).map(t => [t.name, [t.scope, t.write]]));

/** Whether a key with these permissions (key-info; null = unknown → all) may use a tool. "boards" = cards or notes. */
function toolAllowed(name, perms) {
  if (!perms) return true;
  const [scope, write] = TOOL_RIGHTS[name];
  const has = s => (perms.scopes || []).includes(s);
  if (scope === "boards" ? !has("cards") && !has("notes") : scope && !has(scope)) return false;
  return !write || perms.access === "readwrite";
}

/** The tools a caller may use, bound to its `api` — for MCP and other clients (e.g. a chatbot). */
function toolsFor({ z = zod, api, perms = null }) {
  return allTools(z, { api }).filter(t => toolAllowed(t.name, perms));
}

/**
 * Registers the tools the permissions allow on `server` (an McpServer).
 * @param {object} opts { z (zod), api, perms }
 */
function registerTools(server, { z = zod, api, perms = null }) {
  for (const t of toolsFor({ z, api, perms })) server.tool(t.name, t.description, t.input, t.run);
}

/** Sent once per session (MCP initialize): the order of work that keeps answers small. */
const INSTRUCTIONS = [
  "Kanban boards with cards and notes. To save tokens work search → id → act:",
  "1. Find with search_cards / search_notes (filters such as priority, unread, date, has_attachments, folder; " +
  "match:\"title\" when the title is enough). Do not load get_board / get_notes just to locate something.",
  "2. Read only what you need: get_card (fields to limit), get_note, attachments by name with max_chars.",
  "3. Write by id: update_card with only the changed fields (append_description to add to a description), move_card " +
  "(to_column by id or title; under = directly below a separator card, sep in get_board), update_note. " +
  "Mark processed cards unread:false.",
  "Files: get_card_attachments / get_note_attachments (text files: read paged; binaries / large files: download:true saves " +
  "the file to your workspace and returns its path), add_*_attachment (url — preferred, also workspace:<path> — text or base64; the file is linked into the description / note text like with drag & drop), " +
  "delete_*_attachment.",
  "4. get_board / get_notes are for overviews; page with limit / offset.",
  "Stickies: get_stickies (query / category), then update_sticky / delete_sticky by id. Weather: get_weather " +
  "(summary first; view hours / week only when needed; place for other locations).",
  "Mail / calendar: list_mail_accounts / list_calendars first (account ids), then search_mail → get_mail (body_chars to limit), " +
  "mark_mail / move_mail / delete_mail by uid, create_mail_draft (mails are never sent — the user sends the draft); " +
  "Links: search_mail / get_mail / get_mail_thread / get_calendar_event(s) return an app-relative `link` (e.g. today?mail=…); " +
  "give it to the user as the app URL + link (mail: opens the message in the mail view, calendar: the event's detail in the calendar view). " +
  "search_cards / search_notes hits and get_card / get_note carry `deeplink` (board/<b>?find=<query>#card:<id>): opens the card / note with the search phrase " +
  "active and every hit marked — give the user that instead of a bare card / note URL after searching (get_card / get_note: pass find for the phrase).",
  "Map: find_place (query) → get_route (from / to as name or \"lat,lon\", mode car / bike / foot / transit) for distance and duration, " +
  "compare_modes for all modes at once, get_distance for air + car distance, open_in_map (texts only → link, no lookup), open_connections (final selection of 1–3 transit connections by their `departure`, also from several get_route requests). " +
  "Every map tool loads its result straight into the Map widget of the open Today page (`shown: true`; show: false = only the link) and also returns an " +
  "app-relative `link` (today#map=…) — always give the user that link as the app URL + link (dashboard tile, or fullscreen if open). " +
  "show_in_map only re-loads an earlier link (read-write key).",
  "get_calendar_events (days or from / to) → get_calendar_event, create_event / update_event / delete_event.",
].join("\n");

module.exports = {
  resolveBoard,
  TOOL_RIGHTS, INSTRUCTIONS, toolAllowed, toolsFor, registerTools, isTextType, prune,
  cardBrief: require('./cards').cardBrief, noteTree: require('./notes').noteTree,
};
