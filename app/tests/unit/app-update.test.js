// app-update.js — reload of the home screen app after an update (AU-4 … AU-7)
import { test, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const src = fs.readFileSync(path.join(__dirname, '../../frontend/app-update.js'), 'utf8')
let replaced
const O = window.location.origin

function load({ current = 'aaa', served = 'bbb', path: p = '/today?cal=week' } = {}) {
  const url = O + p
  document.head.innerHTML = `<meta name="base-path" content=""><meta name="app-build" content="${current}">`
  window.history.replaceState(null, '', p)
  replaced = null
  window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ build: served, version: '1.2.3' }) }))
  // the script's location (href / replace) is stubbed; history is the real one
  new Function('location', src)({ href: url, replace: u => { replaced = u } })
}
const flush = async () => { await vi.advanceTimersByTimeAsync(1600) }

beforeEach(() => { vi.useFakeTimers(); sessionStorage.clear(); document.body.innerHTML = ''; delete window._appUpdateBusy })
afterEach(() => { vi.useRealTimers() })

test('AU-4 new build on return to the app: reloads once with ?b=<build>, never twice for the same build', async () => {
  load()
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(replaced).toBe(O + '/today?cal=week&b=bbb')
  expect(sessionStorage.getItem('kanbanBuildReload')).toBe('bbb')
  replaced = null
  load()                                // iOS still serves the old page: no reload loop
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(replaced).toBeNull()
})

test('AU-5 same build: no reload', async () => {
  load({ served: 'aaa' })
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(replaced).toBeNull()
})

test('AU-6 unsaved work blocks the reload: open dialog, focused field, busy check', async () => {
  load()
  document.body.innerHTML = '<div class="modal-backdrop" id="modal"></div>'
  document.dispatchEvent(new Event('visibilitychange')); await flush()
  expect(replaced).toBeNull()
  document.body.innerHTML = '<div class="modal-backdrop" id="loginBackdrop"></div><textarea></textarea>'
  document.querySelector('textarea').focus()
  document.dispatchEvent(new Event('visibilitychange')); await flush()
  expect(replaced).toBeNull()
  document.querySelector('textarea').blur()
  window._appUpdateBusy = new Set([() => true])
  document.dispatchEvent(new Event('visibilitychange')); await flush()
  expect(replaced).toBeNull()
  window._appUpdateBusy.clear()         // login dialog does not count
  document.dispatchEvent(new Event('visibilitychange')); await flush()
  expect(replaced).toBe(O + '/today?cal=week&b=bbb')
})

test('AU-7 after the reload: ?b= is dropped from the address and "Updated to v…" is shown', async () => {
  load({ current: 'bbb', served: 'bbb', path: '/board/jobs?b=bbb#card:1' })
  expect(window.history.state).toBeNull()
  expect(new URL(document.URL).search).toBe('')
  expect(new URL(document.URL).hash).toBe('#card:1')
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.app-update-toast')?.textContent).toBe('Updated to v1.2.3')
  await vi.advanceTimersByTimeAsync(3100)
  expect(document.querySelector('.app-update-toast')).toBeNull()
})
