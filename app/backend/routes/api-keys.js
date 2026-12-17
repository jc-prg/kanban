'use strict';
// Settings → MCP & API: scoped access keys. Only the browser session and the .env API_KEY reach these
// routes — scoped keys are refused by the allowlist in api-keys.js. The plain key is returned only by
// create / regenerate; responses never contain the hash.
const express = require('express');
const crypto  = require('crypto');
const router  = express.Router();
const { writeRateLimit } = require('../auth');
const gdb = require('../global-db');
const { SCOPES, ACCESS, generateKey, reloadApiKeys, publicKey } = require('../api-keys');
const { validateApiKey, schemaError } = require('../schemas');

function _h(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (err) { console.error(err.message); res.status(500).json({ error: 'Internal server error' }); }
  };
}

function _invalid(res, why) {
  const details = validateApiKey.errors ? schemaError(validateApiKey) : why;
  return res.status(400).json({ error: 'Invalid access key', details });
}

function _fields(body) {
  const out = {};
  if (body.label   !== undefined) out.label   = body.label.trim();
  if (body.boards  !== undefined) out.boards  = body.boards === '*' ? '*' : [...new Set(body.boards)].sort();
  if (body.access  !== undefined) out.access  = body.access;
  if (body.scopes  !== undefined) out.scopes  = SCOPES.filter(s => body.scopes.includes(s));
  if (body.enabled !== undefined) out.enabled = body.enabled;
  return out;
}

router.get('/api-keys', _h(async (req, res) => {
  const keys = (await gdb.listApiKeys()).map(publicKey).sort((a, b) => (a.created || '').localeCompare(b.created || ''));
  res.json({ keys, scopes: SCOPES, access: ACCESS });
}));

router.post('/api-keys', writeRateLimit, _h(async (req, res) => {
  const body = req.body || {};
  if (!validateApiKey(body)) return _invalid(res);
  if (!body.label?.trim() || body.boards === undefined || !body.scopes?.length)
    return _invalid(res, 'label, boards and at least one scope are required');
  const { plain, hash, prefix } = generateKey();
  const key = {
    id: 'ak-' + crypto.randomBytes(6).toString('hex'),
    access: 'read', enabled: true,
    ..._fields(body),
    hash, prefix, created: new Date().toISOString(),
  };
  await gdb.saveApiKey(key);
  await reloadApiKeys();
  res.json({ ...publicKey(key), key: plain });
}));

router.put('/api-keys/:id', writeRateLimit, _h(async (req, res) => {
  const body = req.body || {};
  if (!validateApiKey(body)) return _invalid(res);
  if ((body.label !== undefined && !body.label.trim()) || (body.scopes && !body.scopes.length))
    return _invalid(res, 'label must not be empty and at least one scope is required');
  const cur = await gdb.getApiKey(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Access key not found' });
  const key = { ...cur, ..._fields(body), updated: new Date().toISOString() };
  await gdb.saveApiKey(key);
  await reloadApiKeys();
  res.json(publicKey(key));
}));

router.post('/api-keys/:id/regenerate', writeRateLimit, _h(async (req, res) => {
  const cur = await gdb.getApiKey(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Access key not found' });
  const { plain, hash, prefix } = generateKey();
  const key = { ...cur, hash, prefix, updated: new Date().toISOString() };
  delete key.lastUsedAt;
  await gdb.saveApiKey(key);
  await reloadApiKeys();
  res.json({ ...publicKey(key), key: plain });
}));

router.delete('/api-keys/:id', writeRateLimit, _h(async (req, res) => {
  if (!await gdb.deleteApiKey(req.params.id)) return res.status(404).json({ error: 'Access key not found' });
  await reloadApiKeys();
  res.json({ ok: true });
}));

module.exports = router;
