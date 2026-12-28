'use strict';
// lib/routes/modelDemo.js — the demo lender. Mounted by modelInventory.js.
//
//   GET    /demo   is a demo open, and the stops of its tour
//   POST   /demo   open a new demo; the real inventory stays as it is
//   DELETE /demo   leave it; the demo account and everything in it is deleted
//
// teamGate (modelTeam.js) points a person's calls at their demo while it is open.

const crypto = require('crypto');
const D = require('../domain/modelInventory/demo');
const H = require('../domain/modelInventory/demoPast');
const C = require('../domain/modelInventory/catalog');
const logic = require('../domain/modelInventory/logic');
const R = require('../domain/modelInventory/review');
const { putItem } = require('./modelReview');
const { fairnessFinding } = require('../domain/modelInventory/fairness');
const { challengeFinding } = require('../domain/modelInventory/challenger');
const { overrideFinding } = require('../domain/modelInventory/overrides');
const { fileType } = require('../domain/modelInventory/proof');
const { watchCheck } = require('../domain/modelInventory/helpers');
const { day } = require('../domain/modelInventory/pdfKit');

function addDemoRoutes(router, { pool, safely, tx, insertModel, loadModels, evidenceFor }) {
  const me = (req) => req.user?.userId || req.user?.id;
  const state = async (req) => {
    const t = (await pool.query(`SELECT tenant_id FROM mi_demos WHERE owner_id = $1`, [me(req)])).rows[0]?.tenant_id;
    if (!t) return { on: false };
    const ids = Object.fromEntries((await pool.query(`SELECT lower(model_ref) AS ref, id FROM mi_models WHERE user_id = $1`, [t])).rows.map((r) => [r.ref, r.id]));
    const review = (await pool.query(`SELECT id FROM mi_reviews WHERE user_id = $1 ORDER BY created_at LIMIT 1`, [t])).rows[0]?.id;
    return { on: true, name: D.NAME, ...D.tour(ids, review) };
  };
  const insert = async (db, table, row) => {
    const keys = Object.keys(row);
    return (await db.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, keys.map((k) => row[k]))).rows[0];
  };

  /**
   * The lender as it would look after eighteen months of use: every line has the
   * day it would have been written on and the made-up person who wrote it.
   *
   * The two version tables are written by triggers, which stamp them with the
   * clock. That line stays, and dated ones that end in the same state are added
   * after it. The SQL below does so for a demo tenant only: nothing here can
   * date a line back in a real inventory.
   */
  async function fill(db, tenant) {
    const today = logic.todayIST(), lender = D.lender(today), ago = (n) => D.addDays(today, -n), ids = new Map(), set = C.DEFAULT_SETTINGS;
    const at = (n) => new Date(Date.parse(`${ago(n)}T10:00:00+05:30`) + ((n * 53) % 420) * 60000), noon = (on) => new Date(Date.parse(`${on}T12:00:00+05:30`));
    const sha = (b) => crypto.createHash('sha256').update(b).digest('hex'), team = 'Risk analytics team';
    // Lines that are read in the order they were added wait here, then go in by date.
    let later = [];
    const put = (when, table, row) => later.push({ when, table, row: { user_id: tenant, ...row, created_at: when } });
    const say = (when, kind, model, detail, role) => put(when, 'mi_events', { model_id: model?.id || null, model_ref: model?.model_ref || null, kind, detail: JSON.stringify(detail), account_email: H.account(role) });
    const flush = async () => { for (const x of later.sort((a, b) => a.when - b.when)) await insert(db, x.table, x.row); later = []; };
    const DEMO = 'WHERE EXISTS (SELECT 1 FROM mi_demos WHERE tenant_id = $1)';
    const modelWas = (id, when, was) => db.query(`INSERT INTO mi_model_versions (user_id, model_id, row_data, created_at) SELECT v.user_id, v.model_id, v.row_data || $3::jsonb, $4 FROM (SELECT * FROM mi_model_versions WHERE user_id = $1 AND model_id = $2 ORDER BY id LIMIT 1) v ${DEMO}`, [tenant, id, JSON.stringify(was), when]);
    /** A validation, finding, change or check as it is now, with the states it went through: [when, what was different then]. */
    const kept = async (table, model, role, row, states) => {
      const r = await insert(db, table, { user_id: tenant, model_id: model.id, ...row, account_email: H.account(role), created_at: states[0][0] });
      for (const [when, was] of states) await db.query(`INSERT INTO mi_lifecycle_versions (user_id, model_id, kind, row_id, row_data, created_at) SELECT v.user_id, v.model_id, v.kind, v.row_id, v.row_data || $3::jsonb, $4 FROM (SELECT * FROM mi_lifecycle_versions WHERE user_id = $1 AND row_id = $2 ORDER BY id LIMIT 1) v ${DEMO}`, [tenant, r.id, JSON.stringify(was), when]);
      return r;
    };
    const points = (scores) => { const c = logic.calcScore(scores, set); return { score: c.score, tier: c.tier }; };

    for (const m of lender.models) {
      const ref = m.values.model_ref, past = H.PAST[ref], now = { ...m.values, ...(m.scoring || {}) };
      const saved = await insertModel(db, tenant, { ...now, created_at: at(past.added), updated_at: at(past.steps.length ? past.steps[past.steps.length - 1].n : past.added) });
      ids.set(ref, saved);
      // `was` holds only what differs from today, so an empty one is the record as it is now.
      const was = { ...(m.scoring ? { scores: null, scored_by: null, scored_on: null, score_note: null } : {}), ...D.dated(past.was, today) }, value = (k) => (k in was ? was[k] : now[k] ?? null);
      const to = (k, v) => { const change = [value(k), v]; if ((now[k] ?? null) === v) delete was[k]; else was[k] = v; return change; };
      const reach = (keys = []) => Object.fromEntries(keys.map((k) => [k, to(k, now[k] ?? null)]));
      const states = [[at(past.added), { ...was }]], keep = (when) => states.push([when, { ...was }]);
      let decision = null, passed = null;
      say(at(past.added), 'added', saved, {}, past.added === H.START ? 'Model risk manager' : now.owner);
      for (const x of past.steps) {
        const when = at(x.n), on = ago(x.n);
        if (x.kind === 'changed') { say(when, 'changed', saved, { changes: reach(x.now) }, x.by); keep(when); }
        if (x.kind === 'scored') {
          const scores = x.scores || now.scores, before = value('scores');
          if (on === now.scored_on) for (const k of ['scores', 'scored_by', 'scored_on', 'score_note']) delete was[k]; else Object.assign(was, { scores, scored_by: x.by, scored_on: on, score_note: null });
          say(when, 'scored', saved, { by: x.by, was: before ? points(before) : null, now: points(scores), points: C.FACTORS.map((f, i) => [f.name, before ? before[i] : null, scores[i]]).filter(([, a, z]) => a !== z) }, x.by);
          keep(when);
        }
        if (x.kind === 'tier') {
          const scores = value('scores'), calc = points(scores), tier = x.tier || calc.tier;
          put(when, 'mi_tier_decisions', { model_id: saved.id, action: tier === calc.tier ? 'Approved' : 'Changed', scores, score: calc.score, calc_tier: calc.tier, tier_before: decision?.tier_after || null, tier_after: tier, reason: x.reason, decided_by: x.by, decided_on: on, account_email: H.account(x.by), about: JSON.stringify(logic.whatIs({ ...now, ...was })) });
          decision = { tier_after: tier, calc_tier: calc.tier, scores, decided_on: on };
        }
        if (x.kind === 'validation') {
          const first = at(x.recorded || x.n), report = x.reported && { reported_on: ago(x.reported), reported_to: H.RCB };
          const v = await kept('mi_validations', saved, x.by, { reason: x.reason, version: x.version || value('version'), finished_on: on, validator: x.by, independent: x.independent, outcome: x.outcome, summary: x.summary, ...report }, [[first, report ? { reported_on: null, reported_to: null } : {}], ...(report ? [[at(x.reported), {}]] : [])]);
          const changes = { ...((value('last_validated_on') || '') < on ? { last_validated_on: to('last_validated_on', on) } : {}), ...reach(x.now) };
          say(first, 'validated', saved, { validation_id: v.id, outcome: x.outcome, by: x.by, on, findings: x.findings.length, changes }, x.by);
          if (report) say(at(x.reported), 'reported', saved, { validation_id: v.id, finished_on: on, on: report.reported_on, to: report.reported_to }, 'Company secretary');
          for (const { due, fixed, note, ...f } of x.findings) {
            const by = 'Head of model risk', end = fixed ? { status: 'Fixed', closed_on: ago(fixed), closed_by: by, closing_note: note } : {};
            const row = await kept('mi_findings', saved, x.by, { ...f, validation_id: v.id, source: 'Validation', raised_on: on, raised_by: x.by, due_on: ago(due), ...end }, [[first, fixed ? { status: 'Open', closed_on: null, closed_by: null, closing_note: null } : {}], ...(fixed ? [[at(fixed), {}]] : [])]);
            if (fixed) say(at(fixed), 'finding_status', saved, { finding_id: row.id, title: f.title, was: 'Open', now: 'Fixed', by, why: note }, by);
          }
          if (Object.keys(changes).length) keep(first);
        }
        if (x.kind === 'change') {
          const made = { status: 'Made', decided_by: x.okBy, decided_on: ago(x.ok), decision_reason: x.okWhy, made_on: ago(x.made), made_by: x.by, version_before: x.before, version_after: x.after };
          const notYet = { made_on: null, made_by: null, version_before: null, version_after: null };
          const c = await kept('mi_changes', saved, x.by, { size: x.size, what: x.what, why: x.why, asked_by: x.by, asked_on: on, ...made }, [[when, { ...notYet, status: 'Asked', decided_by: null, decided_on: null, decision_reason: null }], [at(x.ok), { ...notYet, status: 'Approved' }], [at(x.made), {}]]);
          const line = (n, status, by, more) => say(at(n), 'change', saved, { change_id: c.id, step: status, size: x.size, what: x.what, by, ...more }, by);
          line(x.n, 'Asked', x.by, {}); line(x.ok, 'Approved', x.okBy, { why: x.okWhy }); line(x.made, 'Made', x.by, { changes: reach(x.now) });
          keep(at(x.made));
        }
        if (x.kind === 'live') {
          const status = x.to || 'Live', ends = x.ends === undefined ? null : ago(x.ends), account = H.account(x.by);
          const ask = x.asked && { to: status, ends_on: ends, by: x.askedBy, account_email: H.account(x.askedBy) };
          if (ask) {
            put(at(x.asked), 'mi_go_live', { model_id: saved.id, step: 'Asked', to_status: status, ends_on: ends, reason: x.askedWhy, done_by: x.askedBy, account_email: ask.account_email, record: JSON.stringify({ ...logic.whatIs({ ...now, ...was }), controls: x.controls || null }) });
            say(at(x.asked), 'go_live', saved, { step: 'Asked', to: status, ends_on: ends, by: x.askedBy, why: x.askedWhy }, x.askedBy);
          }
          const changes = reach(x.now), then = { ...now, ...was }, who = { committee: x.committee || null, committee_on: x.committee ? on : null, committee_minute: x.committee_minute || null };
          for (const t of lender.tests) if (t.model_ref === ref && t.result === 'Pass' && t.tested_on <= on && t.tested_on > (passed || '')) passed = t.tested_on;
          const open = logic.computeModel(then, { decision, lastPass: passed, settings: set, today: on }).attention;
          put(when, 'mi_go_live', { model_id: saved.id, step: 'Approved', to_status: status, ends_on: ends, reason: x.reason, done_by: x.by, account_email: account, still_open: JSON.stringify(open),
            record: JSON.stringify({ ...logic.whatIs(then), tier: decision.tier_after, controls: x.controls || null, ...who, needs_committee: x.needs_committee || null, asked: ask || null, accounts: { scored: H.account('Model risk manager'), tier: H.account('Head of model risk') } }) });
          say(when, 'go_live', saved, { step: 'Approved', to: status, ends_on: ends, by: x.by, why: x.reason, open, controls: x.controls || null, ...who, changes }, x.by);
          if (Object.keys(changes).length) keep(when);
        }
      }
      for (const [when, x] of states) await modelWas(saved.id, when, x);
    }
    for (const [k, , access, n] of H.TEAM.slice(1)) put(at(n), 'mi_events', { kind: 'team', detail: JSON.stringify({ did: 'joined', email: H.address(k), access }), account_email: H.address(k) });
    for (const { model_ref: ref, ...t } of lender.tests) {
      put(noon(t.tested_on), 'mi_switch_tests', { model_id: ids.get(ref).id, ...t });
      say(noon(t.tested_on), 'switch_test', ids.get(ref), { result: t.result, tested_on: t.tested_on }, t.tested_by);
    }
    const fraud = ids.get('FR-01'), scorecard = ids.get('CR-01'), bureau = ids.get('CR-02'), pricing = ids.get('CR-03');
    const asked = { size: 'Big', what: 'Add electric vehicles to the price data and refit the model', asked_by: 'Head of vehicle finance' };
    const c = await kept('mi_changes', pricing, asked.asked_by, { ...asked, why: 'One in ten vehicle loans is now for an electric vehicle', asked_on: ago(6) }, [[at(6), {}]]);
    say(at(6), 'change', pricing, { change_id: c.id, step: 'Asked', size: asked.size, what: asked.what, by: asked.asked_by }, asked.asked_by);

    const { steps, ...wrong } = D.incident(today), noted = noon(wrong.noticed_on);
    const inc = await insert(db, 'mi_incidents', { user_id: tenant, model_id: bureau.id, ...wrong, account_email: H.account(wrong.reported_by), created_at: noted });
    say(noted, 'incident', bureau, { incident_id: inc.id, title: wrong.title, severity: wrong.severity, by: wrong.reported_by }, wrong.reported_by);
    for (const [i, s] of steps.entries()) {
      const when = new Date(noon(s.step_on).getTime() + (i + 1) * 60000);
      put(when, 'mi_incident_steps', { incident_id: inc.id, ...s, account_email: H.account(s.done_by) });
      say(when, 'incident_step', bureau, { incident_id: inc.id, title: wrong.title, step: s.kind, by: s.done_by, why: s.note || s.cause }, s.done_by);
    }
    for (const { ref, on, steps: said, ...d } of D.drills(today)) {
      const began = Date.parse(`${on}T11:02:00+05:30`), when = (minute) => new Date(began + minute * 60000), who = H.account(d.started_by);
      const row = await insert(db, 'mi_drills', { user_id: tenant, model_id: ids.get(ref).id, ...d, account_email: who, created_at: when(0) });
      say(when(0), 'drill', ids.get(ref), { drill_id: row.id, did: 'started', by: d.started_by }, d.started_by);
      for (const { minute, ...s } of said) put(when(minute), 'mi_drill_steps', { drill_id: row.id, ...s, account_email: who });
    }
    const back = await D.proof(today), lineOf = async (table, col, ref) => (await db.query(`SELECT id FROM ${table} WHERE user_id = $1 AND model_id = $2 ORDER BY ${col} DESC LIMIT 1`, [tenant, ids.get(ref).id])).rows[0].id;
    for (const [ref, claim, d, by, n] of back.claims) {
      put(at(n), 'mi_claims', { model_id: ids.get(ref).id, claim, detail: JSON.stringify(d), said_by: by, account_email: H.account(by), model_version: ids.get(ref).version || null });
      say(at(n), 'claim', ids.get(ref), { claim, by }, by);
    }
    for (const { ref, gap, about, n, by, name, bytes } of back.files) {
      const line = { validation: ['mi_validations', 'finished_on'], incident: ['mi_incidents', 'noticed_on'], drill: ['mi_drills', 'created_at'] }[about];
      const row = await insert(db, 'mi_proofs', { user_id: tenant, model_id: ref ? ids.get(ref).id : null, gap_key: gap || null, about, ref_id: line ? await lineOf(...line, ref) : null, file_name: name, file_type: fileType(name, bytes).type, size: bytes.length, sha256: sha(bytes), note: 'Made-up example', added_by: by, account_email: H.account(by), created_at: at(n) });
      await insert(db, 'mi_proof_files', { proof_id: row.id, user_id: tenant, bytes });
      say(at(n), 'proof', ref ? ids.get(ref) : null, { did: 'added', proof_id: row.id, ...(gap ? { gap_key: gap } : { about }), file: name, sha256: sha(bytes), by }, by);
    }
    for (const v of D.vendors(today)) {
      const row = await insert(db, 'mi_vendors', { user_id: tenant, ...v, covers: [v.name.toLowerCase()], items: JSON.stringify(v.items), created_at: at(290), updated_at: at(20) });
      say(at(290), 'vendor', null, { vendor_id: row.id, name: v.name, did: 'added' }, 'Vendor manager');
    }

    // The fraud score, against the sample it was built on.
    const { reference, recent } = D.checks(today);
    const check = async (n, x, extra) => {
      const row = await kept('mi_checks', fraud, team, { label: x.label, data_to: x.data_to, higher_is_safer: true, limits: JSON.stringify(x.limits), result: JSON.stringify(x.result), state: x.state, file_sha256: sha(x.buf), run_by: team, ...extra }, [[at(n), {}]]);
      say(at(n), 'check', fraud, { check_id: row.id, label: x.label, state: x.state, by: team, psi: x.result.psi, gini: x.result.gini }, team);
      return row.id;
    };
    const refId = await check(325, reference, { is_reference: true });
    const id = await check(18, recent, { is_reference: false, reference_id: refId });
    put(at(H.QUICK.n), 'mi_readiness', { company: D.NAME, answered_by: H.QUICK.by, answers: JSON.stringify(H.QUICK.answers), account_email: H.account(H.QUICK.by) });
    await flush();
    // What Halvor would have proposed that day, for a person to raise or turn down.
    const propose = async (n, model, make, source) => { const [m] = await loadModels(db, tenant, set, today, model.id), found = make(m); if (found) put(at(n), 'mi_suggestions', { model_id: model.id, kind: 'finding', payload: JSON.stringify(found), made_by: 'Halvor, by rule', source: JSON.stringify(source) }); };
    await propose(18, fraud, (m) => watchCheck({ label: recent.label, data_to: recent.data_to, state: recent.state, result: recent.result }, m), { check_id: id });

    // The review goes through the same rules as a real one, then is closed by a second made-up person.
    const refs = Object.fromEntries([...ids].map(([ref, m]) => [ref.toLowerCase(), m.id])), plan = D.review(today, refs), [one, two] = ['reviewer', 'audit'].map(H.address);
    const pos = await evidenceFor(db, tenant, today), documents = new Map(), shown = new Set(pos.evidence.rows.filter((r) => r.state === 'Shown').map((r) => r.key));
    const [began, sent, closed] = [plan.head.started_on, D.addDays(plan.on, -1), plan.on].map(noon);
    const review = { ...(await insert(db, 'mi_reviews', { user_id: tenant, company: D.NAME, ...plan.head, stage: 'Final', sent_email: one, created_at: began })), ...plan.head };
    const items = [];
    for (const [kind, key, body] of plan.items) {
      const v = R.item(kind, key, body, { documents, shown, sampled: true, file: body.file });
      if (v.error) throw new Error(`Demo review, ${kind} ${key}: ${v.error}`);
      if (kind === 'document') documents.set(key, v.value);
      items.push({ kind, item_key: key, body: v.value });
      await putItem(db, tenant, review.id, kind, key, v.value, one);
    }
    const snapshot = R.compose({ review, items, models: pos.models, evidence: pos.evidence, today: plan.on });
    await insert(db, 'mi_review_finals', { review_id: review.id, user_id: tenant, snapshot: JSON.stringify(snapshot), checked_by: plan.checked_by, account_email: two, created_at: closed });
    const step = (when, did, account, more = {}) => put(when, 'mi_events', { kind: 'review', detail: JSON.stringify({ did, review_id: review.id, company: D.NAME, ...more }), account_email: account });
    step(began, 'started', one, { lead: review.lead }); step(sent, 'sent for checking', one); step(closed, 'closed as final', two);

    // The tracker is that review, copied over as the button on it does, with what has begun since.
    const judged = new Map(snapshot.requirements.map((r) => [r.key, r])), copied = new Date(closed.getTime() + 3600000), lines = R.toGaps(snapshot);
    for (const g of lines) {
      const r = judged.get(g.key), row = H.gap(g, r, plan.on, (r.docs || []).map((k) => documents.get(k)?.file?.name).filter(Boolean), day);
      await insert(db, 'mi_gaps', { user_id: tenant, gap_key: row.key, status: row.status, owner: row.owner, due_on: row.due_on, missing: row.missing, evidence: row.evidence, updated_at: copied });
      if (row.evidence && row.status !== 'Done') say(at(1), 'gap', null, { gap_key: g.key, changes: { status: [g.status, row.status], evidence: [null, row.evidence] } }, 'Model risk manager');
    }
    step(copied, 'copied to the gap tracker', H.account('Head of model risk'), { lines: lines.length });

    // The review found that nobody had run these three tests, so the team ran them.
    for (const { buf, state, result, ...f } of D.fairness(today)) {
      const row = await insert(db, 'mi_fairness', { user_id: tenant, model_id: scorecard.id, ...f, result: JSON.stringify(result), state, file_sha256: sha(buf), run_by: team, account_email: H.account(team), created_at: at(2) });
      say(at(2), 'fairness', scorecard, { fairness_id: row.id, label: f.label, attribute: f.attribute, state, by: team }, team);
      await propose(2, scorecard, (m) => fairnessFinding({ ...f, state, result }, m), { fairness_id: row.id });
    }
    for (const [n, kind, table, key, m, one, make] of [[2, 'challenge', 'mi_challenges', 'challenge_id', bureau, D.challenge(today), challengeFinding], [1, 'overrides', 'mi_overrides', 'override_id', scorecard, D.overrides(today), overrideFinding]]) {
      const { buf, state, result, ...x } = one;
      const row = await insert(db, table, { user_id: tenant, model_id: m.id, ...x, result: JSON.stringify(result), state, file_sha256: sha(buf), run_by: team, account_email: H.account(team), created_at: at(n) });
      say(at(n), kind, m, { [key]: row.id, label: x.label, ...(x.other ? { other: x.other } : {}), state, by: team }, team);
      await propose(n, m, (now) => make({ ...x, state, result }, now), { [key]: row.id });
    }
    await flush();
  }

  router.get('/demo', safely(async (req, res) => { res.json(await state(req)); }));

  router.post('/demo', safely(async (req, res) => {
    await tx(async (db) => {
      await db.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [me(req)]);
      await db.query(`DELETE FROM mi_demos WHERE owner_id = $1`, [me(req)]);
      // No password, and an address that cannot exist, so nobody can sign in to it.
      const t = (await db.query(`INSERT INTO users (email, business_name) VALUES ($1, $2) RETURNING id`, [`demo-${crypto.randomUUID()}@demo.halvor.invalid`, D.NAME])).rows[0].id;
      await db.query(`INSERT INTO mi_demos (owner_id, tenant_id) VALUES ($1, $2)`, [me(req), t]);
      await fill(db, t);
    });
    res.status(201).json(await state(req));
  }));

  router.delete('/demo', safely(async (req, res) => {
    await pool.query(`DELETE FROM mi_demos WHERE owner_id = $1`, [me(req)]);
    res.json({ on: false });
  }));
}

module.exports = { addDemoRoutes };
