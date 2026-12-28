'use strict';
// lib/routes/modelProof.js — proof files, the detail behind each yes, and
// approval before a model goes live. Mounted inside modelInventory.js, so the
// feature flag, the sign-in and the team rules (access.js) already apply.
//
//   POST   /models/:id/proofs            attach a file to a validation, finding, incident, drill or claim
//   POST   /gaps/:key/proofs             attach a file to a requirement about the whole company
//   GET    /proofs/:id/file              the file, always as a download
//   POST   /proofs/:id/take-back         attached by mistake: the bytes go, the line and the reason stay
//   POST   /models/:id/claims            clause numbers, the words customers see, who runs the fallback, what an AI agent may do, the reasons for a refusal, or the steps to switch it off
//   POST   /models/:id/go-live           ask, approve or refuse, or add the committee's later decision
//   GET    /gaps/:key/proof              what stands behind one requirement
//   GET    /models/:id/points/:key/proof the same for one point of one model

const crypto = require('crypto');
const multer = require('multer');
const { signInLog } = require('../auth/signInLog');
const V = require('../domain/modelInventory/validate');
const P = require('../domain/modelInventory/proof');
const C = require('../domain/modelInventory/catalog');
const DR = require('../domain/modelInventory/drills');
const { controlsFor } = require('../domain/modelInventory/kindCheck');
const { scorersOf, among } = require('../domain/modelInventory/scorers');
const logic = require('../domain/modelInventory/logic');
const { sameName } = require('../domain/modelInventory/lifecycle');
const { twoPeople, sealOf } = require('./modelTeam');
const { signProof } = require('./modelSigned');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECT = `p.id, p.model_id, p.gap_key, p.about, p.ref_id, p.file_name, p.size, p.sha256, p.note, p.added_by, p.account_email, p.created_at,
  CASE WHEN w.id IS NULL THEN NULL ELSE jsonb_build_object('by', w.taken_by, 'reason', w.reason, 'account_email', w.account_email, 'created_at', w.created_at) END AS taken_back`;
const FROM = `FROM mi_proofs p LEFT JOIN mi_proof_withdrawals w ON w.proof_id = p.id AND w.user_id = p.user_id WHERE p.user_id = $1`;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Map of model id → { proofs, claims, kind_check, go_live }. `before` limits the approvals to a past date, as loadAsOf does. */
async function loadBehind(db, userId, onlyId = null) {
  const args = onlyId ? [userId, onlyId] : [userId], one = (c) => (onlyId ? ` AND ${c} = $2` : '');
  const p = await db.query(`SELECT ${SELECT} ${FROM}${onlyId ? one('p.model_id') : ' AND p.model_id IS NOT NULL'} ORDER BY p.created_at, p.id`, args);
  const c = await db.query(`SELECT model_id, claim, detail, said_by, account_email, model_version, created_at FROM mi_claims WHERE user_id = $1${one('model_id')} ORDER BY id`, args);
  const k = await db.query(`SELECT DISTINCT ON (model_id) model_id, answers, suggested, chosen, reason, decided_by, account_email, created_at FROM mi_kind_checks WHERE user_id = $1${one('model_id')} ORDER BY model_id, created_at DESC, id`, args);
  const none = () => ({ proofs: [], claims: {}, kind_check: null });
  const by = new Map(), of = (id) => { if (!by.has(id)) by.set(id, none()); return by.get(id); };
  for (const r of p.rows) of(r.model_id).proofs.push(r);
  for (const [id, claims] of P.newestClaims(c.rows)) of(id).claims = claims;
  for (const { model_id: id, ...r } of k.rows) of(id).kind_check = { ...r, controls: r.chosen === 'Rule' ? controlsFor(r.answers) : [] };
  return { get: (id) => by.get(id) || none() };
}
/** Map of model id → what holds now: { approval, ask, refused, history }. */
async function loadGoLive(db, args, where = '') {
  const r = await db.query(`SELECT model_id, step, to_status, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, reason, done_by, still_open, record, account_email, created_at FROM mi_go_live WHERE user_id = $1${where} ORDER BY id`, args), by = new Map();
  for (const x of r.rows) { if (!by.has(x.model_id)) by.set(x.model_id, []); by.get(x.model_id).push(x); }
  return { get: (id) => P.goLive(P.readLines(by.get(id) || [])) };
}
/** Map of model id → the accounts behind the scores it has now, by hand or from a file. */
async function loadScorers(db, userId, onlyId = null) {
  const r = await db.query(`SELECT model_id, kind, detail, account_email FROM mi_events WHERE user_id = $1 AND ${onlyId ? 'model_id = $2' : 'model_id IS NOT NULL'}
      AND (kind = 'scored' OR (kind = 'imported' AND (detail->'changes' IS NULL OR detail->'changes' ? 'scores'))) ORDER BY id`, onlyId ? [userId, onlyId] : [userId]), by = new Map();
  for (const e of r.rows) { if (!by.has(e.model_id)) by.set(e.model_id, []); by.get(e.model_id).push(e); }
  return new Map([...by].map(([id, list]) => [id, scorersOf(list)]));
}
async function loadDrills(db, userId, onlyId = null) {
  const r = await db.query(`SELECT d.id, d.model_id, d.place, d.target_minutes, d.started_by, d.account_email, d.created_at,
      COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'user_id' ORDER BY s.id) FROM mi_drill_steps s WHERE s.drill_id = d.id AND s.user_id = d.user_id), '[]'::jsonb) AS steps
    FROM mi_drills d WHERE d.user_id = $1${onlyId ? ' AND d.model_id = $2' : ''} ORDER BY d.created_at DESC`, onlyId ? [userId, onlyId] : [userId]), by = new Map();
  for (const x of r.rows.map(DR.settle)) { if (x.state !== 'Finished') continue; if (!by.has(x.model_id)) by.set(x.model_id, []); by.get(x.model_id).push({ ...x, done_by: x.steps.find((s) => s.kind === 'Finished')?.done_by }); }
  return by;
}
const gapFiles = async (db, userId, key = null) => (await db.query(`SELECT ${SELECT} ${FROM} AND ${key ? `(p.gap_key = $2::text OR ($2::text = 'policy' AND p.about = 'policy'))` : `(p.gap_key IS NOT NULL OR p.about = 'policy')`} ORDER BY p.created_at, p.id`, key ? [userId, key] : [userId])).rows.map((r) => (r.about === 'policy' ? { ...r, gap_key: 'policy' } : r));

/** One line in the go-live history. `ends_on` only for an exception. `record`: what the model was, and the terms. */
const goLiveLine = (db, userId, modelId, account, { step, to = null, ends_on = null, reason = null, by = null, open = null, record = null }) => db.query(
  `INSERT INTO mi_go_live (user_id, model_id, step, to_status, ends_on, reason, done_by, still_open, record, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [userId, modelId, step, to, ends_on, reason, by, open ? JSON.stringify(open) : null, record ? JSON.stringify(record) : null, account]);

const saveProof = async (db, userId, account, { bytes, ...p }) => {
  const row = { user_id: userId, ...p, size: bytes.length, sha256: sha(bytes), account_email: account }, keys = Object.keys(row);
  const id = (await db.query(`INSERT INTO mi_proofs (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, keys.map((k) => row[k]))).rows[0].id;
  await db.query(`INSERT INTO mi_proof_files (proof_id, user_id, bytes) VALUES ($1, $2, $3)`, [id, userId, bytes]);
  return id;
};

function addProofRoutes(router, { pool, uid, email, safely, tx, locked, detail, event, updateModel, readSettings, loadModels, loadGaps, Refused }) {
  const taker = multer({ storage: multer.memoryStorage(), limits: { fileSize: P.MAX_FILE, files: 1, fields: 10, fieldSize: 20000 } });
  const upload = { single: (field) => (req, res, next) => taker.single(field)(req, res, (err) => (err instanceof multer.MulterError ? res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `This file is larger than ${P.MAX_FILE / 1024 / 1024} MB. Attach the part that matters, or a smaller copy.` : 'Choose one file.', field: 'file' }) : next(err))) };
  const words = (b, key, label, max, o) => { const t = V.text(b?.[key], label, max, o); if (t.error) throw new Refused(400, t.error, { field: key }); return t.value; };
  const known = (key) => { if (!C.GAPS.some((g) => g.key === key)) throw new Refused(404, 'Requirement not found.'); return key; };

  const fileOf = (req) => {
    if (!req.file) throw new Refused(400, 'Choose a file.', { field: 'file' });
    const name = V.text(Buffer.from(req.file.originalname || '', 'latin1').toString('utf8').replace(/[\\/\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, ' '), 'File name', 200, { required: true });
    if (name.error) throw new Refused(400, name.error, { field: 'file' });
    const t = P.fileType(name.value, req.file.buffer);
    if (t.error) throw new Refused(400, t.error, { field: 'file' });
    return { file_name: name.value, file_type: t.type, bytes: req.file.buffer };
  };
  /** Under the account's lock, so the same file twice and the space limit are both checked for real. */
  const attach = async (db, userId, req, file, at) => {
    const { model_id: model = null, gap_key: gap = null, about, ref_id: ref = null } = at;
    const same = await db.query(`SELECT 1 ${FROM} AND w.id IS NULL AND p.sha256 = $2 AND p.about = $3 AND p.model_id IS NOT DISTINCT FROM $4 AND p.gap_key IS NOT DISTINCT FROM $5 AND p.ref_id IS NOT DISTINCT FROM $6`, [userId, sha(file.bytes), about, model, gap, ref]);
    if (same.rowCount) throw new Refused(409, 'This file is already attached here.', { code: 'SAME_FILE' });
    const used = Number((await db.query(`SELECT COALESCE(sum(p.size), 0) AS n ${FROM} AND w.id IS NULL`, [userId])).rows[0].n);
    if (used + file.bytes.length > P.MAX_ALL) throw new Refused(413, 'Your proof files have reached 500 MB together. Take back one that you do not need.');
    return saveProof(db, userId, email(req), { model_id: model, gap_key: gap, about, ref_id: ref, ...file, note: words(req.body, 'note', 'The note', 1000, { long: true }), added_by: words(req.body, 'added_by', 'Your name', 300, { required: true }) });
  };

  router.post('/models/:id/proofs', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, file = fileOf(req), about = b.about, table = P.LINES[about];
    if (!P.ABOUT.includes(about) || about === 'gap') throw new Refused(400, 'Say what the file is proof of.', { field: 'about' });
    if (table ? !UUID.test(b.ref_id || '') : !!b.ref_id) throw new Refused(400, 'Say which line the file belongs to.', { field: 'ref_id' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (table && !(await db.query(`SELECT 1 FROM ${table} WHERE id = $1 AND model_id = $2 AND user_id = $3`, [b.ref_id, m.id, userId])).rowCount) throw new Refused(404, 'That line is not on this model.');
      const id = await attach(db, userId, req, file, { model_id: m.id, about, ref_id: b.ref_id || null });
      await event(db, userId, req, 'proof', m, { did: 'added', proof_id: id, about, file: file.file_name, sha256: sha(file.bytes), by: b.added_by, signature: await signProof(db, req, userId, file, sealOf) });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  router.post('/gaps/:key/proofs', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), key = known(req.params.key), file = fileOf(req);
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const id = await attach(db, userId, req, file, { gap_key: key, about: 'gap' });
      await event(db, userId, req, 'proof', null, { did: 'added', proof_id: id, gap_key: key, file: file.file_name, sha256: sha(file.bytes), by: req.body.added_by, signature: await signProof(db, req, userId, file, sealOf) });
    });
    res.status(201).json(await behindGap(userId, key));
  }));

  router.get('/proofs/:id/file', safely(async (req, res) => {
    const userId = uid(req), gone = () => new Refused(404, 'File not found.');
    if (!UUID.test(req.params.id)) throw gone();
    const r = (await pool.query(`SELECT p.file_name, p.file_type, p.sha256, w.id AS taken, f.bytes FROM mi_proofs p LEFT JOIN mi_proof_withdrawals w ON w.proof_id = p.id LEFT JOIN mi_proof_files f ON f.proof_id = p.id AND f.user_id = p.user_id WHERE p.id = $1 AND p.user_id = $2`, [req.params.id, userId])).rows[0];
    if (!r) throw gone();
    if (r.taken) throw new Refused(410, 'This file was taken back, so Halvor no longer holds it.');
    if (!r.bytes || sha(r.bytes) !== r.sha256) throw new Refused(409, 'This file no longer matches the fingerprint made when it was added. Someone changed it in the database. Run the record check and tell your Admin.', { code: 'FILE_CHANGED' });
    await signInLog(pool, req, 'file_downloaded', { id: req.user?.userId || req.user?.id, tenant: userId }, r.file_name);
    // Never shown inside the page: a file from outside must not run as part of Halvor.
    res.set({
      'Content-Type': r.file_type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${r.file_name.replace(/[^\x20-\x7e]|["\\%;]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(r.file_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    });
    res.send(r.bytes);
  }));

  router.post('/proofs/:id/take-back', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, reason = words(b, 'reason', 'A reason', 1000, { required: true, long: true, explain: true }), by = words(b, 'taken_by', 'Your name', 300, { required: true });
    if (!UUID.test(req.params.id)) throw new Refused(404, 'File not found.');
    const p = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const r = (await db.query(`SELECT ${SELECT} ${FROM} AND p.id = $2`, [userId, req.params.id])).rows[0];
      if (!r) throw new Refused(404, 'File not found.');
      if (r.taken_back) throw new Refused(409, 'This file was already taken back.', { code: 'STATE_CHANGED' });
      if (r.about === 'finding') {
        const f = (await db.query(`SELECT status, severity, (SELECT count(*)::int FROM mi_proofs p WHERE p.user_id = f.user_id AND p.ref_id = f.id AND p.id <> $3 AND NOT EXISTS (SELECT 1 FROM mi_proof_withdrawals w WHERE w.proof_id = p.id)) AS others,
          EXISTS (SELECT 1 FROM mi_lifecycle_versions v WHERE v.user_id = f.user_id AND v.row_id = f.id AND v.row_data->>'severity' = 'High') AS been FROM mi_findings f WHERE f.user_id = $1 AND f.id = $2`, [userId, r.ref_id, r.id])).rows[0];
        if (f?.status === 'Fixed' && (f.severity === 'High' || f.been) && !f.others) throw new Refused(409, 'This file is the only proof behind a High finding that was closed as fixed. Attach the right file first, or open the finding again.', { code: 'PROOF_NEEDED' });
      }
      const m = r.model_id && (await db.query(`SELECT id, model_ref FROM mi_models WHERE id = $1 AND user_id = $2`, [r.model_id, userId])).rows[0];
      await db.query(`INSERT INTO mi_proof_withdrawals (user_id, proof_id, reason, taken_by, account_email) VALUES ($1, $2, $3, $4, $5)`, [userId, r.id, reason, by, email(req)]);
      await db.query(`DELETE FROM mi_proof_files WHERE proof_id = $1 AND user_id = $2`, [r.id, userId]);
      await event(db, userId, req, 'proof', m || null, { did: 'taken back', proof_id: r.id, about: r.about, gap_key: r.gap_key, file: r.file_name, sha256: r.sha256, by, why: reason });
      return r;
    });
    res.json(p.model_id ? await detail(userId, p.model_id) : await behindGap(userId, p.gap_key || 'policy'));
  }));

  router.post('/models/:id/claims', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, claim = b.claim, spec = Object.hasOwn(P.CLAIMS, String(claim)) ? P.CLAIMS[claim] : null, today = logic.todayIST();
    if (!spec) throw new Refused(400, 'Choose the contract, the notice to customers, the fallback, the limits of an agent, the reasons for a refusal, a stress test, how far it can be explained, what it is built on, where data goes, how to leave the vendor, the training, the model document, the approved file, taking it out of use or the steps to switch it off.', { field: 'claim' });
    const d = {};
    for (const [key, label, kind, o = {}] of spec.spec) {
      if (Array.isArray(kind)) { if (!kind.includes(b[key])) throw new Refused(400, `${label}: choose one from the list.`, { field: key }); d[key] = b[key]; continue; }
      if (kind !== 'date') { d[key] = words(b, key, label, o.max || (kind === 'long' ? 4000 : 300), { ...o, long: kind === 'long' }); continue; }
      d[key] = b[key] ? V.isoDate(b[key]) : null;
      if (b[key] && (!d[key] || (o.past && d[key] > today))) throw new Refused(400, `${label} must be a date${o.past ? ', today or earlier' : ''}.`, { field: key });
      if (o.ahead && d[key] && d[key] < today) throw new Refused(400, `${label} must be today or later.`, { field: key });
    }
    const wrong = spec.check?.(d);
    if (wrong) throw new Refused(400, wrong.error, { field: wrong.field });
    const by = words(b, 'said_by', 'Your name', 300, { required: true });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      if (claim === 'contract' && m.source !== 'Vendor' && m.source !== 'In-house on a vendor model') throw new Refused(400, 'The record does not say that this model comes from a vendor. Set "Where it came from" first.', { field: 'source' });
      const stop = spec.only?.(m);
      if (stop) throw new Refused(400, stop.error, { field: stop.field });
      // A check against real cases was a check of the version of that day.
      const last = claim === 'reasons' && m.claims?.reasons;
      if (last && d.checked_on && d.checked_on === last.detail.checked_on && last.model_version && m.version && last.model_version !== m.version) throw new Refused(400, `The check on ${P.day(d.checked_on)} was of version ${last.model_version}. Give the date of a check of version ${m.version}, or leave it empty.`, { field: 'checked_on' });
      await db.query(`INSERT INTO mi_claims (user_id, model_id, claim, detail, said_by, account_email, model_version) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [userId, m.id, claim, JSON.stringify(d), by, email(req), m.version || null]);
      const old = claim === 'retired' && V.tooOld(d.retired_on, 'The date it went out of use', m.commissioned_on);
      if (old) throw new Refused(400, old, { field: 'retired_on' });
      if (claim === 'retired' && m.builtin) throw new Refused(409, "This is Halvor's own AI, so it stays on the list.");
      const changes = await updateModel(db, userId, m, spec.fills(d), { access: req.mi.access, account: email(req) });
      await event(db, userId, req, 'claim', m, { claim, by, changes, said: spec.say(d).slice(0, 2000) });
    });
    res.status(201).json(await detail(userId, req.params.id));
  }));

  // ---- going live --------------------------------------------------------
  const terms = (to, ends) => `${to}${ends ? ` until ${P.day(ends)}` : ''}`;
  /** Who really decided, when that was a committee: its name, the date and the minute. */
  const committeeIn = (b, m, today) => {
    const name = words(b, 'committee', 'Decided by', 300), minute = words(b, 'committee_minute', 'The minute number', 100), on = b.committee_on ? V.isoDate(b.committee_on) : null;
    if (b.committee_on && (!on || on > today)) throw new Refused(400, 'The date of the decision must be a date, today or earlier.', { field: 'committee_on' });
    const old = on && V.tooOld(on, 'The date of the decision', m.commissioned_on);
    if (old) throw new Refused(400, old, { field: 'committee_on' });
    if (!name && (minute || on)) throw new Refused(400, 'Write down which committee or person decided it.', { field: 'committee' });
    return { committee: name, committee_on: on, committee_minute: minute };
  };
  /** The committee met after the approval. Its decision is added to that approval, which otherwise stays as it was given. */
  const committeeStep = async (db, req, m, b) => {
    const userId = uid(req), by = words(b, 'done_by', 'Your name', 300, { required: true }), a = m.go_live.approval, note = words(b, 'reason', 'What they decided', 4000, { required: true, long: true, explain: true });
    if (!a?.committee_missing) throw new Refused(409, a ? 'The decision of the committee is already written down.' : 'This model has no approval that waits for a committee.', { code: 'STATE_CHANGED' });
    if (/\b(committee|board|council)\b/i.test(by)) throw new Refused(400, 'Write your own name here, and the committee under "Decided by".', { field: 'done_by' });
    const who = committeeIn(b, m, logic.todayIST());
    for (const [key, label] of [['committee', 'Which committee decided it'], ['committee_on', 'The date of the decision'], ['committee_minute', 'The minute number']]) if (!who[key]) throw new Refused(400, `${label} is needed.`, { field: key });
    if (!['Agreed', 'Not agreed'].includes(b.outcome)) throw new Refused(400, 'Say whether the committee agreed or not.', { field: 'outcome' });
    const given = logic.todayIST(new Date(a.created_at));
    if (a.record?.committee_later && who.committee_on < given) throw new Refused(400, `${a.done_by} approved it on ${P.day(given)} and wrote that the committee had not decided yet, so its decision cannot be from before that day.`, { field: 'committee_on' });
    who.outcome = b.outcome;
    await goLiveLine(db, userId, m.id, email(req), { step: 'Committee', to: a.to_status, reason: note, by, record: who });
    await event(db, userId, req, 'go_live', m, { step: 'Committee', to: a.to_status, by, why: note, ...who });
  };
  /** One step for one model that is already locked. For many models at once, modelBulk.js calls it for each. */
  const goLiveStep = async (db, req, m, b, more = {}) => {
    const userId = uid(req), today = logic.todayIST();
    if (b.step === 'committee') return committeeStep(db, req, m, b);
    const step = { ask: 'Asked', approve: 'Approved', refuse: 'Refused' }[b.step];
    if (!step) throw new Refused(400, 'Choose to ask, approve or refuse.', { field: 'step' });
    const by = words(b, 'done_by', 'Your name', 300, { required: true }), reason = words(b, 'reason', 'A reason', 4000, { required: true, long: true, explain: true });
    // The sign-in is one person, so the name beside it is too.
    if (step !== 'Asked' && /\b(committee|board|council)\b/i.test(by)) throw new Refused(400, step === 'Approved' ? 'Write your own name here, and the committee under "Decided by".' : 'Write your own name here, and the committee in the reason.', { field: 'done_by' });
    const { ask, approval, changed } = m.go_live;
    if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule. It does not need this approval.');
    if (m.status === 'Decommissioned') throw new Refused(400, 'This model is no longer in use.');
    if (step === 'Refused') {
      if (!ask) throw new Refused(409, 'Nobody is waiting for an answer on this model.', { code: 'STATE_CHANGED' });
      await goLiveLine(db, userId, m.id, email(req), { step, to: ask.to_status, ends_on: ask.ends_on, reason, by });
      await event(db, userId, req, 'go_live', m, { step, to: ask.to_status, by, why: reason });
      return;
    }
    const to = b.to;
    if (to !== 'Live' && to !== 'Live with exception') throw new Refused(400, 'Choose Live or Live with exception.', { field: 'to' });
    const ends = to === 'Live with exception' ? V.isoDate(b.ends_on) : null;
    if (to === 'Live with exception' && (!ends || ends <= today)) throw new Refused(400, 'An exception needs an end date after today.', { field: 'ends_on' });
    const latest = logic.addMonths(today, P.EXCEPTION_MONTHS);
    if (ends && ends > latest) throw new Refused(400, `An exception can run for up to ${P.EXCEPTION_MONTHS} months, so until ${P.day(latest)} at the latest. After that it is approved again.`, { field: 'ends_on' });
    if (approval?.to_status === to && m.status === to && approval.ends_on === ends && !changed.length) throw new Refused(409, 'This is already approved.', { code: 'STATE_CHANGED' });
    const controls = ends ? words(b, 'controls', '"Controls until then"', 4000, { required: step === 'Approved', long: true }) : null;
    if (step === 'Asked') {
      await goLiveLine(db, userId, m.id, email(req), { step, to, ends_on: ends, reason, by, record: { ...logic.whatIs(m), controls } });
      await event(db, userId, req, 'go_live', m, { step, to, ends_on: ends, by, why: reason, controls, ...more });
      return;
    }
    if (await twoPeople(db, userId) && (!ask || among(ask.askers, email(req)) !== false)) throw new Refused(403, ask ? 'You asked for this too, so someone else must approve it.' : 'A second person must approve here. Ask for approval first, and someone else can give it.', { code: 'SECOND_PERSON' });
    if (await twoPeople(db, userId)) {
      if (among((await loadScorers(db, userId, m.id)).get(m.id) || [], email(req)) === true) throw new Refused(403, 'You gave the scores behind its tier, so someone else must let it go live.', { code: 'SECOND_PERSON' });
      if (sameName(by, m.developer)) throw new Refused(403, `${by} is named as the developer of this model, so someone else must let it go live.`, { code: 'SECOND_PERSON', field: 'done_by' });
    }
    const who = committeeIn(b, m, today), given = { to, ends_on: ends };
    if (ask && P.wider(given, ask)) throw new Refused(409, `${terms(ask.to_status, ask.ends_on)} was asked for, and ${terms(to, ends)} is more than that. Refuse this request and have the other one asked for.`, { code: 'WIDER_THAN_ASKED', field: 'to' });
    if (ask && !P.asAsked(given, ask) && b.not_as_asked !== true) throw new Refused(409, `${terms(ask.to_status, ask.ends_on)} was asked for, not ${terms(to, ends)}. Confirm that you want to give less than was asked.`, { code: 'NOT_AS_ASKED', field: 'to' });
    const settings = await readSettings(db, userId), before = P.beforeLive(m, settings, today), open = P.openIfLive(m, to, settings, today);
    if (before.tier.length) throw new Refused(409, `${before.tier[0]} Nothing goes live before a person has approved its tier.`, { code: 'NOT_READY' });
    if (to === 'Live' && before.Live.length) throw new Refused(409, `${before.Live[0]} Until that is put right, it can only be "Live with exception", with an end date and controls (paragraph 30).`, { code: 'NOT_READY', field: 'to' });
    // The screen sends back what it showed as still open, so nobody approves a record that changed while they read it.
    if (!Array.isArray(b.seen) || b.seen.length !== open.length || open.some((x, i) => b.seen[i] !== x) || b.seen_record !== before.seen) throw new Refused(409, 'The record changed while this page was open. Read it again before approving.', { code: 'STATE_CHANGED' });
    // Where the rules send it to a committee, its decision is written down, or the approver signs that it is still to come.
    const needs = before.committee[to], whole = who.committee && who.committee_on && who.committee_minute, later = needs && !whole && b.committee_later === true;
    if (needs && !whole && !later) throw new Refused(409, `${needs} Your rules send that to a committee. Write down which one, the date and the minute, or confirm that it has not decided yet.`, { code: 'NEEDS_COMMITTEE', field: !who.committee ? 'committee' : !who.committee_on ? 'committee_on' : 'committee_minute' });
    const asked = ask && { to: ask.to_status, ends_on: ask.ends_on, by: ask.done_by, account_email: ask.account_email };
    const record = { ...logic.whatIs(m), tier: m.tier, controls, ...who, needs_committee: needs, ...(later ? { committee_later: true } : {}), asked, accounts: { scored: (await loadScorers(db, userId, m.id)).get(m.id) || null, tier: m.decision?.account_email || null } };
    // The record asks for an approver, and this names one.
    const names = !m.approver || m.approver === 'Not public' ? { approver: who.committee || by } : {};
    const changes = await updateModel(db, userId, m, { status: to, exception_ends_on: ends, ...names }, { approved: true });
    await goLiveLine(db, userId, m.id, email(req), { step, to, ends_on: ends, reason, by, open, record });
    await event(db, userId, req, 'go_live', m, { step, to, ends_on: ends, by, why: reason, open, controls, ...who, ...(later ? { committee_later: true } : {}), asked: asked && !P.asAsked(given, ask) ? { to: asked.to, ends_on: asked.ends_on } : null, changes, ...more });
  };
  router.post('/models/:id/go-live', safely(async (req, res) => {
    await tx(async (db) => goLiveStep(db, req, await locked(db, uid(req), req.params.id), req.body || {}));
    res.status(201).json(await detail(uid(req), req.params.id));
  }));

  // ---- what stands behind one point --------------------------------------
  const whole = async (userId) => {
    const models = await loadModels(pool, userId, await readSettings(pool, userId), logic.todayIST()), drills = await loadDrills(pool, userId);
    return models.map((m) => ({ ...m, drills: drills.get(m.id) || [] }));
  };
  const SHOWN = 200;
  const behindGap = async (userId, key) => {
    const items = P.behind(key, await whole(userId)), g = (await loadGaps(pool, userId)).find((x) => x.gap_key === key), files = await gapFiles(pool, userId, key);
    // Lines with a file first, then the newest.
    items.sort((a, b) => !!b.files.length - !!a.files.length || String(b.on).localeCompare(String(a.on)));
    return { written: g?.evidence ? { text: g.evidence, owner: g.owner } : null, items: items.slice(0, SHOWN), total: items.length, files };
  };
  router.get('/gaps/:key/proof', safely(async (req, res) => { res.json(await behindGap(uid(req), known(req.params.key))); }));

  router.get('/models/:id/points/:key/proof', safely(async (req, res) => {
    const userId = uid(req), { key, id } = req.params, today = logic.todayIST();
    const m = UUID.test(id) && (await loadModels(pool, userId, await readSettings(pool, userId), today, id))[0];
    if (!m) throw new Refused(404, 'Model not found.');
    if (Object.hasOwn(P.POINT, key)) { const items = P.behind(P.POINT[key], [{ ...m, drills: (await loadDrills(pool, userId, id)).get(id) || [] }]); return res.json({ written: null, items, total: items.length, files: [] }); }
    if (!Object.hasOwn(P.POINT_FIELDS, key)) throw new Refused(404, 'Point not found.');
    // Fields of the record: the last line of history that set one of them says who, and when.
    const fields = P.POINT_FIELDS[key], e = (await pool.query(`SELECT account_email, created_at FROM mi_events WHERE user_id = $1 AND model_id = $2 AND (kind = 'added' OR (kind = 'imported' AND detail->'changes' IS NULL) OR detail->'changes' ?| $3::text[]) ORDER BY id DESC LIMIT 1`, [userId, id, fields])).rows[0];
    const said = C.FIELDS.filter((f) => fields.includes(f.key) && m[f.key]).map((f) => `${f.label}: ${m[f.key]}`);
    const items = said.length ? [{ model: { id: m.id, name: m.name, model_ref: m.model_ref }, claim: said.join('. '), by: null, account: e?.account_email || null, on: e ? logic.todayIST(new Date(e.created_at)) : null, files: [] }] : [];
    // The questions someone answered say more than the two fields. When the record moved on since, both are shown.
    if (key === 'model_or_rule' && m.kind_check) items.splice(0, P.kindHolds(m) ? items.length : 0, ...P.behind(key, [m]));
    res.json({ written: null, items, total: items.length, files: [] });
  }));

  return { whole, upload, fileOf, attach, goLiveStep };
}

module.exports = { addProofRoutes, loadBehind, loadGoLive, loadScorers, loadDrills, gapFiles, goLiveLine, saveProof, SELECT, FROM };
