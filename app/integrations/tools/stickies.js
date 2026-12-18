'use strict';
/** Sticky tools (data kind `stickies`, global — not tied to boards). */
const { queryWords, matchesAll } = require('../../backend/text-match');
const { ok, DAY, day, inRange, sortBy, page } = require('./answer');

const STICKY_TEXT = 300;   // sticky text length in get_stickies unless full

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => [
  {
    name: "get_stickies", scope: "stickies", write: false,
    description:
      "Stickies (short notes with a category). query: all words in text / source, case- and accent-insensitive. " +
      "Filters: category (id), updated date range. Hits {id, text (shortened unless full), source, category, updated}; " +
      "categories [{id, label}] on the first page; paged (total, next_offset).",
    input: {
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
    run: async ({ query, category, updated, sort = "updated", full, limit = 50, offset = 0 }) => {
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
  },
  {
    name: "add_sticky", scope: "stickies", write: true,
    description:
      "Add a sticky. category = id from get_stickies (default: Note); color #rrggbb (default: random paper colour).",
    input: {
      text:     z.string().min(1).max(5000).describe("Text"),
      source:   z.string().max(500).optional().describe("Author, book, URL …"),
      category: z.string().optional().describe("Category id"),
      color:    z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Hex colour"),
    },
    run: async ({ text: stickyText, ...rest }) => {
      const body = { text: stickyText };
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) body[k] = v;
      const r = await api("POST", "/api/stickies", body);
      return ok({ ok: true, sticky_id: r.item?.id });
    }
  },
  {
    name: "update_sticky", scope: "stickies", write: true,
    description:
      "Change a sticky; only the given fields change (source \"\" clears it).",
    input: {
      sticky_id: z.string().describe("Sticky id (s-…)"),
      text:      z.string().min(1).max(5000).optional().describe("New text"),
      source:    z.string().max(500).optional().describe("Author, book, URL …"),
      category:  z.string().optional().describe("Category id"),
      color:     z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Hex colour"),
    },
    run: async ({ sticky_id, ...fields }) => {
      const body = {};
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) body[k] = v;
      if (!Object.keys(body).length) throw new Error("No fields to update");
      await api("PUT", `/api/stickies/${encodeURIComponent(sticky_id)}`, body);
      return ok({ ok: true, sticky_id });
    }
  },
  {
    name: "delete_sticky", scope: "stickies", write: true,
    description:
      "Delete a sticky.",
    input: { sticky_id: z.string().describe("Sticky id (s-…)") },
    run: async ({ sticky_id }) => {
      await api("DELETE", `/api/stickies/${encodeURIComponent(sticky_id)}`);
      return ok({ ok: true });
    }
  },
];
