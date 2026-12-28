'use strict';
// lib/routes/modelTeam.js — the team, the tamper check, suggestions that wait
// for a person, and the readiness check. Mounted by modelInventory.js.
//
//   GET    /team                     people, open invitations and what this sign-in may do
//   POST   /team/invites             make a code for one email address (shown once)
//   DELETE /team/invites/:id         take an invitation back
//   POST   /team/join                use a code; the sign-in must have that email address
//   POST   /team/start-own           someone who was taken off a team starts a list of their own
//   PATCH  /team/members/:id         change what someone may do
//   DELETE /team/members/:id         remove someone
//   PUT    /team/two-people          a second person must approve, on or off
//   PUT    /team/two-step            everyone needs a sign-in code, on or off
//   GET    /trust                    check the history chain; gives the seal
//   POST   /trust/check              was this older seal part of the chain?
//   POST   /models/:id/read-document a local AI model reads a file and suggests values
//   POST   /suggestions/:id          accept (with edits) or turn down
//   GET    /readiness                the questions and past checks
//   POST   /readiness                save a check
//   GET    /readiness/:id/pdf        its report
//   POST   /readiness/:id/apply      copy the answers to the gap tracker

const crypto = require('crypto');
const multer = require('multer');
const { signaturesOf } = require('./modelSigned');
const V = require('../domain/modelInventory/validate');
const A = require('../domain/modelInventory/access');
const R = require('../domain/modelInventory/readiness');
const H = require('../domain/modelInventory/helpers');
const logic = require('../domain/modelInventory/logic');
const { SEVERITY } = require('../domain/modelInventory/lifecycle');
const twoStep = require('../auth/twoStep');
const { day } = require('../domain/modelInventory/pdfKit');
const { documentText } = require('../domain/modelInventory/documentText');
const { readinessReport } = require('../domain/modelInventory/readinessReport');
const { team: demoTeam } = require('../domain/modelInventory/demoPast');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const INVITE_DAYS = 7, MAX_TEAM = 200;
const SIGN_WORD = { signed_in: 'Signed in', wrong_password: 'Wrong password', wrong_code: 'Wrong sign-in code', signed_out: 'Signed out', password_changed: 'Changed the password', password_reset: 'Password reset', code_on: 'Turned the sign-in code on', code_off: 'Turned the sign-in code off', file_downloaded: 'Downloaded a proof file' };

/** Works out whose inventory this sign-in uses and what it may do there. */
function teamGate({ pool, Refused }) {
  return async (req) => {
    const me = req.user?.userId || req.user?.id;
    const r = await pool.query(`SELECT m.user_id, m.access FROM mi_members m WHERE m.member_id = $1`, [me]);
    const at = req.path.toLowerCase().replace(/\/+$/, '');
    // Taken off a team: said plainly, before anything else, so that nobody types into an empty list by mistake.
    const left = r.rowCount ? null : (await pool.query(`SELECT f.removed_at, u.business_name FROM mi_former_members f JOIN users u ON u.id = f.user_id WHERE f.member_id = $1`, [me])).rows[0];
    if (left) {
      req.mi = { tenant: me, access: 'Admin', member: false };
      if (req.method === 'POST' && (at === '/team/join' || at === '/team/start-own')) return;
      throw new Refused(403, `You were taken off ${left.business_name ? `${left.business_name}'s` : 'the'} team on ${day(logic.todayIST(new Date(left.removed_at)))}. Ask them for a new code, or start a list of your own.`, { code: 'FORMER_MEMBER' });
    }
    // An open demo stands in for the real inventory. It is the person's own, so they are its Admin.
    const demo = at === '/demo' ? null : (await pool.query(`SELECT tenant_id FROM mi_demos WHERE owner_id = $1`, [me])).rows[0];
    if (demo) {
      if (req.method !== 'GET' && at.startsWith('/team')) throw new Refused(409, 'Leave the demo first. People can only join your real inventory.', { code: 'DEMO' });
      req.mi = { tenant: demo.tenant_id, access: 'Admin', member: false, demo: true };
      return;
    }
    req.mi = r.rowCount ? { tenant: r.rows[0].user_id, access: r.rows[0].access, member: true } : { tenant: me, access: 'Admin', member: false };
    // The rule of the lender whose inventory it is, checked on the person who asks.
    const barred = (await pool.query(`SELECT 1 FROM mi_account a WHERE a.user_id = $1 AND a.require_two_step
      AND NOT EXISTS (SELECT 1 FROM user_two_step s WHERE s.user_id = $2 AND s.confirmed_at IS NOT NULL)`, [req.mi.tenant, me])).rowCount;
    if (barred) throw new Refused(403, 'Your team needs a sign-in code from everyone. Turn yours on to open the inventory.', { code: 'NEEDS_TWO_STEP' });
    const need = A.needed(req.method, req.path, req.body);
    // Whoever set the password for this person knows it, so nothing that is done here could be pinned on them.
    if ((await pool.query('SELECT 1 FROM users WHERE id = $1 AND password_from_other', [me])).rowCount) throw new Refused(403, 'Somebody else chose your password. Choose your own to open the inventory.', { code: 'NEEDS_OWN_PASSWORD' });
    // Joining is the one thing that someone outside the team does.
    if (req.method === 'POST' && at === '/team/join') return;
    if (!A.allows(req.mi.access, need)) throw new Refused(403, `You can ${{ Viewer: 'look at the inventory, not change it', Editor: 'keep the record, not approve or decide', Approver: 'approve, not manage the settings or the team' }[req.mi.access]}. This needs ${need === 'Admin' ? 'an Admin' : `${/^[AE]/.test(need) ? 'an' : 'a'} ${need}`}.`, { code: 'NEEDS_ACCESS', need });
  };
}

/** The RBI lines as they stand, and what a step changed in them: { [line]: { [field]: [before, after] } }. The record keeps it, so a past day can be shown as it was. */
const gapLines = async (db, userId) => new Map((await db.query(`SELECT gap_key, status, owner, to_char(due_on, 'YYYY-MM-DD') AS due_on, missing, evidence FROM mi_gaps WHERE user_id = $1`, [userId])).rows.map(({ gap_key, ...r }) => [gap_key, r]));
const gapChanges = (before, after) => Object.fromEntries([...after].map(([key, now]) => { const was = before.get(key) || {}; return [key, Object.fromEntries(Object.keys(now).filter((k) => (was[k] ?? null) !== now[k]).map((k) => [k, [was[k] ?? null, now[k]]]))]; }).filter(([, c]) => Object.keys(c).length));

const twoPeople = async (db, userId) => !!(await db.query(`SELECT two_people FROM mi_account WHERE user_id = $1`, [userId])).rows[0]?.two_people;

/** While a second person must approve, at least one more person who can has to stay. */
async function keepSecond(db, userId, Refused) {
  const left = (await db.query(`SELECT count(*)::int AS n FROM mi_members WHERE user_id = $1 AND access IN ('Approver', 'Admin')`, [userId])).rows[0].n;
  if (!left && await twoPeople(db, userId)) throw new Refused(409, 'A second person must approve here, and this is the last one who can. Turn that rule off or add someone first.');
}

/** Ends one person's access at once, and remembers it so that they are told. Gives back who it was, or null. */
async function dropMember(db, userId, memberId) {
  const r = UUID.test(memberId) && (await db.query(`DELETE FROM mi_members m USING users u WHERE m.member_id = $1 AND m.user_id = $2 AND u.id = m.member_id RETURNING u.email, m.access`, [memberId, userId])).rows[0];
  if (!r) return null;
  await db.query(`INSERT INTO mi_former_members (member_id, user_id) VALUES ($1, $2) ON CONFLICT (member_id) DO UPDATE SET user_id = EXCLUDED.user_id, removed_at = NOW()`, [memberId, userId]);
  return r;
}

/** Suggestions still waiting for a person, for one model. */
// A newer run of the same deep test on data that goes as far takes the place of what an older run proposed.
const openSuggestions = async (db, userId, modelId) => (await db.query(
  `SELECT s.id, s.kind, s.payload, s.made_by, s.source, s.created_at FROM mi_suggestions s
    WHERE s.user_id = $1 AND s.model_id = $2 AND NOT EXISTS (SELECT 1 FROM mi_suggestion_decisions d WHERE d.suggestion_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM mi_deep_tests a JOIN mi_deep_tests b ON b.user_id = a.user_id AND b.model_id = a.model_id AND b.kind = a.kind AND b.data_to >= a.data_to AND b.created_at > a.created_at WHERE a.user_id = s.user_id AND a.id::text = s.source->>'deep_test_id')
    ORDER BY s.created_at, s.id`, [userId, modelId])).rows;
const suggest = (db, userId, modelId, kind, payload, madeBy, source) => db.query(
  `INSERT INTO mi_suggestions (user_id, model_id, kind, payload, made_by, source) VALUES ($1, $2, $3, $4, $5, $6)`, [userId, modelId, kind, JSON.stringify(payload), madeBy, JSON.stringify(source)]);

/**
 * Proposes what a test found. How serious it is follows from the risk tier, and
 * the tier is often set after the test. So both answers are kept, and the one
 * that fits the tier of the day is shown and raised. `make`: model → findings.
 */
async function suggestFindings(db, userId, m, make, source) {
  const of = (tier) => [].concat(make({ ...m, tier }) || []), high = of('High'), other = of('Medium');
  for (const [i, f] of [].concat(make(m) || []).entries()) await suggest(db, userId, m.id, 'finding', f, 'Halvor, by rule', { ...source, by_tier: { High: high[i]?.severity || f.severity, other: other[i]?.severity || f.severity } });
}
const forTier = (s, tier) => (s.source?.by_tier && tier ? { ...s, payload: { ...s.payload, severity: tier === 'High' ? s.source.by_tier.High : s.source.by_tier.other } } : s);

async function sealOf(db, userId) {
  const r = (await db.query(`SELECT seq::int AS seq, hash FROM mi_ledger WHERE user_id = $1 ORDER BY mi_ledger.seq DESC LIMIT 1`, [userId])).rows[0];
  return r ? { entries: r.seq, hash: r.hash } : null;
}

function addTeamRoutes(router, { ai, pool, uid, email, safely, tx, locked, detail, event, hand, updateModel, Refused, aiState, trueDates }) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
  const name = (b, key, label) => { const t = V.text(b?.[key], label, 300, { required: true }); if (t.error) throw new Refused(400, t.error, { field: key }); return t.value; };
  const level = (v) => { if (!A.LEVELS.includes(v)) throw new Refused(400, 'Choose what this person may do.', { field: 'access' }); return v; };

  const CODE_ON = `EXISTS (SELECT 1 FROM user_two_step s WHERE s.user_id = u.id AND s.confirmed_at IS NOT NULL)`;

  // ---- team --------------------------------------------------------------
  const team = async (req) => {
    const userId = uid(req), admin = req.mi.access === 'Admin';
    const [owner, members, invites, log] = await Promise.all([
      pool.query(`SELECT u.email, u.business_name, ${CODE_ON} AS code_on, COALESCE((SELECT require_two_step FROM mi_account a WHERE a.user_id = u.id), FALSE) AS code_rule FROM users u WHERE u.id = $1`, [userId]),
      pool.query(`SELECT m.member_id AS id, u.email, m.access, m.joined_at, ${CODE_ON} AS code_on FROM mi_members m JOIN users u ON u.id = m.member_id WHERE m.user_id = $1 ORDER BY m.joined_at`, [userId]),
      admin ? pool.query(`SELECT id, email, access, expires_at FROM mi_invites WHERE user_id = $1 AND expires_at > NOW() ORDER BY created_at`, [userId]) : { rows: [] },
      admin ? pool.query(`SELECT detail - 'signature' AS detail, account_email, created_at FROM mi_events WHERE user_id = $1 AND kind = 'team' ORDER BY id DESC LIMIT 100`, [userId]) : { rows: [] },
    ]);
    return { me: { access: req.mi.access, member: req.mi.member, email: email(req) }, company: owner.rows[0]?.business_name || null, owner: owner.rows[0]?.email || null, members: admin ? members.rows : members.rows.map(({ code_on: _code, ...m }) => m), invites: invites.rows, log: log.rows, two_people: await twoPeople(pool, userId), two_step: !!owner.rows[0]?.code_rule, owner_code_on: !!owner.rows[0]?.code_on, levels: A.LEVELS };
  };
  // The people of the demo lender are made up, so they are names on this page and not accounts.
  router.get('/team', safely(async (req, res) => { res.json({ ...(await team(req)), ...(req.mi.demo && demoTeam((n) => new Date(Date.now() - n * 864e5))) }); }));

  router.post('/team/invites', safely(async (req, res) => {
    const userId = uid(req), access = level(req.body?.access), to = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(to) || to.length > 320) throw new Refused(400, 'Give the email address this person signs in with.', { field: 'email' });
    const code = `hti_${crypto.randomBytes(24).toString('base64url')}`;
    await tx(async (db) => {
      const n = (await db.query(`SELECT (SELECT count(*) FROM mi_members WHERE user_id = $1) + (SELECT count(*) FROM mi_invites WHERE user_id = $1 AND expires_at > NOW()) AS n`, [userId])).rows[0].n;
      if (Number(n) >= MAX_TEAM) throw new Refused(400, `A team can have up to ${MAX_TEAM} people.`);
      if ((await db.query(`SELECT 1 FROM mi_members m JOIN users u ON u.id = m.member_id WHERE m.user_id = $1 AND lower(u.email) = $2`, [userId, to])).rowCount) throw new Refused(409, 'This person is already in the team.');
      await db.query(`DELETE FROM mi_invites WHERE user_id = $1 AND (email = $2 OR expires_at <= NOW())`, [userId, to]);
      await db.query(`INSERT INTO mi_invites (user_id, email, access, code_hash, expires_at) VALUES ($1, $2, $3, $4, NOW() + make_interval(days => $5))`, [userId, to, access, sha(code), INVITE_DAYS]);
      await event(db, userId, req, 'team', null, { did: 'invited', email: to, access });
    });
    res.status(201).json({ ...(await team(req)), code, days: INVITE_DAYS });
  }));

  router.delete('/team/invites/:id', safely(async (req, res) => {
    const userId = uid(req);
    if (!UUID.test(req.params.id)) throw new Refused(404, 'Invitation not found.');
    await tx(async (db) => {
      const r = await db.query(`DELETE FROM mi_invites WHERE id = $1 AND user_id = $2 RETURNING email`, [req.params.id, userId]);
      if (!r.rowCount) throw new Refused(404, 'Invitation not found.');
      await event(db, userId, req, 'team', null, { did: 'invitation taken back', email: r.rows[0].email });
    });
    res.json(await team(req));
  }));

  router.post('/team/join', safely(async (req, res) => {
    const me = req.user?.userId || req.user?.id;
    await tx(async (db) => {
      const mine = (await db.query(`SELECT lower(email) AS email FROM users WHERE id = $1 FOR UPDATE`, [me])).rows[0];
      const inv = (await db.query(`DELETE FROM mi_invites WHERE code_hash = $1 AND expires_at > NOW() AND email = $2 RETURNING user_id, access`, [sha(String(req.body?.code || '').trim()), mine?.email || ''])).rows[0];
      // One sentence for every reason, so a code cannot be tried out.
      if (!inv) throw new Refused(400, 'This code does not work with your sign-in. It may have expired, been used, or been made for another email address.', { field: 'code' });
      if (inv.user_id === me) throw new Refused(400, 'This is your own inventory.');
      if (req.mi.member) throw new Refused(409, 'You are already in a team. Ask its Admin to remove you first.');
      const own = await db.query(`SELECT EXISTS (SELECT 1 FROM mi_models WHERE user_id = $1) OR EXISTS (SELECT 1 FROM mi_members WHERE user_id = $1) AS has`, [me]);
      if (own.rows[0].has) throw new Refused(409, 'This sign-in already keeps an inventory of its own. Use another one to join.');
      await db.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [me, inv.user_id, inv.access]);
      await db.query(`DELETE FROM mi_former_members WHERE member_id = $1`, [me]);
      await event(db, inv.user_id, req, 'team', null, { did: 'joined', email: mine.email, access: inv.access });
    });
    res.status(201).json({ joined: true });
  }));

  router.post('/team/start-own', safely(async (req, res) => {
    const r = await pool.query(`DELETE FROM mi_former_members WHERE member_id = $1`, [req.user?.userId || req.user?.id]);
    if (!r.rowCount && req.mi.member) throw new Refused(409, 'You are in a team. Ask its Admin to remove you first.');
    res.json({ started: true });
  }));

  router.patch('/team/members/:id', safely(async (req, res) => {
    const userId = uid(req), access = level(req.body?.access);
    if (!UUID.test(req.params.id)) throw new Refused(404, 'Person not found.');
    await tx(async (db) => {
      const was = (await db.query(`SELECT m.access, u.email FROM mi_members m JOIN users u ON u.id = m.member_id WHERE m.member_id = $1 AND m.user_id = $2 FOR UPDATE OF m`, [req.params.id, userId])).rows[0];
      if (!was) throw new Refused(404, 'Person not found.');
      if (was.access === access) return;
      await db.query(`UPDATE mi_members SET access = $3 WHERE member_id = $1 AND user_id = $2`, [req.params.id, userId, access]);
      await keepSecond(db, userId, Refused);
      await event(db, userId, req, 'team', null, { did: 'access changed', email: was.email, was: was.access, access });
    });
    res.json(await team(req));
  }));

  router.delete('/team/members/:id', safely(async (req, res) => {
    const userId = uid(req);
    if (!UUID.test(req.params.id)) throw new Refused(404, 'Person not found.');
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const was = await dropMember(db, userId, req.params.id);
      if (!was) throw new Refused(404, 'Person not found.');
      await keepSecond(db, userId, Refused);
      await event(db, userId, req, 'team', null, { did: 'removed', email: was.email, was: was.access });
    });
    res.json(await team(req));
  }));

  router.put('/team/two-people', safely(async (req, res) => {
    const userId = uid(req), on = req.body?.on;
    if (typeof on !== 'boolean') throw new Refused(400, 'Choose on or off.');
    const why = V.text(req.body?.why, 'Why', 1000, { required: !on, long: true, explain: !on });
    if (why.error) throw new Refused(400, on ? why.error : 'Say why one person may now approve alone. It stays in the history, and an inspector sees it.', { field: 'why' });
    await tx(async (db) => {
      if (on && !(await db.query(`SELECT 1 FROM mi_members WHERE user_id = $1 AND access IN ('Approver', 'Admin') LIMIT 1`, [userId])).rowCount) throw new Refused(400, 'Add a second person who can approve first.');
      if ((await twoPeople(db, userId)) === on) return;
      await db.query(`INSERT INTO mi_account (user_id, two_people) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET two_people = EXCLUDED.two_people`, [userId, on]);
      await event(db, userId, req, 'team', null, { did: on ? 'second person rule on' : 'second person rule off', ...(why.value && { why: why.value }) });
    });
    res.json(await team(req));
  }));

  router.put('/team/two-step', safely(async (req, res) => {
    const userId = uid(req), on = req.body?.on;
    if (typeof on !== 'boolean') throw new Refused(400, 'Choose on or off.');
    // Whoever sets the rule must be able to come back in.
    if (on && !(await twoStep.isOn(pool, req.user?.userId || req.user?.id))) throw new Refused(400, 'Turn on your own sign-in code first.');
    await tx(async (db) => {
      const r = await db.query(`INSERT INTO mi_account (user_id, require_two_step) VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET require_two_step = EXCLUDED.require_two_step WHERE mi_account.require_two_step <> EXCLUDED.require_two_step`, [userId, on]);
      if (r.rowCount) await event(db, userId, req, 'team', null, { did: on ? 'sign-in code needed from everyone' : 'sign-in code no longer needed from everyone' });
    });
    res.json(await team(req));
  }));

  // Who signed in, from where, and which tries failed. For an Admin: it says when each person works.
  router.get('/team/sign-ins', safely(async (req, res) => {
    if (req.mi.access !== 'Admin') throw new Refused(403, 'Only an Admin sees who signed in.');
    const userId = uid(req), tz = "'Asia/Kolkata'";
    const lines = (n) => pool.query(`SELECT email, what, detail, ip, device, to_char(created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD HH24:MI:SS') AS at, count(*) OVER ()::int AS n FROM mi_sign_log WHERE user_id = $1 ORDER BY id DESC LIMIT ${n}`, [userId]);
    if (req.query.file !== 'csv') { const { rows } = await lines(100); return res.json({ total: rows[0]?.n || 0, lines: rows.map(({ n: _n, ...l }) => l) }); }
    // A cell that starts like a formula would run in Excel.
    const cell = (v) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    const { rows } = await lines(100000);
    const text = ['Time in India,Email,What,File,Address,Device', ...rows.map((l) => [l.at, l.email, SIGN_WORD[l.what], l.detail, l.ip, l.device].map(cell).join(','))].join('\r\n');
    return hand(req, res, { kind: 'exported', what: 'Sign-ins', file: `sign-ins-${logic.todayIST()}.csv`, type: 'text/csv; charset=utf-8', bytes: Buffer.from(`\ufeff${text}\r\n`), detail: { sign_ins: rows.length } });
  }));

  // ---- tamper check ------------------------------------------------------
  router.get('/trust', safely(async (req, res) => {
    const userId = uid(req);
    const client = await pool.connect();
    try {
      // One moment in time, so a line written during the check is not taken for a problem.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const p = await client.query(`SELECT problem, line_table, line_id, seq::int AS seq FROM mi_ledger_problems($1) LIMIT 200`, [userId]);
      // A proof file must still be there, unless it was taken back, and match its fingerprint.
      const f = await client.query(`SELECT 'file' AS problem, 'mi_proofs' AS line_table, p.id::text AS line_id, NULL::int AS seq FROM mi_proofs p LEFT JOIN mi_proof_files b ON b.proof_id = p.id
        WHERE p.user_id = $1 AND NOT EXISTS (SELECT 1 FROM mi_proof_withdrawals w WHERE w.proof_id = p.id) AND (b.bytes IS NULL OR encode(sha256(b.bytes), 'hex') <> p.sha256) LIMIT 200`, [userId]);
      const seal = await sealOf(client, userId), s = await signaturesOf(client, userId);
      await client.query('COMMIT');
      res.json({ checked_at: new Date().toISOString(), seal, signed: s.signed, problems: [...p.rows, ...f.rows, ...s.problems] });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
  }));

  router.post('/trust/check', safely(async (req, res) => {
    const entries = Number(req.body?.entries), hash = String(req.body?.hash || '').trim().toLowerCase();
    if (!Number.isInteger(entries) || entries < 1 || !/^[0-9a-f]{64}$/.test(hash)) throw new Refused(400, 'Type the number of lines and the 64 characters exactly as they are on the report.');
    const r = await pool.query(`SELECT hash = $3 AS same, created_at FROM mi_ledger WHERE user_id = $1 AND seq = $2`, [uid(req), entries, hash]);
    res.json({ match: !!r.rows[0]?.same, at: r.rows[0]?.same ? r.rows[0].created_at : null });
  }));

  // ---- suggestions -------------------------------------------------------
  router.get('/ai-jobs/:id', ai.read);
  router.post('/models/:id/read-document', upload.single('file'), ai.start(safely(async (req, res) => {
    const userId = uid(req);
    if (!req.file) throw new Refused(400, 'Choose a file.');
    const { model } = await detail(userId, req.params.id);
    const ai = await aiState(pool, userId);
    if (!ai.on) throw new Refused(409, ai.available ? 'AI help is switched off.' : 'AI help is not set up on this server.', { code: 'AI_OFF' });
    const fileName = V.text(Buffer.from(req.file.originalname || 'document', 'latin1').toString('utf8'), 'File name', 200).value || 'document';
    let r;
    try { r = await H.readDocument(await documentText(req.file.buffer, req.file.originalname), model); } catch (err) { if (err.readable) throw new Refused(400, err.message, { code: 'NOT_READ' }); throw err; }
    if (!(await aiState(pool, userId)).on) throw new Refused(409, 'AI help was switched off, so the suggestions were thrown away.', { code: 'AI_OFF' });
    await tx(async (db) => {
      const m = await locked(db, userId, req.params.id);
      const open = new Set((await openSuggestions(db, userId, m.id)).filter((s) => s.kind === 'field').map((s) => `${s.payload.field}\n${s.payload.value}`));
      const source = { file: fileName, sha256: sha(req.file.buffer) };
      for (const f of r.found) if (!open.has(`${f.field}\n${f.value}`)) await suggest(db, userId, m.id, 'field', { field: f.field, value: f.value }, r.model, { ...source, quote: f.quote });
      await event(db, userId, req, 'document_read', m, { ...source, model: r.model, found: r.found.length, dropped: r.dropped });
    });
    res.status(201).json({ ...(await detail(userId, req.params.id)), reading: { found: r.found.length, dropped: r.dropped, read: r.read, of: r.of } });
  })));

  router.post('/suggestions/:id', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (typeof b.accept !== 'boolean') throw new Refused(400, 'Accept it or turn it down.');
    const by = name(b, 'decided_by', 'Your name');
    const row = UUID.test(req.params.id) && (await pool.query(`SELECT * FROM mi_suggestions WHERE id = $1 AND user_id = $2`, [req.params.id, userId])).rows[0];
    if (!row) throw new Refused(404, 'Suggestion not found.');
    await tx(async (db) => {
      const m = await locked(db, userId, row.model_id);
      const done = await db.query(`INSERT INTO mi_suggestion_decisions (suggestion_id, user_id, accepted, decided_by, account_email) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [row.id, userId, b.accept, by, email(req)]);
      if (!done.rowCount) throw new Refused(409, 'Someone has already decided on this.');
      if (!b.accept) { await event(db, userId, req, 'suggestion', m, { accepted: false, by, kind: row.kind, what: row.kind === 'field' ? row.payload.field : row.payload.title }); return; }
      if (row.kind === 'field') {
        const v = V.modelFields({ [row.payload.field]: b.value === undefined ? row.payload.value : b.value }, { partial: true });
        if (v.error) throw new Refused(400, v.error, { field: 'value' });
        trueDates({ ...m, ...v.value }, v.value);
        const changes = await updateModel(db, userId, m, v.value, { access: req.mi.access, account: email(req) });
        await event(db, userId, req, 'suggestion', m, { accepted: true, by, kind: 'field', made_by: row.made_by, file: row.source.file, changes });
        return;
      }
      const f = { ...forTier(row, m.tier).payload, ...Object.fromEntries(['owner', 'due_on', 'severity'].filter((k) => b[k] !== undefined).map((k) => [k, b[k] || null])) };
      if (!SEVERITY.includes(f.severity)) throw new Refused(400, 'Choose a severity.', { field: 'severity' });
      if (f.due_on && !V.isoDate(f.due_on)) throw new Refused(400, 'The due date must be a date.', { field: 'due_on' });
      const own = V.text(f.owner, 'Owner', 300);
      if (own.error) throw new Refused(400, own.error, { field: 'owner' });
      const r = await db.query(`INSERT INTO mi_findings (user_id, model_id, source, severity, title, detail, raised_on, raised_by, owner, due_on, account_email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [userId, m.id, f.source, f.severity, f.title, f.detail, logic.todayIST(), by, own.value, f.due_on || null, email(req)]);
      await event(db, userId, req, 'finding', m, { finding_id: r.rows[0].id, title: f.title, severity: f.severity, source: f.source, by });
    });
    res.json(await detail(userId, row.model_id));
  }));

  // ---- readiness check ---------------------------------------------------
  const checks = async (userId) => (await pool.query(`SELECT id, company, answered_by, answers, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, created_at FROM mi_readiness WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [userId])).rows.map((r) => ({ ...r, result: R.result(r.answers) }));
  const oneCheck = async (userId, id) => { const c = UUID.test(id) && (await checks(userId)).find((x) => x.id === id); if (!c) throw new Refused(404, 'Readiness check not found.'); return c; };

  router.get('/readiness', safely(async (req, res) => {
    const userId = uid(req);
    const who = await pool.query(`SELECT business_name FROM users WHERE id = $1`, [userId]);
    res.json({ company: who.rows[0]?.business_name || '', who: R.WHO, questions: R.QUESTIONS.map(({ gaps: _gaps, ...q }) => q), answers: R.ANSWERS, rbi: R.RBI, checks: await checks(userId) });
  }));
  router.post('/readiness', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const company = name(b, 'company', 'The company'), by = name(b, 'answered_by', 'Who answered');
    const a = R.check(b.answers);
    if (a.error) throw new Refused(400, a.error, { field: a.field });
    const r = await pool.query(`INSERT INTO mi_readiness (user_id, company, answered_by, answers, account_email) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [userId, company, by, JSON.stringify(a.value), email(req)]);
    res.status(201).json(await oneCheck(userId, r.rows[0].id));
  }));
  router.get('/readiness/:id/pdf', safely(async (req, res) => {
    const c = await oneCheck(uid(req), req.params.id);
    const pdf = await readinessReport({ company: c.company, answeredBy: c.answered_by, on: c.on, answers: c.answers, result: c.result });
    await hand(req, res, { kind: 'file_made', what: 'Readiness check', file: `readiness-check-${c.on}.pdf`, type: 'application/pdf', bytes: pdf });
  }));
  router.post('/readiness/:id/apply', safely(async (req, res) => {
    const userId = uid(req), c = await oneCheck(userId, req.params.id);
    const changed = await tx(async (db) => {
      const before = await gapLines(db, userId);
      let n = 0;
      for (const g of R.toGaps(c.answers)) {
        // Only a line that nobody has touched yet.
        const r = await db.query(`INSERT INTO mi_gaps (user_id, gap_key, status, missing) VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_id, gap_key) DO UPDATE SET status = EXCLUDED.status, missing = EXCLUDED.missing, updated_at = NOW()
          WHERE mi_gaps.status = 'Not started' AND mi_gaps.owner IS NULL AND mi_gaps.due_on IS NULL AND mi_gaps.missing IS NULL AND mi_gaps.evidence IS NULL`, [userId, g.key, g.status, g.missing]);
        n += r.rowCount;
      }
      await event(db, userId, req, 'readiness_applied', null, { check_id: c.id, lines: n, changes: gapChanges(before, await gapLines(db, userId)) });
      return n;
    });
    res.json({ changed });
  }));
}

module.exports = { gapLines, gapChanges, addTeamRoutes, teamGate, twoPeople, keepSecond, dropMember, openSuggestions, suggest, suggestFindings, forTier, sealOf };
