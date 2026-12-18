'use strict';
// GET /api/link-icon/:host — site icon for card link badges (features/boards/backend/link-icons.js).
const express = require('express');
const router  = express.Router();
const { LINK_ICONS_DIR }          = require('../../../backend/config');
const { normaliseHost, linkIcon } = require('./link-icons');

router.get('/link-icon/:host', async (req, res) => {
  const host = normaliseHost(req.params.host);
  if (!host) return res.status(400).json({ error: 'Invalid host' });
  let file = null;
  try { file = await linkIcon(host); } catch { /* storage error — treat as no icon */ }
  if (!file) {
    res.set('Cache-Control', 'private, max-age=3600');   // the badge shows ">"; don't ask again on every render
    return res.status(404).json({ error: 'No icon' });
  }
  res.set({
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",   // SVG opened directly
  });
  res.sendFile(file, { root: LINK_ICONS_DIR }, err => {
    if (err && !res.headersSent) res.status(404).json({ error: 'No icon' });
  });
});

module.exports = router;
