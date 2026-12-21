'use strict';
/** Mail tools (data kind `mail`, global): the configured IMAP accounts. Drafts yes, sending no. */
const { ok } = require('./answer');

const enc = encodeURIComponent;
const acc = z => z.string().min(1).max(64).describe("Account id (list_mail_accounts)");
const folderArg = z => z.string().min(1).max(255).optional().describe("IMAP folder path, default INBOX");
// App-relative deep link (prefix with the app URL): opens the mail view on the message (frontend ?mail=&folder=&mid=)
const mailLink = (account, folder, messageId) => messageId
  ? "today?" + new URLSearchParams({ mail: account, folder: folder || "INBOX", mid: messageId }) : undefined;
const brief = (m, account, folder) => ({ uid: m.id, subject: m.subject, from: m.from, to: m.to, date: m.date, unread: m.unread || undefined,
  flagged: m.flagged || undefined, attachments: m.hasAttachments || undefined, link: mailLink(account, m.folder || folder, m.messageId) });
const qs = o => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v)); return p.size ? "?" + p : ""; };

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => [
  {
    name: "list_mail_accounts", scope: "mail", write: false,
    description: "Configured mail accounts (id, label). The id is needed by all other mail tools.",
    input: {},
    run: async () => ok({ accounts: (await api("GET", "/api/dashboard/accounts")).mail }),
  },
  {
    name: "search_mail", scope: "mail", write: false,
    description:
      "List / search messages of one folder, newest first, 50 per page (page 0, 1 …). q searches subject, sender, recipients and body; " +
      "since / before = ISO dates. Returns uid, subject, from, date, unread and a link (app-relative; see the instructions); read the body with get_mail.",
    input: {
      account: acc(z), folder: folderArg(z),
      q: z.string().max(200).optional(), since: z.string().optional().describe("ISO date, e.g. 2026-12-01"), before: z.string().optional(),
      page: z.number().int().min(0).max(10000).optional(),
    },
    run: async ({ account, folder, q, since, before, page = 0 }) => {
      const d = await api("GET", `/api/dashboard/mail/${enc(account)}/messages${qs({ folder, q, since, before, page })}`);
      const out = { total: d.total, page: d.page, messages: (d.messages || []).map(m => brief(m, account, folder)) };
      if ((d.page + 1) * (d.pageSize || 50) < d.total) out.next_page = d.page + 1;
      return ok(out);
    },
  },
  {
    name: "get_mail", scope: "mail", write: false,
    description: "One message: headers, text body (body_chars limits it, default 6000) and attachment list (name, type, size).",
    input: { account: acc(z), uid: z.string().regex(/^\d{1,10}$/), folder: folderArg(z), body_chars: z.number().int().min(100).max(100000).optional() },
    run: async ({ account, uid, folder, body_chars = 6000 }) => {
      const m = await api("GET", `/api/dashboard/mail/${enc(account)}/message/${uid}${qs({ folder })}`);
      const text = m.body || "";
      return ok({ uid: m.id, subject: m.subject, from: m.from, to: m.to, cc: m.cc, date: m.date, messageId: m.messageId,
        unread: m.unread, flagged: m.flagged, link: mailLink(account, folder, m.messageId), total_chars: text.length, body: text.slice(0, body_chars),
        attachments: (m.attachments || []).map(a => ({ name: a.name, type: a.type, size: a.size })) });
    },
  },
  {
    name: "get_mail_thread", scope: "mail", write: false,
    description: "The conversation of a message (all folders except trash / spam), briefly: uid, from, date, subject.",
    input: { account: acc(z), uid: z.string().regex(/^\d{1,10}$/), folder: folderArg(z) },
    run: async ({ account, uid, folder }) => {
      const d = await api("GET", `/api/dashboard/mail/${enc(account)}/thread/${uid}${qs({ folder })}`);
      return ok({ messages: (d.messages || []).map(m => ({ ...brief(m, account, folder), folder: m.folder })) });
    },
  },
  {
    name: "list_mail_folders", scope: "mail", write: false,
    description: "Folder paths of an account (use them as folder / move target).",
    input: { account: acc(z) },
    run: async ({ account }) => {
      const d = await api("GET", `/api/dashboard/mail/${enc(account)}/folders`);
      return ok({ folders: (d.folders || []).filter(f => !f.noselect).map(f => ({ path: f.path, special: f.specialUse })) });
    },
  },
  {
    name: "mark_mail", scope: "mail", write: true,
    description: "Mark message(s) read / unread and / or set a flag colour (flag null = clear). uid may be a comma list.",
    input: {
      account: acc(z), uid: z.string().regex(/^\d{1,10}(,\d{1,10})*$/), folder: folderArg(z),
      seen: z.boolean().optional(), flag: z.string().nullable().optional().describe("red, orange, yellow, green, blue, purple, gray or null"),
    },
    run: async ({ account, uid, folder, seen, flag }) => {
      const body = {}; if (seen !== undefined) body.seen = seen; if (flag !== undefined) body.flag = flag;
      return ok(await api("PATCH", `/api/dashboard/mail/${enc(account)}/message/${uid}${qs({ folder })}`, body));
    },
  },
  {
    name: "move_mail", scope: "mail", write: true,
    description: "Move message(s) to another folder (list_mail_folders). uid may be a comma list.",
    input: { account: acc(z), uid: z.string().regex(/^\d{1,10}(,\d{1,10})*$/), folder: folderArg(z), to_folder: z.string().min(1).max(255) },
    run: async ({ account, uid, folder, to_folder }) =>
      ok(await api("POST", `/api/dashboard/mail/${enc(account)}/message/${uid}/move${qs({ folder })}`, { folder: to_folder })),
  },
  {
    name: "delete_mail", scope: "mail", write: true,
    description: "Move message(s) to the trash (permanent deletion when already in the trash). uid may be a comma list.",
    input: { account: acc(z), uid: z.string().regex(/^\d{1,10}(,\d{1,10})*$/), folder: folderArg(z) },
    run: async ({ account, uid, folder }) => ok(await api("DELETE", `/api/dashboard/mail/${enc(account)}/message/${uid}${qs({ folder })}`)),
  },
  {
    name: "create_mail_draft", scope: "mail", write: true,
    description:
      "Save a message as a draft in the account's drafts folder (never sent — the user reviews and sends it). " +
      "For a reply give reply_uid (+ reply_folder) and in_reply_to (Message-ID of the original). No attachments.",
    input: {
      account: acc(z), to: z.string().max(4000).optional(), cc: z.string().max(4000).optional(), bcc: z.string().max(4000).optional(),
      subject: z.string().max(998).optional(), text: z.string().max(200000).describe("Plain-text body"),
      from: z.string().max(320).optional(),
      in_reply_to: z.string().max(998).optional(), reply_uid: z.string().regex(/^\d{1,10}$/).optional(), reply_folder: z.string().max(255).optional(),
    },
    run: async ({ account, in_reply_to, reply_uid, reply_folder, ...rest }) => {
      const payload = { ...rest, inReplyTo: in_reply_to, replyUid: reply_uid, replyFolder: reply_folder };
      for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
      const r = await api.form("POST", `/api/dashboard/mail/${enc(account)}/draft`, payload);
      return ok({ ok: r.ok, uid: r.uid, folder: r.folder });
    },
  },
  {
    name: "delete_mail_draft", scope: "mail", write: true,
    description: "Discard a draft (only messages flagged Draft in the drafts folder).",
    input: { account: acc(z), uid: z.string().regex(/^\d{1,10}$/) },
    run: async ({ account, uid }) => ok(await api("DELETE", `/api/dashboard/mail/${enc(account)}/draft/${uid}`)),
  },
];
