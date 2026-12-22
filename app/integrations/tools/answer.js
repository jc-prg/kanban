'use strict';
/**
 * Shared answer helpers of the tools (integrations/tools/*): small answers save the model's tokens —
 * compact JSON without empty fields (`prune` / `ok`), shortened texts, paging, sorting, date ranges,
 * attachment reading. Pure apart from `attachmentAnswer` (uses the caller's `api`).
 */
const { randomBytes } = require('crypto');
const { foldIndex } = require('../../backend/text-match');

const newId = prefix => `${prefix}-${randomBytes(6).toString("hex")}`;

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

// ---- Search helpers (matching rules: text-match.js, shared with the Today search) ----
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = v => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : "");
const inRange = (v, from, to) => !!v && (!from || v >= from) && (!to || v <= to);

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

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Uploads a file from `text`, `base64` or `url` (exactly one; url = fetched by the server, so large files such as
 * generated images need not pass through the model: http(s) URL or workspace:<path> of the chat bot) → { name, size, link? }.
 */
async function attachmentUpload(api, listPath, { name, text, base64, url, type }) {
  if ([text, base64, url].filter(v => v !== undefined).length !== 1) throw new Error('Give exactly one of text, base64 or url');
  let buf;
  if (url !== undefined) {
    const f = await api.fetchFile(url, { maxBytes: MAX_UPLOAD_BYTES });
    buf = f.buffer; type = type || f.type; name = name || f.name;
  } else {
    buf = text !== undefined ? Buffer.from(text, 'utf8') : Buffer.from(base64, 'base64');
  }
  if (!name) throw new Error('Give a file name (name)');
  if (!buf.length) throw new Error('File is empty');
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error(`File too large (${buf.length} bytes, max ${MAX_UPLOAD_BYTES})`);
  const r = await api.upload(listPath, name, buf, type);
  return { name: r.name, size: r.size, link: r.link };
}

const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|ico|tiff?|svg)$/i;

/**
 * The description / note text with the uploaded file linked in — the same schema as drag & drop in the UI
 * (attach-list.js): images as `![name](link)` above the trailing list, other files as `- [name](link)` items
 * after a `---` line. Returns the new text, or null when the file is linked already.
 */
function withAttachmentLink(text, name, link) {
  const { _attachmentEdit } = require('../../frontend/attach-list.js');
  const md = IMAGE_EXT.test(name) ? `![${name}](${link})` : `[${name}](${link})`;
  const e = _attachmentEdit(text || '', md, { image: IMAGE_EXT.test(name) });
  return e ? (text || '').slice(0, e.from) + e.insert + (text || '').slice(e.to) : null;
}

// The workspace file tool that reads a downloaded file — the same tools the model uses for files attached to the chat
const DOC_EXT  = /\.(pdf|docx?|odt|rtf|xlsx?|ods|pptx?|odp|epub)$/i;
const VIEW_EXT = /\.(png|jpe?g|webp)$/i;
function readHint(name, path) {
  const tool = VIEW_EXT.test(name) ? "view_image" : DOC_EXT.test(name) ? "read_document" : "read_file";
  return `Saved to your workspace. Read it now with ${tool} (path "${path}").`;
}
const BINARY_HINT = "Binary file: call again with download:true, then read it from your workspace (read_document / view_image).";

/**
 * List of attachments, or one attachment's text (paged) / metadata for binaries (+ `hint` to download). `download`: the file is saved in one
 * piece to the chat bot's workspace (session folder or workspace root — `api.saveToWorkspace`, server to server, the
 * bytes never pass through the model) → { name, size, type, path, link: "workspace:<path>" }.
 */
async function attachmentAnswer(api, listPath, name, max_chars, offset, download = false) {
  const list = await api("GET", listPath);
  const files = (Array.isArray(list) ? list : []).map(f => ({ name: f.name, size: f.size, scope: f.scope === "folder" ? "folder" : undefined }));
  if (!name) return { attachments: files };
  const f = files.find(x => x.name === name);
  if (!f) throw new Error(`Attachment "${name}" not found. Attachments: ${files.map(x => x.name).join(", ") || "none"}`);
  if (download) {
    const b = await api.raw("GET", `${listPath}/${encodeURIComponent(name)}`, { binary: true });
    const w = await api.saveToWorkspace(name, b.buffer, b.type);
    return { name, size: w.size, type: b.type, path: w.path, link: `workspace:${w.path}`, next: readHint(name, w.path) };
  }
  const r = await api.raw("GET", `${listPath}/${encodeURIComponent(name)}`);
  if (r.text === null || r.text === undefined) return { name, size: f.size, type: r.type, binary: true, hint: BINARY_HINT };
  const out = { name, size: f.size, type: r.type, total_chars: r.text.length, content: r.text.slice(offset, offset + max_chars) };
  if (offset + max_chars < r.text.length) out.next_offset = offset + max_chars;
  return out;
}


/** attachmentAnswer as a tool result. */
async function attachmentResult(api, listPath, name, max_chars, offset, download) {
  return ok(await attachmentAnswer(api, listPath, name, max_chars, offset, download));
}

/** The shared input / description parts of get_card_attachments / get_note_attachments. */
const ATTACH_READ_DESC =
  "with name: that file's text (text files, max_chars per call, next_offset to continue) or only its type for binary files. " +
  "For PDFs, images, office files or anything large use download:true + name: the file is saved in one piece to your " +
  "workspace (this conversation's session folder) and you get its path — then read it like a file attached to the chat " +
  "(PDF / office: read_document, images: view_image). Never ask for the content as base64. Max 20 MB.";
const downloadInput = z => z.boolean().optional()
  .describe("With name: save the file to your workspace instead of reading it; returns {path, link: workspace:<path>}");

/**
 * App-relative deep link (prefix with the app URL) to a card / note of a board: `board/<b>?find=<phrase>#card:<id>` opens
 * the dialog with the in-text search active and every hit marked (frontend `?find=`, handleUrlHash).
 */
function boardLink(board, kind, id, find) {
  const q = String(find || "").trim();
  return `board/${encodeURIComponent(board)}${q ? "?" + new URLSearchParams({ find: q }) : ""}#${kind}:${encodeURIComponent(id)}`;
}

module.exports = { boardLink, newId, prune, ok, SNIPPET, snippet, DAY, day, inRange, excerpt, sortBy, page, isTextType,
  attachmentAnswer, attachmentResult, attachmentUpload, withAttachmentLink, ATTACH_READ_DESC, downloadInput };
