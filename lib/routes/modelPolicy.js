'use strict';
// lib/routes/modelPolicy.js — the model risk policy the Board approved. The
// lines are never changed: a new version is a new line, and the newest one is
// in force. Mounted inside modelInventory.js.
//
//   GET    /policy              the policy in force, what differs from the settings, and earlier ones
//   GET    /policy/draft        a first draft in Word, from the settings of today
//   POST   /policy              record a policy, with the settings of that day
//   POST   /policy/:id/proofs   attach the signed policy; read and taken back as in modelProof.js
//   POST   /limits/:key/decision   what is done about a limit that is passed, by whom and by when

const V = require('../domain/modelInventory/validate');
const P = require('../domain/modelInventory/policy');
const { policyDraft } = require('../domain/modelInventory/reviewWord');
const logic = require('../domain/modelInventory/logic');
const LD = require('../domain/modelInventory/limitDecisions');
const { SELECT, FROM } = require('./modelProof');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORDS = [['version', 'The version', 100, { required: true }], ['approved_by', 'Who approved it', 300, { required: true, explain: true }], ['minute_no', 'The number of the minute', 200, { required: true }], ['note', 'The note', 2000, { long: true }], ['added_by', 'Your name', 300, { required: true }]];

/** Every policy, newest first, with its files. */
async function loadPolicies(db, userId) {
  const r = await db.query(
    `SELECT id, version, to_char(approved_on, 'YYYY-MM-DD') AS approved_on, approved_by, minute_no, to_char(review_on, 'YYYY-MM-DD') AS review_on, settings, note, added_by, account_email, created_at
       FROM mi_policies WHERE user_id = $1 ORDER BY mi_policies.created_at DESC, id`, [userId]);
  if (!r.rowCount) return [];
  const f = await db.query(`SELECT ${SELECT} ${FROM} AND p.about = 'policy' ORDER BY p.created_at, p.id`, [userId]);
  return r.rows.map((p) => ({ ...p, files: f.rows.filter((x) => x.ref_id === p.id) }));
}
/** The one in force against today's settings, or null. */
const policyNow = async (db, userId, settings) => P.inForce(await loadPolicies(db, userId), settings, logic.todayIST());

/** The decisions on limits, newest first, up to the end of a day if one is given. */
const loadLimitDecisions = async (db, userId, date = null) => (await db.query(
  `SELECT id, limit_key, vendor, was_now::float AS was_now, was_limit::float AS was_limit, decision, plan, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, decided_by, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, minute_no, account_email, created_at
     FROM mi_limit_decisions WHERE user_id = $1 AND ($2::date IS NULL OR created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')) ORDER BY mi_limit_decisions.created_at DESC, id`, [userId, date])).rows;
/** A summary whose limits say what was decided about them. */
const withLimits = async (db, userId, summary, today) => ({ ...summary, limits: LD.withDecisions(summary.limits, await loadLimitDecisions(db, userId), today) });

function addPolicyRoutes(router, { limitsNow, pool, uid, email, safely, tx, event, readSettings, proofs, organisation, Refused }) {
  const view = async (userId) => {
    const today = logic.todayIST(), settings = await readSettings(pool, userId), rows = await loadPolicies(pool, userId);
    return { today, settings, now: P.inForce(rows, settings, today), policies: rows };
  };
  router.get('/policy', safely(async (req, res) => { res.json(await view(uid(req))); }));

  // A first draft to take to the Board, from the numbers in Settings. Nothing is recorded as approved by it.
  router.get('/policy/draft', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), file = policyDraft({ company: await organisation(userId), settings: await readSettings(pool, userId), today });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="model-risk-policy-draft-${today}.docx"` });
    res.send(file);
  }));

  router.post('/policy', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, today = logic.todayIST(), row = {};
    for (const [key, label, max, o] of WORDS) {
      const t = V.text(b[key], label, max, o);
      if (t.error) throw new Refused(400, t.error, { field: key });
      row[key] = t.value;
    }
    row.approved_on = V.isoDate(b.approved_on);
    if (!row.approved_on || row.approved_on > today) throw new Refused(400, 'Give the date the Board approved it, today or earlier.', { field: 'approved_on' });
    row.review_on = b.review_on ? V.isoDate(b.review_on) : null;
    if (b.review_on && (!row.review_on || row.review_on <= row.approved_on)) throw new Refused(400, 'The next review must be a date after the approval.', { field: 'review_on' });
    const seen = V.settings(b.seen);
    if (seen.error) throw new Refused(400, 'Send the settings that were shown.', { field: 'seen' });
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const settings = await readSettings(db, userId);
      // The numbers are kept as part of the policy, so they must be the ones the person read.
      if (P.differences(seen.value, settings).length) throw new Refused(409, 'The settings changed while this page was open. Read them again before saving.', { code: 'STATE_CHANGED' });
      const all = { user_id: userId, ...row, settings: JSON.stringify(V.toStore(settings)), account_email: email(req) }, keys = Object.keys(all);
      const id = (await db.query(`INSERT INTO mi_policies (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, keys.map((k) => all[k]))).rows[0].id;
      await event(db, userId, req, 'policy', null, { did: 'recorded', policy_id: id, version: row.version, approved_on: row.approved_on, approved_by: row.approved_by, minute_no: row.minute_no, by: row.added_by });
    });
    res.status(201).json(await view(userId));
  }));

  router.post('/limits/:key/decision', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, today = logic.todayIST(), row = {};
    if (!LD.DECISIONS.includes(b.decision)) throw new Refused(400, 'Choose to bring it back under the limit, or to accept it until a day.', { field: 'decision' });
    // The sign-in check takes "plan" out of every body, so the words travel as "words".
    for (const [key, label, max, o] of [['words', b.decision === LD.DECISIONS[0] ? 'What is done' : 'Why it is accepted', 2000, { required: true, long: true, explain: true }], ['owner', 'Who answers for it', 300, { required: true, explain: true }], ['decided_by', 'Who decided', 300, { required: true, explain: true }], ['minute_no', 'The number of the minute', 200, {}]]) {
      const t = V.text(b[key], label, max, o);
      if (t.error) throw new Refused(400, t.error, { field: key });
      row[key] = t.value;
    }
    row.decided_on = V.isoDate(b.decided_on); row.due_on = V.isoDate(b.due_on);
    if (!row.decided_on || row.decided_on > today) throw new Refused(400, 'Give the day it was decided, today or earlier.', { field: 'decided_on' });
    if (!row.due_on || row.due_on < today || row.due_on > logic.addMonths(today, 12)) throw new Refused(400, 'Give the day by which this is settled, within 12 months from today.', { field: 'due_on' });
    const { words, ...rest } = row;
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const l = (await limitsNow(db, userId, today)).find((x) => x.key === req.params.key);
      if (!l) throw new Refused(404, 'There is no such limit.');
      if (!l.over) throw new Refused(409, 'This limit is not passed now, so there is nothing to decide.', { code: 'STATE_CHANGED' });
      if (typeof b.seen_now !== 'number' || Math.abs(b.seen_now - l.now) > 1e-6) throw new Refused(409, 'The share changed while this page was open. Read it again before deciding.', { code: 'STATE_CHANGED' });
      const all = { user_id: userId, limit_key: l.key, vendor: l.vendor || null, was_now: l.now, was_limit: l.limit, decision: b.decision, ...rest, plan: words, account_email: email(req) }, keys = Object.keys(all);
      await db.query(`INSERT INTO mi_limit_decisions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => all[k]));
      await event(db, userId, req, 'limit_decision', null, { limit: l.name, share: `${l.count} of ${l.of}`, did: b.decision, why: words, owner: row.owner, due_on: row.due_on, by: row.decided_by, on: row.decided_on, minute_no: row.minute_no });
    });
    res.status(201).json({ limits: await limitsNow(pool, userId, today) });
  }));

  router.post('/policy/:id/proofs', proofs.upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), file = proofs.fileOf(req), id = req.params.id;
    if (!UUID.test(id)) throw new Refused(404, 'Policy not found.');
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      if (!(await db.query(`SELECT 1 FROM mi_policies WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount) throw new Refused(404, 'Policy not found.');
      const proof = await proofs.attach(db, userId, req, file, { about: 'policy', ref_id: id });
      await event(db, userId, req, 'proof', null, { did: 'added', proof_id: proof, about: 'policy', policy_id: id, file: file.file_name, by: req.body.added_by });
    });
    res.status(201).json(await view(userId));
  }));
}

module.exports = { loadLimitDecisions, withLimits, addPolicyRoutes, policyNow, loadPolicies };
