'use strict';
// The single-page app shell (index.html) and its build id.
//
// Cache busting: every local .js / .css / image URL in index.html gets `?v=<content hash>`, and
// such versioned requests are served `immutable` for a year — a changed file gets a new URL.
// Hashes are kept per file and recomputed when its mtime / size change (local runs edit files live).
//
// Build id: a hash of the rewritten index.html (so it changes with index.html or any asset hash),
// written into <meta name="app-build"> and served by GET /app-build.json (no-store). The frontend
// (app-update.js) compares both and reloads — a home screen web app on iOS is resumed from memory
// instead of reloaded, so without it it kept running the old code until it was added again.
//
// index.html references assets with root-absolute URLs; they are prefixed with BASE_PATH, which is
// exposed via <meta name="base-path">. TEST_INSTANCE adds a "Test" label (with the app version,
// hidden on small screens) to the header and "[TEST] " to the page title (<meta name="test-instance">).
const crypto = require('crypto');
const path   = require('path');
const fs     = require('fs');

function createSpa({ frontendDir, notesFrontendDir, basePath = '', testInstance = false, appVersion = '' }) {
  const spaFile = path.join(frontendDir, 'index.html');

  const assetHashes = new Map();   // file → { key, hash }
  async function assetVersion(urlPath) {
    const rel  = urlPath.split('?')[0];
    const file = rel.startsWith('/notes-webdav/')
      ? path.join(notesFrontendDir, rel.slice('/notes-webdav/'.length))
      : path.join(frontendDir, rel);
    if (!file.startsWith(frontendDir) && !file.startsWith(notesFrontendDir)) return null;
    try {
      const st  = await fs.promises.stat(file);
      const key = `${st.mtimeMs}:${st.size}`;
      const hit = assetHashes.get(file);
      if (hit?.key === key) return hit.hash;
      const hash = crypto.createHash('sha1').update(await fs.promises.readFile(file)).digest('hex').slice(0, 10);
      assetHashes.set(file, { key, hash });
      return hash;
    } catch { return null; }
  }

  let cache = null;   // { key, html, build } — rewritten index.html, rebuilt when it or an asset changes
  async function build() {
    const st  = await fs.promises.stat(spaFile);
    let html  = await fs.promises.readFile(spaFile, 'utf8');
    const urls = [...new Set([...html.matchAll(/\s(?:href|src)="(\/(?!\/)[^"?#]+\.(?:js|css|png|svg|ico|json))"/g)].map(m => m[1]))];
    const versions = await Promise.all(urls.map(assetVersion));
    const key = `${st.mtimeMs}:${st.size}:${versions.join(',')}`;
    if (cache?.key === key) return cache;
    const ver = new Map(urls.map((u, i) => [u, versions[i]]));
    html = html.replace(/(\s(?:href|src))="(\/(?!\/)[^"]*)"/g, (m, attr, u) => {
      const v = ver.get(u);
      return `${attr}="${basePath}${u}${v ? `?v=${v}` : ''}"`;
    });
    if (testInstance)
      html = html.replace('<header>', `<header>\n  <span class="test-instance-label" title="Test instance (TEST_INSTANCE=1), v${appVersion}">Test<span class="test-instance-version"> v${appVersion}</span></span>`)
        .replace('<head>', '<head>\n<meta name="test-instance" content="1">')
        .replace('<title>', '<title>[TEST] ');
    const buildId = crypto.createHash('sha1').update(`${appVersion}\n${html}`).digest('hex').slice(0, 12);
    html = html.replace('<head>', `<head>\n<meta name="base-path" content="${basePath}">\n<meta name="app-build" content="${buildId}">`);
    cache = { key, html, build: buildId };
    return cache;
  }

  async function sendSpa(req, res, next) {
    try {
      res.set('Cache-Control', 'no-cache');   // always revalidate the page itself; assets carry ?v=
      res.type('html').send((await build()).html);
    } catch (err) { next(err); }
  }

  // Polled by app-update.js on start and on every return to the app: never cached, no auth needed
  async function sendBuild(req, res, next) {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ build: (await build()).build, version: appVersion });
    } catch (err) { next(err); }
  }

  // Versioned asset URLs (?v=…) never change their content; unversioned ones are revalidated (ETag)
  const staticOpts = {
    index: false,
    setHeaders(res) {
      if (res.req?.query?.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    },
  };

  return { sendSpa, sendBuild, staticOpts, build };
}

module.exports = { createSpa };
