'use strict';
// lib/routes/modelLifecycle.js — validations, findings, changes, performance
// checks and written validation reports. Mounted by modelInventory.js, which
// has already checked the sign-in and the feature flag, and passes its helpers.
//
//   POST  /models/:id/validations        record a finished validation, with its findings (new ones, and open ones to
//                                        `attach`) and the test `runs` that belong to it: [{ kind, id }]
//   POST  /validations/:id/reported      when and to whom it was reported (once)
//   POST  /models/:id/findings           raise a finding
//   PATCH /findings/:id                  edit, fix, accept the risk, or open again
//   POST  /models/:id/incidents         write down what went wrong
//   POST  /incidents/:id/steps           an update, that it stopped, or closing it with the cause
//   POST  /models/:id/changes            ask for a change
//   POST  /changes/:id/step              approve, refuse, made or dropped
//   POST  /models/:id/checks[?columns=1] check a file of scores (only results are kept)
//   POST  /models/:id/fairness[?columns=1] compare approvals between customer groups (only counts are kept)
//   POST  /models/:id/challenges[?columns=1] compare its score with a second one (only results are kept)
//   POST  /models/:id/overrides[?columns=1] count decisions against the model (only counts are kept)
//   GET   /validations/:id               the written report: sections, drafts, facts
//   PUT   /validations/:id/sections      write a section, or accept a draft
//   POST  /validations/:id/drafts        ask the local AI model for a first draft
//   POST  /drafts/:id/reject             turn a draft down
//   GET   /validations/:id/pdf           the report as a PDF
//   GET   /validations/:id/word          the same as a Word file, for comments
//   POST  /ai-switch                     turn AI help on or off (who and why)

const crypto = require('crypto');
const multer = require('multer');
const V = require('../domain/modelInventory/validate');
const LC = require('../domain/modelInventory/lifecycle');
const P = require('../domain/modelInventory/performance');
const F = require('../domain/modelInventory/fairness');
const NS = require('../domain/modelInventory/noScore');
const CH = require('../domain/modelInventory/challenger');
const OV = require('../domain/modelInventory/overrides');
const WP = require('../domain/modelInventory/workpaper');
const INC = require('../domain/modelInventory/incidents');
const AI = require('../domain/modelInventory/localAi');
const { beforeLive } = require('../domain/modelInventory/proof');
const logic = require('../domain/modelInventory/logic');
const { watchCheck } = require('../domain/modelInventory/helpers');
const { loadScorers } = require('./modelProof');
const { allows } = require('../domain/modelInventory/access');
const { day } = require('../domain/modelInventory/pdfKit');
const { among } = require('../domain/modelInventory/scorers');
const { validationReport, validationWord, unfinished } = require('../domain/modelInventory/validationReport');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether this server can draft, and whether this account has it switched on. */
async function aiState(db, userId) {
  const c = AI.config();
  const last = (await db.query(`SELECT is_on, decided_by, reason, created_at FROM mi_ai_switch WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [userId])).rows[0] || null;
  return { available: c.available, model: c.available ? c.model : null, on: c.available && !!last?.is_on, last };
}

function addLifecycleRoutes(router, { ai, pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, insertModel, readSettings, Refused }) {
  // Loaded here because modelTeam.js is mounted by the same parent.
  const { twoPeople, suggestFindings } = require('./modelTeam');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
  const today = () => logic.todayIST();

  /** Reads typed values by a small spec, or refuses with a sentence. */
  const read = (body, spec) => {
    const out = {};
    for (const [key, label, kind, o = {}] of spec) {
      const v = body?.[key];
      if (kind === 'date') {
        if (!v && !o.required) { out[key] = null; continue; }
        const d = V.isoDate(v);
        if (!d) throw new Refused(400, `${label} must be a date.`, { field: key });
        if (o.past && d > today()) throw new Refused(400, `${label} must be today or earlier.`, { field: key });
        out[key] = d;
      } else if (Array.isArray(kind)) {
        if (!kind.includes(v)) throw new Refused(400, `${label}: choose one from the list.`, { field: key });
        out[key] = v;
      } else {
        const r = V.text(v, label, kind === 'long' ? 4000 : o.max || 300, { required: o.required, explain: o.explain, long: kind === 'long' });
        if (r.error) throw new Refused(400, r.error, { field: key });
        out[key] = r.value;
      }
    }
    return out;
  };
  const insert = async (db, table, row) => {
    const keys = Object.keys(row);
    return (await db.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, keys.map((k) => row[k]))).rows[0].id;
  };
  // The parent model is locked first, always in this order, then the row is read.
  const rowOf = async (db, userId, table, id, name) => {
    const gone = () => new Refused(404, `${name} not found.`);
    if (!UUID.test(id)) throw gone();
    const at = (await db.query(`SELECT model_id FROM ${table} WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0];
    if (!at) throw gone();
    const model = await locked(db, userId, at.model_id);
    const row = (await db.query(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0].r;
    return { model, row };
  };
  const update = (db, table, userId, id, set) => {
    const keys = Object.keys(set);
    return db.query(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1 AND user_id = $2`, [id, userId, ...keys.map((k) => set[k])]);
  };
  const notOld = (iso, label, m, field) => { const bad = V.tooOld(iso, label, m.commissioned_on); if (bad) throw new Refused(400, bad, { field }); };
  /** Tests kept beside the model, for the workpaper of a validation. */
  const testsOf = async (db, userId, modelId) => ({
    switch: (await db.query(`SELECT id::text, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, how, stopped, nothing_calls, fallback_worked, minutes_to_stop::float AS minutes_to_stop, tested_by, result, notes, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_switch_tests WHERE user_id = $1 AND model_id = $2`, [userId, modelId])).rows,
    deep: (await db.query(`SELECT id, kind, label, to_char(data_to, 'YYYY-MM-DD') AS data_to, state, settings, result, files, run_by, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_deep_tests WHERE user_id = $1 AND model_id = $2`, [userId, modelId])).rows,
  });
  const notRule = (m) => { if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.'); };

  // ---- validations -------------------------------------------------------
  const LONG_NOTE = 15;
  const FINDING = [['title', 'The finding', 'short', { required: true, explain: true }], ['severity', 'Severity', LC.SEVERITY], ['detail', 'Details', 'long'], ['owner', 'Owner', 'short'], ['due_on', 'The due date', 'date']];

  router.post('/models/:id/validations', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const v = read(b, [['reason', 'Why it was validated', LC.REASONS], ['version', 'Version', 'short'], ['finished_on', 'The date it finished', 'date', { required: true, past: true }], ['validator', 'The validator', 'short', { required: true }],
      ['outcome', 'Outcome', LC.OUTCOMES], ['summary', 'A summary', 'long', { required: true, explain: true }], ['evidence', 'Evidence', 'long']]);
    if (typeof b.independent !== 'boolean') throw new Refused(400, 'Say whether the validator is independent of those who build, own or use the model.', { field: 'independent' });
    if (b.findings !== undefined && (!Array.isArray(b.findings) || b.findings.length > 50)) throw new Refused(400, 'Send up to 50 findings.');
    const findings = (b.findings || []).map((f) => read(f, FINDING));
    const attach = b.attach === undefined ? [] : b.attach;
    if (!Array.isArray(attach) || attach.length > 200 || attach.some((x) => !UUID.test(x))) throw new Refused(400, 'Choose the open findings from the list.', { field: 'attach' });
    if (v.outcome !== 'Fit for use' && !findings.length && !attach.length) throw new Refused(400, `Add at least one finding that explains "${v.outcome}".`, { field: 'findings' });
    // Its findings are the conditions, and a condition with no owner or date binds nobody.
    const loose = v.outcome === 'Fit with conditions' ? findings.findIndex((f) => !f.owner || !f.due_on) : -1;
    if (loose >= 0) throw new Refused(400, `"${findings[loose].title}" is a condition of this validation, so give it an owner and a date.`, { field: 'findings', at: loose });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notRule(m);
      notOld(v.finished_on, 'The date it finished', m, 'finished_on');
      if (b.independent) {
        // Typing in what an outside validator found is fine for a team of one, and "What an inspector will ask about" lists it. With the two-person rule on, the validator signs in.
        const pair = await twoPeople(db, userId), me = (await db.query(`SELECT owner_name FROM users WHERE id = $1`, [req.user.userId || req.user.id])).rows[0];
        const scorers = m.scores ? (await loadScorers(db, userId, m.id)).get(m.id) || [] : [];
        const why = LC.notIndependent(m, v.validator, pair ? { email: email(req), name: me?.owner_name } : {}, scorers);
        if (why) throw new Refused(400, why, { field: 'independent', code: 'NOT_INDEPENDENT' });
      }
      const old = m.life.findings.filter((f) => attach.includes(f.id));
      if (old.length !== new Set(attach).size || old.some((f) => f.status !== 'Open' || f.validation_id)) throw new Refused(409, 'One of the findings was closed, or already belongs to a validation. Open the page again and choose from the list.', { code: 'STATE_CHANGED', field: 'attach' });
      const runs = WP.pickRuns(b.runs, m, b.runs?.length ? await testsOf(db, userId, m.id) : {}, v.finished_on);
      if (runs.error) throw new Refused(400, runs.error, { field: 'runs' });
      // A test that found something, next to "Fit for use" with nothing said about it, is a report that contradicts itself.
      const bad = runs.value.length ? WP.runsOf(runs.value, m, await testsOf(db, userId, m.id)).filter((r) => r.bad) : [], about = read(b, [['runs_why', 'Why that is no finding', 'long', { explain: true }]]).runs_why || null;
      if (bad.length && !findings.length && !old.length && !about) throw new Refused(400, `${bad.length === 1 ? 'One test that you ticked' : `${bad.length} tests that you ticked`} found something: ${bad.slice(0, 3).map((r) => r.title).join('; ')}. Add a finding about it, or say why it is none. The report prints it.`, { code: 'EXPLAIN_RUNS', field: 'runs_why' });
      const vid = await insert(db, 'mi_validations', { user_id: userId, model_id: m.id, ...v, independent: b.independent, account_email: email(req) });
      for (const f of old) await update(db, 'mi_findings', userId, f.id, { validation_id: vid });
      for (const f of findings) await insert(db, 'mi_findings', { user_id: userId, model_id: m.id, validation_id: vid, source: 'Validation', ...f, raised_on: v.finished_on, raised_by: v.validator, account_email: email(req) });
      // The record asks for an independent validator, so only one of those fills an empty name.
      // With the two-person rule on, the validator signs in. Without it, an Editor could move the next validation by years alone.
      if (m.next_validation_on && logic.isLive(m) && !allows(req.mi.access, 'Approver') && !(await twoPeople(db, userId))) throw new Refused(403, 'This moves the next validation of a live model. Your team works without the two-person rule, so an Approver records it. With the rule on, the validator records it from their own account.', { code: 'NEEDS_ACCESS', need: 'Approver' });
      const fill = { ...(!m.last_validated_on || m.last_validated_on < v.finished_on ? { last_validated_on: v.finished_on } : {}), ...(!m.validator && b.independent ? { validator: v.validator } : {}) };
      const changes = await updateModel(db, userId, m, fill);
      await event(db, userId, req, 'validated', m, { validation_id: vid, outcome: v.outcome, by: v.validator, on: v.finished_on, findings: findings.length + old.length, attached: old.map((f) => f.id), runs: runs.value, ...(bad.length && about ? { runs_why: about } : {}), changes });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/validations/:id/reported', safely(async (req, res) => {
    const userId = uid(req);
    const v = read(req.body, [['reported_on', 'The date it was reported', 'date', { required: true, past: true }], ['reported_to', 'Who it was reported to', 'short', { required: true }], ['minute', 'The minute number', 'short', { max: 100 }]]);
    // The minute is kept with the name, so every paper that prints one prints the other.
    if (v.minute) v.reported_to = `${v.reported_to}, minute ${v.minute}`;
    delete v.minute;
    const id = await tx(async (db) => {
      const { model, row } = await rowOf(db, userId, 'mi_validations', req.params.id, 'Validation');
      if (row.reported_on) throw new Refused(409, 'This validation is already recorded as reported.');
      if (v.reported_on < row.finished_on) throw new Refused(400, 'It cannot be reported before it finished.', { field: 'reported_on' });
      await update(db, 'mi_validations', userId, row.id, v);
      await event(db, userId, req, 'reported', model, { validation_id: row.id, finished_on: row.finished_on, on: v.reported_on, to: v.reported_to });
      return model.id;
    });
    res.json(await detail(userId, id));
  }));

  // ---- findings ----------------------------------------------------------
  /** The same thing written down by two people, or by one who pressed the button twice. */
  const notTwice = async (db, userId, table, modelId, title, on, col, what) => {
    const r = await db.query(`SELECT account_email FROM ${table} WHERE user_id = $1 AND model_id = $2 AND lower(trim(title)) = lower(trim($3)) AND ${col} = $4 AND created_at > NOW() - INTERVAL '15 minutes' LIMIT 1`, [userId, modelId, title, on]);
    if (r.rowCount) throw new Refused(409, `This ${what} was written down a few minutes ago${r.rows[0].account_email ? `, from the account ${r.rows[0].account_email}` : ''}. Load the page again to see it. If yours is another one, give it another title.`, { code: 'TWICE', field: 'title' });
  };
  router.post('/models/:id/findings', safely(async (req, res) => {
    const userId = uid(req);
    const f = read(req.body, [...FINDING, ['source', 'Where it came from', LC.SOURCES.filter((s) => s !== 'Validation')], ['raised_on', 'The date it was found', 'date', { required: true, past: true }], ['raised_by', 'Who raised it', 'short', { required: true }]]);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notOld(f.raised_on, 'The date it was found', m, 'raised_on');
      await notTwice(db, userId, 'mi_findings', m.id, f.title, f.raised_on, 'raised_on', 'finding');
      const id = await insert(db, 'mi_findings', { user_id: userId, model_id: m.id, ...f, account_email: email(req) });
      await event(db, userId, req, 'finding', m, { finding_id: id, title: f.title, severity: f.severity, source: f.source, by: f.raised_by });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.patch('/findings/:id', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const id = await tx(async (db) => {
      const { model, row } = await rowOf(db, userId, 'mi_findings', req.params.id, 'Finding');
      let set;
      if (b.status === 'Fixed' || b.status === 'Risk accepted') {
        if (row.status !== 'Open') throw new Refused(409, 'This finding is already closed.');
        const c = read(b, [['closed_by', 'Who is closing it', 'short', { required: true }], ['closing_note', b.status === 'Fixed' ? 'How it was fixed' : 'Why the risk is accepted', 'long', { required: true, explain: true }]]);
        // An audit point belongs to audit. Those who have to fix it do not decide alone that it is fixed.
        const agreed = row.source === 'Audit' ? read(b, [['agreed_by', 'The name of the person in internal audit who agreed', 'short', { required: true }]]).agreed_by : null;
        if (agreed && LC.sameName(agreed, c.closed_by)) throw new Refused(400, 'This point came from audit. The person who closes it and the person in audit who agreed must be two people.', { field: 'agreed_by' });
        if (agreed && [model.owner, model.developer].some((n) => n && LC.sameName(agreed, n))) throw new Refused(400, 'This person owns or builds the model, so they cannot agree for internal audit.', { field: 'agreed_by' });
        if (row.account_email && row.account_email === email(req) && await twoPeople(db, userId)) throw new Refused(403, `You raised this finding, so someone else must ${b.status === 'Fixed' ? 'close it' : 'accept the risk'}.`, { code: 'SECOND_PERSON' });
        // Lowering the severity first does not get round this.
        const high = row.severity === 'High' || (await db.query(`SELECT 1 FROM mi_lifecycle_versions WHERE user_id = $1 AND row_id = $2 AND row_data->>'severity' = 'High' LIMIT 1`, [userId, row.id])).rowCount > 0;
        const was = row.severity === 'High' ? 'This finding is High' : 'This finding has been High';
        if (high && b.status === 'Fixed' && !model.proofs.some((p) => p.about === 'finding' && p.ref_id === row.id && !p.taken_back)) throw new Refused(409, `${was}. Attach a file that proves the fix to the finding first, then close it.`, { code: 'PROOF_NEEDED' });
        if (high && c.closing_note.length < LONG_NOTE) throw new Refused(400, `${was}. Say in at least ${LONG_NOTE} characters ${b.status === 'Fixed' ? 'how it was fixed' : 'why the risk is accepted'}.`, { field: 'closing_note' });
        set = { status: b.status, closed_on: today(), ...c, ...(agreed && { closing_note: `${c.closing_note}\nAgreed for internal audit by ${agreed}.` }) };
      } else if (b.status === 'Open') {
        if (row.status === 'Open') throw new Refused(409, 'This finding is already open.');
        const c = read(b, [['closed_by', 'Who is opening it again', 'short', { required: true }], ['closing_note', 'The reason', 'long', { required: true, explain: true }]]);
        await update(db, 'mi_findings', userId, row.id, { status: 'Open', closed_on: null, closed_by: null, closing_note: null });
        await event(db, userId, req, 'finding_status', model, { finding_id: row.id, title: row.title, was: row.status, now: 'Open', by: c.closed_by, why: c.closing_note });
        return model.id;
      } else {
        if (row.status !== 'Open') throw new Refused(409, 'This finding is closed. Open it again to change it.');
        const spec = FINDING.filter(([k]) => b[k] !== undefined);
        const v = read(b, spec);
        set = Object.fromEntries(Object.entries(v).filter(([k, x]) => (row[k] ?? null) !== x));
        if (!Object.keys(set).length) return model.id;
        // Making a finding less serious, or giving it more time, is a decision about the risk. It is signed, and never by the person whose model it is.
        const RANK = { Low: 1, Medium: 2, High: 3 }, softer = (set.severity && RANK[set.severity] < RANK[row.severity]) || ('due_on' in set && !!row.due_on && (!set.due_on || set.due_on > row.due_on));
        // What a High finding says is the finding. Other words for it can make it small without touching the severity.
        // On any other finding, new words or no owner need a name and a reason too, from anyone who may edit.
        const words = 'title' in set || ('detail' in set && !!row.detail), dropped = 'owner' in set && !!row.owner && !set.owner, reworded = words || dropped;
        let signed = {};
        if (softer || reworded) {
          const decides = softer || row.severity === 'High';
          if (decides && !allows(req.mi.access, 'Approver')) throw new Refused(403, softer ? 'Only an Approver can make a finding less serious or give it more time.' : 'This finding is High, so only an Approver can change what it says or leave it without an owner. To add something, attach a file or raise a second finding.', { code: 'NEEDS_ACCESS', need: 'Approver' });
          if (decides && row.account_email && row.account_email === email(req) && await twoPeople(db, userId)) throw new Refused(403, 'You raised this finding, so someone else must decide to change it like this.', { code: 'SECOND_PERSON' });
          if (decides && await twoPeople(db, userId) && among((await loadScorers(db, userId, model.id)).get(model.id) || [], email(req)) === true) throw new Refused(403, 'You scored this model, so someone else must decide that a finding on it is less serious or may wait.', { code: 'SECOND_PERSON' });
          const c = read(b, [['done_by', 'Your name', 'short', { required: true }], ['why', softer ? 'Why it is less serious or may wait' : words ? 'Why its words change' : 'Why nobody owns it now', 'long', { required: true, explain: true }]]);
          signed = { by: c.done_by, why: c.why, ...(softer ? { softer: true } : { reworded: true }) };
        }
        await update(db, 'mi_findings', userId, row.id, set);
        await event(db, userId, req, 'finding_edited', model, { ...signed, finding_id: row.id, title: set.title || row.title, fields: Object.fromEntries(Object.keys(set).map((k) => [k, [row[k] ?? null, set[k]]])) });
        return model.id;
      }
      await update(db, 'mi_findings', userId, row.id, set);
      await event(db, userId, req, 'finding_status', model, { finding_id: row.id, title: row.title, was: row.status, now: set.status, by: set.closed_by, why: set.closing_note });
      return model.id;
    });
    res.json(await detail(userId, id));
  }));

  // ---- incidents ---------------------------------------------------------
  // Lines are only added: a wrong number is put right by an update, not an edit.
  const customers = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const x = Number(v);
    if (!Number.isInteger(x) || x < 0 || x > 1e9) throw new Refused(400, 'Customers affected must be a whole number, or empty when it is not known.', { field: 'customers' });
    return x;
  };
  router.post('/models/:id/incidents', safely(async (req, res) => {
    const userId = uid(req);
    const i = read(req.body, [['kind', 'What kind it was', INC.KINDS], ['severity', 'Severity', LC.SEVERITY], ['title', 'What happened', 'short', { required: true }], ['detail', 'Details', 'long'],
      ['happened_on', 'The date it happened', 'date', { required: true, past: true }], ['noticed_on', 'The date it was noticed', 'date', { required: true, past: true }], ['reported_by', 'Who reported it', 'short', { required: true }], ['complaint_no', 'The complaint number', 'short', { max: 100 }], ['reply_due_on', 'The day an answer is due', 'date']]);
    if (i.kind !== 'Customer complaint') { i.complaint_no = null; i.reply_due_on = null; }
    if (i.reply_due_on && i.reply_due_on < i.noticed_on) throw new Refused(400, 'An answer cannot be due before the complaint came in.', { field: 'reply_due_on' });
    i.customers = customers(req.body?.customers);
    if (i.noticed_on < i.happened_on) throw new Refused(400, 'It cannot be noticed before it happened.', { field: 'noticed_on' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      await notTwice(db, userId, 'mi_incidents', m.id, i.title, i.noticed_on, 'noticed_on', 'incident');
      const id = await insert(db, 'mi_incidents', { user_id: userId, model_id: m.id, ...i, model_version: m.version || null, account_email: email(req) });
      await event(db, userId, req, 'incident', m, { incident_id: id, title: i.title, severity: i.severity, by: i.reported_by });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  // Anybody who can see the inventory may say that something is wrong. The answer is for an Editor.
  router.post('/models/:id/problems', safely(async (req, res) => {
    const userId = uid(req), p = read(req.body, [['what', 'What looks wrong', 'long', { required: true, explain: true }], ['seen_on', 'The date you saw it', 'date', { required: true, past: true }], ['example', 'An example', 'short', { max: 1000 }], ['reported_by', 'Your name', 'short', { required: true }]]);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      const n = (await db.query(`SELECT count(*) FILTER (WHERE account_email = $3 AND created_at > NOW() - interval '1 day')::int AS today, count(*) FILTER (WHERE outcome IS NULL AND what = $4 AND model_id = $2)::int AS same FROM mi_problems WHERE user_id = $1`, [userId, m.id, email(req), p.what])).rows[0];
      if (n.same) throw new Refused(409, 'This is on the list already, and waits for an answer.', { field: 'what' });
      if (n.today >= 50) throw new Refused(429, 'You reported 50 problems today. Tell the owner of the model directly.');
      await insert(db, 'mi_problems', { user_id: userId, model_id: m.id, ...p, account_email: email(req) });
      await event(db, userId, req, 'problem', m, { by: p.reported_by, title: p.what, on: p.seen_on });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));
  router.post('/problems/:id/answer', safely(async (req, res) => {
    const userId = uid(req);
    if (!UUID.test(req.params.id)) throw new Refused(404, 'Not found.');
    const a = read(req.body, [['outcome', 'What it is', ['Incident', 'No incident']], ['answer', 'The answer', 'long', { required: true, explain: true }], ['answered_by', 'Your name', 'short', { required: true }]]);
    const as = a.outcome === 'Incident' ? read(req.body, [['kind', 'What kind it was', INC.KINDS], ['severity', 'Severity', LC.SEVERITY]]) : null;
    const modelId = await tx(async (db) => {
      const p = (await db.query(`SELECT model_id, what, to_char(seen_on, 'YYYY-MM-DD') AS seen_on, example, reported_by, outcome FROM mi_problems WHERE id = $1 AND user_id = $2`, [req.params.id, userId])).rows[0];
      if (!p) throw new Refused(404, 'Not found.');
      const m = await locked(db, userId, p.model_id);
      if ((await db.query(`SELECT outcome FROM mi_problems WHERE id = $1 AND user_id = $2 FOR UPDATE`, [req.params.id, userId])).rows[0].outcome) throw new Refused(409, 'Somebody has answered this already.');
      let incident = null;
      if (as) {
        const title = p.what.split('\n')[0].slice(0, 300);
        incident = await insert(db, 'mi_incidents', { user_id: userId, model_id: m.id, ...as, title, detail: [p.what !== title && p.what, p.example && `Example: ${p.example}`, `Answer: ${a.answer}`].filter(Boolean).join('\n').slice(0, 4000), happened_on: p.seen_on, noticed_on: p.seen_on, reported_by: p.reported_by, model_version: m.version || null, account_email: email(req) });
        await event(db, userId, req, 'incident', m, { incident_id: incident, title, severity: as.severity, by: a.answered_by });
      }
      await db.query(`UPDATE mi_problems SET outcome = $3, answer = $4, answered_by = $5, answered_email = $6, answered_at = NOW(), incident_id = $7 WHERE id = $1 AND user_id = $2`, [req.params.id, userId, a.outcome, a.answer, a.answered_by, email(req), incident]);
      await event(db, userId, req, 'problem_answer', m, { by: a.answered_by, title: p.what, outcome: a.outcome, why: a.answer });
      return m.id;
    });
    res.json(await detail(userId, modelId));
  }));

  const money = (v, label, field) => {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const x = Number(String(v).replace(/[₹,\s]/g, ''));
    if (!(x >= 0 && x < 1e13)) throw new Refused(400, `${label} must be an amount in rupees, such as 250000.`, { field });
    return Math.round(x * 100) / 100;
  };
  // The other steps happen on the day they are written down.
  const DATED = { Stopped: 'The date it stopped', Escalated: 'The date they were told', Answered: 'The date of the answer', Ombudsman: 'The date it happened' };
  router.post('/incidents/:id/steps', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, kind = b.kind;
    if (!INC.STEPS.includes(kind)) throw new Refused(400, 'Choose an update, telling someone higher, that it stopped, the loss, the answer to the customer, what the Ombudsman said, or closing it.');
    const id = await tx(async (db) => {
      const { model, row: first } = await rowOf(db, userId, 'mi_incidents', req.params.id, 'Incident');
      const steps = (await db.query(`SELECT kind, severity FROM mi_incident_steps WHERE incident_id = $1 AND user_id = $2 ORDER BY id`, [first.id, userId])).rows, had = new Set(steps.map((s) => s.kind));
      const row = { ...first, severity: steps.filter((s) => s.severity).at(-1)?.severity || first.severity };
      if (had.has('Mistake')) throw new Refused(409, 'This incident was entered by mistake, so nothing can be added to it.', { code: 'STATE_CHANGED' });
      if (had.has('Closed') && !INC.AFTER.includes(kind)) throw new Refused(409, 'This incident is closed. If it happened again, write down a new one.', { code: 'STATE_CHANGED' });
      if (had.has(kind) && (kind === 'Stopped' || kind === 'Closed')) throw new Refused(409, 'It is already recorded as stopped.', { code: 'STATE_CHANGED' });
      if (kind === 'Mistake' && !allows(req.mi.access, 'Approver')) throw new Refused(403, 'Only an Approver can say that an incident was entered by mistake.', { code: 'NEEDS_ACCESS', need: 'Approver' });
      if ((kind === 'Answered' || kind === 'Ombudsman') && row.kind !== 'Customer complaint') throw new Refused(400, 'Only a customer complaint has an answer to a customer.');
      if ((kind === 'Closed' || kind === 'Mistake') && row.account_email === email(req) && await twoPeople(db, userId)) throw new Refused(403, `You wrote this incident down, so someone else must ${kind === 'Closed' ? 'close it' : 'say that it was a mistake'}.`, { code: 'SECOND_PERSON' });
      const s = { kind, customers: customers(b.customers), ...read(b, [['done_by', 'Your name', 'short', { required: true }], ...(kind === 'Closed' ? [['cause', 'The cause', 'long', { required: true }], ['put_right', 'What was put right', 'long', { required: true }]] : [['note', { Stopped: 'How it was stopped', Escalated: 'What they were told', Money: 'What the loss was', Answered: 'What the customer was told', Ombudsman: 'What happened there', Mistake: 'Why it is not an incident' }[kind] || 'What is new', 'long', { required: true, explain: kind === 'Mistake' }]]),
        ...(kind === 'Escalated' ? [['told', 'Who was told', 'short', { required: true, explain: true }]] : [])]) };
      if (kind === 'Answered' && b.outcome) { if (!INC.REPLIES.includes(b.outcome)) throw new Refused(400, 'Choose what came of the complaint from the list.', { field: 'outcome' }); s.outcome = b.outcome; }
      if (kind === 'Ombudsman') {
        s.customers = null;
        if (!INC.RULINGS.includes(b.outcome)) throw new Refused(400, 'Choose where it stands with the Ombudsman.', { field: 'outcome' });
        Object.assign(s, { outcome: b.outcome }, read(b, [['reference', 'The case number', 'short', { max: 100 }], ['due_on', 'The day an answer is due', 'date']]));
      }
      if (kind === 'Money') {
        s.customers = null; s.loss = money(b.loss, 'The loss so far', 'loss'); s.recovered = money(b.recovered, 'What came back', 'recovered');
        if (s.loss === null) throw new Refused(400, 'Give the loss so far in rupees. Write 0 when there was none.', { field: 'loss' });
        if (s.recovered !== null && s.recovered > s.loss) throw new Refused(400, 'More cannot come back than was lost.', { field: 'recovered' });
        s.from_insurer = money(b.from_insurer, 'What the insurer paid', 'from_insurer');
        if (s.from_insurer !== null && s.from_insurer > (s.recovered ?? 0)) throw new Refused(400, 'What the insurer paid is part of what came back, so it cannot be more.', { field: 'from_insurer' });
        if (b.loss_type) { if (!INC.LOSS_TYPES.includes(b.loss_type)) throw new Refused(400, 'Choose the kind of loss from the list.', { field: 'loss_type' }); s.loss_type = b.loss_type; }
        s.risk_ref = read(b, [['risk_ref', 'The line in the operational risk register', 'short', { max: 100 }]]).risk_ref;
      }
      if (b.severity !== undefined && b.severity !== '' && !['Closed', ...INC.AFTER].includes(kind)) {
        if (!LC.SEVERITY.includes(b.severity)) throw new Refused(400, 'Choose High, Medium or Low.', { field: 'severity' });
        // Making it less serious changes who has to look at it, so that is a decision.
        if (LC.SEVERITY.indexOf(b.severity) > LC.SEVERITY.indexOf(row.severity) && !allows(req.mi.access, 'Approver')) throw new Refused(403, 'Only an Approver can say that an incident is less serious than it was.', { code: 'NEEDS_ACCESS', need: 'Approver' });
        if (b.severity !== row.severity) s.severity = b.severity;
      }
      if (kind === 'Escalated' && b.step_at !== undefined && b.step_at !== '') { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.step_at)) throw new Refused(400, 'Give the time as hours and minutes, such as 14:30.', { field: 'step_at' }); s.step_at = b.step_at; }
      s.step_on = DATED[kind] ? read(b, [['step_on', DATED[kind], 'date', { required: true, past: true }]]).step_on : today();
      if (kind === 'Escalated' && s.step_on < row.noticed_on) throw new Refused(400, `It was noticed on ${day(row.noticed_on)}, so nobody can have been told before that day.`, { field: 'step_on' });
      if (s.step_on < row.happened_on) throw new Refused(400, { Stopped: 'It cannot stop before it happened.', Escalated: 'They cannot be told before it happened.' }[kind] || 'It cannot be answered before it happened.', { field: 'step_on' });
      const follow = kind === 'Closed' ? read(b, [['finding', 'What must still change', 'short'], ['owner', 'Who will do it', 'short'], ['due_on', 'The due date', 'date']]) : {};
      await insert(db, 'mi_incident_steps', { user_id: userId, incident_id: row.id, ...s, account_email: email(req) });
      await event(db, userId, req, 'incident_step', model, { incident_id: row.id, title: row.title, step: kind, by: s.done_by, why: s.note || s.cause, ...(s.severity && { severity: [row.severity, s.severity] }), ...(s.told && { told: s.told }), ...(kind === 'Money' && { loss: s.loss, recovered: s.recovered }) });
      if (follow.finding) {
        const f = { source: INC.sourceOf(row.kind), severity: row.severity, title: follow.finding, detail: `From the incident noticed on ${row.noticed_on}: ${row.title}`, raised_on: today(), raised_by: s.done_by, owner: follow.owner, due_on: follow.due_on };
        const fid = await insert(db, 'mi_findings', { user_id: userId, model_id: model.id, ...f, account_email: email(req) });
        await event(db, userId, req, 'finding', model, { finding_id: fid, title: f.title, severity: f.severity, source: f.source, by: f.raised_by });
      }
      return model.id;
    });
    res.status(201).json(await detail(userId, id));
  }));

  // ---- changes -----------------------------------------------------------
  router.post('/models/:id/changes', safely(async (req, res) => {
    const userId = uid(req);
    const c = read(req.body, [['size', 'Size', ['Small', 'Big']], ['what', 'What changes', 'long', { required: true, explain: true }], ['why', 'Why', 'long', { required: true, explain: true }], ['asked_by', 'Who is asking', 'short', { required: true }], ['already_on', 'The day it was made', 'date', { past: true }]]);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (c.already_on) notOld(c.already_on, 'The day it was made', m, 'already_on');
      const id = await insert(db, 'mi_changes', { user_id: userId, model_id: m.id, ...c, asked_on: today(), version_before: m.version, account_email: email(req) });
      await event(db, userId, req, 'change', m, { change_id: id, step: 'Asked', size: c.size, what: c.what, by: c.asked_by, ...(c.already_on && { already_on: c.already_on }) });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  /** The version that was in use on a day: what the first change of version after it replaced, by a recorded change or by hand. */
  const versionOn = async (db, userId, m, on) => {
    const typed = (await db.query(`SELECT was, now, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM (SELECT id, created_at, row_data->>'version' AS now, lag(row_data->>'version') OVER (ORDER BY id) AS was FROM mi_model_versions WHERE user_id = $1 AND model_id = $2) v
      WHERE was <> '' AND now IS DISTINCT FROM was ORDER BY id`, [userId, m.id])).rows;
    const made = m.life.changes.filter((c) => c.status === 'Made').map((c) => ({ was: c.version_before, now: c.version_after, on: c.made_on }));
    // A recorded change also edits the model, on the day it was written down. The day it was made is the one that counts.
    const next = [...made, ...typed.filter((t) => !made.some((x) => (x.was || '') === t.was && x.now === t.now))].filter((x) => x.on > on).sort((a, b) => a.on.localeCompare(b.on))[0];
    return (next ? next.was : m.version) || null;
  };

  // Asked → Approved or Refused → Made or Dropped. "Made" needs an approval.
  const STEPS = { Approved: ['Asked'], Refused: ['Asked'], Made: ['Approved'], Dropped: ['Asked', 'Approved', 'Refused'] };
  router.post('/changes/:id/step', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, to = b.status;
    if (!Object.hasOwn(STEPS, String(to))) throw new Refused(400, 'Choose approved, refused, made or dropped.');
    const id = await tx(async (db) => {
      const { model, row } = await rowOf(db, userId, 'mi_changes', req.params.id, 'Change');
      // A refused change that was already in place is closed when it was taken back.
      if (!STEPS[to].includes(row.status) || (to === 'Dropped' && row.status === 'Refused' && !row.already_on)) throw new Refused(409, to === 'Made' ? 'A change has to be approved before it is made.' : `This change is already ${row.status.toLowerCase()}.`, { code: 'STATE_CHANGED' });
      if ((to === 'Approved' || to === 'Refused') && row.account_email === email(req) && await twoPeople(db, userId)) throw new Refused(403, 'You asked for this change, so someone else must decide.', { code: 'SECOND_PERSON' });
      let set, changes = {}, by;
      if (to === 'Made') {
        const v = read(b, [['made_on', 'The date it was made', 'date', { required: true, past: true }], ['by', 'Who made it', 'short', { required: true }], ['version_after', 'The new version', 'short', { required: true }]]);
        if (row.already_on && v.made_on !== row.already_on) throw new Refused(400, `This change was asked for as made on ${day(row.already_on)}. Give that date.`, { field: 'made_on' });
        if (!row.already_on && v.made_on < row.decided_on) throw new Refused(400, 'It cannot be made before it was approved.', { field: 'made_on' });
        by = v.by;
        set = { status: to, made_on: v.made_on, made_by: v.by, version_before: model.version, version_after: v.version_after };
        changes = await updateModel(db, userId, model, { version: v.version_after });
      } else {
        const v = read(b, [['by', 'Who is deciding', 'short', { required: true }], ['reason', 'A reason', 'long', { required: true }], ['committee', 'Decided by', 'short', { max: 200 }], ['committee_on', 'The date of their decision', 'date', { past: true }], ['minute', 'The minute number', 'short', { max: 100 }]]);
        if (!v.committee && (v.minute || v.committee_on)) throw new Refused(400, 'Write down which committee decided it.', { field: 'committee' });
        // A big change makes another model of it, so whoever has to approve the model has to approve the change.
        const needs = to === 'Approved' && row.size === 'Big' && logic.isLive(model) ? beforeLive(model, await readSettings(db, userId), today()).committee[model.status] : null;
        if (needs) for (const [key, label] of [['committee', 'which committee approved it'], ['committee_on', 'the date of their decision'], ['minute', 'the number of the minute']]) if (!v[key]) throw new Refused(409, `${needs} Your rules send that to a committee, and a big change too. Write down ${label}.`, { code: 'NEEDS_COMMITTEE', field: key });
        if (v.committee) v.reason = `${v.reason.replace(/[.\s]+$/, '')}. Decided by ${v.committee}${v.committee_on ? ` on ${day(v.committee_on)}` : ''}${v.minute ? `, minute ${v.minute}` : ''}.`;
        by = v.by;
        if (to === 'Dropped' && row.status === 'Refused') v.reason = `Refused by ${row.decided_by} on ${day(row.decided_on)}: ${row.decision_reason.replace(/[.\s]+$/, '')}. Taken back: ${v.reason}`;
        set = { status: to, decided_by: v.by, decided_on: today(), decision_reason: v.reason };
      }
      await update(db, 'mi_changes', userId, row.id, set);
      await event(db, userId, req, 'change', model, { change_id: row.id, step: to, size: row.size, what: row.what, by, why: set.decision_reason, changes });
      return model.id;
    });
    res.json(await detail(userId, id));
  }));

  // ---- performance checks ------------------------------------------------
  const codesIn = (b) => { const c = NS.readCodes(b.no_score); if (c.error) throw new Refused(400, c.error, { field: 'no_score' }); return c.value; };
  const realScores = (b, codes, ...lists) => { for (const l of lists) { const a = NS.askAbout(l, codes, b.real_scores === 'true'); if (a) throw new Refused(400, a.error, { code: 'ODD_SCORES', field: 'no_score', odd: a.odd }); } };
  /** What a second person needs to run the same test again: the file by name, its columns, and what the lender calls a bad loan. */
  const sourceOf = (req, columns, codes, b) => {
    const bad = V.text(b.bad_means, 'What counts as a bad loan', 300);
    if (bad.error) throw new Refused(400, bad.error, { field: 'bad_means' });
    return { file: V.text(Buffer.from(req.file.originalname || '', 'latin1').toString('utf8'), 'File name', 200).value || null, columns, no_score: codes, bad_means: columns.outcome ? bad.value : null };
  };
  router.post('/models/:id/checks', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!req.file) throw new Refused(400, 'Choose a CSV file.');
    if (!/\.(csv|txt)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose a CSV file.');
    if (req.query.columns === '1') { await tx((db) => locked(db, userId, req.params.id)); return res.json({ headings: P.readScores(req.file.buffer).headings.slice(0, 200) }); }
    const v = read(b, [['label', 'A name for this sample', 'short', { required: true, max: 120 }], ['data_to', 'The last date in the data', 'date', { required: true, past: true }], ['run_by', 'Your name', 'short', { required: true }]]);
    const reference = b.reference === 'true';
    const ready = reference ? null : (await pool.query(`SELECT result->'feeds' AS feeds, result->'left'->>'within' AS within FROM mi_checks WHERE user_id = $1 AND model_id::text = $2 AND is_reference ORDER BY created_at DESC LIMIT 1`, [userId, String(req.params.id)])).rows[0];
    if (!reference && v.data_to < logic.addMonths(today(), -120)) throw new Refused(400, 'The last date in the data is more than 10 years ago. Check the date.', { field: 'data_to' });
    let inputs = [];
    if (b.inputs) { try { inputs = JSON.parse(b.inputs); } catch { inputs = null; } if (!Array.isArray(inputs) || inputs.length > P.MAX_FEEDS || inputs.some((x) => typeof x !== 'string' || x.length > 200)) throw new Refused(400, `Choose up to ${P.MAX_FEEDS} input columns.`, { field: 'inputs' }); }
    // A later sample is held against the same inputs, and the same time to go bad, as the reference.
    const within = b.booked ? Number(b.within || ready?.within) : null;
    if (b.booked && !(Number.isInteger(within) && within >= 1 && within <= 60)) throw new Refused(400, 'Say within how many months a loan must go bad to count, from 1 to 60.', { field: 'within' });
    const columns = { score: b.score, outcome: b.outcome || null, ...(b.product && { product: b.product }), ...Object.fromEntries(['id', 'decision', 'booked', 'bad_on', 'warned_on'].filter((k) => b[k]).map((k) => [k, b[k]])) };
    const codes = codesIn(b), file = P.readScores(req.file.buffer, { ...columns, codes, within, data_to: v.data_to, inputs: reference ? inputs : (ready?.feeds || []).map((x) => x.name), optional_inputs: !reference });
    if (file.error) throw new Refused(400, file.error);
    realScores(b, codes, file.scores);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notRule(m);
      const ref = reference ? null : m.life.checks.filter((c) => c.is_reference).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];
      if (!reference && !ref) throw new Refused(400, 'Add a reference sample first: scores from a time when the model was known to work, and if you can not the loans it was built on.', { code: 'NO_REFERENCE' });
      // New scores that are older than the sample they are held against are most often a wrong year.
      if (ref && v.data_to < ref.data_to && b.older !== 'true') throw new Refused(400, `These scores go up to ${day(v.data_to)}, and the reference up to ${day(ref.data_to)}. New scores are normally later. Check the date.`, { code: 'OLDER', field: 'data_to' });
      // A new reference makes an old alarm go away, so after an alarm it is a decision.
      const now = m.life.checks.filter((c) => c.is_reference).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];
      if (reference && now && m.life.checks.some((c) => c.reference_id === now.id && c.state === 'Over') && !allows(req.mi.access, 'Approver')) throw new Refused(403, 'A check against the reference in use was outside its limits. Only an Approver can put another reference in its place.', { code: 'NEEDS_ACCESS', need: 'Approver' });
      const alarm = reference && now ? m.life.checks.find((c) => c.reference_id === now.id) : null, sad = alarm && ['Watch', 'Over'].includes(alarm.state) ? alarm : null;
      const swap = sad ? V.text(b.why, 'A reason', 1000, { required: true, explain: true, long: true }) : null;
      if (swap?.error) throw new Refused(400, `The last check against the reference in use was ${sad.state === 'Over' ? 'outside its limits' : 'to watch'}. Say why another reference takes its place.`, { code: 'WHY_REPLACE', field: 'why' });
      // The same loans again say nothing new, and would push the next check into the future.
      const print = crypto.createHash('sha256').update(req.file.buffer).digest('hex'), twin = reference ? null : m.life.checks.find((c) => c.file_sha256 === print && (c.id === ref.id || c.data_to !== v.data_to));
      const same = (c) => new Refused(400, `These are the same loans as in "${c.label}", with data up to ${day(c.data_to)}. A check needs newer scores, or it says nothing new.`, { code: 'SAME_FILE', field: 'file' });
      if (twin) throw same(twin);
      let limits = ref?.limits, safer = ref?.higher_is_safer;
      if (reference) {
        const l = P.checkLimits(b);
        if (l.error) throw new Refused(400, l.error);
        if (b.higher_is_safer !== 'true' && b.higher_is_safer !== 'false') throw new Refused(400, 'Say what a higher score means.');
        const more = P.looser(l.value, now?.limits);
        if (more.length && !allows(req.mi.access, 'Approver')) throw new Refused(403, `This would loosen ${more.join(' and ')}. Only an Approver can do that.`, { code: 'NEEDS_ACCESS', need: 'Approver' });
        limits = l.value; safer = b.higher_is_safer === 'true';
      }
      const { state, result, error } = P.runCheck(file, { higherIsSafer: safer, reference: ref ? ref.result : null, limits, codes });
      if (error) throw new Refused(400, error, { field: 'inputs' });
      const again = ref && [ref, ...m.life.checks.filter((c) => c.reference_id === ref.id && c.data_to !== v.data_to)].find((c) => P.sameLoans(result, c.result));
      if (again) throw same(again);
      if (sad) result.replaces = { label: now.label, data_to: now.data_to, state: sad.state, why: swap.value };
      if (ref && v.data_to < ref.data_to) result.reasons.push(`These scores are older than the reference, which goes up to ${day(ref.data_to)}.`);
      if (reference && !result.edges.length) throw new Refused(400, 'Every score in this file is the same, so a shift could never show. Check that you chose the column with the score.', { field: 'score' });
      const weak = reference && b.sure !== 'true' ? P.guessing(result) : null;
      if (weak) throw new Refused(400, weak, { code: 'GUESSING', field: 'score' });
      const then = await versionOn(db, userId, m, v.data_to), was = ref?.result.source?.version;
      result.source = { ...sourceOf(req, columns, codes, b), version: then };
      if (then && m.version && then !== m.version) result.reasons.push(`These scores are up to ${day(v.data_to)}, when version ${then} was in use. Version ${m.version} is in use now, and this says nothing about it.`);
      if (was && then && was !== then) result.reasons.push(`The reference is from version ${was} of the model, and these scores are from version ${then}. A shift can come from the new version. Set a new reference after a new version.`);
      if (ref?.result.left?.within && within && Number(ref.result.left.within) !== within) result.reasons.push(`A loan counts as bad here when it went bad within ${within} months, and in the reference within ${ref.result.left.within}. The bad rates cannot be compared.`);
      // Two samples with a different idea of a bad loan do not say if the score got worse.
      const [meant, means] = [ref?.result.source?.bad_means, result.source.bad_means].map((x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
      if (ref && meant && means && meant !== means) result.reasons.push(`A bad loan means something else here ("${result.source.bad_means}") than in the reference ("${ref.result.source.bad_means}"). If that is more than the wording, the bad rates and the Gini cannot be compared.`);
      const id = await insert(db, 'mi_checks', { user_id: userId, model_id: m.id, is_reference: reference, reference_id: ref?.id || null, ...v, higher_is_safer: safer, limits: JSON.stringify(limits), result: JSON.stringify(result), state, file_sha256: print, account_email: email(req) });
      await event(db, userId, req, 'check', m, { check_id: id, label: v.label, state, by: v.run_by, psi: result.psi, gini: result.gini, ...(reference && { limits }), ...(sad && { why: swap.value }) });
      await suggestFindings(db, userId, m, (x) => watchCheck({ ...v, state, result }, x), { check_id: id });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  const share = (x) => `${Math.round(x * 1000) / 10}%`;
  /** An easier limit lets more pass, so the result says who eased it and why. Gives the words for the history. */
  const easedBecause = (b, field, result, by, how, from, to) => {
    const why = V.text(b[field], `Why the limit is ${how}`, 500, { required: true, explain: true });
    if (why.error) throw new Refused(400, why.error, { field });
    result.reasons.push(`The limit was ${how} from ${from} to ${to} with this test, by ${by}: ${why.value.replace(/[.\s]+$/, '')}.`);
    return { limit: `${how} from ${from} to ${to}`, why: why.value };
  };

  router.post('/models/:id/fairness', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!req.file || !/\.(csv|txt)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose a CSV file.');
    if (req.query.columns === '1') { await tx((db) => locked(db, userId, req.params.id)); return res.json({ headings: P.openCsv(req.file.buffer).headings.slice(0, 200) }); }
    const v = read(b, [['attribute', 'What the groups are', 'short', { required: true, max: 60 }], ['label', 'A name for this sample', 'short', { required: true, max: 120 }], ['data_to', 'The last date in the data', 'date', { required: true, past: true }], ['run_by', 'Your name', 'short', { required: true }]]);
    const least = F.ratioLimit(b.least);
    if (least.error) throw new Refused(400, least.error, { field: 'least' });
    const file = F.readGroups(req.file.buffer, { decision: b.decision, means: b.means || null, group: b.group, outcome: b.outcome || null, price: b.price || null, band: b.band || null });
    if (file.error) throw new Refused(400, file.error);
    const { state, result } = F.compare(file, least.value);
    result.source = sourceOf(req, { decision: b.decision, ...(b.means === 'Flagged or refused' && { means: b.means }), group: b.group, outcome: b.outcome || null, ...(b.price && { price: b.price }), ...(b.band && { band: b.band }) }, [], b);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notRule(m);
      // A lower limit lets a wider gap through, so it is a decision, unless one was already taken for these groups.
      const usual = Math.min(F.DEFAULT_RATIO, ...m.life.fairness.filter((f) => f.attribute.toLowerCase() === v.attribute.toLowerCase()).slice(0, 1).map((f) => Number(f.least_ratio)));
      if (least.value < usual - 1e-9 && !allows(req.mi.access, 'Approver')) throw new Refused(403, `This would lower the limit from ${Math.round(usual * 100)}% to ${Math.round(least.value * 100)}% of the highest approval rate, so a wider gap would pass. Only an Approver can do that.`, { code: 'NEEDS_ACCESS', need: 'Approver', field: 'least' });
      const eased = least.value < usual - 1e-9 ? easedBecause(b, 'least_why', result, v.run_by, 'lowered', share(usual), share(least.value)) : null;
      const id = await insert(db, 'mi_fairness', { user_id: userId, model_id: m.id, ...v, least_ratio: least.value, result: JSON.stringify(result), state, file_sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex'), account_email: email(req) });
      await event(db, userId, req, 'fairness', m, { fairness_id: id, label: v.label, attribute: v.attribute, state, by: v.run_by, least_ratio: least.value, ...eased });
      await suggestFindings(db, userId, m, (x) => F.fairnessFinding({ ...v, state, result }, x), { fairness_id: id });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/models/:id/challenges', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!req.file || !/\.(csv|txt)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose a CSV file.');
    if (req.query.columns === '1') { await tx((db) => locked(db, userId, req.params.id)); return res.json({ headings: P.openCsv(req.file.buffer).headings.slice(0, 200) }); }
    const v = read(b, [['other', 'The name of the second score', 'short', { required: true, max: 80 }], ['label', 'A name for this sample', 'short', { required: true, max: 120 }], ['data_to', 'The last date in the data', 'date', { required: true, past: true }], ['run_by', 'Your name', 'short', { required: true }]]);
    for (const k of ['higher_is_safer', 'other_higher_is_safer']) if (b[k] !== 'true' && b[k] !== 'false') throw new Refused(400, 'Say what a higher score means, for both scores.', { field: k });
    const least = CH.gapLimit(b.least);
    if (least.error) throw new Refused(400, least.error, { field: 'least' });
    const codes = codesIn(b), file = CH.readPairs(req.file.buffer, { score: b.score, other_score: b.other_score, outcome: b.outcome, codes });
    if (file.error) throw new Refused(400, file.error);
    realScores(b, codes, file.mine, file.other);
    const { state, result } = CH.challenge(file, { higherIsSafer: b.higher_is_safer === 'true', otherHigherIsSafer: b.other_higher_is_safer === 'true', leastGap: least.value, otherName: v.other });
    if (result.other_backwards && b.sure !== 'true') throw new Refused(400, `${v.other} ranks these loans the wrong way round: its Gini is ${result.other.gini.toFixed(2)}. Check your answer to what a higher ${v.other} means.`, { code: 'GUESSING', field: 'other_higher_is_safer' });
    result.source = sourceOf(req, { score: b.score, other_score: b.other_score, outcome: b.outcome }, codes, b);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notRule(m);
      const before = m.life.challenges.find((c) => c.other.trim().toLowerCase() === v.other.trim().toLowerCase()), usual = before ? Number(before.least_gap) : CH.DEFAULT_GAP;
      if (least.value > usual + 1e-9 && !allows(req.mi.access, 'Approver')) throw new Refused(403, `This would raise the gap that counts from ${usual} to ${least.value}, so a better second score would pass unseen. Only an Approver can do that.`, { code: 'NEEDS_ACCESS', need: 'Approver', field: 'least' });
      const eased = least.value > usual + 1e-9 ? easedBecause(b, 'least_why', result, v.run_by, 'raised', usual, least.value) : null;
      const id = await insert(db, 'mi_challenges', { user_id: userId, model_id: m.id, ...v, least_gap: least.value, result: JSON.stringify(result), state, file_sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex'), account_email: email(req) });
      await event(db, userId, req, 'challenge', m, { challenge_id: id, label: v.label, other: v.other, state, by: v.run_by, ...eased });
      await suggestFindings(db, userId, m, (x) => CH.challengeFinding({ ...v, state, result }, x), { challenge_id: id });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/models/:id/overrides', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (!req.file || !/\.(csv|txt)$/i.test(req.file.originalname || '')) throw new Refused(400, 'Choose a CSV file.');
    if (req.query.columns === '1') { await tx((db) => locked(db, userId, req.params.id)); return res.json({ headings: P.openCsv(req.file.buffer).headings.slice(0, 200) }); }
    const v = read(b, [['label', 'A name for this sample', 'short', { required: true, max: 120 }], ['data_to', 'The last date in the data', 'date', { required: true, past: true }], ['run_by', 'Your name', 'short', { required: true }]]);
    const most = OV.mostLimit(b.most);
    if (most.error) throw new Refused(400, most.error, { field: 'most' });
    const file = OV.readDecisions(req.file.buffer, { model_said: b.model_said, decided: b.decided, reason: b.reason || null, outcome: b.outcome || null, where: b.where || null });
    if (file.error) throw new Refused(400, file.error);
    const { state, result } = OV.overrides(file, most.value);
    result.source = sourceOf(req, { model_said: b.model_said, decided: b.decided, reason: b.reason || null, outcome: b.outcome || null, ...(b.where && { where: b.where }) }, [], b);
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      notRule(m);
      const usual = m.life.overrides.length ? Number(m.life.overrides[0].most) : OV.DEFAULT_MOST;
      if (most.value > usual + 1e-9 && !allows(req.mi.access, 'Approver')) throw new Refused(403, `This would raise the limit from ${Math.round(usual * 1000) / 10}% to ${Math.round(most.value * 1000) / 10}% of decisions, so more would pass. Only an Approver can do that.`, { code: 'NEEDS_ACCESS', need: 'Approver', field: 'most' });
      const eased = most.value > usual + 1e-9 ? easedBecause(b, 'most_why', result, v.run_by, 'raised', share(usual), share(most.value)) : null;
      const id = await insert(db, 'mi_overrides', { user_id: userId, model_id: m.id, ...v, most: most.value, result: JSON.stringify(result), state, file_sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex'), account_email: email(req) });
      await event(db, userId, req, 'overrides', m, { override_id: id, label: v.label, state, by: v.run_by, ...eased });
      await suggestFindings(db, userId, m, (x) => OV.overrideFinding({ ...v, state, result }, x), { override_id: id });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  // ---- the written report ------------------------------------------------
  async function reportOf(userId, id) {
    if (!UUID.test(id)) throw new Refused(404, 'Validation not found.');
    const at = (await pool.query(`SELECT model_id FROM mi_validations WHERE id = $1 AND user_id = $2`, [id, userId])).rows[0];
    if (!at) throw new Refused(404, 'Validation not found.');
    const { model } = await detail(userId, at.model_id);
    const validation = model.life.validations.find((x) => x.id === id);
    const [kept, tests, written, drafts, ai] = await Promise.all([
      pool.query(`SELECT detail->'runs' AS runs, detail->>'runs_why' AS runs_why FROM mi_events WHERE user_id = $1 AND model_id = $2 AND kind = 'validated' AND detail->>'validation_id' = $3 ORDER BY id LIMIT 1`, [userId, at.model_id, id]),
      testsOf(pool, userId, at.model_id),
      pool.query(`SELECT DISTINCT ON (s.section) s.section, s.body, s.written_by, s.account_email, s.created_at, min(s.created_at) OVER (PARTITION BY s.section) AS first_at, to_char(s.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, d.model_name AS ai FROM mi_report_sections s LEFT JOIN mi_ai_drafts d ON d.id = s.draft_id AND d.user_id = s.user_id WHERE s.user_id = $1 AND s.validation_id = $2 ORDER BY s.section, s.id DESC`, [userId, id]),
      pool.query(`SELECT d.id, d.section, d.body, d.model_name, d.odd_numbers, d.asked_by, d.created_at FROM mi_ai_drafts d WHERE d.user_id = $1 AND d.validation_id = $2 AND NOT EXISTS (SELECT 1 FROM mi_ai_draft_decisions x WHERE x.draft_id = d.id) ORDER BY d.created_at DESC`, [userId, id]),
      aiState(pool, userId),
    ]);
    const findings = model.life.findings.filter((f) => f.validation_id === id), about = new Map([[id, 'The validation'], ...findings.map((f) => [f.id, `Finding: ${f.title}`])]);
    // Once reported, the text the committee saw stays. `late` marks what came after, also in older records.
    const told = validation.reported_at || null;
    const by = new Map(written.rows.map(({ first_at, ...s }) => [s.section, { ...s, late: !told || s.created_at <= told ? null : first_at <= told ? 'changed' : 'added' }]));
    return {
      model, validation, findings, ai, scorers: (await loadScorers(pool, userId, at.model_id)).get(at.model_id) || [], runs: WP.runsOf(kept.rows[0]?.runs, model, tests), runs_why: kept.rows[0]?.runs_why || null, left_out: WP.leftOut(model, tests, kept.rows[0]?.runs, validation),
      // Open findings that no validation holds: shown so that none is left out unseen.
      loose: model.life.findings.filter((f) => f.status === 'Open' && !f.validation_id),
      files: model.proofs.filter((p) => !p.taken_back && (p.about === 'validation' || p.about === 'finding') && about.has(p.ref_id)).map((p) => ({ id: p.id, file_name: p.file_name, about: about.get(p.ref_id), added_by: p.added_by, account_email: p.account_email, on: logic.todayIST(new Date(p.created_at)), sha256: p.sha256, late: !!told && new Date(p.created_at) > told })),
      check: model.life.checks.find((c) => !c.is_reference && (!told || new Date(c.created_at) <= told)) || null,
      sections: AI.SECTIONS.map((s) => ({ key: s.key, title: s.title, written: by.get(s.key) || null, locked: !!validation.reported_on && by.has(s.key), draft: drafts.rows.find((d) => d.section === s.key) || null })),
    };
  }
  const LOCKED = (v) => `This went to ${v.reported_to} on ${v.reported_on.split('-').reverse().join('/')}, so its text can no longer change. If something is wrong, raise a finding or record a new validation.`;
  const sectionKey = (v) => { if (!AI.SECTIONS.some((s) => s.key === v)) throw new Refused(400, 'Section not found.'); return v; };
  const view = ({ model, scorers: _scorers, ...r }) => ({ ...r, lacks: unfinished({ ...r, unwritten: r.sections.filter((s) => !s.written).map((s) => s.title) }), model: { id: model.id, name: model.name, model_ref: model.model_ref } });

  router.get('/validations/:id', safely(async (req, res) => { res.json(view(await reportOf(uid(req), req.params.id))); }));

  router.put('/validations/:id/sections', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, section = sectionKey(b.section);
    const body = V.text(b.body, 'The text', 12000, { required: true, long: true });
    if (body.error) throw new Refused(400, body.error, { field: 'body' });
    const w = read(b, [['written_by', 'Your name', 'short', { required: true }]]);
    await tx(async (db) => {
      const { model, row } = await rowOf(db, userId, 'mi_validations', req.params.id, 'Validation');
      if (row.reported_on && (await db.query(`SELECT 1 FROM mi_report_sections WHERE user_id = $1 AND validation_id = $2 AND section = $3 LIMIT 1`, [userId, row.id, section])).rowCount) throw new Refused(409, LOCKED(row), { code: 'REPORTED' });
      let draft = null;
      if (b.draft_id) {
        const d = UUID.test(b.draft_id) && (await db.query(`SELECT id FROM mi_ai_drafts WHERE id = $1 AND user_id = $2 AND validation_id = $3 AND section = $4`, [b.draft_id, userId, row.id, section])).rows[0];
        if (!d) throw new Refused(404, 'Draft not found.');
        const done = await db.query(`INSERT INTO mi_ai_draft_decisions (draft_id, user_id, accepted, decided_by) VALUES ($1, $2, TRUE, $3) ON CONFLICT DO NOTHING RETURNING draft_id`, [d.id, userId, w.written_by]);
        if (!done.rowCount) throw new Refused(409, 'Someone has already decided on this draft.');
        draft = d.id;
      } else {
        // Editing text that began as a draft: it stays marked as such.
        draft = (await db.query(`SELECT draft_id FROM mi_report_sections WHERE user_id = $1 AND validation_id = $2 AND section = $3 ORDER BY id DESC LIMIT 1`, [userId, row.id, section])).rows[0]?.draft_id || null;
      }
      await db.query(`INSERT INTO mi_report_sections (user_id, validation_id, section, body, written_by, draft_id, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [userId, row.id, section, body.value, w.written_by, draft, email(req)]);
      await event(db, userId, req, 'report_section', model, { validation_id: row.id, section, by: w.written_by, from_draft: !!b.draft_id });
    });
    res.json(view(await reportOf(userId, req.params.id)));
  }));

  router.post('/validations/:id/drafts', ai.start(safely(async (req, res) => {
    const userId = uid(req), section = sectionKey(req.body?.section);
    const w = read(req.body, [['asked_by', 'Your name', 'short', { required: true }]]);
    const r = await reportOf(userId, req.params.id);
    if (r.sections.find((s) => s.key === section).locked) throw new Refused(409, LOCKED(r.validation), { code: 'REPORTED' });
    if (!r.ai.on) throw new Refused(409, r.ai.available ? 'AI help is switched off.' : 'AI help is not set up on this server.', { code: 'AI_OFF' });
    const m = r.model, v = r.validation, day = (x) => x || 'Not recorded';
    const facts = {
      model: { id: m.model_ref, name: m.name, type: m.model_type, intended_use: m.intended_use, version_validated: v.version, risk_tier: m.tier, owner: m.owner, developer: m.developer, vendor: m.vendor, what_happens_when_off: m.fallback },
      validation: { why: v.reason, finished_on: v.finished_on, validator: v.validator, validator_is_independent: v.independent, outcome: v.outcome, summary: v.summary, evidence: v.evidence },
      number_of_findings: r.findings.length,
      findings: r.findings.map((f) => ({ finding: f.title, detail: f.detail, severity: f.severity, owner: day(f.owner), due_on: day(f.due_on), status: f.status })),
      latest_performance_check: r.check ? { sample: r.check.label, data_up_to: r.check.data_to, result: r.check.state, rows: r.check.result.rows, psi: r.check.result.psi, gini: r.check.result.gini, ks: r.check.result.ks, reasons: r.check.result.reasons } : 'None recorded',
    };
    let d;
    try { d = await AI.draft(section, facts); } catch (err) { if (err.readable) throw new Refused(502, err.message, { code: 'AI_FAILED' }); throw err; }
    // Someone may have switched it off while the model was writing.
    if (!(await aiState(pool, userId)).on) throw new Refused(409, 'AI help was switched off, so the draft was thrown away.', { code: 'AI_OFF' });
    await pool.query(`INSERT INTO mi_ai_drafts (user_id, validation_id, section, model_name, facts, body, odd_numbers, asked_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [userId, v.id, section, d.model, JSON.stringify(d.facts), d.text, d.odd, w.asked_by]);
    await event(pool, userId, req, 'ai_draft', m, { validation_id: v.id, section, model: d.model, by: w.asked_by });
    res.status(201).json(view(await reportOf(userId, req.params.id)));
  })));

  router.post('/drafts/:id/reject', safely(async (req, res) => {
    const userId = uid(req);
    const w = read(req.body, [['decided_by', 'Your name', 'short', { required: true }]]);
    const d = UUID.test(req.params.id) && (await pool.query(`SELECT id, validation_id FROM mi_ai_drafts WHERE id = $1 AND user_id = $2`, [req.params.id, userId])).rows[0];
    if (!d) throw new Refused(404, 'Draft not found.');
    const done = await pool.query(`INSERT INTO mi_ai_draft_decisions (draft_id, user_id, accepted, decided_by) VALUES ($1, $2, FALSE, $3) ON CONFLICT DO NOTHING RETURNING draft_id`, [d.id, userId, w.decided_by]);
    if (!done.rowCount) throw new Refused(409, 'Someone has already decided on this draft.');
    res.json(view(await reportOf(userId, d.validation_id)));
  }));

  const validationPdf = async (req, id, make = validationReport) => {
    const userId = uid(req), r = await reportOf(userId, id);
    const who = (await pool.query(`SELECT business_name FROM users WHERE id = $1`, [userId])).rows[0];
    return { ...r, pdf: await make({ organisation: who?.business_name || 'Your company', preparedBy: email(req), today: today(), model: r.model, validation: r.validation, findings: r.findings, loose: r.loose, runs: r.runs, runs_why: r.runs_why, left_out: r.left_out, files: r.files, check: r.check, scorers: r.scorers, sections: r.sections.filter((s) => s.written).map((s) => ({ title: s.title, ...s.written })), unwritten: r.sections.filter((s) => !s.written).map((s) => s.title) }) };
  };
  router.get('/validations/:id/pdf', safely(async (req, res) => {
    const userId = uid(req), r = await validationPdf(req, req.params.id), { pdf } = r;
    await hand(req, res, { kind: 'validation_report', model: r.model, what: 'Validation report', file: `validation-report-${r.model.model_ref.replace(/[^\w.-]+/g, '-')}-${r.validation.finished_on}.pdf`, type: 'application/pdf', bytes: pdf, detail: { validation_id: r.validation.id } });
  }));

  router.get('/validations/:id/word', safely(async (req, res) => {
    const userId = uid(req), r = await validationPdf(req, req.params.id, validationWord);
    await hand(req, res, { kind: 'validation_report', model: r.model, what: 'Validation report', file: `validation-report-${r.model.model_ref.replace(/[^\w.-]+/g, '-')}-${r.validation.finished_on}.docx`, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: r.pdf, detail: { validation_id: r.validation.id, as: 'Word' } });
  }));

  // ---- the off switch for AI help ------------------------------------
  router.post('/ai-switch', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (typeof b.on !== 'boolean') throw new Refused(400, 'Choose on or off.');
    const w = read(b, [['decided_by', 'Your name', 'short', { required: true }], ['reason', 'A reason', 'long', { required: true }]]);
    if (b.on && !AI.config().available) throw new Refused(400, 'AI help is not set up on this server.');
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const was = (await aiState(db, userId)).last?.is_on || false;
      if (was === b.on) return;
      // Halvor's own AI is a model too, so it is on the list from the first time it is used.
      let own = (await db.query(`SELECT id FROM mi_models WHERE user_id = $1 AND builtin = 'halvor_ai'`, [userId])).rows[0];
      if (!own) {
        const taken = new Set((await db.query(`SELECT lower(model_ref) AS r FROM mi_models WHERE user_id = $1 AND lower(model_ref) LIKE 'halvor-ai%'`, [userId])).rows.map((r) => r.r));
        let ref = 'HALVOR-AI';
        for (let i = 2; taken.has(ref.toLowerCase()); i++) ref = `HALVOR-AI-${i}`;
        own = await insertModel(db, userId, {
          builtin: 'halvor_ai', model_ref: ref, name: "Halvor's AI helper", version: AI.config().model, kind: 'Model', status: 'Live', business_area: 'Model risk', model_type: 'Generative AI', customer_facing: 'No', commissioned_on: today(), switch_off_by: w.decided_by,
          intended_use: 'Drafts sections of validation reports and reads model documents to suggest values for the record. A person accepts or turns down every suggestion. It must not decide, score or approve anything.',
          fallback: 'People write the reports and fill in the record by hand.',
        });
        await event(db, userId, req, 'added', own, { builtin: true });
        // Turning it on is not the approval: like any model it needs a tier and a validation first, so it shows as not approved.
      }
      const m = await locked(db, userId, own.id);
      if (b.on === !!m.switch) await db.query(`INSERT INTO mi_switch_actions (user_id, model_id, action, drill, decided_by, reason, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [userId, m.id, b.on ? 'on' : 'off', b.on ? m.switch.drill : false, w.decided_by, w.reason, email(req)]);
      await db.query(`INSERT INTO mi_ai_switch (user_id, is_on, decided_by, reason, account_email) VALUES ($1, $2, $3, $4, $5)`, [userId, b.on, w.decided_by, w.reason, email(req)]);
    });
    res.json({ ai: await aiState(pool, userId) });
  }));
  return { validationPdf };
}

module.exports = { addLifecycleRoutes, aiState };
