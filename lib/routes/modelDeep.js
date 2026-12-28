'use strict';
// lib/routes/modelDeep.js — tests that find something out from a lender's own
// files. Mounted inside modelInventory.js, so the feature flag, the sign-in and
// the team rules (access.js) already apply.
//
//   GET    /deep/tests                        the tests and what each one asks
//   GET    /deep/template                     an example points table (CSV)
//   POST   /deep/panel                        a made-up set of test cases (CSV)
//   GET    /deep/jobs/:id                     a test that is still running
//   GET    /models/:id/deep                   approved points tables and past tests of a model
//   POST   /models/:id/scorecards[?check=1]   put in an approved points table; check=1 only reads it
//   POST   /models/:id/score-one              one loan, added up line by line
//   POST   /models/:id/deep/:kind/look        what a person must confirm before the run
//   POST   /models/:id/deep/:kind             run it; keeps the result, proposes findings
//   POST   /models/:id/deep/replay/affected   the loans that differ (CSV, made on request, not kept)
//   GET    /deep/:id                          one test
//   GET    /deep/:id/pdf                      its report
//
// kind: replay, weak-spots, retest, provisions, answers or values. The files stay in memory for
// the length of the test. Only results and fingerprints are stored.

const crypto = require('crypto');
const multer = require('multer');
const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const { TESTS, work, findingsOf } = require('../domain/modelInventory/deep');
const { readCard, checkCard, cardTemplate, binText } = require('../domain/modelInventory/deep/card');
const { isForecast } = require('../domain/modelInventory/validationPlan');
const { scoreOne } = require('../domain/modelInventory/deep/replay');
const { panel } = require('../domain/modelInventory/deep/retest');
const { deepReport } = require('../domain/modelInventory/deep/report');
const { byHand } = require('../domain/modelInventory/deep/byHand');
const { longJobs } = require('../http/longJob');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE = 60 * 1024 * 1024, MAX_ALL = 80 * 1024 * 1024;
// What a person may set for each test. Anything else is dropped, so it can neither steer the test nor be stored.
const OPTIONS = {
  replay: ['id', 'date', 'score', 'decision', 'final', 'amount', 'amount_unit', 'blanks', 'not_blank', 'units', 'rule', 'groups'],
  'weak-spots': ['score', 'higher_is_safer', 'date', 'outcome', 'outcome_months', 'as_of', 'decision', 'final', 'amount', 'amount_unit', 'id', 'groups', 'scope', 'order', 'blanks'],
  retest: ['id', 'answer', 'runs', 'inputs', 'blanks', 'drop_altered', 'cutoff', 'move', 'share'],
  answers: ['id', 'mark', 'topic', 'marker', 'made_limit', 'bad_limit'],
  values: ['id', 'part', 'read', 'real', 'group', 'how', 'near', 'far', 'lean', 'wrong', 'blanks'],
  provisions: ['grade', 'loans', 'exposure', 'pd', 'lgd', 'defaults', 'unit', 'window_months', 'pd_months', 'pd_written', 'lgd_written', 'exposure_on', 'defaults_from', 'defaults_to', 'confirmed', 'correlation', 'score_check', 'book'],
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const CARD = `id, model_id, version, card, approved_by, to_char(approved_on, 'YYYY-MM-DD') AS approved_on, note, file_sha256, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, created_at`;
const TEST = `id, model_id, kind, label, to_char(data_to, 'YYYY-MM-DD') AS data_to, scorecard_id, state, files, run_by, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, created_at`;

function addDeepRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, hand, organisation, Refused }) {
  // Loaded here because modelTeam.js is mounted by the same parent.
  const { suggestFindings, sealOf } = require('./modelTeam');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 12, fieldSize: 200_000, fields: 40 } });
  const jobs = longJobs({ who: (req) => `${req.user?.userId || req.user?.id}:${uid(req)}`, busy: 'Your last test is still running. Wait until it is done.' });
  // A file that is too large is a sentence, not a server error.
  const take = (req, res, next) => upload.array('files', 12)(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'A file is larger than 60 MB. Split it by period, or leave out columns.' : 'Choose up to 12 files.' });
    return next(err);
  });
  const words = (v, label, max, o) => { const t = V.text(v, label, max, o); if (t.error) throw new Refused(400, t.error); return t.value; };
  const past = (v, label, field) => { const d = V.isoDate(v); if (!d || d > logic.todayIST()) throw new Refused(400, `${label} must be a date, today or earlier.`, { field }); return d; };
  const json = (v, what) => { if (v === undefined || v === '') return {}; if (typeof v === 'object' && v) return v; try { const j = JSON.parse(v); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch { /* said below */ } throw new Refused(400, `${what} could not be read.`); };
  const kindOf = (req) => { if (!Object.hasOwn(TESTS, req.params.kind)) throw new Refused(404, 'There is no such test.'); return req.params.kind; };
  const csv = (res, name, text) => { res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }); res.send(text); };

  const cards = async (db, userId, modelId) => (await db.query(`SELECT ${CARD} FROM mi_scorecards WHERE user_id = $1 AND model_id = $2 ORDER BY mi_scorecards.created_at DESC, mi_scorecards.id LIMIT 50`, [userId, modelId])).rows;
  const cardFor = async (userId, modelId, id) => {
    const all = await cards(pool, userId, modelId), c = id ? all.find((x) => x.id === id) : all[0];
    if (!c) throw new Refused(409, id ? 'This points table is not on record for the model.' : 'Put in the approved points table first. A model without one, such as machine learning, cannot be replayed: send it the same cases twice instead.', { code: 'NEEDS_SCORECARD' });
    return c;
  };
  const view = async (userId, modelId) => {
    const { model, suggestions } = await detail(userId, modelId);
    const tests = await pool.query(`SELECT ${TEST}, result->>'headline' AS headline FROM mi_deep_tests WHERE user_id = $1 AND model_id = $2 ORDER BY mi_deep_tests.created_at DESC LIMIT 200`, [userId, modelId]);
    return { model: { id: model.id, name: model.name, model_ref: model.model_ref, status: model.status, model_type: model.model_type }, kinds: TESTS_OUT, scorecards: await cards(pool, userId, modelId), tests: tests.rows, suggestions: suggestions.filter((s) => s.source?.deep_test_id) };
  };
  const TESTS_OUT = Object.entries(TESTS).map(([kind, t]) => ({ kind, title: t.title, asks: t.asks, paragraphs: t.paragraphs, files: t.single ? 1 : 12 }));

  router.get('/deep/tests', safely(async (req, res) => { res.json({ tests: TESTS_OUT }); }));
  router.get('/deep/template', safely(async (req, res) => { csv(res, 'points-table-example.csv', cardTemplate()); }));
  router.post('/deep/panel', safely(async (req, res) => {
    const p = panel(req.body || {});
    if (p.error) throw new Refused(400, p.error);
    csv(res, 'made-up-test-cases.csv', p.csv);
  }));
  router.get('/deep/jobs/:id', jobs.read);

  router.get('/models/:id/deep', safely(async (req, res) => { res.json(await view(uid(req), req.params.id)); }));

  router.post('/models/:id/scorecards', take, safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, file = req.files?.[0];
    const more = json(b.card, 'The scorecard');
    if (typeof more.higher_is_safer === 'string') more.higher_is_safer = more.higher_is_safer === 'true';
    const source = file ? file.buffer : Buffer.from(JSON.stringify(more)), r = file ? readCard(file.buffer, more) : checkCard(more);
    if (r.error) throw new Refused(400, r.error);
    const lines = r.value.characteristics.map((c) => ({ column: c.column, bins: c.bins.map((x) => ({ text: binText(x), points: x.points })) }));
    if (req.query.check === '1') { await detail(userId, req.params.id); return res.json({ card: r.value, lines }); }
    const row = { version: words(b.version || r.value.version, 'The version', 60, { required: true }), approved_by: words(b.approved_by, 'Who approved it', 300, { required: true }), approved_on: past(b.approved_on, 'The day it was approved', 'approved_on'), note: words(b.note, 'The note', 2000, { long: true }) };
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      const id = (await db.query(`INSERT INTO mi_scorecards (user_id, model_id, version, card, approved_by, approved_on, note, file_sha256, account_email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [userId, m.id, row.version, JSON.stringify({ ...r.value, version: row.version }), row.approved_by, row.approved_on, row.note, sha(source), email(req)])).rows[0].id;
      await event(db, userId, req, 'scorecard', m, { scorecard_id: id, version: row.version, approved_by: row.approved_by });
    });
    res.status(201).json(await view(userId, req.params.id));
  }));

  router.post('/models/:id/score-one', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    await detail(userId, req.params.id);
    const c = await cardFor(userId, req.params.id, b.scorecard_id), out = scoreOne(c.card, json(b.values, 'The values'), json(b.blanks, 'The codes for blank'));
    if (out.error) throw new Refused(400, out.error, { field: out.field });
    res.json({ ...out, version: c.version, approved_by: c.approved_by, approved_on: c.approved_on });
  }));

  /** The files and the settings of a request, checked, with the scorecard when the test needs one. */
  const ask = async (req, kind) => {
    const userId = uid(req), files = req.files || [];
    const { model } = await detail(userId, req.params.id);
    if (model.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
    if (TESTS[kind].single ? files.length !== 1 : files.length < 2) throw new Refused(400, TESTS[kind].single ? 'Choose one CSV file.' : 'Choose at least two CSV files: the same cases, sent at different times.');
    if (files.reduce((s, f) => s + f.size, 0) > MAX_ALL) throw new Refused(400, 'The files are larger than 80 MB together. Send fewer cases.');
    if (files.some((f) => !/\.(csv|txt)$/i.test(f.originalname || ''))) throw new Refused(400, 'Choose CSV files. In Excel: Save as, CSV UTF-8.');
    const all = json(req.body?.options, 'The settings'), options = Object.fromEntries(OPTIONS[kind].filter((k) => Object.hasOwn(all, k)).map((k) => [k, all[k]]));
    const scorecard = kind === 'replay' ? await cardFor(userId, req.params.id, all.scorecard_id) : null;
    return { userId, model, files, options, scorecard, given: { ...options, ...(scorecard && { card: scorecard.card }), ...(kind === 'values' && isForecast(model) && { signed: true }) } };
  };
  const refuse = (out) => { if (out.error) throw new Refused(out.busy ? 429 : 400, out.error, { ...(out.ask ? { ask: out.ask } : {}), ...(out.unit ? { unit: out.unit } : {}), ...(out.altered ? { altered: out.altered } : {}) }); return out; };

  router.post('/models/:id/deep/replay/affected', take, safely(async (req, res) => {
    const a = await ask(req, 'replay'), out = refuse(await work('replay', 'affected', a.files.map((f) => f.buffer), a.given));
    await tx(async (db) => { await event(db, a.userId, req, 'exported', await locked(db, a.userId, a.model.id), { what: 'loans whose live score differs', loans: out.count, sha256: sha(out.csv) }); });
    csv(res, `scores-that-differ-${a.model.model_ref.replace(/[^\w.-]+/g, '-')}.csv`, out.csv);
  }));

  router.post('/models/:id/deep/:kind/look', take, safely(async (req, res) => {
    const kind = kindOf(req), a = await ask(req, kind);
    res.json(refuse(await work(kind, 'look', a.files.map((f) => f.buffer), a.given)));
  }));

  router.post('/models/:id/deep/:kind', take, jobs.start(safely(async (req, res) => {
    const kind = kindOf(req), b = req.body || {}, a = await ask(req, kind);
    const label = words(b.label, 'A name for this data', 120, { required: true }), dataTo = past(b.data_to, 'The last date in the data', 'data_to'), runBy = words(b.run_by, 'Your name', 300, { required: true });
    if (kind === 'weak-spots' && !a.given.as_of) a.given.as_of = a.options.as_of = dataTo;
    const { state, result } = refuse(await work(kind, 'run', a.files.map((f) => f.buffer), a.given));
    const id = await tx(async (db) => {
      const m = await locked(db, a.userId, a.model.id), prints = a.files.map((f) => sha(f.buffer));
      // The same files with the same answers give the same numbers. A second copy would only look like a second test.
      const twin = (await db.query(`SELECT label, created_at FROM mi_deep_tests WHERE user_id = $1 AND model_id = $2 AND kind = $3 AND data_to = $4 AND scorecard_id IS NOT DISTINCT FROM $5 AND settings = $6::jsonb AND (SELECT jsonb_agg(f->'sha256') FROM jsonb_array_elements(files) f) = $7::jsonb AND created_at > NOW() - INTERVAL '1 day' ORDER BY created_at DESC LIMIT 1`,
        [a.userId, m.id, kind, dataTo, a.scorecard?.id || null, JSON.stringify(a.options), JSON.stringify(prints)])).rows[0];
      if (twin) throw new Refused(409, `This was already run today as "${twin.label}": the same files, date and settings. The numbers would be the same, so nothing was added.`, { code: 'SAME_RUN' });
      const r = await db.query(`INSERT INTO mi_deep_tests (user_id, model_id, kind, label, data_to, scorecard_id, settings, result, state, files, run_by, account_email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [a.userId, m.id, kind, label, dataTo, a.scorecard?.id || null, JSON.stringify(a.options), JSON.stringify(result), state, JSON.stringify(a.files.map((f) => ({ sha256: sha(f.buffer), bytes: f.size }))), runBy, email(req)]);
      await event(db, a.userId, req, 'deep_test', m, { deep_test_id: r.rows[0].id, test: TESTS[kind].title, label, state, by: runBy });
      await suggestFindings(db, a.userId, m, (x) => findingsOf(kind, { state, result, label, data_to: dataTo }, x), { deep_test_id: r.rows[0].id, test: TESTS[kind].title, label, data_to: dataTo });
      return r.rows[0].id;
    });
    res.status(201).json(await one(a.userId, id));
  })));

  const one = async (userId, id) => {
    if (!UUID.test(id)) throw new Refused(404, 'Test not found.');
    const t = (await pool.query(`SELECT ${TEST}, settings, result FROM mi_deep_tests WHERE user_id = $1 AND id = $2`, [userId, id])).rows[0];
    if (!t) throw new Refused(404, 'Test not found.');
    const c = t.scorecard_id ? (await pool.query(`SELECT ${CARD} FROM mi_scorecards WHERE user_id = $1 AND id = $2`, [userId, t.scorecard_id])).rows[0] : null;
    return { test: { ...t, by_hand: byHand(t.kind, t.settings) }, scorecard: c };
  };
  router.get('/deep/:id', safely(async (req, res) => { res.json(await one(uid(req), req.params.id)); }));
  router.get('/deep/:id/pdf', safely(async (req, res) => {
    const userId = uid(req), { test, scorecard } = await one(userId, req.params.id), { model } = await detail(userId, test.model_id), today = logic.todayIST();
    const pdf = await deepReport({ organisation: await organisation(userId), today, model, test, scorecard, preparedBy: email(req), seal: await sealOf(pool, userId), demo: !!req.mi.demo });
    await hand(req, res, { kind: 'deep_report', model, what: 'Deep test report', file: `${test.kind}-${model.model_ref.replace(/[^\w.-]+/g, '-')}-${test.data_to}.pdf`, type: 'application/pdf', bytes: pdf, detail: { deep_test_id: test.id } });
  }));
}

module.exports = { addDeepRoutes };
