'use strict';
/**
 * MCP over the network: Streamable HTTP endpoint POST /api/mcp (stateless — a new McpServer + transport per
 * request, JSON responses). Tools: integrations/tools/ (registry shared with other clients).
 *
 * - Auth: only API keys (`Authorization: Bearer <key>` or `x-api-key`) — the `.env` key (all tools) or an
 *   access key (tools per its rights). A browser session alone is refused (401), so a web page cannot use
 *   the logged-in browser to call tools.
 * - Origin: requests with an `Origin` header (browsers) must come from the app's own origin or one listed in
 *   MCP_ALLOWED_ORIGINS (MCP spec: protects against DNS rebinding); MCP clients send none.
 * - The tools call the REST API over loopback with the caller's key, so the access key allowlist
 *   (api-keys.js — boards, data kind, read / write) is the only enforcement.
 * - `instructions` (integrations/tools INSTRUCTIONS) tell the client the token-saving order: search → id → act.
 */
const express = require('express');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { registerTools, INSTRUCTIONS, isTextType } = require('../../integrations/tools');
const { SCOPES } = require('../api-keys');
const { BASE_PATH, MCP_ALLOWED_ORIGINS } = require('../config');
const { secEvent } = require('../seclog');
const { fetchFileByUrl, saveToWorkspace } = require('../url-fetch');
const { version } = require('../../package.json');

const router = express.Router();

/** Permissions of the caller as the tools see them (`.env` key → everything). */
function permsOf(req) {
  if (req.apiKey) return { access: req.apiKey.access, scopes: req.apiKey.scopes };
  return { access: 'readwrite', scopes: SCOPES };
}

/** The key the caller presented — the tools' REST calls carry the same one. */
function presentedKey(req) {
  return req.headers['x-api-key'] || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const own = `${req.protocol}://${req.get('host')}`;
  return origin === own || (MCP_ALLOWED_ORIGINS || []).includes(origin);
}

/** REST calls of the tools: loopback to this server (the port the request came in on), same key. */
function makeApi(req) {
  const base = `http://127.0.0.1:${req.socket.localPort}${BASE_PATH || ''}`;
  const key = presentedKey(req);
  const api = async (method, path, body) => {
    const opts = { method, headers: { 'x-api-key': key, 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const r = await fetch(base + path, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };
  // Attachment downloads: the text of text files (≤ MAX_TEXT_BYTES), else only type / size (body not read)
  // opts.binary: the whole body as `buffer` (≤ MAX_BINARY_BYTES, else an error with the size) — for `download`
  api.raw = async (method, path, opts = {}) => {
    const r = await fetch(base + path, { method, headers: { 'x-api-key': key } });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${r.status}`);
    }
    const type = (r.headers.get('content-type') || '').split(';')[0].trim();
    const size = Number(r.headers.get('content-length')) || undefined;
    if (opts.binary) {
      if (size > MAX_BINARY_BYTES) {
        await r.body?.cancel().catch(() => {});
        throw new Error(`File too large to download (${size} bytes, max ${MAX_BINARY_BYTES})`);
      }
      const buffer = Buffer.from(await r.arrayBuffer());
      if (buffer.length > MAX_BINARY_BYTES) throw new Error(`File too large to download (max ${MAX_BINARY_BYTES} bytes)`);
      return { type, size: buffer.length, buffer };
    }
    if (!isTextType(type, decodeURIComponent(path.split('/').pop())) || size > MAX_TEXT_BYTES) {
      await r.body?.cancel().catch(() => {});
      return { type, size, text: null };
    }
    return { type, size, text: await r.text() };
  };
  // Attachment source by URL (SSRF-guarded, backend/url-fetch.js)
  api.fetchFile = fetchFileByUrl;
  // Attachment download into the chat bot's workspace / session folder (backend/url-fetch.js)
  api.saveToWorkspace = saveToWorkspace;
  // Attachment upload: multipart field `file`
  api.upload = async (path, name, buffer, type) => {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: type || 'application/octet-stream' }), name);
    const r = await fetch(base + path, { method: 'POST', headers: { 'x-api-key': key }, body: form });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };
  // Multipart with a JSON `payload` field (mail drafts, no attachments)
  api.form = async (method, path, payload) => {
    const form = new FormData();
    form.append('payload', JSON.stringify(payload));
    const r = await fetch(base + path, { method, headers: { 'x-api-key': key }, body: form });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  };
  return api;
}

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_BYTES = 20 * 1024 * 1024;   // = the chat bot's default upload limit (CHATBOT_UPLOAD_MAX_BYTES)

function jsonRpcError(res, status, message) {
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

router.post('/mcp', async (req, res) => {
  if (!originAllowed(req)) {
    secEvent('authz.denied', { req, res, severity: 'medium', status: 403, msg: 'mcp: origin not allowed' });
    return jsonRpcError(res, 403, 'Origin not allowed');
  }
  if (!req.authedByApiKey) return jsonRpcError(res, 401, 'MCP needs an API key (Authorization: Bearer <key>)');

  const server = new McpServer({ name: 'kanban', version }, { instructions: INSTRUCTIONS });
  registerTools(server, { z, api: makeApi(req), perms: permsOf(req) });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('mcp:', err.message);
    if (!res.headersSent) jsonRpcError(res, 500, 'Internal server error');
  }
});

// Stateless server: no event stream (GET) and no sessions to end (DELETE)
router.all('/mcp', (req, res) => {
  res.set('Allow', 'POST');
  jsonRpcError(res, 405, 'Method not allowed');
});

module.exports = router;
