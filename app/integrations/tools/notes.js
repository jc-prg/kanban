'use strict';
/** Note tools (data kind `notes`) — DB boards and WebDAV boards; the server picks the store. */
const { queryWords, matchesAll, fold, noteFields, walkNotes } = require('../../backend/text-match');
const { boardLink, newId, ok, DAY, day, inRange, excerpt, sortBy, page, attachmentResult, attachmentUpload, withAttachmentLink } = require('./answer');

/** A notes item by id in the tree (pages and folders). */
function findItem(items, id) {
  for (const it of items || []) {
    if (it.id === id) return it;
    if (it.type === "folder") { const f = findItem(it.children, id); if (f) return f; }
  }
  return null;
}

/** Notes tree for the model: folders and pages with id and title (texts via get_note). */
function noteTree(items) {
  return (items || []).map(it => it.type === "folder"
    ? { folder: it.title, id: it.id, items: noteTree(it.children) }
    : { page: it.title, id: it.id, link: it.link || undefined });
}

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => {
  const b = board => encodeURIComponent(board);
  return [
  {
    name: "get_notes", scope: "notes", write: false,
    description:
      "Notes tree of a board: folders and pages with id and title (texts: get_note; finding pages: search_notes). On WebDAV boards the " +
      "server is checked first; if unreachable the app's last copy is returned marked stale.",
    input: { board: z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")") },
    run: async ({ board }) => {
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
  },
  {
    name: "get_note", scope: "notes", write: false,
    description:
      "Get the full text of one note page (id from get_notes). On WebDAV boards the file is read from the server.",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id: z.string().describe("Page id, e.g. n-abc123"),
      find:    z.string().optional().describe("Search phrase to mark: the returned link opens the page with this phrase searched"),
    },
    run: async ({ board, page_id, find }) => {
      const link = boardLink(board, "note", page_id, find);
      const notes = await api("GET", `/api/${b(board)}/notes`);
      if (notes.source === "webdav") {
        const p = await api("GET", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}/content`);
        const out = { source: "webdav", stale: !!p.stale, id: p.id, title: p.title, path: p.path, deeplink: link, content: p.content,
          link: p.link, linkedCards: p.linkedCards, properties: p.properties, lastModified: p.lastModified };
        if (p.stale) out.warning = "WARNING: The WebDAV server answered too slowly; this is the last copy stored by the app and MAY BE OUTDATED.";
        return ok(out);
      }
      const page = findItem(notes.items, page_id);
      if (!page || page.type !== "page") throw new Error(`Page "${page_id}" not found`);
      return ok({ source: "database", stale: false, id: page.id, title: page.title, deeplink: link, content: page.description || "",
        link: page.link || "", linkedCards: page.linkedCards || [], lastModified: page.lastModified || null });
    }
  },
  {
    name: "search_notes", scope: "notes", write: false,
    description:
      "Find note pages across the key's boards (or one board). query: all words must match, case- and accent-insensitive, " +
      "in title + folder names (match:\"title\") or also text and link (match:\"full\", default). Filters: folder_id " +
      "(with subfolders), date range on last change, has_attachments, linked_card. Needs query or a filter. " +
      "Hits {board, id, title, path, modified, att, snippet, deeplink}; deeplink opens the page with the query searched and marked; paged (total, next_offset). Text: get_note.",
    input: {
      query:           z.string().optional().describe("Search words"),
      match:           z.enum(["title", "full"]).optional().describe("title = title + folders; full (default) adds text and link"),
      board:           z.string().optional().describe("Only this board (name as in list_boards)"),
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
    run: async ({ query, match = "full", board, folder_id, date, has_attachments, linked_card, sort = "modified", limit = 30, offset = 0 }) => {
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
            modified: day(p.lastModified) || undefined, att: p.hasAttachments ? true : undefined,
            deeplink: boardLink(names[i], "note", p.id, query) };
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
  },
  {
    name: "get_note_attachments", scope: "notes", write: false,
    description:
      "Files attached to a note page as {name, size, scope} (scope folder = other files of its folder); with name: " +
      "that file's text (text files, max_chars per call, next_offset to continue) or only its type for binary files.",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id:   z.string().describe("Page id"),
      name:      z.string().optional().describe("File name to read"),
      max_chars: z.number().int().min(100).max(50000).optional().describe("Characters per call (default 4000)"),
      offset:    z.number().int().min(0).optional().describe("Start at this character"),
      base64:    z.boolean().optional().describe("With name: return the file's content as base64 (≤ 5 MB; images also as image)"),
    },
    run: async ({ board, page_id, name, max_chars = 4000, offset = 0, base64 = false }) =>
      attachmentResult(api, `/api/${b(board)}/notes/attachments/${encodeURIComponent(page_id)}`, name, max_chars, offset, base64 && !!name)
  },
  {
    name: "add_note_attachment", scope: "notes", write: true,
    description: "Attach a file to a note page, max 10 MB: give exactly one of url (preferred for anything not tiny — the server " +
      "fetches it; a file in your workspace, e.g. a generated image, is workspace:<path>), text (text files) or base64 " +
      "(small binaries only). The file is also linked into the page text like with drag & drop (insert:false " +
      "to skip). Returns {name, size, link?, linked} (link = Markdown link target on WebDAV boards).",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id: z.string().describe("Page id"),
      name:    z.string().min(1).optional().describe("File name with extension (required for text / base64; with url default: the file's name)"),
      url:     z.string().optional().describe("http(s) URL or workspace:<path> the server downloads"),
      text:    z.string().optional().describe("File content as text"),
      base64:  z.string().optional().describe("File content, base64 encoded"),
      insert:  z.boolean().optional().describe("Link the file into the page text (default true: images as ![name](link), other files in the list at the end — as with drag & drop); false = only upload"),
    },
    run: async ({ board, page_id, name, url, text, base64, insert = true }) => {
      const r = await attachmentUpload(api, `/api/${b(board)}/notes/attachments/${encodeURIComponent(page_id)}`, { name, url, text, base64 });
      if (!insert) return ok(r);
      // like drag & drop in the UI: images / a file list are linked into the page text
      const notes = await api("GET", `/api/${b(board)}/notes`);
      let cur;
      if (notes.source === "webdav") cur = (await api("GET", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}/content`)).content;
      else cur = findItem(notes.items, page_id)?.description;
      const content = withAttachmentLink(cur, r.name, r.link || `_attachments/${page_id}_${r.name}`);
      if (content !== null) await api("PATCH", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}`, { description: content });
      return ok({ ...r, linked: content !== null });
    }
  },
  {
    name: "delete_note_attachment", scope: "notes", write: true,
    description: "Delete a file attached to a note page (name as in get_note_attachments).",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id: z.string().describe("Page id"),
      name:    z.string().min(1).describe("File name"),
    },
    run: async ({ board, page_id, name }) => {
      await api("DELETE", `/api/${b(board)}/notes/attachments/${encodeURIComponent(page_id)}/${encodeURIComponent(name)}`);
      return ok({ ok: true });
    }
  },
  {
    name: "add_note", scope: "notes", write: true,
    description:
      "Create a note page (Markdown). Without folder_id it is created at the top level.",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      title:     z.string().min(1).describe("Page title (on WebDAV boards also the file name)"),
      content:   z.string().optional().describe("Markdown text"),
      link:      z.string().optional().describe("URL to attach to the page"),
      folder_id: z.string().optional().describe("Folder id (from get_notes) to create the page in"),
    },
    run: async ({ board, title, content, link, folder_id }) => {
      const page = { id: newId("n"), title };
      if (content !== undefined) page.description = content;
      if (link    !== undefined) page.link        = link;
      const r = await api("POST", `/api/${b(board)}/notes/pages`, { page, parentId: folder_id || null });
      return ok({ ok: true, page_id: r.page?.id || page.id, title });
    }
  },
  {
    name: "update_note", scope: "notes", write: true,
    description:
      "Change a note page: title (renames it), content (replaces the whole Markdown text) and / or link.",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id: z.string().describe("Page id"),
      title:   z.string().min(1).optional().describe("New title"),
      content: z.string().optional().describe("New full Markdown text"),
      link:    z.string().optional().describe("URL, or empty string to clear"),
    },
    run: async ({ board, page_id, title, content, link }) => {
      const body = {};
      if (title   !== undefined) body.title       = title;
      if (content !== undefined) body.description = content;
      if (link    !== undefined) body.link        = link;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      const r = await api("PATCH", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}`, body);
      return ok({ ok: true, page_id: r.page?.id || page_id });
    }
  },
  {
    name: "move_note", scope: "notes", write: true,
    description:
      "Move a note page into another folder (folder_id from get_notes; omit for the top level).",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id:   z.string().describe("Page id"),
      folder_id: z.string().optional().describe("Target folder id; omit for the top level"),
    },
    run: async ({ board, page_id, folder_id }) => {
      const r = await api("POST", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}/move`, { folderId: folder_id || "" });
      return ok({ ok: true, page_id: r.id || page_id });
    }
  },
  {
    name: "delete_note", scope: "notes", write: true,
    description:
      "Delete a note page (on WebDAV boards the file and attachments only it uses are deleted on the server).",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      page_id: z.string().describe("Page id"),
    },
    run: async ({ board, page_id }) => {
      await api("DELETE", `/api/${b(board)}/notes/pages/${encodeURIComponent(page_id)}`);
      return ok({ ok: true });
    }
  },
  {
    name: "add_folder", scope: "notes", write: true,
    description:
      "Create a notes folder. Without parent_id it is created at the top level.",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      title:     z.string().min(1).describe("Folder name"),
      parent_id: z.string().optional().describe("Parent folder id"),
    },
    run: async ({ board, title, parent_id }) => {
      const id = newId("f");
      const r = await api("POST", `/api/${b(board)}/notes/folders`, { folder: { id, title }, parentId: parent_id || null });
      return ok({ ok: true, folder_id: r.id || id, title });
    }
  },
  {
    name: "delete_folder", scope: "notes", write: true,
    description:
      "Delete a notes folder with everything in it.",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      folder_id: z.string().describe("Folder id"),
    },
    run: async ({ board, folder_id }) => {
      await api("DELETE", `/api/${b(board)}/notes/folders/${encodeURIComponent(folder_id)}`);
      return ok({ ok: true });
    }
  },
  ];
};
module.exports.noteTree = noteTree;
