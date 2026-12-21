'use strict';
/** Card tools (data kind `cards`) and list_boards (offered to keys with cards or notes). */
const { queryWords, matchesAll, fold, isSectionHeader, cardFields } = require('../../backend/text-match');
const { boardLink, ok, snippet, DAY, day, inRange, excerpt, sortBy, page, attachmentResult, attachmentUpload, withAttachmentLink } = require('./answer');

// Extra card fields get_board can include on request (`fields`)
const CARD_EXTRA = ["description", "link", "startDate", "endDate", "location", "color", "created", "lastModified"];

/** Card in overviews: id, text, priority, done, due date + requested extras (description shortened). */
function cardBrief(c, fields = []) {
  const out = { id: c.id, text: c.text, sep: isSectionHeader(c) || undefined, p: c.priority, done: c.done || undefined, due: c.endDate };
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

/** Column filter: id (exact) or title (case-insensitive). */
const colMatches = (col, ref) => col.id === ref || col.title.toLowerCase() === ref.toLowerCase();

// "" clears a date (sent as null)
const dateArg = z => z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);
function datesBody(start_date, end_date) {
  const body = {};
  if (start_date !== undefined) body.startDate = start_date || null;
  if (end_date   !== undefined) body.endDate   = end_date   || null;
  return body;
}

/** Card date by search field: due / start / created / moved (last column move). */
function cardDate(c, field) {
  if (field === "due")   return day(c.endDate);
  if (field === "start") return day(c.startDate);
  if (field === "created") return day(c.created);
  const m = Array.isArray(c.moves) && c.moves.length ? c.moves[c.moves.length - 1] : null;
  return day(m?.at);
}


/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => {
  const b = board => encodeURIComponent(board);
  return [
  {
    name: "list_boards", scope: "boards", write: false,
    description:
      "List boards: name, description, number of cards. Archived boards only with include_archived.",
    input: { include_archived: z.boolean().optional().describe("Also list archived boards") },
    run: async ({ include_archived }) => {
      const boards = await api("GET", "/api/boards");
      return ok(boards.filter(x => include_archived || !x.archived).map(x => ({
        name: x.name, description: x.description, cards: x.totalCards, archived: x.archived || undefined,
      })));
    }
  },
  {
    name: "get_board", scope: "cards", write: false,
    description:
      "Board overview: columns {id, title} with their cards as {id, text, sep (separator card, text starts with #), " +
      "p (priority), done, due}. Done cards are left out " +
      "unless include_done. Paged: limit (default 100) / offset over all returned cards; next_offset when more. " +
      "Details of one card: get_card. Finding cards: search_cards.",
    input: {
      board:        z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      column:       z.string().optional().describe("Only this column (id, e.g. col-1, or title, case-insensitive)"),
      include_done: z.boolean().optional().describe("Include done cards"),
      fields:       z.array(z.enum(CARD_EXTRA)).optional().describe("Extra card fields (description is shortened)"),
      limit:        z.number().int().min(1).max(500).optional().describe("Max cards (default 100)"),
      offset:       z.number().int().min(0).optional().describe("Skip this many cards"),
    },
    run: async ({ board, column, include_done, fields = [], limit = 100, offset = 0 }) => {
      const data = await api("GET", `/api/${b(board)}/board`);
      let cols = data.columns || [];
      if (column) {
        cols = cols.filter(c => colMatches(c, column));
        if (!cols.length) throw new Error(`Column "${column}" not found. Columns: ${(data.columns || []).map(c => `${c.id} (${c.title})`).join(", ")}`);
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
  },
  {
    name: "get_card", scope: "cards", write: false,
    description:
      "One card: all fields (description, link, dates, location, unread, attachments as {name, size}) and its " +
      "column; the move history as {count, last} unless fields includes \"moves\". fields limits the answer.",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id: z.string().describe("Card id"),
      fields:  z.array(z.string()).optional().describe("Only these fields, e.g. [\"description\",\"attachments\",\"moves\"]"),
      find:    z.string().optional().describe("Search phrase to mark: the returned link opens the card with this phrase searched"),
    },
    run: async ({ board, card_id, fields, find }) => {
      const data = await api("GET", `/api/${b(board)}/board`);
      for (const col of data.columns || []) {
        const c = col.cards.find(x => x.id === card_id);
        if (!c) continue;
        let out = { column: col.title, ...cardFull(c, !!fields?.includes("moves")), deeplink: boardLink(board, "card", c.id, find) };
        if (!fields || fields.includes("attachments")) {
          const att = await api("GET", `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}`).catch(() => null);
          if (Array.isArray(att)) out.attachments = att.map(f => ({ name: f.name, size: f.size }));
        }
        if (fields) out = Object.fromEntries(Object.entries(out).filter(([k]) => k === "id" || k === "column" || k === "deeplink" || fields.includes(k)));
        return ok(out);
      }
      throw new Error(`Card "${card_id}" not found`);
    }
  },
  {
    name: "search_cards", scope: "cards", write: false,
    description:
      "Find cards across the key's boards (or one board). query: all words must match, case- and accent-insensitive, " +
      "in title + column (match:\"title\") or also description / link / location (match:\"full\", default). Filters: " +
      "column, priority, status (open default / done / all), unread, date range on due / start / created / moved, " +
      "has_attachments. Needs query or a filter. Hits {board, column, id, text, p, done, due, unread, att, snippet, deeplink}; " +
      "deeplink opens the card with the query searched and marked; paged (total, next_offset).",
    input: {
      query:           z.string().optional().describe("Search words"),
      match:           z.enum(["title", "full"]).optional().describe("title = title + column; full (default) adds description, link, location"),
      board:           z.string().optional().describe("Only this board (name as in list_boards)"),
      column:          z.string().optional().describe("Only this column (id or title, case-insensitive)"),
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
    run: async ({ query, match = "full", board, column, priority, status = "open", unread, date, has_attachments,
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
          if (column && !colMatches(col, column)) continue;
          for (const c of col.cards || []) {
            if (isSectionHeader(c)) continue;
            if (status === "open" ? c.done : status === "done" ? !c.done : false) continue;
            if (priority?.length && !priority.includes(c.priority)) continue;
            if (unread !== undefined && !!c.unread !== unread) continue;
            if (date && !inRange(cardDate(c, date.field), date.from, date.to)) continue;
            if (attCount && attCount.has(c.id) !== has_attachments) continue;
            if (words.length && !matchesAll(cardFields(c, col, full), words)) continue;
            const hit = { board: names[i], column: col.title, ...cardBrief(c, fields), unread: c.unread ? true : undefined,
              att: attCount?.get(c.id), deeplink: boardLink(names[i], "card", c.id, query) };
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
  },
  {
    name: "get_card_attachments", scope: "cards", write: false,
    description:
      "Files attached to a card as {name, size}; with name: that file's text (text files, max_chars per call, " +
      "next_offset to continue) or only its type for binary files.",
    input: {
      board:     z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id:   z.string().describe("Card id"),
      name:      z.string().optional().describe("File name to read"),
      max_chars: z.number().int().min(100).max(50000).optional().describe("Characters per call (default 4000)"),
      offset:    z.number().int().min(0).optional().describe("Start at this character"),
      base64:    z.boolean().optional().describe("With name: return the file's content as base64 (≤ 5 MB; images also as image)"),
    },
    run: async ({ board, card_id, name, max_chars = 4000, offset = 0, base64 = false }) =>
      attachmentResult(api, `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}`, name, max_chars, offset, base64 && !!name)
  },
  {
    name: "add_card_attachment", scope: "cards", write: true,
    description: "Attach a file to a card, max 10 MB: give exactly one of url (preferred for anything not tiny — the server " +
      "fetches it; a file in your workspace, e.g. a generated image, is workspace:<path>), text (text files) or base64 " +
      "(small binaries only). The file is also linked into the description like with drag & drop (link:false to skip). Returns {name, size, linked}.",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id: z.string().describe("Card id"),
      name:    z.string().min(1).optional().describe("File name with extension (required for text / base64; with url default: the file's name)"),
      url:     z.string().optional().describe("http(s) URL or workspace:<path> the server downloads"),
      text:    z.string().optional().describe("File content as text"),
      base64:  z.string().optional().describe("File content, base64 encoded"),
      link:    z.boolean().optional().describe("Link the file into the description (default true: images as ![name](attachment:name), other files in the list at the end — as with drag & drop); false = only upload"),
    },
    run: async ({ board, card_id, name, url, text, base64, link = true }) => {
      const r = await attachmentUpload(api, `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}`, { name, url, text, base64 });
      if (!link) return ok(r);
      // like drag & drop in the UI: images / a file list are linked into the description
      const data = await api("GET", `/api/${b(board)}/board`);
      const card = (data.columns || []).flatMap(c => c.cards).find(x => x.id === card_id);
      const desc = withAttachmentLink(card?.description, r.name, `attachment:${r.name}`);
      if (desc !== null) await api("PATCH", `/api/${b(board)}/card/${encodeURIComponent(card_id)}`, { description: desc });
      return ok({ ...r, linked: desc !== null });
    }
  },
  {
    name: "delete_card_attachment", scope: "cards", write: true,
    description: "Delete a file attached to a card (name as in get_card_attachments).",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id: z.string().describe("Card id"),
      name:    z.string().min(1).describe("File name"),
    },
    run: async ({ board, card_id, name }) => {
      await api("DELETE", `/api/${b(board)}/cards/attachments/${encodeURIComponent(card_id)}/${encodeURIComponent(name)}`);
      return ok({ ok: true });
    }
  },
  {
    name: "add_card", scope: "cards", write: true,
    description:
      "Add a card at the top of the board's Inbox column. Returns its id.",
    input: {
      board:       z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      text:        z.string().min(1).describe("Card title"),
      description: z.string().optional().describe("Markdown description"),
      priority:    z.number().int().min(1).max(5).optional().describe("1 (highest) – 5 (lowest)"),
      color:       z.string().optional().describe("Hex color, e.g. #10b981"),
      link:        z.string().url().optional().describe("URL"),
    },
    run: async ({ board, text: cardText, description, priority, color, link }) => {
      const card = { text: cardText };
      if (description !== undefined) card.description = description;
      if (priority    !== undefined) card.priority    = priority;
      if (color       !== undefined) card.color       = color;
      if (link        !== undefined) card.link        = link;
      const r = await api("POST", `/api/${b(board)}/inbox`, [card]);
      const added = [...(r.added_items || []), ...(r.duplicate_items || [])][0];
      return ok({ ok: true, card_id: added?.id, duplicate: added?.duplicate || undefined });
    }
  },
  {
    name: "move_card", scope: "cards", write: true,
    description:
      "Move a card to a column (by card_id; card_text = exact title as fallback, only without under / dates). " +
      "Placement: top (default), bottom, or under = directly below a separator card of the target column " +
      "(its id or title, e.g. \"# Interview\"; separators are flagged sep in get_board). Also moves within a column. " +
      "start_date / end_date are set in the same write.",
    input: {
      board:      z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id:    z.string().optional().describe("Card id (preferred)"),
      card_text:  z.string().optional().describe("Exact card title (when no card_id)"),
      to_column:  z.string().describe("Target column: id (e.g. col-1, as in get_board) or title (case-insensitive)"),
      position:   z.enum(["top", "bottom"]).optional().describe("Default top; not with under"),
      under:      z.string().optional().describe("Separator card id or title: place the card directly below it"),
      start_date: dateArg(z).optional().describe("YYYY-MM-DD, \"\" clears"),
      end_date:   dateArg(z).optional().describe("Due date YYYY-MM-DD, \"\" clears"),
    },
    run: async ({ board, card_id, card_text, to_column, position, under, start_date, end_date }) => {
      if (under && position) throw new Error("Give either position or under, not both");
      if (card_id) {
        const body = { column: to_column, ...datesBody(start_date, end_date) };
        if (position) body.position = position;
        if (under)    body.under    = under;
        const r = await api("POST", `/api/${b(board)}/card/${encodeURIComponent(card_id)}/move`, body);
        return ok({ ok: true, card_id, from: r.fromColumn, to: r.toColumn, to_id: r.toColumnId });
      }
      if (!card_text) throw new Error("card_id or card_text is required");
      if (under || start_date !== undefined || end_date !== undefined || position === "bottom")
        throw new Error("under, position bottom and dates need card_id");
      const r = await api("POST", `/api/${b(board)}/move-to/${encodeURIComponent(to_column)}`, { "job-title": card_text });
      if (!r.success) throw new Error(`Card not found or column "${to_column}" does not exist (card_text needs the column title)`);
      return ok({ ok: true, card_id: r.moved?.id, to: r.toColumn });
    }
  },
  {
    name: "update_card", scope: "cards", write: true,
    description:
      "Change fields of a card; only the given fields change (\"\" clears, priority 0 clears). append_description " +
      "adds text after a blank line in one write (no read needed, concurrent changes are kept).",
    input: {
      board:       z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id:     z.string().describe("Card id"),
      text:        z.string().min(1).optional().describe("Title"),
      description: z.string().optional().describe("Markdown description (replaces it)"),
      append_description: z.string().min(1).optional().describe("Markdown appended to the description; not with description"),
      priority:    z.number().int().min(0).max(5).optional().describe("1–5, 0 clears"),
      color:       z.string().optional().describe("Hex color"),
      link:        z.string().optional().describe("URL"),
      start_date:  dateArg(z).optional().describe("YYYY-MM-DD, \"\" clears"),
      end_date:    dateArg(z).optional().describe("Due date YYYY-MM-DD, \"\" clears"),
      done:        z.boolean().optional().describe("Done / not done"),
      unread:      z.boolean().optional().describe("false = mark as read"),
    },
    run: async ({ board, card_id, start_date, end_date, append_description, ...fields }) => {
      if (append_description !== undefined && fields.description !== undefined)
        throw new Error("Give either description or append_description, not both");
      const body = datesBody(start_date, end_date);
      for (const k of ["text", "description", "color", "link"]) {
        if (fields[k] !== undefined) body[k] = fields[k] === "" ? null : fields[k];
      }
      if (append_description !== undefined) body.appendDescription = append_description;
      if (fields.priority !== undefined) body.priority = fields.priority === 0 ? null : fields.priority;
      if (fields.done     !== undefined) body.done     = fields.done;
      if (fields.unread   !== undefined) body.unread   = fields.unread;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      const r = await api("PATCH", `/api/${b(board)}/card/${encodeURIComponent(card_id)}`, body);
      return ok({ ok: true, card_id, column: r.column });
    }
  },
  {
    name: "delete_card", scope: "cards", write: true,
    description:
      "Delete a card.",
    input: {
      board:   z.string().describe("Board name as in list_boards (lowercase, e.g. \"jobs\")"),
      card_id: z.string().describe("Card id"),
    },
    run: async ({ board, card_id }) => {
      await api("DELETE", `/api/${b(board)}/card/${encodeURIComponent(card_id)}`);
      return ok({ ok: true });
    }
  },
  ];
};
module.exports.cardBrief = cardBrief;
module.exports.CARD_EXTRA = CARD_EXTRA;
