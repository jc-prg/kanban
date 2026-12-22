'use strict';
/**
 * Guarded download of a file by URL — for the MCP tools `add_*_attachment` (`url`), where the caller (an AI assistant)
 * names a file instead of passing its bytes through its context.
 *
 * - Only http(s). Redirects are not followed (3xx → error).
 * - SSRF guard: every address the host name resolves to — checked at connect time (custom `lookup`, so DNS rebinding
 *   cannot swap it afterwards) — must be public. Loopback / private / link-local / metadata addresses are refused,
 *   except for hosts in the allow list: `MCP_ATTACH_URL_HOSTS` (comma-separated host names) and the host of CHATBOT_URL.
 * - `workspace:<path>` = a file of the chat bot's workspace: GET <CHATBOT_URL>/api/chat/file?path=<path> with CHATBOT_API_KEY.
 * - Size capped while streaming (`maxBytes`), 30 s timeout. The URL is never logged or returned in errors beyond its host.
 * The other direction — an attachment saved into the chat bot's workspace — is `saveToWorkspace`.
 */
const dns   = require('dns');
const net   = require('net');
const http  = require('http');
const https = require('https');
const path  = require('path');

const PRIVATE = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(a, p, 'ipv6');

/** Whether an IP address is not publicly routable (IPv4-mapped IPv6 addresses are judged as their IPv4). */
function isPrivateIp(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateIp(mapped[1]);
  const v = net.isIP(ip);
  return v === 0 ? true : PRIVATE.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

const chatBase = () => (process.env.CHATBOT_URL || '').trim().replace(/\/+$/, '');

/** Host names that may resolve to private addresses (MCP_ATTACH_URL_HOSTS + the chat bot's host). */
function allowedHosts() {
  const hosts = (process.env.MCP_ATTACH_URL_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  try { if (chatBase()) hosts.push(new URL(chatBase()).hostname.toLowerCase()); } catch { /* invalid CHATBOT_URL */ }
  return hosts;
}

/** `workspace:<path>` → the chat bot's file URL (null when CHATBOT_URL is unset). Other values pass unchanged. */
function resolveUrl(raw) {
  const m = /^workspace:(.+)$/i.exec(String(raw).trim());
  if (!m) return String(raw).trim();
  if (!chatBase()) throw new Error('workspace: files need the chat bot (CHATBOT_URL)');
  return `${chatBase()}/api/chat/file?path=${encodeURIComponent(m[1].replace(/^\/+/, ''))}`;
}

function fileNameOf(u, headers) {
  const cd = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(headers['content-disposition'] || '');
  let name = cd ? decodeURIComponent(cd[1]) : '';
  if (!name || name === 'file') name = path.posix.basename(u.searchParams.get('path') || u.pathname) || '';
  return name;
}

/**
 * @param {string} raw      http(s) URL or workspace:<path>
 * @param {object} [opts]   { maxBytes (default 10 MB), timeoutMs (30 s) }
 * @returns {Promise<{ buffer: Buffer, type: string, name: string }>}
 */
function fetchFileByUrl(raw, { maxBytes = 10 * 1024 * 1024, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(resolveUrl(raw)); } catch (e) { return reject(e.message.startsWith('workspace') ? e : new Error('Invalid URL')); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('Only http(s) URLs are allowed'));
    const trusted = allowedHosts().includes(u.hostname.toLowerCase());
    // IP literals never reach `lookup` (no name to resolve) — judged here
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    if (!trusted && net.isIP(literal) && isPrivateIp(literal)) return reject(new Error(`Host ${u.hostname} is not allowed (private address)`));
    const headers = {};
    // the chat bot's file route needs its key — sent only to that origin
    if (chatBase() && u.origin === new URL(chatBase()).origin && process.env.CHATBOT_API_KEY) headers['x-api-key'] = process.env.CHATBOT_API_KEY;

    const lookup = (host, opts, cb) => dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!trusted && addrs.some(a => isPrivateIp(a.address))) return cb(new Error(`Host ${u.hostname} is not allowed (private address)`));
      if (opts && opts.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers, lookup, timeout: timeoutMs }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return reject(new Error('Redirects are not followed')); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed: HTTP ${res.statusCode}`)); }
      const len = Number(res.headers['content-length']);
      if (len > maxBytes) { res.destroy(); return reject(new Error(`File too large (${len} bytes, max ${maxBytes})`)); }
      const chunks = []; let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); reject(new Error(`File too large (max ${maxBytes} bytes)`)); }
        else chunks.push(c);
      });
      res.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        type: (res.headers['content-type'] || '').split(';')[0].trim(),
        name: fileNameOf(u, res.headers),
      }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
    req.on('error', e => reject(new Error(`Download failed: ${e.message}`)));
  });
}

/**
 * Saves a file in one piece to the chat bot's workspace — the conversation's session folder or the workspace root,
 * as the chat bot's file mode says: POST <CHATBOT_URL>/api/chat/upload?name=<name> (raw body, CHATBOT_API_KEY) →
 * `uploads/<time>-<name>`. For the MCP `get_*_attachments` `download`, so the bytes never pass through the model.
 * @returns {Promise<{ path: string, name: string, size: number }>}
 */
async function saveToWorkspace(name, buffer, type, { timeoutMs = 60000 } = {}) {
  if (!chatBase()) throw new Error('download needs the chat bot\'s workspace (CHATBOT_URL) — not available here');
  const headers = { 'Content-Type': type || 'application/octet-stream' };
  if (process.env.CHATBOT_API_KEY) headers['x-api-key'] = process.env.CHATBOT_API_KEY;
  let r;
  try {
    r = await fetch(`${chatBase()}/api/chat/upload?name=${encodeURIComponent(name)}`,
      { method: 'POST', headers, body: buffer, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Saving to the workspace failed: ${e.name === 'TimeoutError' ? 'timed out' : 'chat bot not reachable'}`);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Saving to the workspace failed: ${typeof data.detail === 'string' ? data.detail : `HTTP ${r.status}`}`);
  if (typeof data.path !== 'string' || !data.path) throw new Error('Saving to the workspace failed: no path returned');
  return { path: data.path, name: data.name || name, size: Number.isInteger(data.size) ? data.size : buffer.length };
}

module.exports = { fetchFileByUrl, saveToWorkspace, isPrivateIp, resolveUrl, allowedHosts };
