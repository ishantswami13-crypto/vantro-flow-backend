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
const C = require('../domain/modelInventory/catalog');
const logic = require('../domain/modelInventory/logic');
const R = require('../domain/modelInventory/review');
const { putItem } = require('./modelReview');
const { fairnessFinding } = require('../domain/modelInventory/fairness');
const { challengeFinding } = require('../domain/modelInventory/challenger');
const { overrideFinding } = require('../domain/modelInventory/overrides');
const { fileType } = require('../domain/modelInventory/proof');
const { watchCheck } = require('../domain/modelInventory/helpers');

function addDemoRoutes(router, { pool, safely, tx, event, insertModel, decide, loadModels, suggest, evidenceFor }) {
  const me = (req) => req.user?.userId || req.user?.id;
  const state = async (req) => {
    const t = (await pool.query(`SELECT tenant_id FROM mi_demos WHERE owner_id = $1`, [me(req)])).rows[0]?.tenant_id;
    if (!t) return { on: false };
    const ids = Object.fromEntries((await pool.query(`SELECT lower(model_ref) AS ref, id FROM mi_models WHERE user_id = $1`, [t])).rows.map((r) => [r.ref, r.id]));
    return { on: true, name: D.NAME, tour: D.tour(ids) };
  };
  const insert = async (db, table, row) => {
    const keys = Object.keys(row);
    return (await db.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, keys.map((k) => row[k]))).rows[0];
  };

  async function fill(db, tenant, req) {
    const today = logic.todayIST(), lender = D.lender(today), ago = (n) => D.addDays(today, -n), ids = new Map();
    for (const m of lender.models) {
      const saved = await insertModel(db, tenant, { ...m.values, ...(m.scoring || {}) });
      ids.set(m.values.model_ref, saved);
      await event(db, tenant, req, 'added', saved, {});
      if (m.approval) {
        const [now] = await loadModels(db, tenant, C.DEFAULT_SETTINGS, today, saved.id);
        await decide(db, tenant, req, now, { action: m.approval.tier === now.calc.tier ? 'Approved' : 'Changed', tier: m.approval.tier, reason: m.approval.reason || 'The score matches how we use it.', decidedBy: m.approval.decided_by, decidedOn: m.approval.decided_on });
      }
    }
    for (const { model_ref: ref, ...t } of lender.tests) await insert(db, 'mi_switch_tests', { user_id: tenant, model_id: ids.get(ref).id, ...t });
    for (const g of lender.gaps) await insert(db, 'mi_gaps', { user_id: tenant, ...g });

    const fraud = ids.get('FR-01'), scorecard = ids.get('CR-01'), who = 'Model validation team';
    const v = await insert(db, 'mi_validations', { user_id: tenant, model_id: scorecard.id, reason: 'Periodic', version: scorecard.version, finished_on: ago(40), validator: who, independent: true, outcome: 'Fit with conditions', summary: 'Checked the data, the method and the results on last year\'s applications. It ranks customers well overall. It is weaker for people new to credit.' });
    await event(db, tenant, req, 'validated', scorecard, { validation_id: v.id, outcome: v.outcome, by: who, findings: 2 });
    for (const f of [
      { severity: 'Medium', title: 'Weaker for people new to credit', detail: 'Add a separate cut-off, or send these applications to an officer.', owner: 'Head of retail credit', due_on: D.addDays(today, 45) },
      { severity: 'Low', title: 'Override reasons are not always written down', detail: null, owner: 'Head of retail credit', due_on: ago(9) },
    ]) await insert(db, 'mi_findings', { user_id: tenant, model_id: scorecard.id, validation_id: v.id, source: 'Validation', raised_on: ago(40), raised_by: who, ...f });
    await insert(db, 'mi_changes', { user_id: tenant, model_id: ids.get('CR-03').id, size: 'Big', what: 'Add electric vehicles to the price data and refit the model', why: 'One in ten vehicle loans is now for an electric vehicle', asked_by: 'Head of vehicle finance', asked_on: ago(6) });

    const { reference, recent } = D.checks(today);
    const add = async (c, extra) => {
      const row = await insert(db, 'mi_checks', { user_id: tenant, model_id: fraud.id, label: c.label, data_to: c.data_to, higher_is_safer: true, limits: JSON.stringify(c.limits), result: JSON.stringify(c.result), state: c.state, file_sha256: crypto.createHash('sha256').update(c.buf).digest('hex'), run_by: 'Risk analytics team', ...extra });
      await event(db, tenant, req, 'check', fraud, { check_id: row.id, label: c.label, state: c.state, by: 'Risk analytics team', psi: c.result.psi, gini: c.result.gini });
      return row.id;
    };
    const refId = await add(reference, { is_reference: true });
    const id = await add(recent, { is_reference: false, reference_id: refId });
    const [model] = await loadModels(db, tenant, C.DEFAULT_SETTINGS, today, fraud.id);
    const found = watchCheck({ label: recent.label, data_to: recent.data_to, state: recent.state, result: recent.result }, model);
    if (found) await suggest(db, tenant, fraud.id, 'finding', found, 'Halvor, by rule', { check_id: id });

    for (const { buf, state, result, ...f } of D.fairness(today)) {
      const row = await insert(db, 'mi_fairness', { user_id: tenant, model_id: scorecard.id, ...f, result: JSON.stringify(result), state, file_sha256: crypto.createHash('sha256').update(buf).digest('hex'), run_by: 'Risk analytics team' });
      await event(db, tenant, req, 'fairness', scorecard, { fairness_id: row.id, label: f.label, attribute: f.attribute, state, by: 'Risk analytics team' });
      const [m] = await loadModels(db, tenant, C.DEFAULT_SETTINGS, today, scorecard.id), gap = fairnessFinding({ ...f, state, result }, m);
      if (gap) await suggest(db, tenant, scorecard.id, 'finding', gap, 'Halvor, by rule', { fairness_id: row.id });
    }
    const bureau = ids.get('CR-02'), team = 'Risk analytics team', sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
    for (const [kind, table, key, m, one, propose] of [['challenge', 'mi_challenges', 'challenge_id', bureau, D.challenge(today), challengeFinding], ['overrides', 'mi_overrides', 'override_id', scorecard, D.overrides(today), overrideFinding]]) {
      const { buf, state, result, ...x } = one;
      const row = await insert(db, table, { user_id: tenant, model_id: m.id, ...x, result: JSON.stringify(result), state, file_sha256: sha(buf), run_by: team });
      await event(db, tenant, req, kind, m, { [key]: row.id, label: x.label, ...(x.other ? { other: x.other } : {}), state, by: team });
      const [now] = await loadModels(db, tenant, C.DEFAULT_SETTINGS, today, m.id), found = propose({ ...x, state, result }, now);
      if (found) await suggest(db, tenant, m.id, 'finding', found, 'Halvor, by rule', { [key]: row.id });
    }
    const { steps, ...wrong } = D.incident(today), inc = await insert(db, 'mi_incidents', { user_id: tenant, model_id: bureau.id, ...wrong });
    await event(db, tenant, req, 'incident', bureau, { incident_id: inc.id, title: wrong.title, severity: wrong.severity, by: wrong.reported_by });
    for (const s of steps) {
      await insert(db, 'mi_incident_steps', { user_id: tenant, incident_id: inc.id, ...s });
      await event(db, tenant, req, 'incident_step', bureau, { incident_id: inc.id, title: wrong.title, step: s.kind, by: s.done_by, why: s.note || s.cause });
    }
    for (const { ref, on, steps: said, ...d } of D.drills(today)) {
      const began = Date.parse(`${on}T11:02:00+05:30`), when = (minute) => new Date(began + minute * 60000);
      const row = await insert(db, 'mi_drills', { user_id: tenant, model_id: ids.get(ref).id, ...d, created_at: when(0) });
      for (const { minute, ...s } of said) await insert(db, 'mi_drill_steps', { user_id: tenant, drill_id: row.id, ...s, created_at: when(minute) });
    }
    const back = await D.proof(today), noon = (on) => new Date(Date.parse(`${on}T12:00:00+05:30`)), lineOf = async (table, col, ref) => (await db.query(`SELECT id FROM ${table} WHERE user_id = $1 AND model_id = $2 ORDER BY ${col} DESC LIMIT 1`, [tenant, ids.get(ref).id])).rows[0].id;
    for (const { ref, on, ...a } of back.approvals) await insert(db, 'mi_go_live', { user_id: tenant, model_id: ids.get(ref).id, step: 'Approved', ...a, still_open: '[]', created_at: noon(on) });
    for (const [ref, claim, d, by, n] of back.claims) await insert(db, 'mi_claims', { user_id: tenant, model_id: ids.get(ref).id, claim, detail: JSON.stringify(d), said_by: by, created_at: noon(ago(n)) });
    for (const { ref, gap, about, n, by, name, bytes } of back.files) {
      const line = { validation: ['mi_validations', 'finished_on'], incident: ['mi_incidents', 'noticed_on'], drill: ['mi_drills', 'created_at'] }[about];
      const row = await insert(db, 'mi_proofs', { user_id: tenant, model_id: ref ? ids.get(ref).id : null, gap_key: gap || null, about, ref_id: line ? await lineOf(...line, ref) : null, file_name: name, file_type: fileType(name, bytes).type, size: bytes.length, sha256: sha(bytes), added_by: by, created_at: noon(ago(n)) });
      await insert(db, 'mi_proof_files', { proof_id: row.id, user_id: tenant, bytes });
    }
    for (const v of D.vendors(today)) {
      const row = await insert(db, 'mi_vendors', { user_id: tenant, ...v, covers: [v.name.toLowerCase()], items: JSON.stringify(v.items) });
      await event(db, tenant, req, 'vendor', null, { vendor_id: row.id, name: v.name, did: 'added' });
    }

    // The review goes through the same rules as a real one, then is closed by a second made-up person.
    const refs = Object.fromEntries([...ids].map(([ref, m]) => [ref.toLowerCase(), m.id])), plan = D.review(today, refs), [one, two] = ['reviewer', 'checker'].map((x) => `${x}@demo.halvor.invalid`);
    const pos = await evidenceFor(db, tenant, today), documents = new Map(), shown = new Set(pos.evidence.rows.filter((r) => r.state === 'Shown').map((r) => r.key));
    const review = { ...(await insert(db, 'mi_reviews', { user_id: tenant, company: D.NAME, ...plan.head, stage: 'Final', sent_email: one })), ...plan.head };
    const items = [];
    for (const [kind, key, body] of plan.items) {
      const v = R.item(kind, key, body, { documents, shown, sampled: true, file: body.file });
      if (v.error) throw new Error(`Demo review, ${kind} ${key}: ${v.error}`);
      if (kind === 'document') documents.set(key, v.value);
      items.push({ kind, item_key: key, body: v.value });
      await putItem(db, tenant, review.id, kind, key, v.value, one);
    }
    const snapshot = R.compose({ review, items, models: pos.models, evidence: pos.evidence, today: plan.on });
    await insert(db, 'mi_review_finals', { review_id: review.id, user_id: tenant, snapshot: JSON.stringify(snapshot), checked_by: plan.checked_by, account_email: two });
  }

  router.get('/demo', safely(async (req, res) => { res.json(await state(req)); }));

  router.post('/demo', safely(async (req, res) => {
    await tx(async (db) => {
      await db.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [me(req)]);
      await db.query(`DELETE FROM mi_demos WHERE owner_id = $1`, [me(req)]);
      // No password, and an address that cannot exist, so nobody can sign in to it.
      const t = (await db.query(`INSERT INTO users (email, business_name) VALUES ($1, $2) RETURNING id`, [`demo-${crypto.randomUUID()}@demo.halvor.invalid`, D.NAME])).rows[0].id;
      await db.query(`INSERT INTO mi_demos (owner_id, tenant_id) VALUES ($1, $2)`, [me(req), t]);
      await fill(db, t, req);
    });
    res.status(201).json(await state(req));
  }));

  router.delete('/demo', safely(async (req, res) => {
    await pool.query(`DELETE FROM mi_demos WHERE owner_id = $1`, [me(req)]);
    res.json({ on: false });
  }));
}

module.exports = { addDemoRoutes };
