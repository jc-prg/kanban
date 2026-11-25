const fs   = require('fs');
const path = require('path');
const { JSON_BACKUP_DIR, ATTACHMENTS_DIR, COUCHDB_DATA_DIR, DB_PREFIX, NOTES_DOC_ID } = require('./config');
const { getCouch, getPromptsDb, loadBoardData } = require('./db');
const { listStickies, getStickyCategories } = require('./global-db');

let dbSizeBytes = 0;

function getDbSizeBytes() { return dbSizeBytes; }

async function computeDirSize(dir) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  const sizes = await Promise.all(entries.map(async entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return computeDirSize(full);
    if (entry.isFile()) try { return (await fs.promises.stat(full)).size; } catch {}
    return 0;
  }));
  return sizes.reduce((a, b) => a + b, 0);
}

// Async walk: the CouchDB data directory used to be read synchronously, blocking every request meanwhile
async function refreshDbSize() {
  dbSizeBytes = await computeDirSize(COUCHDB_DATA_DIR);
}

async function runBackup() {
  try {
    if (!fs.existsSync(JSON_BACKUP_DIR)) fs.mkdirSync(JSON_BACKUP_DIR, { recursive: true });
    const couch = getCouch();
    const all = await couch.db.list();
    const names = all.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));
    for (const name of names) {
      try {
        const db = couch.use(DB_PREFIX + name);
        const data = await loadBoardData(db);
        await fs.promises.writeFile(path.join(JSON_BACKUP_DIR, `kanban-${name}-board.json`), JSON.stringify(data, null, 2), 'utf-8');
        try {
          const { _id, _rev, ...notesData } = await db.get(NOTES_DOC_ID);
          await fs.promises.writeFile(path.join(JSON_BACKUP_DIR, `kanban-${name}-notes.json`), JSON.stringify(notesData, null, 2), 'utf-8');
        } catch (e) { if (e.statusCode !== 404) console.error(`Notes backup for board "${name}" failed:`, e.message); }
      } catch (e) { console.error(`Backup for board "${name}" failed:`, e.message); }
    }
    if (names.length) console.log(`Backup completed for: ${names.join(', ')}`);
  } catch (err) { console.error('Backup failed:', err.message); }
}

async function runPromptsBackup() {
  try {
    const result = await getPromptsDb().list({ include_docs: true });
    const docs = result.rows
      .filter(r => !r.id.startsWith('_'))
      .map(r => { const { _id, _rev, ...doc } = r.doc; return { _id, ...doc }; });
    if (!fs.existsSync(JSON_BACKUP_DIR)) fs.mkdirSync(JSON_BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(JSON_BACKUP_DIR, 'extension-prompts.json'), JSON.stringify(docs, null, 2), 'utf-8');
    console.log('Prompts backup saved');
  } catch (err) { console.error('Prompts backup failed:', err.message); }
}

async function runStickiesBackup() {
  try {
    const items = await listStickies();
    if (!fs.existsSync(JSON_BACKUP_DIR)) fs.mkdirSync(JSON_BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(JSON_BACKUP_DIR, 'stickies.json'), JSON.stringify(items, null, 2), 'utf-8');
    // Categories (added / deleted in the Stickies fullscreen), null = the defaults
    fs.writeFileSync(path.join(JSON_BACKUP_DIR, 'stickies-categories.json'), JSON.stringify(await getStickyCategories(), null, 2), 'utf-8');
  } catch (err) { console.error('Stickies backup failed:', err.message); }
}

function checkDataDirectories() {
  const dirs = [JSON_BACKUP_DIR, ATTACHMENTS_DIR];
  for (const dir of dirs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
    } catch (err) {
      console.error(`\nSTARTUP WARNING: Cannot write to "${dir}"`);
      console.error(`  Error: ${err.message}`);
      console.error(`  File uploads and backups will fail until this is fixed.`);
      console.error(`  Fix (Docker): run  chown -R 1000:1000 ./data  on the host.\n`);
    }
  }
}

/**
 * Delete card attachment directories that have no matching card in the board document.
 * Only removes directories older than GRACE_MS (60 min) to give the browser time to
 * save the card after uploading — including across browser crashes / tab closes.
 */
async function runOrphanAttachmentCleanup() {
  if (!ATTACHMENTS_DIR || !fs.existsSync(ATTACHMENTS_DIR)) return;
  const GRACE_MS = 60 * 60 * 1000;
  const now      = Date.now();
  try {
    const couch      = getCouch();
    const all        = await couch.db.list();
    const boardNames = all.filter(n => n.startsWith(DB_PREFIX)).map(n => n.slice(DB_PREFIX.length));

    for (const boardName of boardNames) {
      const boardDir = path.join(ATTACHMENTS_DIR, boardName);
      if (!fs.existsSync(boardDir)) continue;

      // Collect all real card IDs for this board
      let cardIds;
      try {
        const db = couch.use(DB_PREFIX + boardName);
        const data = await loadBoardData(db);
        cardIds = new Set((data.columns || []).flatMap(col => (col.cards || []).map(c => c.id)));
      } catch { continue; }

      // Scan for card attachment dirs (id-<hex>) not owned by any card
      let entries;
      try { entries = fs.readdirSync(boardDir, { withFileTypes: true }); } catch { continue; }

      for (const entry of entries) {
        if (!entry.isDirectory() || !/^id-[a-z0-9]{1,12}$/.test(entry.name)) continue;
        if (cardIds.has(entry.name)) continue;
        const dirPath = path.join(boardDir, entry.name);
        try {
          if (now - fs.statSync(dirPath).mtimeMs < GRACE_MS) continue;
          fs.rmSync(dirPath, { recursive: true, force: true });
          console.log(`Cleaned up orphan card attachments: ${boardName}/${entry.name}`);
        } catch {}
      }
    }
  } catch (err) { console.error('Orphan attachment cleanup failed:', err.message); }
}

module.exports = { getDbSizeBytes, refreshDbSize, runBackup, runPromptsBackup, runStickiesBackup, checkDataDirectories, runOrphanAttachmentCleanup };
