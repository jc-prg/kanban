// The MCP tools (integrations/tools/) as POST /api/mcp serves them: a McpServer with registerTools and an
// `api` that calls the REST API with the caller's key — here against a mocked fetch.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire }    from "node:module";
import { z }                from "zod";
import { McpServer }        from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client }           from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const { registerTools, toolAllowed, TOOL_RIGHTS, INSTRUCTIONS, isTextType } = createRequire(import.meta.url)("../../integrations/tools/index.js");

function buildServer(base, key, perms = null) {
  async function api(method, path, body) {
    const opts = { method, headers: { "x-api-key": key, "Content-Type": "application/json" } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const r    = await fetch(`${base}${path}`, opts);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }
  // As routes/mcp.js: text of text files, else type only
  api.raw = async (method, path, opts = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { "x-api-key": key } });
    if (!r.ok) throw new Error((await r.json()).error || `HTTP ${r.status}`);
    const type = r.headers.get("content-type") || "";
    if (opts.binary) { const buffer = Buffer.from(await r.arrayBuffer()); return { type, size: buffer.length, buffer }; }
    return { type, text: isTextType(type, path.split("/").pop()) ? await r.text() : null };
  };
  // As routes/mcp.js (backend/url-fetch.js): the server fetches the file named by `url`
  api.fetchFile = async (url, opts) => ({ buffer: Buffer.from("IMG"), type: "image/png", name: url.split("/").pop(), opts });
  // As routes/mcp.js (backend/url-fetch.js saveToWorkspace): recorded, answers like the chat bot's upload route
  api.saveToWorkspace = async (name, buffer, type) => {
    saved.push({ name, data: buffer.toString(), type });
    if (name.startsWith("fail")) throw new Error("Saving to the workspace failed: chat bot not reachable");
    return { path: `uploads/20261222-120000-${name}`, name, size: buffer.length };
  };
  api.upload = async (path, name, buffer, type) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "x-api-key": key }, body: { name, buffer, type } });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };
  api.form = async (method, path, payload) => {
    const r = await fetch(`${base}${path}`, { method, headers: { "x-api-key": key }, body: { payload } });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };
  const server = new McpServer({ name: "kanban", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  registerTools(server, { z, api, perms });
  return server;
}

const BASE = "http://localhost:3000";
const KEY  = "test-key";

// ---- Helpers ----

function mockFetch(...responses) {
  let i = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    const { status = 200, body, type = "application/json", text } = responses[i++] || { body: {} };
    return { ok: status < 400, status, json: async () => body, text: async () => text,
      arrayBuffer: async () => { const b = Buffer.from(text ?? ""); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); },
      headers: { get: h => (h.toLowerCase() === "content-type" ? type : null) } };
  }));
}

function fetchMock() {
  return vi.mocked(globalThis.fetch);
}

async function createClient(perms = null) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await buildServer(BASE, KEY, perms).connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0" });
  await client.connect(clientTransport);
  return client;
}

function parse(result) {
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

let saved = [];
afterEach(() => { vi.unstubAllGlobals(); saved = []; });

// ---- Fixtures ----

const BOARDS = [
  { name: "work", description: "Job", totalCards: 3, archived: false, columnBadges: [{ type: "inbox", count: 2 }], attachCount: 4, attachSize: 9000 },
  { name: "old", description: "", totalCards: 1, archived: true, columnBadges: [], attachCount: 0, attachSize: 0 },
];

const BOARD = {
  columns: [
    {
      id: "col-1",
      title: "Inbox",
      cards: [
        { id: "id-abc123", text: "Fix bug", priority: 2, color: "#ef4444" },
        { id: "id-def456", text: "Write docs" },
      ],
    },
    { id: "col-2", title: "Done", cards: [] },
  ],
};

const NOTES = {
  schemaVersion: 2,
  items: [{ type: "page", id: "n-aaa", title: "Ideas", description: "Some text" }],
};

// ---- Tests ----

describe("list_boards", () => {
  it("returns name / description / card count only; archived boards only on request", async () => {
    mockFetch({ body: BOARDS }, { body: BOARDS });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "list_boards", arguments: {} }));
    expect(result).toEqual([{ name: "work", description: "Job", cards: 3 }]);
    const all = parse(await client.callTool({ name: "list_boards", arguments: { include_archived: true } }));
    expect(all.map(b => b.name)).toEqual(["work", "old"]);
    expect(all[1]).toEqual({ name: "old", cards: 1, archived: true });
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/boards`);
    expect(opts.headers["x-api-key"]).toBe(KEY);
  });
});

const BIG = {
  columns: [
    { id: "c1", title: "Inbox", color: "#06b6d4", cards: [
      { id: "k1", text: "Fix bug", priority: 2, color: "#ef4444", description: "x".repeat(400), link: "https://a.b",
        created: "2026-01-01", moves: [{ at: "t", from: "A", to: "B" }], unread: false, endDate: "2026-12-24" },
      { id: "k2", text: "Done thing", done: true, doneAt: "t" },
      { id: "k3", text: "Write docs", description: "short" },
    ] },
    { id: "c2", title: "Later", cards: [{ id: "k4", text: "Plan trip", priority: 4 }] },
  ],
};

describe("get_board", () => {
  it("overview: per card only id / text / p / done / due; done cards left out; compact JSON", async () => {
    mockFetch({ body: BIG });
    const client = await createClient();
    const raw = await client.callTool({ name: "get_board", arguments: { board: "work" } });
    expect(raw.content[0].text).not.toMatch(/\n/);   // compact, no indentation
    const result = parse(raw);
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/board`);
    expect(result).toEqual({ board: "work", columns: [
      { id: "c1", title: "Inbox", count: 2, cards: [{ id: "k1", text: "Fix bug", p: 2, due: "2026-12-24" }, { id: "k3", text: "Write docs" }] },
      { id: "c2", title: "Later", count: 1, cards: [{ id: "k4", text: "Plan trip", p: 4 }] },
    ] });
  });

  it("include_done, column filter, extra fields (description shortened)", async () => {
    mockFetch({ body: BIG }, { body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_board", arguments: { board: "work", column: "inbox", include_done: true, fields: ["description", "link"] } }));
    expect(r.columns).toHaveLength(1);
    expect(r.columns[0].cards.map(c => c.id)).toEqual(["k1", "k2", "k3"]);
    expect(r.columns[0].cards[1].done).toBe(true);
    expect(r.columns[0].cards[0].description).toHaveLength(151);
    expect(r.columns[0].cards[0].description.endsWith("…")).toBe(true);
    expect(r.columns[0].cards[0].link).toBe("https://a.b");
    const bad = await client.callTool({ name: "get_board", arguments: { board: "work", column: "Nope" } });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("c1 (Inbox), c2 (Later)");
  });

  it("column filter by id; separator cards flagged sep", async () => {
    const withSep = { columns: [{ id: "c1", title: "Inbox", cards: [] },
      { id: "id-5mrtvkk", title: "Bewerbungen", cards: [{ id: "s1", text: "# Interview" }, { id: "k9", text: "Job A" }] }] };
    mockFetch({ body: withSep });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_board", arguments: { board: "work", column: "id-5mrtvkk" } }));
    expect(r.columns).toEqual([{ id: "id-5mrtvkk", title: "Bewerbungen", count: 2,
      cards: [{ id: "s1", text: "# Interview", sep: true }, { id: "k9", text: "Job A" }] }]);
  });

  it("paging: limit / offset over all cards; next_offset + total while more remain", async () => {
    mockFetch({ body: BIG }, { body: BIG });
    const client = await createClient();
    const p1 = parse(await client.callTool({ name: "get_board", arguments: { board: "work", limit: 2 } }));
    expect(p1.columns.flatMap(c => (c.cards || []).map(x => x.id))).toEqual(["k1", "k3"]);
    expect(p1).toMatchObject({ next_offset: 2, total: 3 });
    const p2 = parse(await client.callTool({ name: "get_board", arguments: { board: "work", limit: 2, offset: 2 } }));
    expect(p2.columns.flatMap(c => (c.cards || []).map(x => x.id))).toEqual(["k4"]);
    expect(p2.columns[0].cards).toBeUndefined();   // no cards of this column on this page — empty list left out
    expect(p2.next_offset).toBeUndefined();
    expect(p2.columns[0].count).toBe(2);   // counts stay complete
  });

  it("a valid board name is used as is — no extra request", async () => {
    mockFetch({ body: BOARD });
    const client = await createClient();
    parse(await client.callTool({ name: "get_board", arguments: { board: "work" } }));
    expect(fetchMock().mock.calls.map(c => c[0])).toEqual([`${BASE}/api/work/board`]);
  });
});

describe("board names (resolveBoard)", () => {
  const LIST = [{ name: "work" }, { name: "my-board" }, { name: "old" }];

  it("display spellings resolve to the board name: case, spaces, underscores", async () => {
    for (const given of ["Work", " WORK ", "My Board", "my_board", "MY-BOARD"]) {
      mockFetch({ body: LIST }, { body: BOARD });
      const client = await createClient();
      parse(await client.callTool({ name: "get_board", arguments: { board: given } }));
      const urls = fetchMock().mock.calls.map(c => c[0]);
      expect(urls[0]).toBe(`${BASE}/api/boards`);
      expect(urls[1]).toMatch(given.toLowerCase().includes("work") ? `${BASE}/api/work/board` : `${BASE}/api/my-board/board`);
    }
  });

  it("unknown board → tool error with the board names, no board request", async () => {
    mockFetch({ body: LIST });
    const client = await createClient();
    const r = await client.callTool({ name: "get_board", arguments: { board: "Jobs" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('Unknown board "Jobs". Board names: work, my-board, old');
    expect(fetchMock().mock.calls).toHaveLength(1);
  });

  it("every tool with a board argument resolves it (search filter, notes, writes)", async () => {
    mockFetch({ body: LIST }, { body: BOARD });
    let client = await createClient();
    await client.callTool({ name: "search_cards", arguments: { board: "Work", query: "bug" } });
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/board`);

    mockFetch({ body: LIST }, { body: NOTES });
    client = await createClient();
    await client.callTool({ name: "get_notes", arguments: { board: "My Board" } });
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/my-board/notes?wait=1`);

    mockFetch({ body: LIST }, { body: { ok: true } });
    client = await createClient();
    await client.callTool({ name: "delete_card", arguments: { board: "WORK", card_id: "id-abc123" } });
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/card/id-abc123`);
  });

  it("resolveBoard: valid names untouched without a request; undefined stays undefined", async () => {
    const { resolveBoard } = createRequire(import.meta.url)("../../integrations/tools/index.js");
    const api = vi.fn();
    expect(await resolveBoard(api, "work")).toBe("work");
    expect(await resolveBoard(api, undefined)).toBeUndefined();
    expect(api).not.toHaveBeenCalled();
  });
});

describe("get_card", () => {
  it("all fields + column + attachments; unread kept; moves shortened; no internal flags; unknown → error", async () => {
    const b = { columns: [{ id: "c1", title: "Inbox", cards: [{ ...BIG.columns[0].cards[0], unread: true, duplicate: true,
      moves: [{ at: "2026-01-02T10:00:00Z", from: "A", to: "B" }, { at: "2026-01-03T10:00:00Z", from: "B", to: "C" }] }] }] };
    mockFetch({ body: b }, { body: [{ name: "cv.pdf", size: 12 }] }, { body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "k1" } }));
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/cards/attachments/k1`);
    expect(r).toMatchObject({ column: "Inbox", id: "k1", description: "x".repeat(400), link: "https://a.b", unread: true,
      attachments: [{ name: "cv.pdf", size: 12 }], moves: { count: 2, last: { to: "C" } } });
    expect(r.duplicate).toBeUndefined();
    expect((await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "nope" } })).isError).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(3);   // no attachments call for an unknown card
  });

  it("read cards are not marked unread; fields limits the answer (full moves on request, no attachments call)", async () => {
    mockFetch({ body: BIG }, { body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "k1", fields: ["moves", "text"] } }));
    expect(r).toEqual({ column: "Inbox", id: "k1", text: "Fix bug", moves: [{ at: "t", from: "A", to: "B" }], deeplink: "board/work#card:k1" });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    const d = parse(await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "k1", fields: ["description"] } }));
    expect(d.unread).toBeUndefined();
    // find = the phrase the deep link marks in the opened card
    mockFetch({ body: BIG });
    const f = parse(await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "k1", fields: ["text"], find: "bug fix" } }));
    expect(f.deeplink).toBe("board/work?find=bug+fix#card:k1");
  });
});

// Cards for the search filters
const SEARCH = {
  columns: [
    { id: "c1", title: "Inbox", cards: [
      { id: "s1", text: "Café meeting", priority: 1, unread: true, endDate: "2026-12-20", created: "2026-12-01", description: "Agenda with Müller" },
      { id: "s2", text: "# Section" },
      { id: "s3", text: "Write report", priority: 3, unread: false, endDate: "2026-12-10", created: "2026-12-05",
        description: "Long intro " + "y".repeat(60) + " then the cafe budget part and more text after it " + "z".repeat(100), moves: [{ at: "2026-12-15T08:00:00Z", from: "Later", to: "Inbox" }] },
      { id: "s4", text: "Old cafe", done: true, priority: 1, startDate: "2026-11-01" },
    ] },
    { id: "c2", title: "Later", cards: [{ id: "s5", text: "Plan trip", priority: 2, created: "2026-12-10" }] },
  ],
};
const ids = r => r.hits.map(h => h.id);

describe("search_cards", () => {
  it("non-archived boards; all words, case- and accent-insensitive; section headers skipped; brief hits", async () => {
    mockFetch({ body: BOARDS }, { body: SEARCH });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_cards", arguments: { query: "CAFE meeting" } }));
    expect(fetchMock().mock.calls.map(c => c[0])).toEqual([`${BASE}/api/boards`, `${BASE}/api/work/board`]);
    expect(r).toEqual({ hits: [{ board: "work", column: "Inbox", id: "s1", text: "Café meeting", p: 1, due: "2026-12-20", unread: true,
      deeplink: "board/work?find=CAFE+meeting#card:s1" }], total: 1 });
  });

  it("match full finds description with a snippet around the word; match title does not", async () => {
    mockFetch({ body: SEARCH }, { body: SEARCH });
    const client = await createClient();
    const full = parse(await client.callTool({ name: "search_cards", arguments: { query: "budget", board: "work" } }));
    expect(ids(full)).toEqual(["s3"]);
    expect(full.hits[0].snippet).toMatch(/^….*cafe budget part.*…$/);
    const title = parse(await client.callTool({ name: "search_cards", arguments: { query: "müller", board: "work", match: "title" } }));
    expect(title).toEqual({ total: 0 });   // empty hits list left out
  });

  it("status, priority list, unread", async () => {
    mockFetch({ body: SEARCH }, { body: SEARCH }, { body: SEARCH }, { body: SEARCH });
    const client = await createClient();
    const q = a => client.callTool({ name: "search_cards", arguments: { board: "work", ...a } }).then(parse);
    expect(ids(await q({ status: "done" }))).toEqual(["s4"]);
    expect(ids(await q({ priority: [1, 2] }))).toEqual(["s1", "s5"]);
    expect(ids(await q({ priority: [1], status: "all" }))).toEqual(["s1", "s4"]);
    expect(ids(await q({ unread: false }))).toEqual(["s3", "s5"]);
  });

  it("date range on due / start / created / moved", async () => {
    mockFetch(...Array(4).fill({ body: SEARCH }));
    const client = await createClient();
    const q = date => client.callTool({ name: "search_cards", arguments: { board: "work", status: "all", date } }).then(parse);
    expect(ids(await q({ field: "due", to: "2026-12-15" }))).toEqual(["s3"]);
    expect(ids(await q({ field: "start", from: "2026-11-01", to: "2026-11-01" }))).toEqual(["s4"]);
    expect(ids(await q({ field: "created", from: "2026-12-05" }))).toEqual(["s3", "s5"]);
    expect(ids(await q({ field: "moved", from: "2026-12-15" }))).toEqual(["s3"]);
  });

  it("has_attachments: one attachments call per board, count in the hits; no call without the filter", async () => {
    const att = [{ id: "s3", count: 2 }];
    mockFetch({ body: SEARCH }, { body: att }, { body: SEARCH }, { body: att }, { body: SEARCH });
    const client = await createClient();
    const yes = parse(await client.callTool({ name: "search_cards", arguments: { board: "work", has_attachments: true } }));
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/cards/attachments`);
    expect(yes.hits).toEqual([expect.objectContaining({ id: "s3", att: 2 })]);
    const no = parse(await client.callTool({ name: "search_cards", arguments: { board: "work", has_attachments: false } }));
    expect(ids(no)).toEqual(["s1", "s5"]);
    await client.callTool({ name: "search_cards", arguments: { board: "work", query: "x" } });
    expect(fetchMock()).toHaveBeenCalledTimes(5);
  });

  it("sort due / priority / created; paging with total + next_offset", async () => {
    mockFetch(...Array(5).fill({ body: SEARCH }));
    const client = await createClient();
    const q = a => client.callTool({ name: "search_cards", arguments: { board: "work", ...a } }).then(parse);
    expect(ids(await q({ sort: "due" }))).toEqual(["s3", "s1", "s5"]);
    expect(ids(await q({ sort: "priority" }))).toEqual(["s1", "s5", "s3"]);
    expect(ids(await q({ sort: "created" }))).toEqual(["s5", "s3", "s1"]);
    const p1 = await q({ limit: 2 });
    expect(p1).toMatchObject({ total: 3, next_offset: 2 });
    expect(ids(p1)).toEqual(["s1", "s3"]);
    const p2 = await q({ limit: 2, offset: 2 });
    expect(ids(p2)).toEqual(["s5"]);
    expect(p2.next_offset).toBeUndefined();
  });

  it("without query and filter → error, no request", async () => {
    mockFetch();
    const client = await createClient();
    expect((await client.callTool({ name: "search_cards", arguments: {} })).isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });
});

describe("get_card_attachments", () => {
  it("lists files; reads a text file paged; binary → type only; unknown name → error", async () => {
    const list = [{ name: "a.md", size: 10 }, { name: "b.pdf", size: 99 }];
    mockFetch(
      { body: list },
      { body: list }, { type: "text/markdown", text: "0123456789".repeat(30) },
      { body: list }, { type: "application/pdf" },
      { body: list },
    );
    const client = await createClient();
    const call = a => client.callTool({ name: "get_card_attachments", arguments: { board: "work", card_id: "k1", ...a } });
    expect(parse(await call({}))).toEqual({ attachments: list });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/cards/attachments/k1`);
    const t = parse(await call({ name: "a.md", max_chars: 100, offset: 100 }));
    expect(fetchMock().mock.calls[2][0]).toBe(`${BASE}/api/work/cards/attachments/k1/a.md`);
    expect(t).toMatchObject({ name: "a.md", total_chars: 300, next_offset: 200 });
    expect(t.content).toHaveLength(100);
    expect(parse(await call({ name: "b.pdf" }))).toEqual({ name: "b.pdf", size: 99, type: "application/pdf", binary: true,
      hint: expect.stringMatching(/download:true.*read_document/) });
    expect((await call({ name: "nope.txt" })).isError).toBe(true);
  });

  it("MCP-D1 download: the whole file goes to the workspace in one piece; the answer is only its path (no content, no base64)", async () => {
    const list = [{ name: "b.pdf", size: 3 }, { name: "p.png", size: 3 }];
    mockFetch({ body: list }, { type: "application/pdf", text: "abc" }, { body: list }, { type: "image/png", text: "PNG" });
    const client = await createClient();
    const call = a => client.callTool({ name: "get_card_attachments", arguments: { board: "work", card_id: "k1", download: true, ...a } });
    const pdf = await call({ name: "b.pdf" });
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/cards/attachments/k1/b.pdf`);
    expect(parse(pdf)).toEqual({ name: "b.pdf", size: 3, type: "application/pdf",
      path: "uploads/20261222-120000-b.pdf", link: "workspace:uploads/20261222-120000-b.pdf",
      next: 'Saved to your workspace. Read it now with read_document (path "uploads/20261222-120000-b.pdf").' });
    expect(pdf.content).toHaveLength(1);
    expect(pdf.content[0].text).not.toMatch(/YWJj/);
    expect(parse(await call({ name: "p.png" })).next).toMatch(/view_image/);
    expect(saved).toEqual([{ name: "b.pdf", data: "abc", type: "application/pdf" }, { name: "p.png", data: "PNG", type: "image/png" }]);
  });

  it("MCP-D2 download: without name → the list (nothing saved); workspace error → tool error; get_note_attachments too", async () => {
    const list = [{ name: "fail.pdf", size: 3 }, { name: "n.docx", size: 4 }];
    mockFetch({ body: list }, { body: list }, { type: "application/pdf", text: "abc" }, { body: list }, { type: "application/msword", text: "docx" });
    const client = await createClient();
    const card = a => client.callTool({ name: "get_card_attachments", arguments: { board: "work", card_id: "k1", download: true, ...a } });
    expect(parse(await card({}))).toEqual({ attachments: list });
    expect(saved).toEqual([]);
    const err = await card({ name: "fail.pdf" });
    expect(err.isError).toBe(true);
    expect(err.content[0].text).toMatch(/workspace failed/);
    const note = parse(await client.callTool({ name: "get_note_attachments", arguments: { board: "work", page_id: "n-1", name: "n.docx", download: true } }));
    expect(fetchMock().mock.calls[4][0]).toBe(`${BASE}/api/work/notes/attachments/n-1/n.docx`);
    expect(note).toMatchObject({ name: "n.docx", size: 4, path: "uploads/20261222-120000-n.docx" });
  });

  it("the base64 option is gone from the attachment read tools", async () => {
    const client = await createClient();
    const { tools } = await client.listTools();
    for (const n of ["get_card_attachments", "get_note_attachments"]) {
      const t = tools.find(x => x.name === n);
      expect(Object.keys(t.inputSchema.properties)).toContain("download");
      expect(Object.keys(t.inputSchema.properties)).not.toContain("base64");
    }
  });
});

describe("card / note attachment upload and delete", () => {
  it("add_card_attachment: text or base64 (exactly one), upload path; delete → ok", async () => {
    mockFetch({ body: { name: "n.txt", size: 2 } }, { body: { name: "x.bin", size: 3 } }, { body: { ok: true } });
    const client = await createClient();
    const add = a => client.callTool({ name: "add_card_attachment", arguments: { board: "work", card_id: "k1", link: false, ...a } });
    expect(parse(await add({ name: "n.txt", text: "hi" }))).toEqual({ name: "n.txt", size: 2 });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/cards/attachments/k1`);
    expect(parse(await add({ name: "x.bin", base64: "YWJj" }))).toEqual({ name: "x.bin", size: 3 });
    expect((await add({ name: "a.txt" })).isError).toBe(true);
    expect((await add({ name: "a.txt", text: "a", base64: "YQ==" })).isError).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    const del = await client.callTool({ name: "delete_card_attachment", arguments: { board: "work", card_id: "k1", name: "n.txt" } });
    expect(parse(del)).toEqual({ ok: true });
    expect(fetchMock().mock.calls[2][0]).toBe(`${BASE}/api/work/cards/attachments/k1/n.txt`);
    expect(fetchMock().mock.calls[2][1].method).toBe("DELETE");
  });

  it("add_card_attachment with url: the server fetches the file (name defaults to the file's, type forwarded); not combinable", async () => {
    mockFetch({ body: { name: "cat.png", size: 3 } });
    const client = await createClient();
    const add = a => client.callTool({ name: "add_card_attachment", arguments: { board: "work", card_id: "k1", link: false, ...a } });
    expect(parse(await add({ url: "workspace:images/cat.png" }))).toEqual({ name: "cat.png", size: 3 });
    const body = fetchMock().mock.calls[0][1].body;
    expect(body).toMatchObject({ name: "cat.png", type: "image/png" });
    expect(Buffer.from(body.buffer).toString()).toBe("IMG");
    expect((await add({ url: "workspace:a.png", text: "x" })).isError).toBe(true);
    expect((await add({ text: "x" })).isError).toBe(true);   // no name
    expect(fetchMock()).toHaveBeenCalledTimes(1);
  });

  it("add_note_attachment returns the WebDAV link; REST errors become tool errors; delete_note_attachment", async () => {
    mockFetch({ body: { name: "a.csv", size: 1, link: "_attachments/a.csv", etag: "e" } }, { status: 400, body: { error: "File type .exe is not allowed" } }, { body: { ok: true } });
    const client = await createClient();
    const add = a => client.callTool({ name: "add_note_attachment", arguments: { board: "work", page_id: "n-1", insert: false, ...a } });
    expect(parse(await add({ name: "a.csv", text: "x" }))).toEqual({ name: "a.csv", size: 1, link: "_attachments/a.csv" });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/notes/attachments/n-1`);
    expect((await add({ name: "a.exe", text: "x" })).isError).toBe(true);
    await client.callTool({ name: "delete_note_attachment", arguments: { board: "work", page_id: "n-1", name: "a.csv" } });
    expect(fetchMock().mock.calls[2][0]).toBe(`${BASE}/api/work/notes/attachments/n-1/a.csv`);
  });
});

describe("attachment upload links the file into the text (like drag & drop)", () => {
  it("MCP-L1 card: image above the list, other files in the `---` list; already linked → no write", async () => {
    const board = d => ({ body: { columns: [{ title: "A", cards: [{ id: "k1", text: "T", description: d }] }] } });
    mockFetch({ body: { name: "p.png", size: 3 } }, board("Text"), { body: { ok: true } },
              { body: { name: "a.pdf", size: 3 } }, board("Text\n\n---\n- [b.pdf](attachment:b.pdf)"), { body: { ok: true } },
              { body: { name: "b.pdf", size: 3 } }, board("Text\n\n---\n- [b.pdf](attachment:b.pdf)"));
    const client = await createClient();
    const add = a => client.callTool({ name: "add_card_attachment", arguments: { board: "work", card_id: "k1", text: "x", ...a } });
    expect(parse(await add({ name: "p.png" }))).toEqual({ name: "p.png", size: 3, linked: true });
    expect(JSON.parse(fetchMock().mock.calls[2][1].body).description).toBe("Text\n\n![p.png](attachment:p.png)");
    expect(fetchMock().mock.calls[2][1].method).toBe("PATCH");
    await add({ name: "a.pdf" });
    expect(JSON.parse(fetchMock().mock.calls[5][1].body).description).toBe("Text\n\n---\n- [b.pdf](attachment:b.pdf)\n- [a.pdf](attachment:a.pdf)");
    expect(parse(await add({ name: "b.pdf" })).linked).toBe(false);
    expect(fetchMock()).toHaveBeenCalledTimes(8);
  });

  it("MCP-L2 note (WebDAV): the returned link goes into the content; local notes use _attachments/<pageId>_<name>", async () => {
    mockFetch({ body: { name: "a.pdf", size: 1, link: "_attachments/a.pdf" } }, { body: { source: "webdav" } },
              { body: { content: "Hi" } }, { body: { ok: true } },
              { body: { name: "p.png", size: 1 } }, { body: { source: "db", items: [{ id: "n-1", type: "page", description: "Yo" }] } }, { body: { ok: true } });
    const client = await createClient();
    const add = a => client.callTool({ name: "add_note_attachment", arguments: { board: "work", page_id: "n-1", text: "x", ...a } });
    expect(parse(await add({ name: "a.pdf" })).linked).toBe(true);
    expect(JSON.parse(fetchMock().mock.calls[3][1].body).description).toBe("Hi\n\n---\n- [a.pdf](_attachments/a.pdf)");
    await add({ name: "p.png" });
    expect(JSON.parse(fetchMock().mock.calls[6][1].body).description).toBe("Yo\n\n![p.png](_attachments/n-1_p.png)");
  });
});

describe("add_card", () => {
  it("answers only the new card id (and duplicate flag)", async () => {
    mockFetch({ body: { added: 1, added_items: [{ id: "id-new", text: "T", description: "long…", unread: true }], duplicates: 0, duplicate_items: [] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "add_card", arguments: { board: "work", text: "T" } }));
    expect(r).toEqual({ ok: true, card_id: "id-new" });
  });

  it("posts card to the inbox endpoint", async () => {
    mockFetch({ body: { added: 1, duplicates: 0 } });
    const client = await createClient();
    await client.callTool({ name: "add_card", arguments: { board: "work", text: "New task" } });
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/inbox`);
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual([{ text: "New task" }]);
  });

  it("includes optional fields when provided", async () => {
    mockFetch({ body: { added: 1 } });
    const client = await createClient();
    await client.callTool({
      name: "add_card",
      arguments: { board: "work", text: "Task", description: "Details", priority: 1, color: "#10b981", link: "https://example.com" },
    });
    const body = JSON.parse(fetchMock().mock.calls[0][1].body);
    expect(body[0]).toMatchObject({ text: "Task", description: "Details", priority: 1, color: "#10b981", link: "https://example.com" });
  });
});

describe("move_card", () => {
  it("moves by card_id via the single-card endpoint", async () => {
    mockFetch({ body: { success: true, card: { id: "id-abc123", text: "Fix", moves: [] }, fromColumn: "Inbox", toColumn: "Done" } });
    const client = await createClient();
    const result = parse(await client.callTool({
      name: "move_card",
      arguments: { board: "work", card_id: "id-abc123", to_column: "Done", position: "bottom" },
    }));
    expect(result).toEqual({ ok: true, card_id: "id-abc123", from: "Inbox", to: "Done" });
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/card/id-abc123/move`);
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)).toEqual({ column: "Done", position: "bottom" });
  });

  it("under a separator, with dates, column by id — one move request; to_id returned", async () => {
    mockFetch({ body: { success: true, card: {}, fromColumn: "Inbox", toColumn: "Bewerbungen", toColumnId: "id-5mrtvkk" } });
    const client = await createClient();
    const result = parse(await client.callTool({
      name: "move_card",
      arguments: { board: "work", card_id: "k1", to_column: "id-5mrtvkk", under: "# Interview", start_date: "2026-12-18", end_date: "" },
    }));
    expect(result).toEqual({ ok: true, card_id: "k1", from: "Inbox", to: "Bewerbungen", to_id: "id-5mrtvkk" });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock().mock.calls[0][1].body))
      .toEqual({ column: "id-5mrtvkk", under: "# Interview", startDate: "2026-12-18", endDate: null });
  });

  it("under + position, under / dates without card_id, bad date → error, nothing sent", async () => {
    mockFetch();
    const client = await createClient();
    for (const args of [
      { card_id: "k1", to_column: "Done", under: "s1", position: "top" },
      { card_text: "Fix bug", to_column: "Done", under: "s1" },
      { card_text: "Fix bug", to_column: "Done", end_date: "2026-01-01" },
      { card_id: "k1", to_column: "Done", start_date: "18.12.2026" },
    ]) {
      const r = await client.callTool({ name: "move_card", arguments: { board: "work", ...args } });
      expect(r.isError).toBe(true);
    }
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("moves by card_text via move-to", async () => {
    mockFetch({ body: { success: true, moved: { id: "id-abc123", text: "Fix bug" }, toColumn: "Done" } });
    const client = await createClient();
    const result = parse(await client.callTool({
      name: "move_card",
      arguments: { board: "work", card_text: "Fix bug", to_column: "Done" },
    }));
    expect(result).toEqual({ ok: true, card_id: "id-abc123", to: "Done" });
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/move-to/Done`);
    expect(JSON.parse(opts.body)).toEqual({ "job-title": "Fix bug" });
  });

  it("returns error when card not found by text", async () => {
    mockFetch({ body: { success: false } });
    const client = await createClient();
    const result = await client.callTool({
      name: "move_card",
      arguments: { board: "work", card_text: "Ghost card", to_column: "Done" },
    });
    expect(result.isError).toBe(true);
  });

  it("returns error without card_id and card_text", async () => {
    mockFetch();
    const client = await createClient();
    const result = await client.callTool({ name: "move_card", arguments: { board: "work", to_column: "Done" } });
    expect(result.isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });
});

describe("update_card", () => {
  it("sends only the changed fields in one PATCH (no board read, no column write-back)", async () => {
    mockFetch({ body: { success: true, card: { id: "id-abc123", text: "Fixed bug", priority: 1, description: "long" }, column: "Inbox" } });
    const client = await createClient();
    const result = parse(await client.callTool({
      name: "update_card",
      arguments: { board: "work", card_id: "id-abc123", text: "Fixed bug", priority: 1 },
    }));
    expect(result).toEqual({ ok: true, card_id: "id-abc123", column: "Inbox" });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/card/id-abc123`);
    expect(opts.method).toBe("PATCH");
    expect(JSON.parse(opts.body)).toEqual({ text: "Fixed bug", priority: 1 });
  });

  it("unread:false marks the card as read (sent as false, not null)", async () => {
    mockFetch({ body: { success: true, card: { id: "k1" }, column: "Inbox" } });
    const client = await createClient();
    parse(await client.callTool({ name: "update_card", arguments: { board: "work", card_id: "k1", unread: false } }));
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ unread: false });
  });

  it("clears priority (0) and color / link (empty string) with null", async () => {
    mockFetch({ body: { success: true, card: {} } });
    const client = await createClient();
    await client.callTool({
      name: "update_card",
      arguments: { board: "work", card_id: "id-abc123", priority: 0, color: "", link: "", done: true },
    });
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ priority: null, color: null, link: null, done: true });
  });

  it("dates and append_description in one PATCH; \"\" clears a date", async () => {
    mockFetch({ body: { success: true, card: {}, column: "Inbox" } });
    const client = await createClient();
    parse(await client.callTool({ name: "update_card",
      arguments: { board: "work", card_id: "k1", start_date: "", end_date: "2027-01-31", append_description: "- 18.12. Absage" } }));
    expect(JSON.parse(fetchMock().mock.calls[0][1].body))
      .toEqual({ startDate: null, endDate: "2027-01-31", appendDescription: "- 18.12. Absage" });
  });

  it("description + append_description → error, nothing sent", async () => {
    mockFetch();
    const client = await createClient();
    const r = await client.callTool({ name: "update_card",
      arguments: { board: "work", card_id: "k1", description: "a", append_description: "b" } });
    expect(r.isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("returns error without fields", async () => {
    mockFetch();
    const client = await createClient();
    const result = await client.callTool({ name: "update_card", arguments: { board: "work", card_id: "id-abc123" } });
    expect(result.isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("returns error when card id not found", async () => {
    mockFetch({ status: 404, body: { error: "Card not found" } });
    const client = await createClient();
    const result = await client.callTool({
      name: "update_card",
      arguments: { board: "work", card_id: "id-nope", text: "x" },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Card not found");
  });
});

describe("delete_card", () => {
  it("deletes via the single-card endpoint", async () => {
    mockFetch({ body: { success: true, card: { id: "id-abc123" } } });
    const client = await createClient();
    const result = parse(await client.callTool({
      name: "delete_card",
      arguments: { board: "work", card_id: "id-abc123" },
    }));
    expect(result).toEqual({ ok: true });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/card/id-abc123`);
    expect(opts.method).toBe("DELETE");
  });

  it("returns error when card id not found", async () => {
    mockFetch({ status: 404, body: { error: "Card not found" } });
    const client = await createClient();
    const result = await client.callTool({
      name: "delete_card",
      arguments: { board: "work", card_id: "id-nope" },
    });
    expect(result.isError).toBe(true);
  });
});

describe("get_notes", () => {
  const WD_PAGE = { type: "page", id: "n-1", title: "Plan", description: "x", etag: "e2", be: "e2" };

  it("database board: notes from the database, not stale", async () => {
    mockFetch({ body: NOTES });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "get_notes", arguments: { board: "work" } }));
    expect(result).toEqual({ source: "database", stale: false, items: [{ page: "Ideas", id: "n-aaa" }] });   // tree only, no text
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/notes?wait=1`);
  });

  it("WebDAV board reachable: source webdav, not stale", async () => {
    mockFetch({ body: { schemaVersion: 2, source: "webdav", items: [WD_PAGE], revalidating: false, error: null } });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "get_notes", arguments: { board: "work" } }));
    expect(result).toEqual({ source: "webdav", stale: false, items: [{ page: "Plan", id: "n-1" }] });   // no etag / be / text
  });

  it("WebDAV board unreachable: database copy, marked stale with a warning", async () => {
    mockFetch({ body: { schemaVersion: 2, source: "webdav", items: [WD_PAGE], revalidating: false, error: "ECONNREFUSED" } });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "get_notes", arguments: { board: "work" } }));
    expect(result.source).toBe("database-copy");
    expect(result.stale).toBe(true);
    expect(result.warning).toMatch(/MAY BE OUTDATED/);
    expect(result.warning).toContain("ECONNREFUSED");
    expect(result.items).toEqual([{ page: "Plan", id: "n-1" }]);
  });

  it("WebDAV board still checking after the wait: marked stale", async () => {
    mockFetch({ body: { schemaVersion: 2, source: "webdav", items: [], revalidating: true, error: null } });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "get_notes", arguments: { board: "work" } }));
    expect(result.stale).toBe(true);
  });

  it("WebDAV board: lists pages whose text was not re-read yet", async () => {
    const old = { ...WD_PAGE, id: "n-2", title: "Old", etag: "e5", be: "e4" };
    mockFetch({ body: { schemaVersion: 2, source: "webdav", items: [{ type: "folder", id: "f-1", title: "F", children: [old] }, WD_PAGE] } });
    const client = await createClient();
    const result = parse(await client.callTool({ name: "get_notes", arguments: { board: "work" } }));
    expect(result.stale).toBe(false);
    expect(result.outdatedPages).toEqual(["Old"]);
  });
});

describe("auth header", () => {
  it("sends x-api-key on every request", async () => {
    mockFetch({ body: BOARDS });
    const client = await createClient();
    await client.callTool({ name: "list_boards", arguments: {} });
    expect(fetchMock().mock.calls[0][1].headers["x-api-key"]).toBe(KEY);
  });
});

describe("API error handling", () => {
  it("returns error when API responds with non-2xx", async () => {
    mockFetch({ status: 401, body: { error: "Unauthorized" } });
    const client = await createClient();
    const result = await client.callTool({ name: "list_boards", arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Unauthorized");
  });
});

// ---- notes: single pages and folders ----

const DB_TREE = {
  schemaVersion: 2,
  items: [
    { type: "folder", id: "f-1", title: "Projects", children: [
      { type: "page", id: "n-abc", title: "Plan", description: "# Plan", link: "https://x.y" },
    ] },
  ],
};

describe("get_note", () => {
  it("database board: page text from the tree", async () => {
    mockFetch({ body: DB_TREE });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_note", arguments: { board: "work", page_id: "n-abc" } }));
    expect(r).toMatchObject({ source: "database", stale: false, id: "n-abc", title: "Plan", content: "# Plan", link: "https://x.y" });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
  });

  it("database board: unknown page → error", async () => {
    mockFetch({ body: DB_TREE });
    const client = await createClient();
    const r = await client.callTool({ name: "get_note", arguments: { board: "work", page_id: "f-1" } });
    expect(r.isError).toBe(true);
  });

  it("WebDAV board: reads the file from the server; stale copy is marked", async () => {
    mockFetch(
      { body: { schemaVersion: 2, source: "webdav", items: [] } },
      { body: { id: "n-abc", title: "Plan", path: "Plan.md", content: "fresh", stale: true } },
    );
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_note", arguments: { board: "work", page_id: "n-abc" } }));
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/work/notes/pages/n-abc/content`);
    expect(r).toMatchObject({ source: "webdav", stale: true, content: "fresh" });
    expect(r.warning).toMatch(/MAY BE OUTDATED/);
  });
});

// Notes for search_notes: a DB board and a WebDAV board
const NOTES_DB = {
  schemaVersion: 2,
  items: [
    { type: "folder", id: "f-1", title: "Projekte", children: [
      { type: "page", id: "n-1", title: "Plan", description: "Budget für Q1", lastModified: "2026-12-10T09:00:00Z", hasAttachments: true },
      { type: "folder", id: "f-2", title: "Archiv", children: [
        { type: "page", id: "n-2", title: "Old plan", description: "nothing", lastModified: "2026-01-05T09:00:00Z", linkedCards: ["k1"] },
      ] },
    ] },
    { type: "page", id: "n-3", title: "Ideas", description: "plan a trip", lastModified: "2026-12-12T09:00:00Z" },
  ],
};
const NOTES_WD = { schemaVersion: 2, source: "webdav", error: "ETIMEDOUT", items: [
  { type: "page", id: "n-w1", title: "Plan B", lastModified: "2026-12-01T00:00:00Z" },
  { type: "page", id: "n-w2", title: "Unread file", lastModified: "2026-12-02T00:00:00Z" },   // text not indexed
] };

describe("search_notes", () => {
  it("all non-archived boards with ?wait=1; title + folder path + text; newest first; stale WebDAV board and unindexed pages reported", async () => {
    mockFetch({ body: BOARDS.concat({ name: "dav" }) }, { body: NOTES_DB }, { body: NOTES_WD });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_notes", arguments: { query: "plan" } }));
    expect(fetchMock().mock.calls.map(c => c[0])).toEqual([`${BASE}/api/boards`, `${BASE}/api/work/notes?wait=1`, `${BASE}/api/dav/notes?wait=1`]);
    expect(r.hits).toEqual([
      { board: "work", id: "n-3", title: "Ideas", modified: "2026-12-12", snippet: "plan a trip", deeplink: "board/work?find=plan#note:n-3" },
      { board: "work", id: "n-1", title: "Plan", path: "Projekte", modified: "2026-12-10", att: true, deeplink: "board/work?find=plan#note:n-1" },
      { board: "dav", id: "n-w1", title: "Plan B", modified: "2026-12-01", deeplink: "board/dav?find=plan#note:n-w1" },
      { board: "work", id: "n-2", title: "Old plan", path: "Projekte/Archiv", modified: "2026-01-05", deeplink: "board/work?find=plan#note:n-2" },
    ]);
    expect(r).toMatchObject({ total: 4, stale: ["dav"], unindexed: 1 });
    expect(r.warning).toMatch(/MAY BE OUTDATED/);
  });

  it("match title: folder names count, text does not; accents ignored", async () => {
    mockFetch({ body: NOTES_DB }, { body: NOTES_DB });
    const client = await createClient();
    const q = a => client.callTool({ name: "search_notes", arguments: { board: "work", ...a } }).then(parse);
    expect(ids(await q({ query: "projekte plan", match: "title" }))).toEqual(["n-1", "n-2"]);
    expect(ids(await q({ query: "budget fur" }))).toEqual(["n-1"]);
  });

  it("filters: folder_id with subfolders, date range, has_attachments, linked_card; sort title; paging", async () => {
    mockFetch(...Array(6).fill({ body: NOTES_DB }));
    const client = await createClient();
    const q = a => client.callTool({ name: "search_notes", arguments: { board: "work", ...a } }).then(parse);
    expect(ids(await q({ folder_id: "f-1" }))).toEqual(["n-1", "n-2"]);
    expect(ids(await q({ date: { from: "2026-12-01", to: "2026-12-11" } }))).toEqual(["n-1"]);
    expect(ids(await q({ has_attachments: false }))).toEqual(["n-3", "n-2"]);
    expect(ids(await q({ linked_card: "k1" }))).toEqual(["n-2"]);
    expect(ids(await q({ sort: "title" }))).toEqual(["n-3", "n-2", "n-1"]);
    expect(await q({ limit: 1, offset: 1 })).toMatchObject({ hits: [{ id: "n-1" }], total: 3, next_offset: 2 });
  });

  it("without query and filter → error, no request", async () => {
    mockFetch();
    const client = await createClient();
    expect((await client.callTool({ name: "search_notes", arguments: {} })).isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });
});

describe("get_note_attachments", () => {
  it("lists files with scope folder; reads a text file", async () => {
    const list = [{ name: "a.csv", size: 5, link: "_attachments/a.csv", scope: "page" }, { name: "b.txt", size: 3, scope: "folder" }];
    mockFetch({ body: list }, { body: list }, { type: "text/csv", text: "x,y\n1,2" });
    const client = await createClient();
    const call = a => client.callTool({ name: "get_note_attachments", arguments: { board: "work", page_id: "n-1", ...a } });
    expect(parse(await call({}))).toEqual({ attachments: [{ name: "a.csv", size: 5 }, { name: "b.txt", size: 3, scope: "folder" }] });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/notes/attachments/n-1`);
    expect(parse(await call({ name: "a.csv" }))).toEqual({ name: "a.csv", size: 5, type: "text/csv", total_chars: 7, content: "x,y\n1,2" });
  });

  it("isTextType: MIME type, or a generic type with a text extension", () => {
    expect(isTextType("text/markdown")).toBe(true);
    expect(isTextType("application/json")).toBe(true);
    expect(isTextType("application/octet-stream", "notes.md")).toBe(true);
    expect(isTextType("application/pdf", "x.md")).toBe(false);
    expect(isTextType("image/png", "a.png")).toBe(false);
  });
});

describe("note writes", () => {
  it("add_note: POST pages with a generated id, content as description, folder as parentId; short answer", async () => {
    mockFetch({ body: { ok: true, notes: DB_TREE, rev: "2" } });
    const client = await createClient();
    const r = parse(await client.callTool({
      name: "add_note", arguments: { board: "work", title: "Idea", content: "text", folder_id: "f-1" },
    }));
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/notes/pages`);
    expect(opts.method).toBe("POST");
    const body = JSON.parse(opts.body);
    expect(body.page.id).toMatch(/^n-[0-9a-f]{12}$/);
    expect(body).toMatchObject({ page: { title: "Idea", description: "text" }, parentId: "f-1" });
    expect(r).toEqual({ ok: true, page_id: body.page.id, title: "Idea" });
  });

  it("add_note on WebDAV: id from the server answer", async () => {
    mockFetch({ body: { ok: true, page: { id: "n-wd", wdPath: "Idea.md" } } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "add_note", arguments: { board: "work", title: "Idea" } }));
    expect(r.page_id).toBe("n-wd");
    expect(JSON.parse(fetchMock().mock.calls[0][1].body).parentId).toBeNull();
  });

  it("update_note: PATCH with title / description / link only", async () => {
    mockFetch({ body: { ok: true } });
    const client = await createClient();
    parse(await client.callTool({ name: "update_note", arguments: { board: "work", page_id: "n-abc", content: "new", link: "" } }));
    const [url, opts] = fetchMock().mock.calls[0];
    expect(url).toBe(`${BASE}/api/work/notes/pages/n-abc`);
    expect(opts.method).toBe("PATCH");
    expect(JSON.parse(opts.body)).toEqual({ description: "new", link: "" });
  });

  it("update_note without fields → error, no request", async () => {
    mockFetch();
    const client = await createClient();
    const r = await client.callTool({ name: "update_note", arguments: { board: "work", page_id: "n-abc" } });
    expect(r.isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("move_note: POST move with folderId (empty = top level)", async () => {
    mockFetch({ body: { ok: true } }, { body: { ok: true, id: "n-abc" } });
    const client = await createClient();
    await client.callTool({ name: "move_note", arguments: { board: "work", page_id: "n-abc", folder_id: "f-1" } });
    await client.callTool({ name: "move_note", arguments: { board: "work", page_id: "n-abc" } });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/work/notes/pages/n-abc/move`);
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ folderId: "f-1" });
    expect(JSON.parse(fetchMock().mock.calls[1][1].body)).toEqual({ folderId: "" });
  });

  it("delete_note / delete_folder: DELETE", async () => {
    mockFetch({ body: { ok: true, notes: DB_TREE } }, { body: { ok: true, notes: DB_TREE } });
    const client = await createClient();
    expect(parse(await client.callTool({ name: "delete_note", arguments: { board: "work", page_id: "n-abc" } }))).toEqual({ ok: true });
    expect(parse(await client.callTool({ name: "delete_folder", arguments: { board: "work", folder_id: "f-1" } }))).toEqual({ ok: true });
    expect(fetchMock().mock.calls.map(c => [c[1].method, c[0]])).toEqual([
      ["DELETE", `${BASE}/api/work/notes/pages/n-abc`],
      ["DELETE", `${BASE}/api/work/notes/folders/f-1`],
    ]);
  });

  it("add_folder: POST folders with a generated id", async () => {
    mockFetch({ body: { ok: true, id: "f-srv" } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "add_folder", arguments: { board: "work", title: "Archive", parent_id: "f-1" } }));
    const body = JSON.parse(fetchMock().mock.calls[0][1].body);
    expect(body.folder.id).toMatch(/^f-[0-9a-f]{12}$/);
    expect(body).toMatchObject({ folder: { title: "Archive" }, parentId: "f-1" });
    expect(r).toEqual({ ok: true, folder_id: "f-srv", title: "Archive" });
  });

  it("403 from a scoped key is passed on", async () => {
    mockFetch({ status: 403, body: { error: "API key not allowed: read-only key" } });
    const client = await createClient();
    const r = await client.callTool({ name: "delete_note", arguments: { board: "work", page_id: "n-abc" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("read-only key");
  });
});

// ---- weather ----

const WEATHER = {
  label: "Home",
  current: { time: "2026-12-18T09:00", temp: 3.2, code: 2, isDay: true },
  today:    { date: "2026-12-18", min: 1, max: 5, code: 61, precipMax: 80, sunrise: "2026-12-18T08:30", sunset: "2026-12-18T16:05" },
  tomorrow: { date: "2026-12-19", min: -1, max: 2, code: 71, precipMax: 40, sunrise: "x", sunset: "y" },
  days: [{ date: "2026-12-18", min: 1, max: 5, code: 61, precipMax: 80 }, { date: "2026-12-19", min: -1, max: 2, code: 0, precipMax: 0 }],
  hours: [
    { time: "2026-12-18T09:00", temp: 3, precip: 10, code: 3 },
    { time: "2026-12-18T10:00", temp: 4, precip: 60, code: 61 },
  ],
};

describe("get_weather", () => {
  it("summary: widget location, sky as text instead of codes, times HH:MM, next rainy hour", async () => {
    mockFetch({ body: WEATHER });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_weather", arguments: {} }));
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/today/weather`);
    expect(r).toEqual({
      location: "Home", time: "2026-12-18T09:00",
      now: { temp: 3.2, sky: "Partly cloudy" },
      today: { date: "2026-12-18", min: 1, max: 5, sky: "Rain", rain: 80, sunrise: "08:30", sunset: "16:05" },
      tomorrow: { date: "2026-12-19", min: -1, max: 2, sky: "Snow", rain: 40 },
      next_rain: { time: "10:00", rain: 60 },
    });
  });

  it("place / lat+lon as query; views hours and week", async () => {
    mockFetch({ body: WEATHER }, { body: WEATHER }, { body: WEATHER });
    const client = await createClient();
    const h = parse(await client.callTool({ name: "get_weather", arguments: { place: "Bad Tölz", view: "hours" } }));
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/today/weather?place=Bad+T%C3%B6lz`);
    expect(h.hours).toEqual([{ time: "09:00", temp: 3, rain: 10, sky: "Overcast" }, { time: "10:00", temp: 4, rain: 60, sky: "Rain" }]);
    expect(h.now).toBeUndefined();
    const w = parse(await client.callTool({ name: "get_weather", arguments: { lat: 53.5, lon: 10, view: "week" } }));
    expect(fetchMock().mock.calls[1][0]).toBe(`${BASE}/api/today/weather?lat=53.5&lon=10`);
    expect(w.days[1]).toEqual({ date: "2026-12-19", min: -1, max: 2, sky: "Clear", rain: 0 });
    expect((await client.callTool({ name: "get_weather", arguments: { lat: 1 } })).isError).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
  });
});

// ---- map ----

const HIT_A = { label: "Hamburg Hbf, Hamburg", lat: 53.553, lon: 10.006 };
const HIT_B = { label: "Bad Tölz, Bayern", lat: 47.76, lon: 11.56 };

describe("map tools", () => {
  it("find_place: hits with a Map widget link", async () => {
    mockFetch({ body: { results: [HIT_A] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "find_place", arguments: { query: "Hamburg Hbf", limit: 3 } }));
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/today/route/geocode?q=Hamburg+Hbf&limit=3`);
    expect(r.places[0]).toMatchObject({ label: HIT_A.label, lat: 53.553, lon: 10.006 });
    expect(r.places[0].link).toMatch(/^today#map=place&q=Hamburg\+Hbf%2C\+Hamburg&lat=53\.553&lon=10\.006$/);
  });

  it("get_route: names resolved (first hit, alternatives listed), no geometry, link to the route", async () => {
    mockFetch(
      { body: { results: [HIT_A, { label: "Hamburg Altona", lat: 53.55, lon: 9.93 }] } },
      { body: { results: [HIT_B] } },
      { body: { mode: "car", airKm: 600.2, km: 790.5, min: 435, geometry: { type: "LineString", coordinates: [[1, 2]] } } },
    );
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "Hamburg Hbf", to: "Bad Tölz" } }));
    expect(fetchMock().mock.calls[2][0]).toBe(`${BASE}/api/today/route?from=53.553%2C10.006&to=47.76%2C11.56&mode=car`);
    expect(r).toMatchObject({ mode: "car", km: 790.5, duration: "7 h 15 min", minutes: 435, air_km: 600.2 });
    expect(r.from.ambiguous).toEqual(["Hamburg Altona"]);
    expect(r.to.ambiguous).toBeUndefined();
    expect(r.geometry).toBeUndefined();
    const q = new URLSearchParams(r.link.split("#")[1]);
    expect([q.get("map"), q.get("from"), q.get("to"), q.get("mode")]).toEqual(["route", "53.553,10.006", "47.76,11.56", "car"]);
  });

  it("get_route: lat,lon without geocoding; transit connections with legs and depart", async () => {
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [{
      min: 25, transfers: 1, departure: "2026-12-22T08:00:00Z", arrival: "2026-12-22T08:25:00Z", km: 6,
      legs: [{ mode: "BUS", line: "X5", from: "A", to: "B", min: 10, km: 3, departure: "d", arrival: "a" }],
      geometry: { type: "FeatureCollection", features: [] },
    }] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "53.5,10", to: "53.6, 10.1", mode: "transit", depart: "2026-12-22T08:00:00Z" } }));
    expect(fetchMock()).toHaveBeenCalledTimes(2);   // the route + the push into the widget
    expect(fetchMock().mock.calls[0][0]).toContain("mode=transit&depart=2026-12-22T08%3A00%3A00Z");
    expect(r.connections[0]).toMatchObject({ duration: "25 min", transfers: 1 });
    expect(r.connections[0].legs[0]).toMatchObject({ mode: "BUS", line: "X5", minutes: 10 });
    expect(r.connections[0].geometry).toBeUndefined();
    // The link pins the time the connections were asked for, so the widget loads the same ones
    const q = new URLSearchParams(r.link.split("#")[1]);
    expect([q.get("mode"), q.get("depart"), q.get("conn")]).toEqual(["transit", "2026-12-22T08:00:00Z", null]);
  });

  it("get_route transit without depart: one fixed time (minute) for the request and the link; connection → conn", async () => {
    const it = n => ({ min: 20, transfers: 0, departure: "d", arrival: "a", km: 5, legs: [], n });
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [it(1), it(2)] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", connection: 2 } }));
    const used = new URL(fetchMock().mock.calls[0][0]).searchParams.get("depart");
    expect(used).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    const q = new URLSearchParams(r.link.split("#")[1]);
    expect([q.get("depart"), q.get("conn")]).toEqual([used, "1"]);
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [it(1)] } });
    expect((await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", connection: 3 } })).isError).toBe(true);
  });

  it("get_route: unknown place and out-of-range coordinates are errors", async () => {
    mockFetch({ body: { results: [] } });
    const client = await createClient();
    expect((await client.callTool({ name: "get_route", arguments: { from: "Nowhereville", to: "1,2" } })).isError).toBe(true);
    expect((await client.callTool({ name: "get_route", arguments: { from: "95,10", to: "1,2" } })).isError).toBe(true);
  });

  it("compare_modes: all four modes, a failing one marked unavailable; get_distance: air + car", async () => {
    const byMode = url => {
      const m = /mode=(\w+)/.exec(url)[1];
      if (m === "transit") return { ok: false, status: 404, body: { error: "No connection found" } };
      return { body: { mode: m, airKm: 10, km: m === "foot" ? 12 : 14, min: m === "foot" ? 150 : 20 } };
    };
    vi.stubGlobal("fetch", vi.fn(async url => {
      const r = byMode(String(url));
      return { ok: r.ok !== false, status: r.status || 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(r.body), json: async () => r.body };
    }));
    const client = await createClient();
    const r = parse(await client.callTool({ name: "compare_modes", arguments: { from: "1,2", to: "3,4" } }));
    expect(r.modes.map(m => m.mode)).toEqual(["car", "bike", "foot", "transit"]);
    expect(r.modes[2]).toMatchObject({ km: 12, duration: "2 h 30 min" });
    expect(r.modes[3].unavailable).toContain("No connection");
    const d = parse(await client.callTool({ name: "get_distance", arguments: { from: "1,2", to: "3,4" } }));
    expect(d).toMatchObject({ air_km: 10, car_km: 14, car_duration: "20 min" });
  });

  // Default: the result is also loaded into the open Map widget (POST /api/today/map/push with the same link), `shown` tells
  const pushes = () => fetchMock().mock.calls.filter(c => String(c[0]).endsWith("/api/today/map/push"));
  const pushedLink = i => JSON.parse(pushes()[i][1].body).link;

  it("the map tools load their result into the widget by default (same link as in the answer); show:false = link only", async () => {
    const route = { body: { mode: "car", airKm: 5, km: 6, min: 10 } };
    mockFetch({ body: { results: [HIT_A, HIT_B] } }, { body: { ok: true } });
    const client = await createClient();
    const f = parse(await client.callTool({ name: "find_place", arguments: { query: "Hamburg" } }));
    expect(f.shown).toBe(true);
    expect(pushes()).toHaveLength(1);
    expect(pushedLink(0)).toBe(f.places[0].link);   // the first hit
    mockFetch(route, { body: { ok: true } });
    const d = parse(await client.callTool({ name: "get_distance", arguments: { from: "1,2", to: "3,4" } }));
    expect([d.shown, pushedLink(0)]).toEqual([true, d.link]);
    mockFetch(route);
    const g = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", show: false } }));
    expect(g.link).toBeTruthy();
    expect(g.shown).toBeFalsy();
    expect(pushes()).toHaveLength(0);
    mockFetch({ body: { ok: true } });
    const o = parse(await client.callTool({ name: "open_in_map", arguments: { place: "Leiden" } }));
    expect([o.shown, pushedLink(0)]).toEqual([true, o.link]);
  });

  it("a push that fails (read-only key, rate limit) leaves the answer intact: link yes, shown no", async () => {
    mockFetch({ body: { mode: "car", airKm: 5, km: 6, min: 10 } }, { status: 403, body: { error: "read-only key" } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4" } }));
    expect(r.km).toBe(6);
    expect(r.link).toMatch(/^today#map=route/);
    expect(r.shown).toBeFalsy();
  });

  it("transit times for the user are local (not UTC) — door to door and the trains' own times apart; ISO only as `departure`", async () => {
    // Winter (UTC+1): the ICE leaves 06:30Z = 07:30; the itinerary starts with a walk at 06:24Z = 07:24 and ends with one at 10:26Z = 11:26
    const it = {
      min: 242, transfers: 0, departure: "2026-12-24T06:24:00Z", arrival: "2026-12-24T10:26:00Z", km: 500,
      legs: [
        { mode: "WALK", from: "Start", to: "München Hbf", min: 4, km: 0.3, departure: "2026-12-24T06:24:00Z", arrival: "2026-12-24T06:28:00Z" },
        { mode: "HIGHSPEED_RAIL", line: "ICE 1102", from: "München Hbf", to: "Berlin Hbf", min: 235, km: 500, departure: "2026-12-24T06:30:00Z", arrival: "2026-12-24T10:24:00Z" },
        { mode: "WALK", from: "Berlin Hbf", to: "Destination", min: 2, km: 0.1, departure: "2026-12-24T10:24:00Z", arrival: "2026-12-24T10:26:00Z" },
      ],
    };
    mockFetch({ body: { mode: "transit", airKm: 504, itineraries: [it] } }, { body: { ok: true } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-12-24T06:00:00Z" } }));
    const c = r.connections[0];
    expect(r.timezone).toBe("Europe/Berlin");
    expect([c.departure_local, c.arrival_local]).toEqual(["2026-12-24 07:24", "2026-12-24 11:26"]);   // as the map lists it
    expect([c.train_departs, c.train_arrives]).toEqual(["07:30", "11:24"]);                           // the ICE itself
    expect(c.departure).toBe("2026-12-24T06:24:00Z");                                                  // ISO for open_connections
    expect(c.legs.map(l => [l.departs, l.arrives])).toEqual([["07:24", "07:28"], ["07:30", "11:24"], ["11:24", "11:26"]]);
    expect(c.legs[1].departure).toBeUndefined();   // no UTC times on the legs
    // Summer (UTC+2)
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [{ ...it, departure: "2026-06-23T12:20:00Z", arrival: "2026-06-23T16:20:00Z",
      legs: [{ mode: "RAIL", line: "RE 1", from: "A", to: "B", min: 240, km: 5, departure: "2026-06-23T12:20:00Z", arrival: "2026-06-23T16:20:00Z" }] }] } }, { body: { ok: true } });
    const s = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-06-23T12:00:00Z" } }));
    expect([s.connections[0].departure_local, s.connections[0].train_arrives]).toEqual(["2026-06-23 14:20", "18:20"]);
  });

  it("a time without zone is local time (MAP_TZ, default Europe/Berlin), not the server's: winter +1 h, summer +2 h", async () => {
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [] } }, { body: { ok: true } }, { body: { mode: "transit", airKm: 5, itineraries: [] } }, { body: { ok: true } });
    const client = await createClient();
    await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-12-24T12:00" } });
    expect(new URL(fetchMock().mock.calls[0][0]).searchParams.get("depart")).toBe("2026-12-24T11:00:00Z");
    await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-06-23 12:00" } });
    expect(new URL(fetchMock().mock.calls[2][0]).searchParams.get("depart")).toBe("2026-06-23T10:00:00Z");
    // given with a zone: as is
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [] } }, { body: { ok: true } });
    await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-12-24T12:00:00+01:00" } });
    expect(new URL(fetchMock().mock.calls[0][0]).searchParams.get("depart")).toBe("2026-12-24T11:00:00Z");
    // open_connections: the same rule for the departures
    mockFetch({ body: { ok: true } });
    const o = parse(await client.callTool({ name: "open_connections", arguments: { from: "1,2", to: "3,4", departures: ["2026-12-24T07:24", "2026-12-24T13:21:00"] } }));
    expect(new URLSearchParams(o.link.split("#")[1]).get("sel")).toBe("2026-12-24T06:24:00Z,2026-12-24T12:21:00Z");
  });

  it("get_route transit: the pushed link is the one in the answer (fixed time)", async () => {
    mockFetch({ body: { mode: "transit", airKm: 5, itineraries: [{ min: 20, transfers: 0, departure: "d", arrival: "a", km: 5, legs: [] }] } }, { body: { ok: true } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_route", arguments: { from: "1,2", to: "3,4", mode: "transit", depart: "2026-06-23T12:20:00Z" } }));
    expect(pushedLink(0)).toBe(r.link);
    expect(new URLSearchParams(r.link.split("#")[1]).get("depart")).toBe("2026-06-23T12:20:00Z");
    expect(r.bahn_link).toBeUndefined();
    expect(TOOL_RIGHTS.get_bahn_link).toBeUndefined();   // no bahn.de links
  });

  it("show_in_map: posts the link's map part to the server (also from a full URL); other links are refused; needs read-write", async () => {
    mockFetch({ body: { ok: true, id: 1 } }, { body: { ok: true, id: 2 } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "show_in_map", arguments: { link: "today#map=place&q=Leiden" } }));
    expect(r.shown).toBe(true);
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/today/map/push`);
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ link: "today#map=place&q=Leiden" });
    await client.callTool({ name: "show_in_map", arguments: { link: "https://kanban.example/app/today#map=route&from=1,2&to=3,4" } });
    expect(JSON.parse(fetchMock().mock.calls[1][1].body)).toEqual({ link: "today#map=route&from=1,2&to=3,4" });
    expect((await client.callTool({ name: "show_in_map", arguments: { link: "today#card:id-1" } })).isError).toBe(true);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(TOOL_RIGHTS.show_in_map).toEqual(["map", true]);
    expect(toolAllowed("show_in_map", { scopes: ["map"], access: "read" })).toBe(false);
    expect(toolAllowed("show_in_map", { scopes: ["map"], access: "readwrite" })).toBe(true);
  });

  it("open_connections: the selected departures (any request) in one link; coordinates resolved, no routing request", async () => {
    mockFetch({ body: { results: [{ label: "München Hbf", lat: 48.14, lon: 11.56 }] } }, { body: { results: [{ label: "Leiden Centraal", lat: 52.166, lon: 4.481 }] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "open_connections", arguments: {
      from: "München Hbf", to: "Leiden", departures: ["2026-06-23T14:20:00+02:00", "2026-06-23T10:51:00+02:00", "2026-06-23T14:20:00+02:00"] } }));
    expect(fetchMock().mock.calls.filter(c => /\/today\/route\?/.test(String(c[0])))).toHaveLength(0);   // no routing request
    expect(fetchMock()).toHaveBeenCalledTimes(3);   // two geocodes + the push into the widget
    expect(pushedLink(0)).toBe(r.link);
    expect(r.connections).toBe(2);   // duplicate dropped
    const q = new URLSearchParams(r.link.split("#")[1]);
    expect([q.get("map"), q.get("mode"), q.get("from"), q.get("to"), q.get("sel")])
      .toEqual(["route", "transit", "48.14,11.56", "52.166,4.481", "2026-06-23T12:20:00Z,2026-06-23T08:51:00Z"]);
    expect((await client.callTool({ name: "open_connections", arguments: { from: "1,2", to: "3,4", departures: ["soon"] } })).isError).toBe(true);
    expect((await client.callTool({ name: "open_connections", arguments: { from: "1,2", to: "3,4", departures: [] } })).isError).toBe(true);
  });

  it("open_in_map: link from texts without any request; place or from + to", async () => {
    mockFetch();
    const client = await createClient();
    const p = parse(await client.callTool({ name: "open_in_map", arguments: { place: "Marienplatz München" } }));
    expect(p.link).toBe("today#map=place&q=Marienplatz+M%C3%BCnchen");
    const r = parse(await client.callTool({ name: "open_in_map", arguments: { from: "Hamburg Hbf", to: "48.1,11.5", mode: "transit" } }));
    const q = new URLSearchParams(r.link.split("#")[1]);
    expect([q.get("map"), q.get("from"), q.get("to"), q.get("mode")]).toEqual(["route", "Hamburg Hbf", "48.1,11.5", "transit"]);
    expect((await client.callTool({ name: "open_in_map", arguments: { from: "A1" } })).isError).toBe(true);
    expect((await client.callTool({ name: "open_in_map", arguments: { place: "xx", from: "a1", to: "b1" } })).isError).toBe(true);
    expect(fetchMock().mock.calls.every(c => String(c[0]).endsWith("/api/today/map/push"))).toBe(true);   // only pushes, no lookups
    expect(pushes()).toHaveLength(2);   // the two valid calls
  });

  it("map tools need the map scope, are read-only", () => {
    for (const n of ["find_place", "get_route", "compare_modes", "get_distance", "open_in_map", "open_connections"]) {
      expect(TOOL_RIGHTS[n]).toEqual(["map", false]);
      expect(toolAllowed(n, { scopes: ["weather"], access: "readwrite" })).toBe(false);
      expect(toolAllowed(n, { scopes: ["map"], access: "read" })).toBe(true);
    }
  });
});

// ---- stickies ----

const STICKIES = {
  categories: [{ id: "note", label: "Note" }, { id: "quote", label: "Quote" }],
  items: [
    { id: "s-000000000001", text: "Buy café beans", category: "note", color: "#fde68a", created: "2026-12-01T10:00:00Z", updated: "2026-12-10T10:00:00Z", pos: 5 },
    { id: "s-000000000002", text: "Q".repeat(400), source: "Seneca", category: "quote", created: "2026-12-05T10:00:00Z", updated: "2026-12-06T10:00:00Z", pos: 1 },
    { id: "s-000000000003", text: "Call mum", created: "2026-12-07T10:00:00Z", updated: "2026-12-15T10:00:00Z" },
  ],
};

describe("get_stickies", () => {
  it("newest first, text shortened, no colour, categories on the first page", async () => {
    mockFetch({ body: STICKIES });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_stickies", arguments: {} }));
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/stickies`);
    expect(ids(r)).toEqual(["s-000000000003", "s-000000000001", "s-000000000002"]);
    expect(r.hits[0]).toEqual({ id: "s-000000000003", text: "Call mum", category: "note", updated: "2026-12-15" });
    expect(r.hits[2].text).toHaveLength(301);
    expect(r.hits[2].source).toBe("Seneca");
    expect(r.categories).toEqual(STICKIES.categories);
    expect(r.total).toBe(3);
  });

  it("query (accents, source), category, updated range, sort order, full, paging", async () => {
    mockFetch(...Array(6).fill({ body: STICKIES }));
    const client = await createClient();
    const q = a => client.callTool({ name: "get_stickies", arguments: a }).then(parse);
    expect(ids(await q({ query: "CAFE" }))).toEqual(["s-000000000001"]);
    expect(ids(await q({ query: "seneca" }))).toEqual(["s-000000000002"]);
    expect(ids(await q({ category: "note" }))).toEqual(["s-000000000003", "s-000000000001"]);
    expect(ids(await q({ updated: { from: "2026-12-06", to: "2026-12-10" } }))).toEqual(["s-000000000001", "s-000000000002"]);
    const o = await q({ sort: "order", full: true });
    expect(ids(o)).toEqual(["s-000000000003", "s-000000000002", "s-000000000001"]);   // no pos → -created (before all)
    expect(o.hits[1].text).toHaveLength(400);
    const p2 = await q({ limit: 1, offset: 1 });
    expect(p2).toMatchObject({ total: 3, next_offset: 2 });
    expect(p2.categories).toBeUndefined();
  });
});

describe("sticky writes", () => {
  it("add_sticky: POST with the given fields only; answers the new id", async () => {
    mockFetch({ status: 201, body: { item: { id: "s-00000000000a", text: "x" } } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "add_sticky", arguments: { text: "x", category: "quote" } }));
    const [url, opts] = fetchMock().mock.calls[0];
    expect([opts.method, url]).toEqual(["POST", `${BASE}/api/stickies`]);
    expect(JSON.parse(opts.body)).toEqual({ text: "x", category: "quote" });
    expect(r).toEqual({ ok: true, sticky_id: "s-00000000000a" });
  });

  it("update_sticky: PUT changed fields; without fields → error, no request; delete_sticky: DELETE", async () => {
    mockFetch({ body: { item: {} } }, { body: { ok: true } });
    const client = await createClient();
    expect((await client.callTool({ name: "update_sticky", arguments: { sticky_id: "s-000000000001" } })).isError).toBe(true);
    expect(fetchMock()).not.toHaveBeenCalled();
    parse(await client.callTool({ name: "update_sticky", arguments: { sticky_id: "s-000000000001", source: "", color: "#86efac" } }));
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ source: "", color: "#86efac" });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/stickies/s-000000000001`);
    expect(parse(await client.callTool({ name: "delete_sticky", arguments: { sticky_id: "s-000000000001" } }))).toEqual({ ok: true });
    expect(fetchMock().mock.calls[1][1].method).toBe("DELETE");
  });

  it("unknown category: the route's 400 is passed on", async () => {
    mockFetch({ status: 400, body: { error: "Unknown category" } });
    const client = await createClient();
    const r = await client.callTool({ name: "add_sticky", arguments: { text: "x", category: "nope" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Unknown category");
  });
});

describe("mail tools", () => {
  it("list_mail_accounts: ids and labels from /dashboard/accounts", async () => {
    mockFetch({ body: { mail: [{ id: "m1", label: "Work" }], calendar: [] } });
    const client = await createClient();
    expect(parse(await client.callTool({ name: "list_mail_accounts", arguments: {} }))).toEqual({ accounts: [{ id: "m1", label: "Work" }] });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/dashboard/accounts`);
  });

  it("search_mail: query string, brief hits, next_page", async () => {
    mockFetch({ body: { total: 120, page: 0, pageSize: 50, messages: [{ id: "7", subject: "Hi", from: "a", to: "b", date: "d", unread: true, size: 5 }] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_mail", arguments: { account: "m1", q: "rent", folder: "Archive/2026" } }));
    const url = new URL(fetchMock().mock.calls[0][0]);
    expect(url.pathname).toBe("/api/dashboard/mail/m1/messages");
    expect(Object.fromEntries(url.searchParams)).toEqual({ folder: "Archive/2026", q: "rent", page: "0" });
    expect(r.messages).toEqual([{ uid: "7", subject: "Hi", from: "a", to: "b", date: "d", unread: true }]);   // no Message-ID → no link
    expect(r.next_page).toBe(1);
  });

  it("search_mail / get_mail: deep link to the mail view (?mail=&folder=&mid=)", async () => {
    mockFetch({ body: { total: 1, page: 0, messages: [{ id: "7", subject: "Hi", messageId: "<a@b>" }] } }, { body: { id: "7", messageId: "<a@b>", body: "x" } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_mail", arguments: { account: "m 1", folder: "Archive" } }));
    const want = "today?mail=m+1&folder=Archive&mid=%3Ca%40b%3E";
    expect(r.messages[0].link).toBe(want);
    expect(parse(await client.callTool({ name: "get_mail", arguments: { account: "m 1", uid: "7", folder: "Archive" } })).link).toBe(want);
  });

  it("get_mail: body limited by body_chars", async () => {
    mockFetch({ body: { id: "7", subject: "S", from: "a", body: "x".repeat(500), attachments: [{ name: "a.pdf", part: "2", type: "application/pdf", size: 9 }] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_mail", arguments: { account: "m1", uid: "7", body_chars: 100 } }));
    expect(r.body).toHaveLength(100);
    expect(r.total_chars).toBe(500);
    expect(r.attachments).toEqual([{ name: "a.pdf", type: "application/pdf", size: 9 }]);
  });

  it("mark_mail / move_mail / delete_mail: PATCH / POST move / DELETE on the message", async () => {
    mockFetch({ body: { ok: true } }, { body: { ok: true } }, { body: { ok: true } });
    const client = await createClient();
    await client.callTool({ name: "mark_mail", arguments: { account: "m1", uid: "7,8", seen: true, flag: null } });
    await client.callTool({ name: "move_mail", arguments: { account: "m1", uid: "7", to_folder: "Archive" } });
    await client.callTool({ name: "delete_mail", arguments: { account: "m1", uid: "7", folder: "INBOX" } });
    const [a, b, c] = fetchMock().mock.calls;
    expect([a[1].method, a[0], JSON.parse(a[1].body)]).toEqual(["PATCH", `${BASE}/api/dashboard/mail/m1/message/7,8`, { seen: true, flag: null }]);
    expect([b[1].method, b[0], JSON.parse(b[1].body)]).toEqual(["POST", `${BASE}/api/dashboard/mail/m1/message/7/move`, { folder: "Archive" }]);
    expect([c[1].method, c[0]]).toEqual(["DELETE", `${BASE}/api/dashboard/mail/m1/message/7?folder=INBOX`]);
  });

  it("create_mail_draft: multipart payload to /draft, camelCase fields; there is no send tool", async () => {
    mockFetch({ body: { ok: true, uid: "3", folder: "Drafts", attachments: [] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "create_mail_draft", arguments: { account: "m1", to: "x@y.z", text: "Hi", in_reply_to: "<a@b>", reply_uid: "7" } }));
    const [url, opts] = fetchMock().mock.calls[0];
    expect([opts.method, url]).toEqual(["POST", `${BASE}/api/dashboard/mail/m1/draft`]);
    expect(opts.body.payload).toEqual({ to: "x@y.z", text: "Hi", inReplyTo: "<a@b>", replyUid: "7" });
    expect(r).toEqual({ ok: true, uid: "3", folder: "Drafts" });
    expect(Object.keys(TOOL_RIGHTS).filter(n => /send/.test(n))).toEqual([]);
  });
});

describe("calendar tools", () => {
  it("get_calendar_events: range query, brief events; from without to → error", async () => {
    mockFetch({ body: { type: "caldav", events: [{ uid: "u1", title: "Dentist", start: "2026-12-22T09:00", end: "2026-12-22T10:00", allDay: false, description: "long", rrule: "FREQ=YEARLY" }] } });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_calendar_events", arguments: { account: "c1", from: "2026-12-21", to: "2026-12-28" } }));
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/dashboard/calendar/c1?from=2026-12-21&to=2026-12-28`);
    expect(r.events).toEqual([{ uid: "u1", title: "Dentist", start: "2026-12-22T09:00", end: "2026-12-22T10:00", recurring: true, link: "today?cal=week&date=2026-12-22&event=u1&acc=c1" }]);
    expect((await client.callTool({ name: "get_calendar_events", arguments: { account: "c1", from: "2026-12-21" } })).isError).toBe(true);
  });

  it("create_event / update_event / delete_event: bodies and URLs (allDay mapped, occurrence delete via query)", async () => {
    mockFetch({ body: { ok: true, uid: "n1" } }, { body: { ok: true } }, { body: { ok: true } });
    const client = await createClient();
    await client.callTool({ name: "create_event", arguments: { account: "c1", title: "T", start: "2026-12-24", end: "2026-12-24", all_day: true } });
    await client.callTool({ name: "update_event", arguments: { account: "c1", uid: "u 1", title: "T2", start: "a", end: "b", edit_scope: "series" } });
    await client.callTool({ name: "delete_event", arguments: { account: "c1", uid: "u1", edit_scope: "occurrence", occurrence_date: "2026-12-30" } });
    const [a, b, c] = fetchMock().mock.calls;
    expect([a[1].method, a[0], JSON.parse(a[1].body)]).toEqual(["POST", `${BASE}/api/dashboard/calendar/c1/events`, { title: "T", start: "2026-12-24", end: "2026-12-24", allDay: true }]);
    expect([b[1].method, b[0], JSON.parse(b[1].body).editScope]).toEqual(["PUT", `${BASE}/api/dashboard/calendar/c1/event/u%201`, "series"]);
    expect([c[1].method, c[0]]).toEqual(["DELETE", `${BASE}/api/dashboard/calendar/c1/event/u1?editScope=occurrence&occurrenceDate=2026-12-30`]);
  });

  it("read-only calendar key → list_calendars, get_calendar_events, get_calendar_event only; mail key → no calendar tools", async () => {
    const names = async perms => (await (await createClient(perms)).listTools()).tools.map(t => t.name).sort();
    expect(await names({ type: "scoped", access: "read", scopes: ["calendar"] })).toEqual(["get_calendar_event", "get_calendar_events", "list_calendars"]);
    expect((await names({ type: "scoped", access: "readwrite", scopes: ["mail"] })).some(n => /event|calendars/.test(n))).toBe(false);
  });
});

// ---- tools offered per key permissions ----

describe("tools per key permissions", () => {
  const names = async perms => (await (await createClient(perms)).listTools()).tools.map(t => t.name).sort();

  it("unknown permissions (key-info failed) → every tool", async () => {
    expect(await names(null)).toEqual(Object.keys(TOOL_RIGHTS).sort());
  });

  it("read-only cards key → list_boards and the card read tools only", async () => {
    expect(await names({ type: "scoped", access: "read", scopes: ["cards"] })).toEqual(["get_board", "get_card", "get_card_attachments", "list_boards", "search_cards"]);
  });

  it("read-write notes key → list_boards and all note tools, no card tools", async () => {
    const n = await names({ type: "scoped", access: "readwrite", scopes: ["notes"] });
    expect(n).toEqual(["add_folder", "add_note", "add_note_attachment", "delete_folder", "delete_note", "delete_note_attachment",
      "get_note", "get_note_attachments", "get_notes", "list_boards", "move_note", "search_notes", "update_note"]);
  });

  it("initialize carries the token-saving instructions", async () => {
    const client = await createClient();
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS).toMatch(/search_cards.*search_notes/);
  });

  it("stickies read-write + weather key → sticky tools and get_weather; no list_boards (not tied to boards)", async () => {
    expect(await names({ type: "scoped", access: "readwrite", scopes: ["stickies", "weather"] }))
      .toEqual(["add_sticky", "delete_sticky", "get_stickies", "get_weather", "update_sticky"]);
    expect(await names({ type: "scoped", access: "read", scopes: ["stickies"] })).toEqual(["get_stickies"]);
  });

  it("toolAllowed", () => {
    expect(toolAllowed("add_card", { access: "read", scopes: ["cards"] })).toBe(false);
    expect(toolAllowed("get_note", { access: "read", scopes: ["notes"] })).toBe(true);
  });
});
