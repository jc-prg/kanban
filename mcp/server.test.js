import { describe, it, expect, vi, afterEach } from "vitest";
import { Client }           from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, toolAllowed, fetchPermissions, TOOL_RIGHTS } from "./server.js";

const BASE = "http://localhost:3000";
const KEY  = "test-key";

// ---- Helpers ----

function mockFetch(...responses) {
  let i = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    const { status = 200, body } = responses[i++] || { body: {} };
    return { ok: status < 400, status, json: async () => body };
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

afterEach(() => vi.unstubAllGlobals());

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
    expect(bad.content[0].text).toContain("Inbox, Later");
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

  it("URL-encodes board name", async () => {
    mockFetch({ body: BOARD });
    const client = await createClient();
    await client.callTool({ name: "get_board", arguments: { board: "my board" } });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/my%20board/board`);
  });
});

describe("get_card", () => {
  it("all fields of one card + its column, without internal flags; unknown → error", async () => {
    mockFetch({ body: BIG }, { body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "k1" } }));
    expect(r).toMatchObject({ column: "Inbox", id: "k1", description: "x".repeat(400), link: "https://a.b", moves: [{ from: "A" }] });
    expect(r.unread).toBeUndefined();
    expect((await client.callTool({ name: "get_card", arguments: { board: "work", card_id: "nope" } })).isError).toBe(true);
  });
});

describe("search_cards", () => {
  it("searches the non-archived boards in title / description / link; hits brief with snippet", async () => {
    const other = { columns: [{ id: "x", title: "Todo", cards: [{ id: "o1", text: "Bug in docs", priority: 1 }] }] };
    mockFetch({ body: BOARDS }, { body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_cards", arguments: { query: "SHORT" } }));
    expect(fetchMock().mock.calls.map(c => c[0])).toEqual([`${BASE}/api/boards`, `${BASE}/api/work/board`]);
    expect(r.hits).toEqual([{ board: "work", column: "Inbox", id: "k3", text: "Write docs", snippet: "short…" }]);

    mockFetch({ body: BIG });
    const done = parse(await client.callTool({ name: "search_cards", arguments: { query: "thing", board: "work", include_done: true } }));
    expect(done.hits.map(h => h.id)).toEqual(["k2"]);

    mockFetch({ body: other });
    const lim = parse(await client.callTool({ name: "search_cards", arguments: { query: "bug", board: "other", priority: 1, limit: 1 } }));
    expect(lim.hits.map(h => h.id)).toEqual(["o1"]);
  });

  it("limit reached → more: true", async () => {
    mockFetch({ body: BIG });
    const client = await createClient();
    const r = parse(await client.callTool({ name: "search_cards", arguments: { query: "i", board: "work", limit: 1 } }));
    expect(r.hits).toHaveLength(1);
    expect(r.more).toBe(true);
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

  it("clears priority (0) and color / link (empty string) with null", async () => {
    mockFetch({ body: { success: true, card: {} } });
    const client = await createClient();
    await client.callTool({
      name: "update_card",
      arguments: { board: "work", card_id: "id-abc123", priority: 0, color: "", link: "", done: true },
    });
    expect(JSON.parse(fetchMock().mock.calls[0][1].body)).toEqual({ priority: null, color: null, link: null, done: true });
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

// ---- tools offered per key permissions ----

describe("tools per key permissions", () => {
  const names = async perms => (await (await createClient(perms)).listTools()).tools.map(t => t.name).sort();

  it("unknown permissions (key-info failed) → every tool", async () => {
    expect(await names(null)).toEqual(Object.keys(TOOL_RIGHTS).sort());
  });

  it("read-only cards key → list_boards and the card read tools only", async () => {
    expect(await names({ type: "scoped", access: "read", scopes: ["cards"] })).toEqual(["get_board", "get_card", "list_boards", "search_cards"]);
  });

  it("read-write notes key → list_boards and all note tools, no card tools", async () => {
    const n = await names({ type: "scoped", access: "readwrite", scopes: ["notes"] });
    expect(n).toEqual(["add_folder", "add_note", "delete_folder", "delete_note", "get_note", "get_notes", "list_boards", "move_note", "update_note"]);
  });

  it("toolAllowed / fetchPermissions", async () => {
    expect(toolAllowed("add_card", { access: "read", scopes: ["cards"] })).toBe(false);
    expect(toolAllowed("get_note", { access: "read", scopes: ["notes"] })).toBe(true);
    mockFetch({ body: { type: "env", access: "readwrite", scopes: ["cards", "notes"] } });
    expect(await fetchPermissions(BASE, KEY)).toMatchObject({ type: "env" });
    expect(fetchMock().mock.calls[0][0]).toBe(`${BASE}/api/auth/key-info`);
    mockFetch({ status: 401, body: { error: "Unauthorized" } });
    expect(await fetchPermissions(BASE, KEY)).toBeNull();
  });
});
