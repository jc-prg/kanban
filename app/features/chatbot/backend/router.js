'use strict';
/**
 * Chat bot: the shared chatbot service (chatbot repo, own container, profile "kanban") behind /api/chat/*.
 * Express is the auth bridge (in the CV-App nginx does this):
 *
 * - `widgetRouter` (mounted before `authenticate`): GET /api/chat/widget.js + widget.css — the widget's code
 *   and stylesheet from the service, no data. 404 while the chat bot is not configured, so no widget appears.
 * - `chatRouter` (after `authenticate`, i.e. session or .env API_KEY; access keys get 403 because /chat/* is not
 *   in api-keys.js ROUTES): every other /api/chat/* request is forwarded with the service key `X-Api-Key:
 *   CHATBOT_API_KEY` and `X-Chat-Mcp-Key` = the internal access key (api-keys.js internalKey, memory only)
 *   Claude uses for POST /api/mcp. Browser-sent X-Api-Key / X-Chat-* / auth headers are never passed on.
 *
 * Env: CHATBOT_URL (e.g. http://chatbot:3032; empty = feature off), CHATBOT_API_KEY.
 */
const express = require('express');
const { internalKey } = require('../../../backend/api-keys');

const WIDGET_FILES = new Set(['widget.js', 'widget.css']);
// /message returns at once (the job runs in the service); the slowest call is the status diagnosis (≤ 40 s + MCP)
const TIMEOUT_MS = 90 * 1000;
// Response headers passed back to the browser
const PASS_HEADERS = ['content-type', 'etag', 'cache-control', 'last-modified'];

function chatbotUrl() {
  return (process.env.CHATBOT_URL || '').trim().replace(/\/+$/, '');
}

/** Forwards the request to the service; `internal` adds the service key and the MCP key. */
async function forward(req, res, { internal }) {
  const base = chatbotUrl();
  if (!base) return res.status(503).json({ detail: 'Chat bot not configured (CHATBOT_URL)' });

  const headers = { accept: req.get('accept') || '*/*' };
  if (req.get('if-none-match')) headers['if-none-match'] = req.get('if-none-match');
  let body;
  if (internal) {
    if (process.env.CHATBOT_API_KEY) headers['x-api-key'] = process.env.CHATBOT_API_KEY;
    headers['x-chat-mcp-key'] = internalKey();
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(req.body ?? {});
    }
    // The service derives {{app_url}} from the page the widget runs on (app_url in the body); Referer as fallback
    if (req.get('referer')) headers.referer = req.get('referer');
  }

  let r;
  try {
    r = await fetch(base + '/api' + req.url, {   // req.url below the /api mount: /chat/…?query
      method: req.method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual',
    });
  } catch (err) {
    // Container down / not resolvable: 502 like a reverse proxy — the widget shows "container not running"
    return res.status(502).json({ detail: 'Chat bot service not reachable' });
  }
  res.status(r.status);
  for (const h of PASS_HEADERS) { const v = r.headers.get(h); if (v) res.set(h, v); }
  const buf = Buffer.from(await r.arrayBuffer());
  return r.status === 304 ? res.end() : res.send(buf);
}

const widgetRouter = express.Router();
widgetRouter.get('/chat/:file', (req, res, next) => {
  if (!WIDGET_FILES.has(req.params.file)) return next();
  if (!chatbotUrl()) return res.status(404).end();
  return forward(req, res, { internal: false });
});

const chatRouter = express.Router();
chatRouter.all(['/chat', '/chat/*path'], (req, res) => forward(req, res, { internal: true }));

module.exports = { widgetRouter, chatRouter, forward };
