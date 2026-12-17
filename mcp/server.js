#!/usr/bin/env node
import { McpServer }           from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z }                   from "zod";
import { fileURLToPath }       from "node:url";
import { randomBytes }         from "node:crypto";

// Data kind and write flag per tool — tools a key may not use are not offered (GET /api/auth/key-info)
export const TOOL_RIGHTS = {
  list_boards:   [null,    false],
  get_board:     ["cards", false],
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
export function toolAllowed(name, perms) {
  if (!perms) return true;
  const [scope, write] = TOOL_RIGHTS[name];
  if (scope && !(perms.scopes || []).includes(scope)) return false;
  return !write || perms.access === "readwrite";
}

/** Permissions of the key (null when the server cannot be asked — then every tool is offered). */
export async function fetchPermissions(base, key) {
  try {
    const r = await fetch(`${base}/api/auth/key-info`, { headers: { "x-api-key": key } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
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

// ---- Server factory (exported for testing) ----

export function buildServer(base, key, perms = null) {
  function authHeaders() {
    return { "x-api-key": key, "Content-Type": "application/json" };
  }

  async function api(method, path, body) {
    const opts = { method, headers: authHeaders() };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const r    = await fetch(`${base}${path}`, opts);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }

  function ok(data) {
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }

  const server = new McpServer({ name: "kanban", version: "1.0.0" });
  const reg = (name, ...rest) => { if (toolAllowed(name, perms)) server.tool(name, ...rest); };
  const b = board => encodeURIComponent(board);

  // list_boards
  reg(
    "list_boards",
    "List all kanban boards with card counts and metadata",
    {},
    async () => ok(await api("GET", "/api/boards"))
  );

  // get_board
  reg(
    "get_board",
    "Get the full state of a board — all columns and their cards with all fields",
    { board: z.string().describe("Board name") },
    async ({ board }) => ok(await api("GET", `/api/${encodeURIComponent(board)}/board`))
  );

  // add_card
  reg(
    "add_card",
    "Add a card to a board. Lands at the top of the Inbox column.",
    {
      board:       z.string().describe("Board name"),
      text:        z.string().min(1).describe("Card title"),
      description: z.string().optional().describe("Markdown description"),
      priority:    z.number().int().min(1).max(5).optional().describe("Priority: 1 (highest) – 5 (lowest)"),
      color:       z.string().optional().describe("Hex color, e.g. #10b981"),
      link:        z.string().url().optional().describe("URL to attach to the card"),
    },
    async ({ board, text: cardText, description, priority, color, link }) => {
      const card = { text: cardText };
      if (description !== undefined) card.description = description;
      if (priority    !== undefined) card.priority    = priority;
      if (color       !== undefined) card.color       = color;
      if (link        !== undefined) card.link        = link;
      return ok(await api("POST", `/api/${encodeURIComponent(board)}/inbox`, [card]));
    }
  );

  // move_card — by id (exact, server-side in one step) or by exact text (legacy)
  reg(
    "move_card",
    "Move a card to another column. Prefer card_id (from get_board); card_text matches the exact card title.",
    {
      board:     z.string().describe("Board name"),
      card_id:   z.string().optional().describe("Card id, e.g. id-abc123 (preferred)"),
      card_text: z.string().optional().describe("Exact text of the card (used when card_id is not given)"),
      to_column: z.string().describe("Target column name (case-insensitive)"),
      position:  z.enum(["top", "bottom"]).optional().describe("Where in the target column (default top)"),
    },
    async ({ board, card_id, card_text, to_column, position }) => {
      const b = encodeURIComponent(board);
      if (card_id) {
        const body = { column: to_column };
        if (position) body.position = position;
        return ok(await api("POST", `/api/${b}/card/${encodeURIComponent(card_id)}/move`, body));
      }
      if (!card_text) throw new Error("card_id or card_text is required");
      const result = await api("POST", `/api/${b}/move-to/${encodeURIComponent(to_column)}`, { "job-title": card_text });
      if (!result.success) throw new Error(`Card not found or column "${to_column}" does not exist`);
      return ok(result);
    }
  );

  // update_card — the server changes only this card (no column write-back)
  reg(
    "update_card",
    "Update fields on a card identified by its id (visible in get_board output). Only the given fields change.",
    {
      board:       z.string().describe("Board name"),
      card_id:     z.string().describe("Card id, e.g. id-abc123"),
      text:        z.string().min(1).optional().describe("New card title"),
      description: z.string().optional().describe("New Markdown description (empty string to clear)"),
      priority:    z.number().int().min(0).max(5).optional().describe("Priority 1–5, or 0 to clear"),
      color:       z.string().optional().describe("Hex color, or empty string to clear"),
      link:        z.string().optional().describe("URL, or empty string to clear"),
      done:        z.boolean().optional().describe("Mark as done (true) or undone (false)"),
    },
    async ({ board, card_id, ...fields }) => {
      const body = {};
      for (const k of ["text", "description", "color", "link"]) {
        if (fields[k] !== undefined) body[k] = fields[k] === "" ? null : fields[k];
      }
      if (fields.priority !== undefined) body.priority = fields.priority === 0 ? null : fields.priority;
      if (fields.done     !== undefined) body.done     = fields.done;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      return ok(await api("PATCH", `/api/${encodeURIComponent(board)}/card/${encodeURIComponent(card_id)}`, body));
    }
  );

  // delete_card
  reg(
    "delete_card",
    "Delete a card from a board by its id",
    {
      board:   z.string().describe("Board name"),
      card_id: z.string().describe("Card id, e.g. id-abc123"),
    },
    async ({ board, card_id }) =>
      ok(await api("DELETE", `/api/${encodeURIComponent(board)}/card/${encodeURIComponent(card_id)}`))
  );

  // get_notes — WebDAV boards: checked against the server first; the CouchDB copy only when it is unreachable
  reg(
    "get_notes",
    "Get the notes of a board (all pages and folders). On WebDAV boards the server is checked first; " +
    "if it is unreachable the result is the last copy from the app database and is marked stale.",
    { board: z.string().describe("Board name") },
    async ({ board }) => {
      const notes = await api("GET", `/api/${encodeURIComponent(board)}/notes?wait=1`);
      if (notes.source !== "webdav") return ok({ source: "database", stale: false, notes });

      const { revalidating, error, ...doc } = notes;
      if (error || revalidating) {
        return ok({
          source: "database-copy",
          stale: true,
          warning: "WARNING: The WebDAV server could not be reached" + (error ? ` (${error})` : " in time") +
            ". These notes are the last copy stored in the app database and MAY BE OUTDATED. " +
            "Do not treat them as the current state of the files.",
          notes: doc,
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
      walk(doc.items);
      const out = { source: "webdav", stale: false, notes: doc };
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

  return server;
}

// ---- Entry point (stdio) ----

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const BASE = process.env.KANBAN_URL || "http://localhost:3000";
  const KEY  = process.env.API_KEY || process.env.KANBAN_API_KEY;

  if (!KEY) {
    console.error("kanban-mcp: API_KEY or KANBAN_API_KEY environment variable is required");
    process.exit(1);
  }

  const perms = await fetchPermissions(BASE, KEY);
  const transport = new StdioServerTransport();
  await buildServer(BASE, KEY, perms).connect(transport);
}
