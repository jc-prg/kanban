'use strict'
/**
 * SPA shell + build id for the home screen app's self-reload — AU-1 … AU-3 (backend/spa.js)
 */
const fs      = require('fs')
const os      = require('os')
const path    = require('path')
const express = require('express')
const request = require('supertest')
const { createSpa } = require('../../backend/spa')

function setup(opts = {}) {
  const dir   = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-'))
  const notes = path.join(dir, 'notes'); fs.mkdirSync(notes)
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head><title>K</title><script src="/a.js"></script></head><body><header></header></body></html>')
  fs.writeFileSync(path.join(dir, 'a.js'), 'one')
  const spa = createSpa({ frontendDir: dir, notesFrontendDir: notes, appVersion: '9.9.9', ...opts })
  const app = express()
  app.get('/today', spa.sendSpa)
  app.get('/app-build.json', spa.sendBuild)
  return { dir, app }
}
const metaBuild = html => html.match(/<meta name="app-build" content="([0-9a-f]+)">/)?.[1]

test('AU-1 index.html carries the build id that /app-build.json serves (no-store) with the version', async () => {
  const { app } = setup()
  const page = await request(app).get('/today').expect(200)
  expect(page.headers['cache-control']).toBe('no-cache')
  const id = metaBuild(page.text)
  expect(id).toMatch(/^[0-9a-f]{12}$/)
  const b = await request(app).get('/app-build.json').expect(200)
  expect(b.headers['cache-control']).toBe('no-store')
  expect(b.body).toEqual({ build: id, version: '9.9.9' })
})

test('AU-2 a changed asset or index.html gives a new build id; unchanged files keep it', async () => {
  const { app, dir } = setup()
  const id1 = (await request(app).get('/app-build.json')).body.build
  expect((await request(app).get('/app-build.json')).body.build).toBe(id1)
  fs.writeFileSync(path.join(dir, 'a.js'), 'two, longer')
  const id2 = (await request(app).get('/app-build.json')).body.build
  expect(id2).not.toBe(id1)
  expect(metaBuild((await request(app).get('/today')).text)).toBe(id2)
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head><title>K2</title><script src="/a.js"></script></head><body></body></html>')
  expect((await request(app).get('/app-build.json')).body.build).not.toBe(id2)
})

test('AU-3 base path prefixes asset URLs and is exposed next to the build id; another version → another id', async () => {
  const a = setup({ basePath: '/kanban' })
  const html = (await request(a.app).get('/today')).text
  expect(html).toContain('<meta name="base-path" content="/kanban">')
  expect(html).toMatch(/src="\/kanban\/a\.js\?v=[0-9a-f]{10}"/)
  const b = setup({ basePath: '/kanban', appVersion: '10.0.0' })
  expect((await request(b.app).get('/app-build.json')).body.build).not.toBe((await request(a.app).get('/app-build.json')).body.build)
})
