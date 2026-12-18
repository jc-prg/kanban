'use strict';
/**
 * The kanban MCP tools, served by the app's HTTP endpoint (routes/mcp.js, POST /api/mcp; tests
 * tests/api/mcp-tools.test.js). Dependency-free: the caller hands in its own
 * McpServer, zod and an `api(method, path, body)` that calls the app's REST API with the caller's key —
 * so the access key checks of api-keys.js (boards, data kind, read / write) stay the only enforcement.
 * `api.raw(method, path)` → { type, size, text | null } downloads a file (attachment tools; text only for
 * text types, see isTextType). Local imports: text-match.js, today/weather.js (weatherLabel) — both without I/O at load.
 */
const { randomBytes } = require('crypto');
const { fold, queryWords, matchesAll, foldIndex, isSectionHeader, cardFields, noteFields, walkNotes } = require('./text-match');
const { weatherLabel } = require('./today/weather');

// Data kind and write flag per tool — tools a key may not use are not offered (GET /api/auth/key-info)
const TOOL_RIGHTS = {
  list_boards:          ["boards", false],   // "boards" = a key with cards or notes
  get_board:            ["cards", false],
  get_card:             ["cards", false],
  search_cards:         ["cards", false],
  get_card_attachments: ["cards", false],
  add_card:             ["cards", true],
  move_card:            ["cards", true],
  update_card:          ["cards", true],
  delete_card:          ["cards", true],
  get_notes:            ["notes", false],
  get_note:             ["notes", false],
  search_notes:         ["notes", false],
  get_note_attachments: ["notes", false],
  add_note:      ["notes", true],
  update_note:   ["notes", true],
  move_note:     ["notes", true],
  delete_note:   ["notes", true],
  add_folder:    ["notes", true],
  delete_folder: ["notes", true],
  get_stickies:  ["stickies", false],
  add_sticky:    ["stickies", true],
  update_sticky: ["stickies", true],
  delete_sticky: ["stickies", true],
  get_weather:   ["weather", false],
};

/** Whether a key with these permissions (key-info; null = unknown → all) may use a tool. */
function toolAllowed(name, perms) {
  if (!perms) return true;
  const [scope, write] = TOOL_RIGHTS[name];
  const has = s => (perms.scopes || []).includes(s);
  if (scope === "boards" ? !has("cards") && !has("notes") : scope && !has(scope)) return false;
  return !write || perms.access === "readwrite";
}

const newId = prefix => `${prefix}-${randomBytes(6).toString("hex")}`;

/** A notes item by id in the tree (pages and folders). */
function findItem(items, id) {
  for (const it of items || []) {
    if (it.id === id) return it;
    if (it.type === "folder") { const f = findItem(it.children, id); if (f) return f; }
  }
  return null;
}

// ---- Token economy: answers carry only what the model needs ----
// Compact JSON (no indentation); null / undefined / "" / [] / {} are left out.

/** Without empty values (recursively). */
function prune(v) {
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p === null || p === undefined || p === "") continue;
      if (Array.isArray(p) && !p.length) continue;
      if (p && typeof p === "object" && !Array.isArray(p) && !Object.keys(p).length) continue;
      out[k] = p;
    }
    return out;
  }
  return v;
}

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(prune(data)) }] };
}

const SNIPPET = 150;   // description length in overviews / search hits
const snippet = s => (s && s.length > SNIPPET ? s.slice(0, SNIPPET).trimEnd() + "…" : s);

// Extra card fields get_board can include on request (`fields`)
const CARD_EXTRA = ["description", "link", "startDate", "endDate", "location", "color", "created", "lastModified"];

/** Card in overviews: id, text, priority, done, due date + requested extras (description shortened). */
function cardBrief(c, fields = []) {
  const out = { id: c.id, text: c.text, p: c.priority, done: c.done || undefined, due: c.endDate };
  for (const f of fields) {
    if (f === "endDate") continue;   // already "due"
    out[f] = f === "description" ? snippet(c[f]) : c[f];
  }
  return out;
}

/** Full card for get_card — without internal flags; `unread` only when true; long move history shortened. */
function cardFull(c, fullMoves = false) {
  const { unread, duplicate, collapsed, moves, ...rest } = c;
  if (unread) rest.unread = true;
  if (Array.isArray(moves) && moves.length) rest.moves = fullMoves ? moves : { count: moves.length, last: moves[moves.length - 1] };
  return rest;
}

// ---- Search helpers (matching rules: text-match.js, shared with the Today search) ----

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = v => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : "");
const inRange = (v, from, to) => !!v && (!from || v >= from) && (!to || v <= to);

/** Card date by search field: due / start / created / moved (last column move). */
function cardDate(c, field) {
  if (field === "due")   return day(c.endDate);
  if (field === "start") return day(c.startDate);
  if (field === "created") return day(c.created);
  const m = Array.isArray(c.moves) && c.moves.length ? c.moves[c.moves.length - 1] : null;
  return day(m?.at);
}

/** Excerpt of `text` around the first query word found in it (none → undefined). */
function excerpt(text, words) {
  if (!text) return undefined;
  for (const w of words) {
    const at = foldIndex(text, w);
    if (at === -1) continue;
    const start = Math.max(0, at - 40), end = at + w.length + 80;
    return (start > 0 ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
  }
  return undefined;
}

/** Sorts hits in place; values missing → last. */
function sortBy(list, key, desc = false) {
  return list.sort((a, b) => {
    const x = key(a), y = key(b);
    if (x === y) return 0;
    if (x === undefined || x === null || x === "") return 1;
    if (y === undefined || y === null || y === "") return -1;
    return (x < y ? -1 : 1) * (desc ? -1 : 1);
  });
}

/** One page of hits: { hits, total, next_offset? }. */
function page(list, offset, limit) {
  const out = { hits: list.slice(offset, offset + limit), total: list.length };
  if (offset + limit < list.length) out.next_offset = offset + limit;
  return out;
}

// ---- Attachments ----

const TEXT_TYPES = /^(text\/|application\/(json|xml|x?html|javascript|x-yaml|yaml|csv|x-ndjson|ld\+json)|image\/svg\+xml)/i;
const TEXT_EXT   = /\.(md|markdown|txt|csv|tsv|json|ya?ml|xml|log|ini|ics|vcf|html?)$/i;
/** Whether a download is readable as text (MIME type, or a generic type with a text file extension). */
function isTextType(type, name = "") {
  if (TEXT_TYPES.test(type || "")) return true;
  return (!type || /^application\/octet-stream/i.test(type)) && TEXT_EXT.test(name);
}

/** List of attachments, or one attachment's text (paged) / metadata for binaries. */
async function attachmentAnswer(api, listPath, name, max_chars, offset) {
  const list = await api("GET", listPath);
  const files = (Array.isArray(list) ? list : []).map(f => ({ name: f.name, size: f.size, scope: f.scope === "folder" ? "folder" : undefined }));
  if (!name) return { attachments: files };
  const f = files.find(x => x.name === name);
  if (!f) throw new Error(`Attachment "${name}" not found. Attachments: ${files.map(x => x.name).join(", ") || "none"}`);
  const r = await api.raw("GET", `${listPath}/${encodeURIComponent(name)}`);
  if (r.text === null || r.text === undefined) return { name, size: f.size, type: r.type, binary: true };
  const out = { name, size: f.size, type: r.type, total_chars: r.text.length, content: r.text.slice(offset, offset + max_chars) };
  if (offset + max_chars < r.text.length) out.next_offset = offset + max_chars;
  return out;
}

/** Sent once per session (MCP initialize): the order of work that keeps answers small. */
const INSTRUCTIONS = [
  "Kanban boards with cards and notes. To save tokens work search → id → act:",
  "1. Find with search_cards / search_notes (filters such as priority, unread, date, has_attachments, folder; " +
  "match:\"title\" when the title is enough). Do not load get_board / get_notes just to locate something.",
  "2. Read only what you need: get_card (fields to limit), get_note, attachments by name with max_chars.",
  "3. Write by id: update_card with only the changed fields, move_card, update_note. Mark processed cards unread:false.",
  "4. get_board / get_notes are for overviews; page with limit / offset.",
  "Stickies: get_stickies (query / category), then update_sticky / delete_sticky by id. Weather: get_weather " +
  "(summary first; view hours / week only when needed; place for other locations).",
].join("\n");

// ---- Weather / stickies helpers ----

// WMO code → text (today/weather.js; empty → left out)
const sky = code => weatherLabel(code) || undefined;
const hhmm = t => (typeof t === "string" && t.length >= 16 ? t.slice(11, 16) : undefined);
const dayBrief = d => d && { date: d.date, min: d.min, max: d.max, sky: sky(d.code), rain: d.precipMax };

const STICKY_TEXT = 300;   // sticky text length in get_stickies unless full

/** Notes tree for the model: folders and pages with id and title (texts via get_note). */
function noteTree(items) {
  return (items || []).map(it => it.type === "folder"
    ? { folder: it.title, id: it.id, items: noteTree(it.children) }
    : { page: it.title, id: it.id, link: it.link || undefined });
}

/**
 * Registers the tools the permissions allow on `server` (an McpServer).
 * @param {object} server  McpServer instance
 * @param {object} opts    { z (zod), api: async (method, path, body) => data (throws with the API's error), perms }
 */
function registerTools(server, { z, api, perms = null }) {
  const reg = (name, ...rest) => { if (toolAllowed(name, perms)) server.tool(name, ...rest); };
  const b = board => encodeURIComponent(board);

  reg(
    "list_boards",
    "List boards: name, description, number of cards. Archived boards only with include_archived.",
    { include_archived: z.boolean().optional().describe("Also list archived boards") },
    async ({ include_archived }) => {
      const boards = await api("GET", "/api/boards");
      return ok(boards.filter(x => include_archived || !x.archived).map(x => ({
        name: x.name, description: x.description, cards: x.totalCards, archived: x.archived || undefined,
      })));
    }
  );

  reg(
    "get_board",
    "Board overview: columns with their cards as {id, text, p (priority), done, due}. Done cards are left out " +
    "unless include_done. Paged: limit (default 100) / offset over all returned cards; next_offset when more. " +
    "Details of one card: get_card. Finding cards: search_cards.",
    {
      board:        z.string().describe("Board name"),
      column:       z.string().optional().describe("Only this column (title, case-insensitive)"),
      include_done: z.boolean().optional().describe("Include done cards"),
      fields:       z.array(z.enum(CARD_EXTRA)).optional().describe("Extra card fields (description is shortened)"),
      limit:        z.number().int().min(1).max(500).optional().describe("Max cards (default 100)"),
      offset:       z.number().int().min(0).optional().describe("Skip this many cards"),
    },
    async ({ board, column, include_done, fields = [], limit = 100, offset = 0 }) => {
      const data = await api("GET", `/api/${b(board)}/board`);
      let cols = data.columns || [];
      if (column) {
        cols = cols.filter(c => c.title.toLowerCase() === column.toLowerCase());
        if (!cols.length) throw new Error(`Column "${column}" not found. Columns: ${(data.columns || []).map(c => c.title).join(", ")}`);
      }
      let seen = 0, total = 0;
      const columns = cols.map(col => {
        const cards = col.cards.filter(c => include_done || !c.done);
        total += cards.length;
        const out = [];
        for (const c of cards) {
          if (seen >= offset && seen < offset + limit) out.push(cardBrief(c, fields));
          seen++;
        }
        return { id: col.id, title: col.title, count: cards.length, cards: out };
      });
      const result = { board, columns };
      if (offset + limit < total) { result.next_offset = offset + limit; result.total = total; }
      return ok(result);
    }
  );

  reg(
    "get_card",
    "One card: all fields (description, link, dates, location, unread, attachments as {name, size}) and its " +
    "column; the move history as {count, last} unless fields includes \"moves\". fields limits the answer.",
    {
      board:   z.string().describe("Board name"),
      card_id: z.string().describe("Card id"),
      fields:  z.array(z.string()).optional().describe("Only these fields, e.g. [\"description\",\"attachments\",\"moves\"]"),
    },
    async ({ board, card_id, fields }) => {
      const data = await api("GET", `/api/${b(board)}/board`);
      for (const col of data.columns || []) {
        const c = col.cards.find(x => x.id === card_id);
        if (!c) continue;
        let out = { column: col.title, ...cardFull(c, !!fields?.includes("moves")) };
        if (!fields || fields.includes("attachments")) {
          const att = await api("GET", `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}`).catch(() => null);
          if (Array.isArray(att)) out.attachments = att.map(f => ({ name: f.name, size: f.size }));
        }
        if (fields) out = Object.fromEntries(Object.entries(out).filter(([k]) => k === "id" || k === "column" || fields.includes(k)));
        return ok(out);
      }
      throw new Error(`Card "${card_id}" not found`);
    }
  );

  reg(
    "search_cards",
    "Find cards across the key's boards (or one board). query: all words must match, case- and accent-insensitive, " +
    "in title + column (match:\"title\") or also description / link / location (match:\"full\", default). Filters: " +
    "column, priority, status (open default / done / all), unread, date range on due / start / created / moved, " +
    "has_attachments. Needs query or a filter. Hits {board, column, id, text, p, done, due, unread, att, snippet}; " +
    "paged (total, next_offset).",
    {
      query:           z.string().optional().describe("Search words"),
      match:           z.enum(["title", "full"]).optional().describe("title = title + column; full (default) adds description, link, location"),
      board:           z.string().optional().describe("Only this board"),
      column:          z.string().optional().describe("Only this column (title, case-insensitive)"),
      priority:        z.array(z.number().int().min(1).max(5)).optional().describe("Only these priorities, e.g. [1,2]"),
      status:          z.enum(["open", "done", "all"]).optional().describe("Default open"),
      unread:          z.boolean().optional().describe("true = only unread, false = only read"),
      date:            z.object({
        field: z.enum(["due", "start", "created", "moved"]),
        from:  z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
        to:    z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
      }).optional().describe("Only cards with this date in the range (moved = last column move)"),
      has_attachments: z.boolean().optional().describe("true = only cards with files, false = only without"),
      sort:            z.enum(["board", "due", "created", "priority"]).optional().describe("Default board order"),
      fields:          z.array(z.enum(CARD_EXTRA)).optional().describe("Extra card fields (description is shortened)"),
      limit:           z.number().int().min(1).max(200).optional().describe("Max hits (default 30)"),
      offset:          z.number().int().min(0).optional().describe("Skip this many hits"),
    },
    async ({ query, match = "full", board, column, priority, status = "open", unread, date, has_attachments,
             sort = "board", fields = [], limit = 30, offset = 0 }) => {
      const words = queryWords(query || "");
      if (!words.length && !board && !column && !priority?.length && status === "open" && unread === undefined &&
          !date && has_attachments === undefined) throw new Error("Give a query or at least one filter");
      const full = match === "full";
      const names = board ? [board] : (await api("GET", "/api/boards")).filter(x => !x.archived).map(x => x.name);
      const boards = await Promise.all(names.map(name => Promise.all([
        api("GET", `/api/${b(name)}/board`),
        has_attachments !== undefined ? api("GET", `/api/${b(name)}/cards/attachments`) : null,
      ])));
      const hits = [];
      boards.forEach(([data, att], i) => {
        const attCount = att ? new Map((Array.isArray(att) ? att : []).map(x => [x.id, x.count])) : null;
        for (const col of data.columns || []) {
          if (column && col.title.toLowerCase() !== column.toLowerCase()) continue;
          for (const c of col.cards || []) {
            if (isSectionHeader(c)) continue;
            if (status === "open" ? c.done : status === "done" ? !c.done : false) continue;
            if (priority?.length && !priority.includes(c.priority)) continue;
            if (unread !== undefined && !!c.unread !== unread) continue;
            if (date && !inRange(cardDate(c, date.field), date.from, date.to)) continue;
            if (attCount && attCount.has(c.id) !== has_attachments) continue;
            if (words.length && !matchesAll(cardFields(c, col, full), words)) continue;
            const hit = { board: names[i], column: col.title, ...cardBrief(c, fields), unread: c.unread ? true : undefined,
              att: attCount?.get(c.id) };
            // Matched outside the title: show where
            if (full && words.length && !words.some(w => fold(c.text).includes(w)) && !fields.includes("description")) hit.snippet = excerpt(c.description, words);
            hits.push({ hit, c });
          }
        }
      });
      if (sort === "due") sortBy(hits, x => day(x.c.endDate));
      else if (sort === "priority") sortBy(hits, x => x.c.priority);
      else if (sort === "created") sortBy(hits, x => day(x.c.created), true);
      return ok(page(hits.map(x => x.hit), offset, limit));
    }
  );

  reg(
    "get_card_attachments",
    "Files attached to a card as {name, size}; with name: that file's text (text files, max_chars per call, " +
    "next_offset to continue) or only its type for binary files.",
    {
      board:     z.string().describe("Board name"),
      card_id:   z.string().describe("Card id"),
      name:      z.string().optional().describe("File name to read"),
      max_chars: z.number().int().min(100).max(50000).optional().describe("Characters per call (default 4000)"),
      offset:    z.number().int().min(0).optional().describe("Start at this character"),
    },
    async ({ board, card_id, name, max_chars = 4000, offset = 0 }) =>
      ok(await attachmentAnswer(api, `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}`, name, max_chars, offset))
  );

  reg(
    "add_card",
    "Add a card at the top of the board's Inbox column. Returns its id.",
    {
      board:       z.string().describe("Board name"),
      text:        z.string().min(1).describe("Card title"),
      description: z.string().optional().describe("Markdown description"),
      priority:    z.number().int().min(1).max(5).optional().describe("1 (highest) – 5 (lowest)"),
      color:       z.string().optional().describe("Hex color, e.g. #10b981"),
      link:        z.string().url().optional().describe("URL"),
    },
    async ({ board, text: cardText, description, priority, color, link }) => {
      const card = { text: cardText };
      if (description !== undefined) card.description = description;
      if (priority    !== undefined) card.priority    = priority;
      if (color       !== undefined) card.color       = color;
      if (link        !== undefined) card.link        = link;
      const r = await api("POST", `/api/${b(board)}/inbox`, [card]);
      const added = [...(r.added_items || []), ...(r.duplicate_items || [])][0];
      return ok({ ok: true, card_id: added?.id, duplicate: added?.duplicate || undefined });
    }
  );

  reg(
    "move_card",
    "Move a card to another column (by card_id; card_text = exact title as fallback).",
    {
      board:     z.string().describe("Board name"),
      card_id:   z.string().optional().describe("Card id (preferred)"),
      card_text: z.string().optional().describe("Exact card title (when no card_id)"),
      to_column: z.string().describe("Target column (case-insensitive)"),
      position:  z.enum(["top", "bottom"]).optional().describe("Default top"),
    },
    async ({ board, card_id, card_text, to_column, position }) => {
      if (card_id) {
        const body = { column: to_column };
        if (position) body.position = position;
        const r = await api("POST", `/api/${b(board)}/card/${encodeURIComponent(card_id)}/move`, body);
        return ok({ ok: true, card_id, from: r.fromColumn, to: r.toColumn });
      }
      if (!card_text) throw new Error("card_id or card_text is required");
      const r = await api("POST", `/api/${b(board)}/move-to/${encodeURIComponent(to_column)}`, { "job-title": card_text });
      if (!r.success) throw new Error(`Card not found or column "${to_column}" does not exist`);
      return ok({ ok: true, card_id: r.moved?.id, to: r.toColumn });
    }
  );

  reg(
    "update_card",
    "Change fields of a card; only the given fields change (\"\" clears, priority 0 clears).",
    {
      board:       z.string().describe("Board name"),
      card_id:     z.string().describe("Card id"),
      text:        z.string().min(1).optional().describe("Title"),
      description: z.string().optional().describe("Markdown description"),
      priority:    z.number().int().min(0).max(5).optional().describe("1–5, 0 clears"),
      color:       z.string().optional().describe("Hex color"),
      link:        z.string().optional().describe("URL"),
      done:        z.boolean().optional().describe("Done / not done"),
      unread:      z.boolean().optional().describe("false = mark as read"),
    },
    async ({ board, card_id, ...fields }) => {
      const body = {};
      for (const k of ["text", "description", "color", "link"]) {
        if (fields[k] !== undefined) body[k] = fields[k] === "" ? null : fields[k];
      }
      if (fields.priority !== undefined) body.priority = fields.priority === 0 ? null : fields.priority;
      if (fields.done     !== undefined) body.done     = fields.done;
      if (fields.unread   !== undefined) body.unread   = fields.unread;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      const r = await api("PATCH", `/api/${b(board)}/card/${encodeURIComponent(card_id)}`, body);
      return ok({ ok: true, card_id, column: r.column });
    }
  );

  reg(
    "delete_card",
    "Delete a card.",
    {
      board:   z.string().describe("Board name"),
      card_id: z.string().describe("Card id"),
    },
    async ({ board, card_id }) => {
      await api("DELETE", `/api/${b(board)}/card/${encodeURIComponent(card_id)}`);
      return ok({ ok: true });
    }
  );

  // WebDAV boards: checked against the server first; the CouchDB copy only when it is unreachable
  reg(
    "get_notes",
    "Notes tree of a board: folders and pages with id and title (texts: get_note; finding pages: search_notes). On WebDAV boards the " +
    "server is checked first; if unreachable the app's last copy is returned marked stale.",
    { board: z.string().describe("Board name") },
    async ({ board }) => {
      const notes = await api("GET", `/api/${b(board)}/notes?wait=1`);
      if (notes.source !== "webdav") return ok({ source: "database", stale: false, items: noteTree(notes.items) });

      if (notes.error || notes.revalidating) {
        return ok({
          source: "database-copy",
          stale: true,
          warning: "WARNING: The WebDAV server could not be reached" + (notes.error ? ` (${notes.error})` : " in time") +
            ". These notes are the last copy stored in the app database and MAY BE OUTDATED. " +
            "Do not treat them as the current state of the files.",
          items: noteTree(notes.items),
        });
      }
      // Pages whose text was not re-read since the file changed on the server
      const outdated = [];
      const walk = items => {
        for (const it of items || []) {
          if (it.type === "folder") walk(it.children);
          else if (it.description !== undefined && it.be && it.etag && it.be !== it.etag) outdated.push(it.title);
        }
      };
      walk(notes.items);
      const out = { source: "webdav", stale: false, items: noteTree(notes.items) };
      if (outdated.length) {
        out.outdatedPages = outdated;
        out.warning = "The text of the pages listed in outdatedPages may be outdated (changed on the server, not re-read yet).";
      }
      return ok(out);
    }
  );

  // ---- notes: single pages and folders (DB boards and WebDAV boards — the server picks the store) ----

  reg(
    "get_note",
    "Get the full text of one note page (id from get_notes). On WebDAV boards the file is read from the server.",
    {
      board:   z.string().describe("Board name"),
      page_id: z.string().describe("Page id, e.g. n-abc123"),
    },
    async ({ board, page_id }) => {
      const notes = await api("GET", `/api/${b(board)}/notes`);
      if (notes.source === "webdav") {
        const p = await api("GET", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}/content`);
        const out = { source: "webdav", stale: !!p.stale, id: p.id, title: p.title, path: p.path, content: p.content,
          link: p.link, linkedCards: p.linkedCards, properties: p.properties, lastModified: p.lastModified };
        if (p.stale) out.warning = "WARNING: The WebDAV server answered too slowly; this is the last copy stored by the app and MAY BE OUTDATED.";
        return ok(out);
      }
      const page = findItem(notes.items, page_id);
      if (!page || page.type !== "page") throw new Error(`Page "${page_id}" not found`);
      return ok({ source: "database", stale: false, id: page.id, title: page.title, content: page.description || "",
        link: page.link || "", linkedCards: page.linkedCards || [], lastModified: page.lastModified || null });
    }
  );

  reg(
    "search_notes",
    "Find note pages across the key's boards (or one board). query: all words must match, case- and accent-insensitive, " +
    "in title + folder names (match:\"title\") or also text and link (match:\"full\", default). Filters: folder_id " +
    "(with subfolders), date range on last change, has_attachments, linked_card. Needs query or a filter. " +
    "Hits {board, id, title, path, modified, att, snippet}; paged (total, next_offset). Text: get_note.",
    {
      query:           z.string().optional().describe("Search words"),
      match:           z.enum(["title", "full"]).optional().describe("title = title + folders; full (default) adds text and link"),
      board:           z.string().optional().describe("Only this board"),
      folder_id:       z.string().optional().describe("Only pages in this folder (and its subfolders)"),
      date:            z.object({
        from: z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
        to:   z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
      }).optional().describe("Only pages last changed in this range"),
      has_attachments: z.boolean().optional().describe("true = only pages with files, false = only without"),
      linked_card:     z.string().optional().describe("Only pages linked to this card id"),
      sort:            z.enum(["modified", "title"]).optional().describe("Default modified (newest first)"),
      limit:           z.number().int().min(1).max(200).optional().describe("Max hits (default 30)"),
      offset:          z.number().int().min(0).optional().describe("Skip this many hits"),
    },
    async ({ query, match = "full", board, folder_id, date, has_attachments, linked_card, sort = "modified", limit = 30, offset = 0 }) => {
      const words = queryWords(query || "");
      if (!words.length && !board && !folder_id && !date && has_attachments === undefined && !linked_card)
        throw new Error("Give a query or at least one filter");
      const full = match === "full";
      const names = board ? [board] : (await api("GET", "/api/boards")).filter(x => !x.archived).map(x => x.name);
      // ?wait=1: WebDAV boards are checked against the server first, incl. the texts of changed files (full text)
      const all = await Promise.all(names.map(name => api("GET", `/api/${b(name)}/notes?wait=1`)));
      const hits = [], stale = [];
      let unindexed = 0;
      all.forEach((notes, i) => {
        const webdav = notes.source === "webdav";
        if (webdav && (notes.error || notes.revalidating)) stale.push(names[i]);
        walkNotes(notes.items, (p, path, ids) => {
          if (folder_id && !ids.includes(folder_id)) return;
          if (date && !inRange(day(p.lastModified), date.from, date.to)) return;
          if (has_attachments !== undefined && !!p.hasAttachments !== has_attachments) return;
          if (linked_card && !(p.linkedCards || []).includes(linked_card)) return;
          if (words.length && !matchesAll(noteFields(p, path, full), words)) {
            if (full && webdav && p.description === undefined) unindexed++;   // text not read from the server yet
            return;
          }
          const hit = { board: names[i], id: p.id, title: p.title, path: path.join("/") || undefined,
            modified: day(p.lastModified) || undefined, att: p.hasAttachments ? true : undefined };
          if (full && words.length && !matchesAll(noteFields(p, path, false), words)) hit.snippet = excerpt(p.description, words);
          hits.push({ hit, p });
        });
      });
      if (sort === "title") hits.sort((x, y) => fold(x.p.title).localeCompare(fold(y.p.title)));
      else sortBy(hits, x => x.p.lastModified, true);
      const out = page(hits.map(x => x.hit), offset, limit);
      if (stale.length) {
        out.stale = stale;
        out.warning = `WARNING: The WebDAV server of ${stale.join(", ")} could not be reached in time; hits there come from ` +
          "the last copy stored in the app and MAY BE OUTDATED.";
      }
      if (unindexed) out.unindexed = unindexed;   // pages whose text could not be searched
      return ok(out);
    }
  );

  reg(
    "get_note_attachments",
    "Files attached to a note page as {name, size, scope} (scope folder = other files of its folder); with name: " +
    "that file's text (text files, max_chars per call, next_offset to continue) or only its type for binary files.",
    {
      board:     z.string().describe("Board name"),
      page_id:   z.string().describe("Page id"),
      name:      z.string().optional().describe("File name to read"),
      max_chars: z.number().int().min(100).max(50000).optional().describe("Characters per call (default 4000)"),
      offset:    z.number().int().min(0).optional().describe("Start at this character"),
    },
    async ({ board, page_id, name, max_chars = 4000, offset = 0 }) =>
      ok(await attachmentAnswer(api, `/api/${b(board)}/notes/attachments/${encodeURIComponent(page_id)}`, name, max_chars, offset))
  );

  reg(
    "add_note",
    "Create a note page (Markdown). Without folder_id it is created at the top level.",
    {
      board:     z.string().describe("Board name"),
      title:     z.string().min(1).describe("Page title (on WebDAV boards also the file name)"),
      content:   z.string().optional().describe("Markdown text"),
      link:      z.string().optional().describe("URL to attach to the page"),
      folder_id: z.string().optional().describe("Folder id (from get_notes) to create the page in"),
    },
    async ({ board, title, content, link, folder_id }) => {
      const page = { id: newId("n"), title };
      if (content !== undefined) page.description = content;
      if (link    !== undefined) page.link        = link;
      const r = await api("POST", `/api/${b(board)}/notes/pages`, { page, parentId: folder_id || null });
      return ok({ ok: true, page_id: r.page?.id || page.id, title });
    }
  );

  reg(
    "update_note",
    "Change a note page: title (renames it), content (replaces the whole Markdown text) and / or link.",
    {
      board:   z.string().describe("Board name"),
      page_id: z.string().describe("Page id"),
      title:   z.string().min(1).optional().describe("New title"),
      content: z.string().optional().describe("New full Markdown text"),
      link:    z.string().optional().describe("URL, or empty string to clear"),
    },
    async ({ board, page_id, title, content, link }) => {
      const body = {};
      if (title   !== undefined) body.title       = title;
      if (content !== undefined) body.description = content;
      if (link    !== undefined) body.link        = link;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      const r = await api("PATCH", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}`, body);
      return ok({ ok: true, page_id: r.page?.id || page_id });
    }
  );

  reg(
    "move_note",
    "Move a note page into another folder (folder_id from get_notes; omit for the top level).",
    {
      board:     z.string().describe("Board name"),
      page_id:   z.string().describe("Page id"),
      folder_id: z.string().optional().describe("Target folder id; omit for the top level"),
    },
    async ({ board, page_id, folder_id }) => {
      const r = await api("POST", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}/move`, { folderId: folder_id || "" });
      return ok({ ok: true, page_id: r.id || page_id });
    }
  );

  reg(
    "delete_note",
    "Delete a note page (on WebDAV boards the file and attachments only it uses are deleted on the server).",
    {
      board:   z.string().describe("Board name"),
      page_id: z.string().describe("Page id"),
    },
    async ({ board, page_id }) => {
      await api("DELETE", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}`);
      return ok({ ok: true });
    }
  );

  reg(
    "add_folder",
    "Create a notes folder. Without parent_id it is created at the top level.",
    {
      board:     z.string().describe("Board name"),
      title:     z.string().min(1).describe("Folder name"),
      parent_id: z.string().optional().describe("Parent folder id"),
    },
    async ({ board, title, parent_id }) => {
      const id = newId("f");
      const r = await api("POST", `/api/${b(board)}/notes/folders`, { folder: { id, title }, parentId: parent_id || null });
      return ok({ ok: true, folder_id: r.id || id, title });
    }
  );

  reg(
    "delete_folder",
    "Delete a notes folder with everything in it.",
    {
      board:     z.string().describe("Board name"),
      folder_id: z.string().describe("Folder id"),
    },
    async ({ board, folder_id }) => {
      await api("DELETE", `/api/${b(board)}/notes/folders/${encodeURIComponent(folder_id)}`);
      return ok({ ok: true });
    }
  );


  // ---- Weather (Today widget; any place via Open-Meteo geocoding) ----

  reg(
    "get_weather",
    "Weather forecast (Open-Meteo; temperatures °C, rain = precipitation probability %). Without place / lat+lon: " +
    "the Today widget's location. view: summary (default — now, today, tomorrow, next rainy hour), hours (next 12 h) " +
    "or week (7 days).",
    {
      place: z.string().min(2).max(100).optional().describe("Place name, e.g. \"Hamburg\""),
      lat:   z.number().min(-90).max(90).optional().describe("Latitude (with lon)"),
      lon:   z.number().min(-180).max(180).optional().describe("Longitude (with lat)"),
      view:  z.enum(["summary", "hours", "week"]).optional().describe("Default summary"),
    },
    async ({ place, lat, lon, view = "summary" }) => {
      const qs = new URLSearchParams();
      if (place) qs.set("place", place);
      else if (lat !== undefined || lon !== undefined) {
        if (lat === undefined || lon === undefined) throw new Error("lat and lon are needed together");
        qs.set("lat", String(lat)); qs.set("lon", String(lon));
      }
      const w = await api("GET", `/api/today/weather${qs.size ? "?" + qs : ""}`);
      const out = { location: w.label || (w.place ? w.place.name : undefined), time: w.current?.time };
      if (view === "hours") {
        out.hours = (w.hours || []).map(h => ({ time: hhmm(h.time), temp: h.temp, rain: h.precip, sky: sky(h.code) }));
      } else if (view === "week") {
        out.days = (w.days || []).map(dayBrief);
      } else {
        out.now = { temp: w.current?.temp, sky: sky(w.current?.code) };
        out.today = w.today && { ...dayBrief(w.today), sunrise: hhmm(w.today.sunrise), sunset: hhmm(w.today.sunset) };
        out.tomorrow = dayBrief(w.tomorrow);
        const rain = (w.hours || []).find(h => (h.precip ?? 0) >= 50);
        if (rain) out.next_rain = { time: hhmm(rain.time), rain: rain.precip };
      }
      return ok(out);
    }
  );

  // ---- Stickies (Today widget; global, not tied to boards) ----

  reg(
    "get_stickies",
    "Stickies (short notes with a category). query: all words in text / source, case- and accent-insensitive. " +
    "Filters: category (id), updated date range. Hits {id, text (shortened unless full), source, category, updated}; " +
    "categories [{id, label}] on the first page; paged (total, next_offset).",
    {
      query:    z.string().optional().describe("Search words"),
      category: z.string().optional().describe("Category id"),
      updated:  z.object({
        from: z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
        to:   z.string().regex(DAY).optional().describe("YYYY-MM-DD, inclusive"),
      }).optional().describe("Only stickies last changed in this range"),
      sort:     z.enum(["updated", "created", "order"]).optional().describe("Default updated (newest first); order = grid order"),
      full:     z.boolean().optional().describe("Full texts (default: shortened to 300 chars)"),
      limit:    z.number().int().min(1).max(200).optional().describe("Max hits (default 50)"),
      offset:   z.number().int().min(0).optional().describe("Skip this many hits"),
    },
    async ({ query, category, updated, sort = "updated", full, limit = 50, offset = 0 }) => {
      const data = await api("GET", "/api/stickies");
      const words = queryWords(query || "");
      let items = (data.items || []).filter(s =>
        (!category || (s.category || "note") === category) &&
        (!updated || inRange(day(s.updated), updated.from, updated.to)) &&
        (!words.length || matchesAll([s.text, s.source], words)));
      if (sort === "order") sortBy(items, s => (Number.isFinite(s.pos) ? s.pos : -Date.parse(s.created || 0)));
      else sortBy(items, s => s[sort], true);
      items = items.map(s => ({
        id: s.id, category: s.category || "note", source: s.source, updated: day(s.updated),
        text: full || !s.text || s.text.length <= STICKY_TEXT ? s.text : s.text.slice(0, STICKY_TEXT).trimEnd() + "…",
      }));
      const out = page(items, offset, limit);
      if (!offset) out.categories = (data.categories || []).map(c => ({ id: c.id, label: c.label }));
      return ok(out);
    }
  );

  reg(
    "add_sticky",
    "Add a sticky. category = id from get_stickies (default: Note); color #rrggbb (default: random paper colour).",
    {
      text:     z.string().min(1).max(5000).describe("Text"),
      source:   z.string().max(500).optional().describe("Author, book, URL …"),
      category: z.string().optional().describe("Category id"),
      color:    z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Hex colour"),
    },
    async ({ text: stickyText, ...rest }) => {
      const body = { text: stickyText };
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) body[k] = v;
      const r = await api("POST", "/api/stickies", body);
      return ok({ ok: true, sticky_id: r.item?.id });
    }
  );

  reg(
    "update_sticky",
    "Change a sticky; only the given fields change (source \"\" clears it).",
    {
      sticky_id: z.string().describe("Sticky id (s-…)"),
      text:      z.string().min(1).max(5000).optional().describe("New text"),
      source:    z.string().max(500).optional().describe("Author, book, URL …"),
      category:  z.string().optional().describe("Category id"),
      color:     z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Hex colour"),
    },
    async ({ sticky_id, ...fields }) => {
      const body = {};
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) body[k] = v;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      await api("PUT", `/api/stickies/${encodeURIComponent(sticky_id)}`, body);
      return ok({ ok: true, sticky_id });
    }
  );

  reg(
    "delete_sticky",
    "Delete a sticky.",
    { sticky_id: z.string().describe("Sticky id (s-…)") },
    async ({ sticky_id }) => {
      await api("DELETE", `/api/stickies/${encodeURIComponent(sticky_id)}`);
      return ok({ ok: true });
    }
  );
}

module.exports = { TOOL_RIGHTS, INSTRUCTIONS, toolAllowed, registerTools, isTextType, prune, cardBrief, noteTree };
