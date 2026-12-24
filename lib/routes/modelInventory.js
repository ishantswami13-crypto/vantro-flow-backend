'use strict';
// lib/routes/modelInventory.js — model inventory for regulated lenders.
//
//   GET    /api/model-inventory                          every model with tier, missing fields and points to fix, plus totals
//   GET    /api/model-inventory/status                   { enabled, ready } for the menu
//   POST   /api/model-inventory/models                   add a model
//   GET    /api/model-inventory/models/:id               one model with decisions, switch-off tests and history
//   PATCH  /api/model-inventory/models/:id               change fields
//   DELETE /api/model-inventory/models/:id               only an entry with no decisions or tests (added by mistake)
//   PUT    /api/model-inventory/models/:id/scores        score the eleven points
//   POST   /api/model-inventory/models/:id/tier-decision approve or change the tier (who and why)
//   POST   /api/model-inventory/models/:id/switch-tests  record a switch-off test
//   GET    /api/model-inventory/gaps                     the RBI gap tracker
//   PATCH  /api/model-inventory/gaps/:key                status, owner, due date, evidence
//   PUT    /api/model-inventory/settings                 weights, cut-offs, months, limits
//   GET    /api/model-inventory/template                 the blank workbook
//   POST   /api/model-inventory/import[?apply=1]         read a workbook; saves only with apply=1
//   POST   /api/model-inventory/report                   the Board report (PDF)
//
// Off unless FEATURE_MODEL_INVENTORY_ENABLED=true. Needs migration 080. The
// tenant comes from the verified JWT only and every statement is scoped by
// user_id. There is no AI here: people type, score and approve, and code adds up.

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { guardRouter } = require('./guardAsync');
const C = require('../domain/modelInventory/catalog');
const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const { readWorkbook } = require('../domain/modelInventory/importWorkbook');
const { boardReport } = require('../domain/modelInventory/report');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TEMPLATE = path.join(__dirname, '..', 'domain', 'modelInventory', 'model-inventory-template.xlsx');
const MAX_MODELS = 5000;
const uid = (req) => req.user?.userId || req.user?.id || null;
const email = (req) => (typeof req.user?.email === 'string' ? req.user.email.slice(0, 320) : null);
const KEYS = C.FIELDS.map((f) => f.key);
const DATES = new Set([...C.FIELDS.filter((f) => f.type === 'date').map((f) => f.key), 'scored_on']);
const SELECT_MODEL = ['id', ...[...KEYS, 'scored_on'].map((k) => (DATES.has(k) ? `to_char(${k}, 'YYYY-MM-DD') AS ${k}` : k)), 'scores', 'scored_by', 'score_note', 'created_at', 'updated_at'].join(', ');
const SELECT_DECISION = `id::text, model_id, action, scores, score, calc_tier, tier_before, tier_after, reason, decided_by, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, account_email, created_at`;

class Refused extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

async function readSettings(db, userId) {
  const r = await db.query(`SELECT settings FROM mi_settings WHERE user_id = $1`, [userId]);
  const checked = r.rowCount ? V.settings(r.rows[0].settings) : null;
  return checked && checked.value ? checked.value : C.DEFAULT_SETTINGS;
}

async function loadModels(db, userId, settings, today, onlyId = null) {
  const args = onlyId ? [userId, onlyId] : [userId];
  const one = (col) => (onlyId ? ` AND ${col} = $2` : '');
  const m = await db.query(`SELECT ${SELECT_MODEL} FROM mi_models WHERE user_id = $1${one('id')} ORDER BY lower(model_ref)`, args);
  const d = await db.query(`SELECT DISTINCT ON (model_id) ${SELECT_DECISION} FROM mi_tier_decisions WHERE user_id = $1${one('model_id')} ORDER BY model_id, mi_tier_decisions.id DESC`, args);
  const t = await db.query(`SELECT model_id, to_char(max(tested_on), 'YYYY-MM-DD') AS on FROM mi_switch_tests WHERE user_id = $1${one('model_id')} AND result = 'Pass' GROUP BY model_id`, args);
  const dec = new Map(d.rows.map((r) => [r.model_id, r])), pass = new Map(t.rows.map((r) => [r.model_id, r.on]));
  return m.rows.map((row) => ({ ...row, ...logic.computeModel(row, { decision: dec.get(row.id) || null, lastPass: pass.get(row.id) || null, settings, today }) }));
}

async function loadGaps(db, userId) {
  return (await db.query(`SELECT gap_key, status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1`, [userId])).rows;
}

const event = (db, userId, req, kind, model, detail) => db.query(
  `INSERT INTO mi_events (user_id, model_id, model_ref, kind, detail, account_email) VALUES ($1, $2, $3, $4, $5, $6)`,
  [userId, model?.id || null, model?.model_ref || null, kind, JSON.stringify(detail || {}), email(req)]);

async function insertModel(db, userId, value) {
  const keys = Object.keys(value);
  const r = await db.query(`INSERT INTO mi_models (user_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING ${SELECT_MODEL}`, [userId, ...keys.map((k) => value[k])]);
  return r.rows[0];
}

/** Saves the fields that really changed; returns { field: [before, after] }. */
async function updateModel(db, userId, before, value) {
  const keys = Object.keys(value).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(value[k] ?? null));
  if (!keys.length) return {};
  await db.query(`UPDATE mi_models SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [before.id, userId, ...keys.map((k) => value[k])]);
  return Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, value[k] ?? null]]));
}

/** One line in the tier history. `model` is a computed model, already locked. */
async function decide(db, userId, req, model, { action, tier, reason, decidedBy, decidedOn }) {
  const before = model.decision ? model.decision.tier_after : null;
  await db.query(
    `INSERT INTO mi_tier_decisions (user_id, model_id, action, scores, score, calc_tier, tier_before, tier_after, reason, decided_by, decided_on, account_email)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [userId, model.id, action, model.scores, model.calc.score, model.calc.tier, before, tier, reason, decidedBy, decidedOn, email(req)]);
}

function modelInventoryRouter({ pool, authMiddleware, isEnabled }) {
  const router = guardRouter(express.Router());
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  router.use(authMiddleware);

  const on = () => isEnabled('model_inventory_enabled');
  router.get('/status', async (req, res) => {
    if (!on()) return res.json({ enabled: false, ready: false });
    const r = await pool.query(`SELECT to_regclass('mi_models') IS NOT NULL AS ready`);
    res.json({ enabled: true, ready: r.rows[0].ready });
  });
  router.use((req, res, next) => (on() ? next() : res.status(404).json({ error: 'Not found' })));

  // Known refusals become a sentence; anything else goes to guardRouter's 500.
  const safely = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof Refused) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
      if (err.code === '42P01' || err.code === '42703') return res.status(503).json({ error: 'The model inventory needs a database update (migration 080) before it can be used.', code: 'MODEL_INVENTORY_UNAVAILABLE' });
      if (err.code === '23505') return res.status(409).json({ error: 'Another entry already has that Model ID.', field: 'model_ref' });
      throw err;
    }
  };
  const tx = async (fn) => {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const out = await fn(client); await client.query('COMMIT'); return out; } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
  };
  // Lock the row, then work it out: a decision is always about the scores as they are now.
  const locked = async (db, userId, id) => {
    if (!UUID.test(id)) throw new Refused(404, 'Model not found.');
    const r = await db.query(`SELECT id FROM mi_models WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
    if (!r.rowCount) throw new Refused(404, 'Model not found.');
    return (await loadModels(db, userId, await readSettings(db, userId), logic.todayIST(), id))[0];
  };
  const detail = async (userId, id) => {
    if (!UUID.test(id)) throw new Refused(404, 'Model not found.');
    const settings = await readSettings(pool, userId);
    const [model] = await loadModels(pool, userId, settings, logic.todayIST(), id);
    if (!model) throw new Refused(404, 'Model not found.');
    const [decisions, tests, events] = await Promise.all([
      pool.query(`SELECT ${SELECT_DECISION} FROM mi_tier_decisions WHERE user_id = $1 AND model_id = $2 ORDER BY mi_tier_decisions.id DESC LIMIT 200`, [userId, id]),
      pool.query(`SELECT id::text, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop::float AS minutes_to_stop, tested_by, result, notes FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 ORDER BY mi_switch_tests.tested_on DESC, mi_switch_tests.id DESC LIMIT 200`, [userId, id]),
      pool.query(`SELECT id::text, kind, detail, account_email, created_at FROM mi_events WHERE user_id = $1 AND model_id = $2 ORDER BY mi_events.id DESC LIMIT 200`, [userId, id]),
    ]);
    return { model, settings, decisions: decisions.rows, tests: tests.rows, events: events.rows };
  };

  const lists = { status: C.STATUS, types: C.TYPES, tiers: C.TIERS, results: C.RESULT, gapStatus: C.GAP_STATUS, fields: C.FIELDS, factors: C.FACTORS, missing: C.MISSING, missingField: C.MISSING_FIELD, checks: C.CHECKS, rbi: C.RBI };

  router.get('/', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST();
    const settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const summary = logic.summarise(models, settings);
    const gaps = logic.computeGaps(await loadGaps(pool, userId), models, summary, today);
    res.json({ today, models, summary, settings, defaults: C.DEFAULT_SETTINGS, gapTotals: logic.gapTotals(gaps, today), lists });
  }));

  router.post('/models', safely(async (req, res) => {
    const userId = uid(req);
    const v = V.modelFields(req.body || {}, { partial: false });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    const id = await tx(async (db) => {
      const n = await db.query(`SELECT count(*)::int AS n FROM mi_models WHERE user_id = $1`, [userId]);
      if (n.rows[0].n >= MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      const m = await insertModel(db, userId, v.value);
      await event(db, userId, req, 'added', m, {});
      return m.id;
    });
    res.status(201).json(await detail(userId, id));
  }));

  router.get('/models/:id', safely(async (req, res) => { res.json({ ...(await detail(uid(req), req.params.id)), lists, today: logic.todayIST() }); }));

  router.patch('/models/:id', safely(async (req, res) => {
    const userId = uid(req);
    const v = V.modelFields(req.body || {}, { partial: true });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    await tx(async (db) => {
      const before = await locked(db, userId, req.params.id);
      const changes = await updateModel(db, userId, before, v.value);
      if (Object.keys(changes).length) await event(db, userId, req, 'changed', { ...before, ...v.value }, { changes });
    });
    res.json(await detail(userId, req.params.id));
  }));

  router.delete('/models/:id', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      const t = await db.query(`SELECT 1 FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 LIMIT 1`, [userId, m.id]);
      if (m.decision || t.rowCount) throw new Refused(409, 'This entry has a tier decision or a switch-off test on record, so it cannot be deleted. Set its status to Decommissioned instead.');
      await event(db, userId, req, 'deleted', m, { name: m.name, status: m.status });
      await db.query(`DELETE FROM mi_models WHERE id = $1 AND user_id = $2`, [m.id, userId]);
    });
    res.json({ success: true });
  }));

  router.put('/models/:id/scores', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const scores = V.scoreList(b.scores);
    if (!scores) throw new Refused(400, 'Give each of the eleven points a score of 1, 2 or 3.');
    const by = V.text(b.scored_by, 'Your name', 300, { required: true });
    const note = V.text(b.score_note, 'The reason', 4000, { long: true });
    if (by.error || note.error) throw new Refused(400, by.error || note.error);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'A fixed rule has no risk tier. Change it to Model or Unsure to score it.');
      await db.query(`UPDATE mi_models SET scores = $3, scored_by = $4, scored_on = $5, score_note = $6, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [m.id, userId, scores, by.value, logic.todayIST(), note.value]);
      const was = m.calc ? { score: m.calc.score, tier: m.calc.tier } : null;
      const now = logic.calcScore(scores, await readSettings(db, userId));
      await event(db, userId, req, 'scored', m, { by: by.value, was, now: { score: now.score, tier: now.tier } });
    });
    res.json(await detail(userId, req.params.id));
  }));

  // Approve the tier from the score, or choose another. Both need a name and a
  // reason. The screen sends back what it showed, so nobody approves a score
  // that changed while they were reading.
  router.post('/models/:id/tier-decision', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (b.action !== 'approve' && b.action !== 'change') throw new Refused(400, 'Choose to approve the tier or to change it.');
    const who = V.text(b.decided_by, 'The name of the person deciding', 300, { required: true });
    const why = V.text(b.reason, 'A reason', 4000, { required: true, long: true });
    if (who.error || why.error) throw new Refused(400, who.error || why.error, { field: who.error ? 'decided_by' : 'reason' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (!m.calc) throw new Refused(400, m.kind === 'Rule' ? 'A fixed rule has no risk tier.' : 'Score this model first.');
      if (b.seen?.score !== m.calc.score || b.seen?.tier !== m.calc.tier) throw new Refused(409, 'The score changed while this page was open. Read it again before deciding.', { code: 'SCORE_CHANGED' });
      const tier = b.action === 'approve' ? m.calc.tier : b.tier;
      if (!C.TIERS.includes(tier)) throw new Refused(400, 'Choose High, Medium or Low.', { field: 'tier' });
      if (b.action === 'change' && tier === m.calc.tier) throw new Refused(400, `The score already gives ${tier}. Approve it, or choose a different tier.`, { field: 'tier' });
      await decide(db, userId, req, m, { action: b.action === 'approve' ? 'Approved' : 'Changed', tier, reason: why.value, decidedBy: who.value, decidedOn: logic.todayIST() });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/models/:id/switch-tests', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const today = logic.todayIST();
    const on = V.isoDate(b.tested_on);
    if (!on || on > today) throw new Refused(400, 'Give the date of the test, today or earlier.', { field: 'tested_on' });
    if (!C.RESULT.includes(b.result)) throw new Refused(400, 'Choose Pass, Fail or Partly.', { field: 'result' });
    const by = V.text(b.tested_by, 'Who tested it', 300, { required: true });
    const how = V.text(b.how, 'How it was tested', 4000, { long: true }), notes = V.text(b.notes, 'Notes', 4000, { long: true });
    if (by.error || how.error || notes.error) throw new Refused(400, by.error || how.error || notes.error);
    const yn = (v) => (typeof v === 'boolean' ? v : null);
    if (b.result === 'Pass' && (yn(b.stopped) !== true || yn(b.nothing_calls) !== true || yn(b.fallback_worked) !== true)) throw new Refused(400, 'A test passes only if the model stopped, nothing still calls it and the fallback worked.', { field: 'result' });
    const minutes = b.minutes_to_stop === null || b.minutes_to_stop === undefined || b.minutes_to_stop === '' ? null : Number(b.minutes_to_stop);
    if (minutes !== null && !(minutes >= 0 && minutes < 1e6)) throw new Refused(400, 'Minutes to stop must be a number.', { field: 'minutes_to_stop' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      await db.query(
        `INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [userId, m.id, on, how.value, yn(b.stopped), yn(b.nothing_calls), yn(b.fallback_worked), minutes, by.value, b.result, notes.value]);
      await event(db, userId, req, 'switch_test', m, { result: b.result, tested_on: on });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.get('/gaps', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST();
    const settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const gaps = logic.computeGaps(await loadGaps(pool, userId), models, logic.summarise(models, settings), today);
    res.json({ today, gaps, totals: logic.gapTotals(gaps, today), statuses: C.GAP_STATUS, rbi: C.RBI });
  }));

  router.patch('/gaps/:key', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, key = req.params.key;
    if (!C.GAPS.some((g) => g.key === key)) throw new Refused(404, 'Requirement not found.');
    const set = {};
    if (b.status !== undefined) { if (!C.GAP_STATUS.includes(b.status)) throw new Refused(400, 'Choose a status from the list.'); set.status = b.status; }
    if (b.due_on !== undefined) { if (b.due_on && !V.isoDate(b.due_on)) throw new Refused(400, 'The due date must be a date.'); set.due_on = b.due_on || null; }
    for (const [k, label, max] of [['owner', 'Owner', 300], ['missing', 'What is missing', 4000], ['evidence', 'Evidence', 4000]]) {
      if (b[k] === undefined) continue;
      const t = V.text(b[k], label, max, { long: k !== 'owner' });
      if (t.error) throw new Refused(400, t.error);
      set[k] = t.value;
    }
    if (!Object.keys(set).length) throw new Refused(400, 'Nothing to change.');
    await tx(async (db) => {
      await db.query(`INSERT INTO mi_gaps (user_id, gap_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, key]);
      const before = (await db.query(`SELECT status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1 AND gap_key = $2 FOR UPDATE`, [userId, key])).rows[0];
      const keys = Object.keys(set).filter((k) => (before[k] ?? null) !== set[k]);
      if (!keys.length) return;
      await db.query(`UPDATE mi_gaps SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = NOW() WHERE user_id = $1 AND gap_key = $2`, [userId, key, ...keys.map((k) => set[k])]);
      await event(db, userId, req, 'gap', null, { gap_key: key, changes: Object.fromEntries(keys.map((k) => [k, [before[k] ?? null, set[k]]])) });
    });
    const today = logic.todayIST(), settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const gaps = logic.computeGaps(await loadGaps(pool, userId), models, logic.summarise(models, settings), today);
    res.json({ gap: gaps.find((g) => g.key === key), totals: logic.gapTotals(gaps, today) });
  }));

  const saveSettings = async (db, userId, req, value) => {
    const before = await readSettings(db, userId);
    if (JSON.stringify(before) === JSON.stringify(value)) return false;
    await db.query(`INSERT INTO mi_settings (user_id, settings) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()`, [userId, JSON.stringify(value)]);
    await event(db, userId, req, 'settings', null, { before, after: value });
    return true;
  };
  router.put('/settings', safely(async (req, res) => {
    const v = V.settings(req.body);
    if (v.error) throw new Refused(400, v.error);
    await tx((db) => saveSettings(db, uid(req), req, v.value));
    res.json({ settings: v.value });
  }));

  router.get('/template', safely(async (req, res) => {
    res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="model-inventory-template.xlsx"' });
    res.send(await fs.readFile(TEMPLATE));
  }));

  // Two steps with the same file: first what would change, then ?apply=1 with
  // the fingerprint of that preview, so the person saves what they were shown.
  router.post('/import', upload.single('file'), safely(async (req, res) => {
    if (!req.file) throw new Refused(400, 'Choose a file to import.');
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose an Excel or CSV file.');
    const book = readWorkbook(req.file.buffer, req.file.originalname);
    if (book.error) throw new Refused(400, book.error);
    const userId = uid(req), apply = req.query.apply === '1', today = logic.todayIST();

    const result = await tx(async (db) => {
      if (apply) await db.query(`SELECT id FROM mi_models WHERE user_id = $1 FOR UPDATE`, [userId]);
      const settingsNow = await readSettings(db, userId);
      const existing = await loadModels(db, userId, settingsNow, today);
      const by = new Map(existing.map((m) => [m.model_ref.toLowerCase(), m]));
      const rows = book.models.map((m) => {
        const old = by.get(m.model_ref.toLowerCase());
        const changed = old ? Object.keys(m.values).filter((k) => k !== 'model_ref' && (old[k] ?? null) !== m.values[k]) : [];
        const newScores = m.scoring && (!old || !old.scores || old.scores.some((s, i) => s !== m.scoring.scores[i]));
        return { ...m, old, changed, newScores, action: !old ? 'new' : changed.length || newScores ? 'update' : 'same' };
      });
      if (existing.length + rows.filter((r) => r.action === 'new').length > MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      const settingsChange = !!book.settings && JSON.stringify(book.settings) !== JSON.stringify(settingsNow);
      const preview = {
        rows: rows.map((r) => ({ line: r.line, model_ref: r.model_ref, name: r.name, action: r.action, changed: r.changed, scored: !!r.newScores, approval: r.approval ? r.approval.tier : null, warnings: r.warnings })),
        skipped: book.skipped, notes: book.notes, settings: settingsChange, gaps: book.gaps.length, tests: book.tests.length,
        counts: { new: rows.filter((r) => r.action === 'new').length, update: rows.filter((r) => r.action === 'update').length, same: rows.filter((r) => r.action === 'same').length, skipped: book.skipped.filter((s) => s.problem).length },
      };
      const fingerprint = crypto.createHash('sha256').update(req.file.buffer).update(JSON.stringify(preview)).digest('hex');
      if (!apply) return { ...preview, fingerprint };
      if (req.body?.fingerprint !== fingerprint) throw new Refused(409, 'The inventory or the file changed since the preview. Check it again.', { code: 'PREVIEW_STALE' });

      if (settingsChange) await saveSettings(db, userId, req, book.settings);
      const settings = settingsChange ? book.settings : settingsNow;
      const ids = new Map();
      for (const r of rows) {
        const scoring = r.newScores ? { ...r.scoring, scored_on: r.scoring.scored_on || today } : {};
        let m = r.old;
        if (!m) {
          m = await insertModel(db, userId, { ...r.values, ...scoring });
          await event(db, userId, req, 'imported', m, { file: req.file.originalname.slice(0, 200) });
        } else if (r.action === 'update') {
          const values = { ...r.values, ...scoring };
          delete values.model_ref;
          const changes = await updateModel(db, userId, m, values);
          await event(db, userId, req, 'imported', m, { file: req.file.originalname.slice(0, 200), changes });
        }
        ids.set(r.model_ref.toLowerCase(), m.id);
        if (r.approval && r.values.kind !== 'Rule') {
          const [now] = await loadModels(db, userId, settings, today, m.id);
          const have = now.decision;
          const known = have && have.decided_on === r.approval.decided_on && have.decided_by === r.approval.decided_by && have.tier_after === r.approval.tier;
          // An older approval from the file never replaces a newer one made here.
          if (now.calc && !known && r.approval.decided_on <= today && (!have || have.decided_on < r.approval.decided_on)) {
            await decide(db, userId, req, now, { action: 'Imported', tier: r.approval.tier, reason: r.approval.reason || 'Approved in the workbook that was imported.', decidedBy: r.approval.decided_by, decidedOn: r.approval.decided_on });
          }
        }
      }
      for (const t of book.tests) {
        const id = ids.get(t.model_ref.toLowerCase());
        await db.query(
          `INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes)
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 WHERE NOT EXISTS (SELECT 1 FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2 AND tested_on = $3::date AND how IS NOT DISTINCT FROM $4 AND result = $10)`,
          [userId, id, t.tested_on, t.how, t.stopped, t.nothing_calls, t.fallback_worked, t.minutes_to_stop, t.tested_by, t.result, t.notes]);
      }
      for (const g of book.gaps) {
        await db.query(
          `INSERT INTO mi_gaps (user_id, gap_key, status, owner, due_on, missing, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (user_id, gap_key) DO UPDATE SET status = EXCLUDED.status, owner = COALESCE(EXCLUDED.owner, mi_gaps.owner), due_on = COALESCE(EXCLUDED.due_on, mi_gaps.due_on),
             missing = COALESCE(EXCLUDED.missing, mi_gaps.missing), evidence = COALESCE(EXCLUDED.evidence, mi_gaps.evidence), updated_at = NOW()`,
          [userId, g.gap_key, g.status, g.owner, g.due_on, g.missing, g.evidence]);
      }
      if (book.gaps.length) await event(db, userId, req, 'gaps_imported', null, { file: req.file.originalname.slice(0, 200), count: book.gaps.length });
      return { ...preview, applied: true };
    });
    res.json(result);
  }));

  router.post('/report', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST();
    const settings = await readSettings(pool, userId);
    const models = await loadModels(pool, userId, settings, today);
    const summary = logic.summarise(models, settings);
    const gaps = logic.computeGaps(await loadGaps(pool, userId), models, summary, today);
    const who = await pool.query(`SELECT business_name, email FROM users WHERE id = $1`, [userId]);
    const decisions = await pool.query(
      `SELECT d.action, d.calc_tier, d.tier_after, d.reason, d.decided_by, to_char(d.decided_on, 'YYYY-MM-DD') AS decided_on, m.name, m.model_ref
         FROM mi_tier_decisions d JOIN mi_models m ON m.id = d.model_id AND m.user_id = d.user_id
        WHERE d.user_id = $1 AND d.decided_on > $2::date - INTERVAL '12 months' ORDER BY d.decided_on DESC, d.id DESC`, [userId, today]);
    const pdf = await boardReport({ organisation: who.rows[0]?.business_name || 'Your company', preparedBy: who.rows[0]?.email || null, today, models, summary, gaps, gapTotals: logic.gapTotals(gaps, today), settings, decisions: decisions.rows });
    await event(pool, userId, req, 'report', null, { sha256: crypto.createHash('sha256').update(pdf).digest('hex'), entries: models.length });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="model-risk-report-${today}.pdf"` });
    res.send(pdf);
  }));

  return router;
}

module.exports = { modelInventoryRouter };
