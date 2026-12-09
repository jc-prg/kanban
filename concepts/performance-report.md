# Performance report — board page & Today dashboard (2026-12-09)

Measured with the new performance suite (`cd app && npm run test:perf`). The numbers before the fixes are in `app/tests/perf/baseline-2026-12-09.json`. The current run's numbers are in `app/tests/perf/results/latest.json` (gitignored).

## How it is measured

| Layer | Where | What |
|---|---|---|
| Backend | `tests/perf/api.perf.test.js` | Real routes + `db.js` on an in-memory CouchDB (`tests/setup/fakeCouch.js`, 15 ms per request + 0.02 ms/KB, calibrated against the local CouchDB). Five synthetic boards shaped like the real ones (`tests/perf/fixtures.js`: a jobs-like board with 1433 cards / 461 KB, an org-like one with 32 columns / 576 KB) |
| Frontend logic | `tests/perf/frontend.perf.test.js` | The real board scripts in JSDOM (`tests/setup/boardDom.js`): `buildPatch`, save snapshot, `mergeStates`, separator groups / paging |
| Browser | `tests/e2e-perf/board-today.perf.spec.js` (Chrome, port 3105) | Board page: time to the first card, `render()`, `render()` calls at startup, long tasks, 5 s poll, one save. Today: load time per tile, quiet auto-refresh (time, requests, bytes, re-rendered tiles). Real CouchDB. Mail / calendar / weather / CV-App are mocked |
| Deterministic guards in `npm test` | `tests/api/perf-reads.test.js` (PF-1…7), `tests/api/shared-reads.test.js` (SH-4…7), `tests/unit/perf-render.test.js` (PFU-1…6) | CouchDB reads / bytes per refresh, poll, save; DOM size; how often the board and the tiles are rebuilt |

Budgets: `tests/perf/budgets.json` (about 3× the current values for timings, hard maxima for counts and bytes).

## Findings and what was changed

| # | Finding (before) | Change | Result |
|---|---|---|---|
| 1 | Every Today refresh (every minute) read **all board and notes docs in full**: 10 GETs, 1.18 MB from CouchDB, because 4–5 endpoints each aggregate every board | `cachedGet` in `shared-reads.js`: documents are kept while their database's `update_seq` is unchanged. **One** `POST /_dbs_info` per tick checks all boards (~4 ms on the real CouchDB, against 26–38 ms for the 5 board GETs). Writes from anywhere change the seq, so a stale copy is never served. Copies are deep-frozen and shared (no per-caller clone) | Refresh without changes: **0 bytes** read (was 1.18 MB). Parallel refresh 111 → **52 ms** (p50) |
| 2 | The 5 s change poll answered 304, but read the whole board doc first (460–580 KB per poll and open tab) | `GET /:board/board` with `If-None-Match`: compare against the revision from a `HEAD` request (`db.js#headRev`) | Poll: 0 bytes of board doc read; 46 → **32 ms** |
| 3 | Every save read the board doc **twice** in full (`getBoardDb` existence check + the PATCH merge). `saveBoardData` (import, inbox, move-to) read it again just for `_rev` | Existence and revision checks via `HEAD` | One full read per save. PATCH jobs-like board 113 → **98 ms** |
| 4 | `/api/boards` walked every board's attachment folders with `stat` per file, every minute | `attach-stats.js`: 60 s cache, dropped by every non-GET attachment request (`server.js`) and by board delete / rename | Directory walk at most once a minute per board |
| 5 | Quiet Today refreshes rebuilt every tile (`innerHTML`) even with identical data (7 tiles per minute) | `_todayLoadTile(…, { skipSame })`, only for the quiet auto-refresh: the tile is kept when data, day and widget settings are the same, and the body's element count is unchanged (so optimistic DOM changes such as a removed mail row still render). `alwaysRender` tiles (Stickies rhythm, Map) are never skipped | Quiet refresh in Chrome 199 → **52–58 ms**. Only Stickies plus failing tiles re-render |
| 6 | Board startup: `render()` ran **3 times** (board, then again after notes, then again after the attachment set). Three independent settings requests ran one after the other before the board | Settings / webhook / recurring requests in parallel; the attachment set fetched alongside and used by the first render; the notes hook renders only when the set of linked cards changed; `loadCardAttachSet` only when the set changed | Startup renders 3 → **1**. First card: org-like 1184 → **795 ms**, jobs-like 659 → **532 ms** |

All existing tests still pass (742 unit / API, E2E suite). The E2E suite caught one regression during the work and it is fixed: UI toggles call `_todayLoadTile` with `keepState` and must re-render, so the skip got its own flag (`skipSame`) and PFU-6 covers that case.

## Second round (after v1.24.0): the proposals

| # | Proposal | Change | Result |
|---|---|---|---|
| 7 | Notes tile waited up to 3 s for the WebDAV check | The tile loads from the index at once (`?quiet=1`, the server starts the check in the background). First / manual loads then fetch the checked version in the background and re-render only if it differs (`_todayLoadNotes`, `skipSame`) — no delay for Nextcloud / Obsidian changes | Notes tile 3.5 s → **0.55 s**; whole Today first load 3.55 → **0.66 s** |
| 8 | Save sent whole columns | `PATCH` `columnPatches`: column fields + `cardOrder` (only when order / membership changed) + `upserts` (new / changed cards). `columnPatchOf` in state.js picks the smaller form (columns < 20 cards or ≥ half the cards changed: whole column); the server resolves ids from the stored board (`applyColumnPatches`, unknown id → 409 → reload + merge). The Today helpers (`_dashPatchCard`, `_dashMoveCard`, `_dashDeleteCard`) use it too | One moved card: jobs-like 429 KB → **25 KB**, org-like 29 KB → **1.3 KB** |
| 9 | `render()` rebuilt every column | Column elements are reused while the column object, its card objects, its JSON and the UI state it shows (`_colUiKey`) are unchanged; reused columns stay attached (moving them re-laid out the whole board). Columns with duplicates and the Scheduled column are always rebuilt | org-like: after a card move 188 → **19 ms**, unchanged 188 → **6 ms** (a full rebuild still ~190 ms — first load, reloads) |
| 10 | `mergeStates` quadratic | id maps instead of linear searches; same result (PFU-8 compares with the old implementation on random edits) | 72 → **10 ms** |

Tried and dropped: `content-visibility: auto` on columns cut layout from ~105 to ~4 ms but made the DOM build as much slower — no gain overall.

## Remaining costs (not changed — proposals)

| Proposal | Measured cost | Expected gain | Risk |
|---|---|---|---|
| **First load of a 32-column board**: one long task of ~1.6 s (org-like) | The first full render (~190 ms) plus style / layout of ~10.5k elements and script start | Event delegation (fewer listeners per card) for the full build; render only the visible columns first | Medium |
| **One combined Today endpoint** | Now cheap thanks to #1 (≤ 40 ms each with cache) | Fewer requests (4–5 → 1) | Medium; mostly cosmetic now — not recommended |
| **Lazy CodeMirror / `defer` scripts** | Script start is part of the 1.5 s long task | Faster first paint | Judged risky before (startup race, `editorReady`). Re-evaluate with a profile of the first load |

## Running

```bash
cd app
npm test                  # includes the deterministic guards (PF / SH / PFU)
npm run test:perf         # timings + budgets: vitest perf project, then Chrome on :3105
npm run test:perf:baseline   # same, also writes tests/perf/results/baseline.json
```

The browser part writes two synthetic boards (`e2e-perf-jobs`, `e2e-perf-org`) to the real CouchDB and deletes them afterwards. Like the E2E suite, it needs CouchDB running and logs in once (login rate limit).
