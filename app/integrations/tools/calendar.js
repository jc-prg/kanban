'use strict';
/** Calendar tools (data kind `calendar`, global): the configured CalDAV / iCal accounts (iCal-URL = read only). */
const { ok } = require('./answer');

const enc = encodeURIComponent;
const acc = z => z.string().min(1).max(64).describe("Account id (list_calendars)");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const eventFields = z => ({
  title: z.string().min(1).max(500),
  all_day: z.boolean().optional().describe("Default false"),
  start: z.string().describe("ISO date-time (all-day: YYYY-MM-DD)"),
  end: z.string().describe("ISO date-time (all-day: YYYY-MM-DD, as the app stores it)"),
  timezone: z.string().max(100).optional().describe("IANA zone, e.g. Europe/Berlin"),
  location: z.string().max(500).optional(), description: z.string().max(10000).optional(),
  rrule: z.string().max(500).optional().describe("Recurrence rule, e.g. FREQ=WEEKLY;BYDAY=MO"),
});
const body = ({ all_day, ...a }) => {
  const b = { ...a, allDay: !!all_day };
  for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
  return b;
};

// App-relative deep link: the calendar view (week) on the event's day, with the event's detail opened (frontend ?event=&acc=)
const calLink = (start, account, uid) => /^\d{4}-\d{2}-\d{2}/.test(start || "")
  ? "today?" + new URLSearchParams({ cal: "week", date: start.slice(0, 10), ...(uid ? { event: uid, acc: account } : {}) }) : undefined;

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => [
  {
    name: "list_calendars", scope: "calendar", write: false,
    description: "Configured calendar accounts (id, label, type caldav | ical-url; ical-url is read only).",
    input: {},
    run: async () => ok({ accounts: (await api("GET", "/api/dashboard/accounts")).calendar }),
  },
  {
    name: "get_calendar_events", scope: "calendar", write: false,
    description: "Events of one calendar account: the next `days` days (default account setting, max 365) or from – to (YYYY-MM-DD, to exclusive, max 62 days).",
    input: {
      account: acc(z), days: z.number().int().min(1).max(365).optional(),
      from: z.string().regex(DAY).optional(), to: z.string().regex(DAY).optional(),
    },
    run: async ({ account, days, from, to }) => {
      const p = new URLSearchParams();
      if (from || to) { if (!from || !to) throw new Error("from and to are needed together"); p.set("from", from); p.set("to", to); }
      else if (days) p.set("days", String(days));
      const d = await api("GET", `/api/dashboard/calendar/${enc(account)}${p.size ? "?" + p : ""}`);
      if (d.error) throw new Error(d.error);
      return ok({ events: (d.events || []).map(e => ({ uid: e.uid, title: e.title, start: e.start, end: e.end, allDay: e.allDay || undefined,
        location: e.location, recurring: e.rrule ? true : undefined, link: calLink(e.start, account, e.uid) })) });
    },
  },
  {
    name: "get_calendar_event", scope: "calendar", write: false,
    description: "All fields of one event (description, rrule, href / etag for updates).",
    input: { account: acc(z), uid: z.string().min(1).max(500) },
    run: async ({ account, uid }) => {
      const e = await api("GET", `/api/dashboard/calendar/${enc(account)}/event/${enc(uid)}`);
      return ok({ ...e, link: calLink(e.start, account, e.uid || uid) });
    },
  },
  {
    name: "create_event", scope: "calendar", write: true,
    description: "Create an event (not on iCal-URL accounts). Returns its uid.",
    input: { account: acc(z), ...eventFields(z) },
    run: async ({ account, ...ev }) => ok(await api("POST", `/api/dashboard/calendar/${enc(account)}/events`, body(ev))),
  },
  {
    name: "update_event", scope: "calendar", write: true,
    description:
      "Change an event: give ALL fields (title, start, end … — read them with get_calendar_event first; the event is rewritten). " +
      "Recurring: edit_scope series (the master) or occurrence (+ occurrence_date); pass href / etag from get_calendar_event.",
    input: {
      account: acc(z), uid: z.string().min(1).max(500), ...eventFields(z),
      href: z.string().optional(), etag: z.string().optional(),
      edit_scope: z.enum(["occurrence", "series"]).optional(), occurrence_date: z.string().optional(),
    },
    run: async ({ account, uid, edit_scope, occurrence_date, ...ev }) =>
      ok(await api("PUT", `/api/dashboard/calendar/${enc(account)}/event/${enc(uid)}`,
        { ...body(ev), editScope: edit_scope, occurrenceDate: occurrence_date })),
  },
  {
    name: "delete_event", scope: "calendar", write: true,
    description: "Delete an event, or with edit_scope occurrence + occurrence_date only that occurrence of a series.",
    input: {
      account: acc(z), uid: z.string().min(1).max(500), href: z.string().optional(),
      edit_scope: z.enum(["occurrence"]).optional(), occurrence_date: z.string().optional(),
    },
    run: async ({ account, uid, href, edit_scope, occurrence_date }) => {
      const p = new URLSearchParams();
      if (href) p.set("href", href);
      if (edit_scope) { p.set("editScope", edit_scope); if (occurrence_date) p.set("occurrenceDate", occurrence_date); }
      return ok(await api("DELETE", `/api/dashboard/calendar/${enc(account)}/event/${enc(uid)}${p.size ? "?" + p : ""}`));
    },
  },
];
