'use strict';
// lib/routes/modelDrills.js — RBI points per model, the switch-off plan
// and timed switch-off drills. Mounted inside modelInventory.js, so the feature flag, the sign-in
// and the team rules (access.js) already apply.
//
//   GET    /points              every model with the RBI points its record does not answer yet
//   POST   /points/models       add a model from a name and a type; Halvor gives the ID
//   GET    /switch-plan         every live model: who may stop it, the steps, what takes over, the last test
//   POST   /switch-plan         the same as a PDF
//   GET    /drills              models that can be drilled, and every drill
//   POST   /models/:id/drills   start the clock
//   POST   /drills/:id/steps    a note, the stop, the result, or cancel

const crypto = require('crypto');
const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const { TYPES, FIELDS } = require('../domain/modelInventory/catalog');
const { pointsList } = require('../domain/modelInventory/points');
const DR = require('../domain/modelInventory/drills');
const SP = require('../domain/modelInventory/switchPlan');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECT = `d.id, d.model_id, d.place, d.target_minutes, d.started_by, d.created_at, m.name, m.model_ref,
  COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'user_id' - 'drill_id' - 'account_email' ORDER BY s.id) FROM mi_drill_steps s WHERE s.drill_id = d.id AND s.user_id = d.user_id), '[]'::jsonb) AS steps`;

function addDrillRoutes(router, { pool, uid, email, safely, tx, locked, event, addEntry, readSettings, loadModels, organisation, MAX_MODELS, Refused }) {
  const load = async (db, userId) => loadModels(db, userId, await readSettings(db, userId), logic.todayIST());
  const words = (v, label, max, o) => { const t = V.text(v, label, max, o); if (t.error) throw new Refused(400, t.error); return t.value; };

  const pointsView = async (userId) => ({ today: logic.todayIST(), types: TYPES, fields: FIELDS, models: pointsList(await load(pool, userId)) });
  router.get('/points', safely(async (req, res) => { res.json(await pointsView(uid(req))); }));

  router.post('/points/models', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const v = V.modelFields({ model_ref: 'x', name: b.name, model_type: b.model_type || null, status: b.live === true ? 'Live' : 'Proposed' }, { partial: false });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    const id = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const have = (await db.query(`SELECT lower(model_ref) AS ref, lower(name) AS name FROM mi_models WHERE user_id = $1`, [userId])).rows;
      if (have.length >= MAX_MODELS) throw new Refused(400, `The inventory holds up to ${MAX_MODELS} entries.`);
      if (have.some((m) => m.name === v.value.name.toLowerCase())) throw new Refused(409, 'A model with this name is already on the list.', { field: 'name' });
      const refs = new Set(have.map((m) => m.ref));
      let n = 1;
      const ref = () => `M-${String(n).padStart(3, '0')}`;
      while (refs.has(ref().toLowerCase())) n++;
      return (await addEntry(db, userId, req, { ...v.value, model_ref: ref() })).id;
    });
    res.status(201).json({ id, ...(await pointsView(userId)) });
  }));

  const planView = async (userId) => {
    const models = await load(pool, userId);
    const r = await pool.query(`SELECT DISTINCT ON (model_id) model_id, result, to_char(tested_on, 'YYYY-MM-DD') AS on, minutes_to_stop::float AS minutes FROM mi_switch_tests WHERE user_id = $1 ORDER BY model_id, mi_switch_tests.tested_on DESC, id DESC`, [userId]);
    const rows = SP.planRows(models, new Map(r.rows.map(({ model_id: id, ...t }) => [id, t])));
    return { today: logic.todayIST(), rows, counts: SP.counts(rows) };
  };
  router.get('/switch-plan', safely(async (req, res) => { res.json(await planView(uid(req))); }));

  router.post('/switch-plan', safely(async (req, res) => {
    const userId = uid(req), { today, rows } = await planView(userId);
    const pdf = await SP.planPdf({ organisation: await organisation(userId), today, rows, demo: !!req.mi.demo });
    await event(pool, userId, req, 'switch_plan', null, { sha256: crypto.createHash('sha256').update(pdf).digest('hex'), entries: rows.length });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="switch-off-plan-${today}.pdf"` });
    res.send(pdf);
  }));

  const drillsView = async (userId) => {
    const models = (await load(pool, userId)).filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned');
    const files = models.flatMap((m) => m.proofs).filter((p) => p.about === 'drill');
    const rows = (await pool.query(`SELECT ${SELECT} FROM mi_drills d JOIN mi_models m ON m.id = d.model_id AND m.user_id = d.user_id WHERE d.user_id = $1 ORDER BY d.created_at DESC LIMIT 500`, [userId])).rows;
    return {
      now: new Date().toISOString(), places: DR.PLACES, drills: rows.map(DR.settle).map((d) => ({ ...d, proofs: files.filter((p) => p.ref_id === d.id) })),
      models: models.map((m) => ({ id: m.id, name: m.name, model_ref: m.model_ref, model_type: m.model_type, status: m.status, fallback: m.fallback, switch_off_by: m.switch_off_by, last_passed_on: m.last_switch_test_on, next_on: m.next_switch_test_on })),
    };
  };
  router.get('/drills', safely(async (req, res) => { res.json(await drillsView(uid(req))); }));

  router.post('/models/:id/drills', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!DR.PLACES.includes(b.place)) throw new Refused(400, 'Choose the test system or the live system.', { field: 'place' });
    const target = b.target_minutes === undefined || b.target_minutes === null || b.target_minutes === '' ? null : Number(b.target_minutes);
    if (target !== null && !(Number.isInteger(target) && target >= 1 && target <= 10080)) throw new Refused(400, 'The target must be a whole number of minutes.', { field: 'target_minutes' });
    const by = words(b.started_by, 'Your name', 300, { required: true });
    const id = await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      if (m.status === 'Decommissioned') throw new Refused(400, 'This model is no longer in use.');
      const open = await db.query(`SELECT 1 FROM mi_drills d WHERE d.user_id = $1 AND d.model_id = $2 AND NOT EXISTS (SELECT 1 FROM mi_drill_steps s WHERE s.drill_id = d.id AND s.kind IN ('Finished', 'Cancelled'))`, [userId, m.id]);
      if (open.rowCount) throw new Refused(409, 'A drill on this model is already running.', { code: 'STATE_CHANGED' });
      const r = await db.query(`INSERT INTO mi_drills (user_id, model_id, place, target_minutes, started_by, account_email) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [userId, m.id, b.place, target, by, email(req)]);
      await event(db, userId, req, 'drill', m, { drill_id: r.rows[0].id, did: 'started', by });
      return r.rows[0].id;
    });
    res.status(201).json({ id, ...(await drillsView(userId)) });
  }));

  router.post('/drills/:id/steps', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, kind = b.kind;
    if (!DR.STEPS.includes(kind)) throw new Refused(400, 'Choose a note, the stop, the result or cancel.');
    if (!UUID.test(req.params.id)) throw new Refused(404, 'Drill not found.');
    const note = words(b.note, 'What happened', 2000, { long: true, required: kind === 'Note' });
    await tx(async (db) => {
      const of = await db.query(`SELECT model_id FROM mi_drills WHERE id = $1 AND user_id = $2`, [req.params.id, userId]);
      if (!of.rowCount) throw new Refused(404, 'Drill not found.');
      const m = await locked(db, userId, of.rows[0].model_id); // every step waits its turn here
      const d = DR.settle((await db.query(`SELECT ${SELECT} FROM mi_drills d JOIN mi_models m ON m.id = d.model_id WHERE d.id = $1 AND d.user_id = $2`, [req.params.id, userId])).rows[0]);
      if (d.state === 'Finished' || d.state === 'Cancelled') throw new Refused(409, 'This drill has ended.', { code: 'STATE_CHANGED' });
      if (kind === 'Stopped' && d.state === 'Stopped') throw new Refused(409, 'The clock is already stopped.', { code: 'STATE_CHANGED' });
      const s = { stopped: null, nothing_calls: null, fallback_worked: null, result: null, done_by: null };
      if (kind === 'Finished') {
        for (const k of ['stopped', 'nothing_calls', 'fallback_worked']) { if (typeof b[k] !== 'boolean') throw new Refused(400, 'Answer all three questions.', { field: k }); s[k] = b[k]; }
        if (s.stopped && d.state !== 'Stopped') throw new Refused(400, 'Stop the clock first.');
        s.done_by = words(b.done_by, 'Who checked', 300, { required: true });
        s.result = DR.resultOf(s, d.minutes, d.target_minutes);
      }
      // The moment itself, not when this transaction began waiting for the lock.
      await db.query(`INSERT INTO mi_drill_steps (user_id, drill_id, kind, note, stopped, nothing_calls, fallback_worked, result, done_by, account_email, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, clock_timestamp())`,
        [userId, d.id, kind, note, s.stopped, s.nothing_calls, s.fallback_worked, s.result, s.done_by, email(req)]);
      if (kind === 'Finished') {
        // The drill counts as a switch-off test, so due dates, reports and the RBI points follow from it.
        await db.query(`INSERT INTO mi_switch_tests (user_id, model_id, tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop, tested_by, result, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [userId, m.id, logic.todayIST(new Date(d.created_at)), DR.howOf(d), s.stopped, s.nothing_calls, s.fallback_worked, s.stopped ? d.minutes : null, s.done_by, s.result, note]);
        await event(db, userId, req, 'switch_test', m, { result: s.result, tested_on: logic.todayIST(new Date(d.created_at)) });
      }
      if (kind === 'Cancelled') await event(db, userId, req, 'drill', m, { drill_id: d.id, did: 'cancelled', why: note });
    });
    res.status(201).json(await drillsView(userId));
  }));
}

module.exports = { addDrillRoutes };
