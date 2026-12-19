// backend/url-fetch.js — guarded download for the MCP attachment tools (`url`): SSRF guard, workspace: shorthand,
// size cap, redirects. A real local HTTP server plays the file source (allowed through MCP_ATTACH_URL_HOSTS).
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createRequire } from "node:module";
import http from "node:http";

const { fetchFileByUrl, isPrivateIp, resolveUrl } = createRequire(import.meta.url)("../../backend/url-fetch.js");

let server, port, seen;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen = { url: req.url, key: req.headers["x-api-key"] };
    if (req.url.startsWith("/redirect")) { res.writeHead(302, { Location: "http://example.com/" }); return res.end(); }
    if (req.url.startsWith("/missing")) { res.writeHead(404); return res.end(); }
    if (req.url.startsWith("/big")) { res.writeHead(200, { "Content-Type": "application/octet-stream" }); return res.end(Buffer.alloc(2048)); }
    if (req.url.startsWith("/api/chat/file")) {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Disposition": 'attachment; filename="file"' });
      return res.end(Buffer.from("PNGDATA"));
    }
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("hello");
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});
afterAll(() => server.close());
afterEach(() => { delete process.env.MCP_ATTACH_URL_HOSTS; delete process.env.CHATBOT_URL; delete process.env.CHATBOT_API_KEY; });

describe("isPrivateIp", () => {
  it("loopback, private, link-local, metadata, IPv6 local and mapped addresses are private; public ones are not", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "nonsense"])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
});

describe("resolveUrl", () => {
  it("workspace:<path> → the chat bot's file route; other values unchanged; without CHATBOT_URL an error", () => {
    expect(() => resolveUrl("workspace:images/a.png")).toThrow(/CHATBOT_URL/);
    process.env.CHATBOT_URL = "http://chatbot:3032/";
    expect(resolveUrl("workspace:images/a b.png")).toBe("http://chatbot:3032/api/chat/file?path=images%2Fa%20b.png");
    expect(resolveUrl(" https://x.test/a.png ")).toBe("https://x.test/a.png");
  });
});

describe("fetchFileByUrl", () => {
  const url = p => `http://127.0.0.1:${port}${p}`;

  it("private host not on the allow list → refused (SSRF guard)", async () => {
    await expect(fetchFileByUrl(url("/a.txt"))).rejects.toThrow(/not allowed/);
  });

  it("a host name resolving to a private address is refused at connect time too", async () => {
    await expect(fetchFileByUrl(`http://localhost:${port}/a.txt`)).rejects.toThrow(/not allowed/);
  });

  it("non-http(s) and invalid URLs → refused", async () => {
    await expect(fetchFileByUrl("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(fetchFileByUrl("not a url")).rejects.toThrow(/Invalid URL/);
  });

  it("allow-listed host: body, type and name from the URL path", async () => {
    process.env.MCP_ATTACH_URL_HOSTS = "127.0.0.1";
    const f = await fetchFileByUrl(url("/dir/note.txt"));
    expect(f).toMatchObject({ type: "text/plain", name: "note.txt" });
    expect(f.buffer.toString()).toBe("hello");
  });

  it("workspace: goes to CHATBOT_URL with CHATBOT_API_KEY (its host is allowed automatically); name from the path", async () => {
    process.env.CHATBOT_URL = `http://127.0.0.1:${port}`;
    process.env.CHATBOT_API_KEY = "chat-key";
    const f = await fetchFileByUrl("workspace:images/cat.png");
    expect(seen).toEqual({ url: "/api/chat/file?path=images%2Fcat.png", key: "chat-key" });
    expect(f).toMatchObject({ type: "image/png", name: "cat.png" });
    expect(f.buffer.toString()).toBe("PNGDATA");
  });

  it("the key is not sent to other hosts", async () => {
    process.env.MCP_ATTACH_URL_HOSTS = "127.0.0.1";
    process.env.CHATBOT_URL = "http://chatbot.invalid:3032";
    process.env.CHATBOT_API_KEY = "chat-key";
    await fetchFileByUrl(url("/a.txt"));
    expect(seen.key).toBeUndefined();
  });

  it("redirects, HTTP errors and too large files → errors", async () => {
    process.env.MCP_ATTACH_URL_HOSTS = "127.0.0.1";
    await expect(fetchFileByUrl(url("/redirect"))).rejects.toThrow(/Redirects/);
    await expect(fetchFileByUrl(url("/missing"))).rejects.toThrow(/HTTP 404/);
    await expect(fetchFileByUrl(url("/big"), { maxBytes: 1024 })).rejects.toThrow(/too large/);
  });
});
