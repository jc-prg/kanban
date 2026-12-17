'use strict';
/**
 * The kanban MCP tools — shared by the stdio server (mcp/server.js, runs on the client machine) and the
 * HTTP endpoint of the app (routes/mcp.js, POST /api/mcp). Dependency-free: the caller hands in its own
 * McpServer, zod and an `api(method, path, body)` that calls the app's REST API with the caller's key —
 * so the access key checks of api-keys.js (boards, data kind, read / write) stay the only enforcement.
 */
const { randomBytes } = require('crypto');

// Data kind and write flag per tool — tools a key may not use are not offered (GET /api/auth/key-info)
const TOOL_RIGHTS = {
  list_boards:   [null,    false],
  get_board:     ["cards", false],
  get_card:      ["cards", false],
  search_cards:  ["cards", false],
  add_card:      ["cards", true],
  move_card:     ["cards", true],
  update_card:   ["cards", true],
  delete_card:   ["cards", true],
  get_notes:     ["notes", false],
  get_note:      ["notes", false],
  add_note:      ["notes", true],
  update_note:   ["notes", true],
  move_note:     ["notes", true],
  delete_note:   ["notes", true],
  add_folder:    ["notes", true],
  delete_folder: ["notes", true],
};

/** Whether a key with these permissions (key-info; null = unknown → all) may use a tool. */
function toolAllowed(name, perms) {
  if (!perms) return true;
  const [scope, write] = TOOL_RIGHTS[name];
  if (scope && !(perms.scopes || []).includes(scope)) return false;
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

/** Full card for get_card — without internal flags. */
function cardFull(c) {
  const { unread, duplicate, collapsed, ...rest } = c;
  return rest;
}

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
    "All fields of one card (description, link, dates, move history) and its column.",
    {
      board:   z.string().describe("Board name"),
      card_id: z.string().describe("Card id"),
    },
    async ({ board, card_id }) => {
      const data = await api("GET", `/api/${b(board)}/board`);
      for (const col of data.columns || []) {
        const c = col.cards.find(x => x.id === card_id);
        if (c) return ok({ column: col.title, ...cardFull(c) });
      }
      throw new Error(`Card "${card_id}" not found`);
    }
  );

  reg(
    "search_cards",
    "Find cards by text (title, description, link; case-insensitive) across the key's boards or one board. " +
    "Hits as {board, column, id, text, p, done, due, snippet}.",
    {
      query:        z.string().min(1).describe("Search text"),
      board:        z.string().optional().describe("Only this board"),
      column:       z.string().optional().describe("Only this column (title, case-insensitive)"),
      priority:     z.number().int().min(1).max(5).optional().describe("Only this priority"),
      include_done: z.boolean().optional().describe("Include done cards"),
      limit:        z.number().int().min(1).max(200).optional().describe("Max hits (default 30)"),
    },
    async ({ query, board, column, priority, include_done, limit = 30 }) => {
      const q = query.toLowerCase();
      const names = board ? [board] : (await api("GET", "/api/boards")).filter(x => !x.archived).map(x => x.name);
      const hits = [];
      let more = false;
      for (const name of names) {
        const data = await api("GET", `/api/${b(name)}/board`);
        for (const col of data.columns || []) {
          if (column && col.title.toLowerCase() !== column.toLowerCase()) continue;
          for (const c of col.cards) {
            if ((!include_done && c.done) || (priority && c.priority !== priority)) continue;
            const inText = (c.text || "").toLowerCase().includes(q);
            const d = (c.description || "").toLowerCase();
            const at = d.indexOf(q);
            if (!inText && at === -1 && !(c.link || "").toLowerCase().includes(q)) continue;
            if (hits.length >= limit) { more = true; break; }
            const hit = { board: name, column: col.title, ...cardBrief(c) };
            if (!inText && at !== -1) hit.snippet = (at > 40 ? "…" : "") + c.description.slice(Math.max(0, at - 40), at + q.length + 80) + "…";
            hits.push(hit);
          }
          if (more) break;
        }
        if (more) break;
      }
      return ok({ hits, more: more || undefined });
    }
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
    },
    async ({ board, card_id, ...fields }) => {
      const body = {};
      for (const k of ["text", "description", "color", "link"]) {
        if (fields[k] !== undefined) body[k] = fields[k] === "" ? null : fields[k];
      }
      if (fields.priority !== undefined) body.priority = fields.priority === 0 ? null : fields.priority;
      if (fields.done     !== undefined) body.done     = fields.done;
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
    "Notes tree of a board: folders and pages with id and title (texts: get_note). On WebDAV boards the " +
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

}

module.exports = { TOOL_RIGHTS, toolAllowed, registerTools, prune, cardBrief, noteTree };
