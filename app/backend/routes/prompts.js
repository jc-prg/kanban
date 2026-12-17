const express      = require('express');
const router  = express.Router();
const { writeRateLimit } = require('../auth');
const { getPromptsDb, upsertDoc } = require('../db');
const { API_KEY, MCP_SERVER_PATH } = require('../config');
const { version, repository } = require('../../package.json');

const { detectBranch } = require('../build-info');

const _branch = detectBranch();

const PROMPTS_DOC_ID  = 'prompts';

// Prompt fields: [{ key, label, value }] — key = URL segment (GET /api/prompts/<key>).
const PROMPT_KEY        = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PROMPT_MAX_FIELDS = 50;
const PROMPT_MAX_LABEL  = 80;
const PROMPT_MAX_VALUE  = 100000;

// Fields of the old fixed format (flat doc) — also the defaults when nothing is stored.
const LEGACY_FIELDS = [
  { key: 'searchProfile',   label: 'Search Profile' },
  { key: 'criteriaInclude', label: 'Include' },
  { key: 'criteriaExclude', label: 'Exclude' },
  { key: 'searchRadius',    label: 'Radius' },
];

/** Stored doc (new `{ fields }` or old flat format) → fields list. Pure. */
function normalisePrompts(doc) {
  if (doc && Array.isArray(doc.fields)) {
    return doc.fields
      .filter(f => f && typeof f.key === 'string' && PROMPT_KEY.test(f.key))
      .map(f => ({ key: f.key, label: typeof f.label === 'string' && f.label.trim() ? f.label : f.key, value: typeof f.value === 'string' ? f.value : '' }));
  }
  const flat = doc || {};
  const fields = LEGACY_FIELDS.map(f => ({ ...f, value: typeof flat[f.key] === 'string' ? flat[f.key] : '' }));
  for (const [key, value] of Object.entries(flat)) {
    if (key.startsWith('_') || !PROMPT_KEY.test(key) || typeof value !== 'string') continue;
    if (!fields.some(f => f.key === key)) fields.push({ key, label: key, value });
  }
  return fields;
}

/** Validates a fields list from a PUT body; returns an error message or null. Pure. */
function promptFieldsError(fields) {
  if (!Array.isArray(fields)) return 'fields must be an array';
  if (fields.length > PROMPT_MAX_FIELDS) return `at most ${PROMPT_MAX_FIELDS} fields`;
  const seen = new Set();
  for (const f of fields) {
    if (!f || typeof f !== 'object') return 'invalid field';
    if (typeof f.key !== 'string' || !PROMPT_KEY.test(f.key)) {
      return `invalid key "${String(f.key ?? '')}" — letters, digits, "-" and "_", starting with a letter, ≤ 64 chars`;
    }
    const lower = f.key.toLowerCase();
    if (seen.has(lower)) return `duplicate key "${f.key}"`;
    seen.add(lower);
    if (f.label != null && (typeof f.label !== 'string' || f.label.length > PROMPT_MAX_LABEL)) return `invalid label for "${f.key}"`;
    if (f.value != null && (typeof f.value !== 'string' || f.value.length > PROMPT_MAX_VALUE)) return `invalid value for "${f.key}"`;
  }
  return null;
}

async function loadPrompts() {
  try {
    const { _id, _rev, ...data } = await getPromptsDb().get(PROMPTS_DOC_ID);
    return normalisePrompts(data);
  } catch (err) {
    if (err.statusCode === 404) return normalisePrompts(null);
    throw err;
  }
}

async function savePrompts(fields) {
  await upsertDoc(getPromptsDb(), PROMPTS_DOC_ID, { fields });
}

router.get('/settings', (req, res) => {
  res.json({ apiKeyConfigured: !!API_KEY, version, branch: _branch, repository: repository || '', mcpServerPath: MCP_SERVER_PATH || '' });
});

// Flat { key: value } (format read by external tools); ?fields=1 → { fields: [{ key, label, value }] }
router.get('/prompts', async (req, res) => {
  try {
    const fields = await loadPrompts();
    if (req.query.fields) return res.json({ fields });
    res.json(Object.fromEntries(fields.map(f => [f.key, f.value])));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// One prompt: { key, label, value }; ?format=text → the value as text/plain
router.get('/prompts/:key', async (req, res, next) => {
  try {
    const field = (await loadPrompts()).find(f => f.key === req.params.key);
    if (!field) return next();   // 404 further down (a board named "prompts" keeps its routes)
    if (req.query.format === 'text') {
      res.set('X-Content-Type-Options', 'nosniff');
      return res.type('text/plain; charset=utf-8').send(field.value);
    }
    res.json(field);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Body { fields: [{ key, label?, value? }] } replaces the list (order kept).
// Old flat body { key: value, … } updates / adds those keys and keeps the others.
router.put('/prompts', writeRateLimit, async (req, res) => {
  try {
    const body = req.body || {};
    let fields;
    if (Array.isArray(body.fields)) {
      fields = body.fields;
    } else {
      fields = await loadPrompts();
      for (const [key, value] of Object.entries(body)) {
        const f = fields.find(x => x.key === key);
        if (f) f.value = value;
        else fields.push({ key, label: key, value });
      }
    }
    const err = promptFieldsError(fields);
    if (err) return res.status(400).json({ error: err });
    fields = fields.map(f => ({ key: f.key, label: (f.label || '').trim() || f.key, value: f.value || '' }));
    await savePrompts(fields);
    res.json({ ok: true, fields });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
module.exports.normalisePrompts  = normalisePrompts;
module.exports.promptFieldsError = promptFieldsError;
