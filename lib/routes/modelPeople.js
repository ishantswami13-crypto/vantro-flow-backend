'use strict';
// lib/routes/modelPeople.js — people who leave, and who has access. Mounted
// inside modelInventory.js, so the feature flag, the sign-in and the team
// rules (access.js) already apply.
//
//   GET  /people                 everyone who is named somewhere, with how much they hold
//   GET  /people/:id             all that one person holds (the id stands for the name)
//   POST /people/handover        hand it to others in one step, with a reason; may end their sign-in too
//   GET  /team/access-reviews    who has access now, and earlier sign-offs
//   POST /team/access-reviews    keep, change or remove each person, then sign

const V = require('../domain/modelInventory/validate');
const A = require('../domain/modelInventory/access');
const C = require('../domain/modelInventory/catalog');
const P = require('../domain/modelInventory/people');
const DR = require('../domain/modelInventory/drills');
const logic = require('../domain/modelInventory/logic');
const { keepSecond, dropMember } = require('./modelTeam');

const EVERY = 3; // months between two sign-offs of who has access
const KEY = (col) => `lower(regexp_replace(trim(${col}), '\\s+', ' ', 'g'))`;
const DID = ['Keep', 'Change level', 'Remove'];

function addPeopleRoutes(router, { pool, uid, email, safely, tx, event, updateModel, readSettings, loadModels, loadGaps, Refused }) {
  const words = (b, key, label, max, o) => { const t = V.text(b?.[key], label, max, o); if (t.error) throw new Refused(400, t.error, { field: key }); return t.value; };

  /** Every line that can be handed over, as it is now. */
  const load = async (db, userId) => {
    const models = await loadModels(db, userId, await readSettings(db, userId), logic.todayIST());
    const rows = new Map((await loadGaps(db, userId)).map((g) => [g.gap_key, g]));
    const d = await db.query(`SELECT d.id, d.model_id, d.started_by, d.created_at, COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'user_id' ORDER BY s.id) FROM mi_drill_steps s WHERE s.drill_id = d.id AND s.user_id = d.user_id), '[]'::jsonb) AS steps FROM mi_drills d WHERE d.user_id = $1`, [userId]);
    // Who asked for a change or reported an incident is history. Who follows it up now is the last handover of it.
    const h = await db.query(`SELECT detail->'handed' AS lines FROM mi_events WHERE user_id = $1 AND kind = 'handed_over' ORDER BY id`, [userId]);
    const handed = new Map(h.rows.flatMap((r) => (r.lines || []).filter((x) => x.kind !== 'findings').map((x) => [x.id, x.to])));
    const drills = d.rows.map(DR.settle).filter((x) => x.state === 'Running' || x.state === 'Stopped');
    return { models, lines: P.held({ models, drills, handed, gaps: C.GAPS.map((g) => ({ ...g, owner: rows.get(g.key)?.owner || null })) }) };
  };
  /** How often this name stands behind a decision. Those lines never move. */
  const decided = async (db, userId, name) => {
    const r = await db.query([
      ['tier decisions', 'mi_tier_decisions', 'decided_by'], ['validations', 'mi_validations', 'validator'], ['switch-offs and switch-ons', 'mi_switch_actions', 'decided_by'], ['decisions to go live', 'mi_go_live', `CASE WHEN step IN ('Approved', 'Refused') THEN done_by END`],
      ['closed findings', 'mi_findings', 'closed_by'], ['decisions on changes', 'mi_changes', 'decided_by'],
    ].map(([what, t, col], i) => `SELECT ${i} AS n, '${what}' AS what, count(*)::int AS count FROM ${t} WHERE user_id = $1 AND ${KEY(col)} = ${KEY('$2::text')}`).join(' UNION ALL ') + ' ORDER BY n', [userId, name]);
    return r.rows.filter((x) => x.count).map(({ what, count }) => ({ what, count }));
  };
  const one = async (db, userId, id) => {
    const { lines } = await load(db, userId), h = P.holdings(lines, id);
    return { ...h, decided: h.name ? await decided(db, userId, h.name) : [] };
  };

  router.get('/people', safely(async (req, res) => { res.json({ people: P.holders((await load(pool, uid(req))).lines) }); }));
  router.get('/people/:id', safely(async (req, res) => {
    const h = await one(pool, uid(req), req.params.id);
    if (!h.name) throw new Refused(404, 'Nobody with this name holds anything now.');
    res.json(h);
  }));

  router.post('/people/handover', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    const from = words(b, 'from', 'The person who is leaving', 300, { required: true }), by = words(b, 'done_by', 'Your name', 300, { required: true }), reason = words(b, 'reason', 'A reason', 1000, { required: true, long: true });
    const asked = b.to && typeof b.to === 'object' && !Array.isArray(b.to) ? b.to : {}, to = {};
    for (const k of Object.keys(asked)) {
      if (!Object.hasOwn(P.KINDS, k)) throw new Refused(400, 'Only open work and roles can be handed over. A decision already made stays with the person who made it.', { field: 'to' });
      const t = words(asked, k, `The new name for "${P.KINDS[k]}"`, 300);
      if (!t) continue;
      if (P.same(t, from)) throw new Refused(400, `${from} is the person who is leaving. Choose somebody else.`, { field: k });
      to[k] = t;
    }
    if (!Object.keys(to).length && !b.remove) throw new Refused(400, 'Name at least one person who takes over.', { field: 'to' });
    const out = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      await db.query(`SELECT id FROM mi_models WHERE user_id = $1 FOR UPDATE`, [userId]);
      const { models, lines } = await load(db, userId), mine = lines.filter((x) => P.same(x.who, from) && to[x.kind]);
      if (Object.keys(to).length && !mine.length) throw new Refused(409, `${from} no longer holds any of this. Open the list again.`, { code: 'STATE_CHANGED' });
      const by_model = new Map(), fields = new Map();
      for (const x of mine) if (x.model) {
        if (!by_model.has(x.model.id)) by_model.set(x.model.id, []);
        by_model.get(x.model.id).push(x);
        if (Object.hasOwn(P.FIELD_KINDS, x.kind)) fields.set(x.model.id, { ...fields.get(x.model.id), [x.kind]: to[x.kind] });
      }
      // The person sees the models where the new validator would not be independent, and says so by sending the list back.
      const warnings = P.clashes(models, fields);
      if (warnings.length && JSON.stringify(b.seen) !== JSON.stringify(warnings)) throw new Refused(409, 'On some models the new validator would check their own work. Choose somebody else, or go ahead knowing it.', { code: 'NOT_INDEPENDENT', warnings });
      for (const m of models) {
        const set = by_model.get(m.id);
        if (!set) continue;
        const changes = await updateModel(db, userId, m, fields.get(m.id) || {}), handed = set.filter((x) => !Object.hasOwn(P.FIELD_KINDS, x.kind)).map((x) => ({ kind: x.kind, id: x.id, title: x.title.slice(0, 300), to: to[x.kind] }));
        const open = handed.filter((x) => x.kind === 'findings').map((x) => x.id);
        if (open.length) await db.query(`UPDATE mi_findings SET owner = $3 WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status = 'Open'`, [userId, open, to.findings]);
        await event(db, userId, req, 'handed_over', m, { from, by, why: reason, changes, handed });
      }
      for (const g of mine.filter((x) => x.kind === 'gaps')) {
        await db.query(`UPDATE mi_gaps SET owner = $3, updated_at = NOW() WHERE user_id = $1 AND gap_key = $2`, [userId, g.id, to.gaps]);
        await event(db, userId, req, 'gap', null, { gap_key: g.id, changes: { owner: [g.who, to.gaps] }, handed_over: true, by, why: reason });
      }
      let removed = null;
      if (b.remove) {
        const was = await dropMember(db, userId, String(b.remove));
        if (!was) throw new Refused(404, 'This sign-in is not in the team any more.', { field: 'remove' });
        await keepSecond(db, userId, Refused);
        await event(db, userId, req, 'team', null, { did: 'removed', email: was.email, was: was.access, why: reason });
        removed = was.email;
      }
      return { moved: mine.length, models: by_model.size, removed };
    });
    res.json({ ...out, left: await one(pool, userId, P.idOf(from)) });
  }));

  // ---- who has access ----------------------------------------------------
  /** Everyone with a sign-in. "Last wrote" is the last line of the record made from it: Halvor does not log who only looks. */
  const signIns = async (db, userId) => (await db.query(`SELECT u.id, u.email, u.id = $1 AS owner, CASE WHEN u.id = $1 THEN 'Admin' ELSE m.access END AS level, m.joined_at, w.at AS last_wrote_at,
      EXISTS (SELECT 1 FROM user_two_step s WHERE s.user_id = u.id AND s.confirmed_at IS NOT NULL) AS code_on
    FROM users u LEFT JOIN mi_members m ON m.member_id = u.id AND m.user_id = $1
      LEFT JOIN (SELECT lower(account_email) AS email, max(created_at) AS at FROM mi_events WHERE user_id = $1 GROUP BY 1) w ON w.email = lower(u.email)
    WHERE u.id = $1 OR m.member_id IS NOT NULL ORDER BY u.id = $1 DESC, m.joined_at, u.email`, [userId])).rows;
  const access = async (req) => {
    const userId = uid(req), today = logic.todayIST();
    const reviews = (await pool.query(`SELECT id, people, note, signed_by, account_email, created_at FROM mi_access_reviews WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT 100`, [userId])).rows;
    const last = reviews[0] ? logic.todayIST(new Date(reviews[0].created_at)) : null, next = last && logic.addMonths(last, EVERY);
    return { today, last_on: last, next_on: next, overdue: !!next && next < today, people: req.mi.access === 'Admin' ? await signIns(pool, userId) : null, reviews, did: DID, me: req.user?.userId || req.user?.id };
  };
  router.get('/team/access-reviews', safely(async (req, res) => { res.json(await access(req)); }));

  router.post('/team/access-reviews', safely(async (req, res) => {
    const userId = uid(req), me = req.user?.userId || req.user?.id, b = req.body || {};
    const by = words(b, 'signed_by', 'Your name', 300, { required: true }), note = words(b, 'note', 'The note', 1000, { long: true });
    if (!Array.isArray(b.people) || b.people.length > 500) throw new Refused(400, 'Decide on each person in the list.', { field: 'people' });
    const said = new Map(b.people.map((x) => [String(x?.id), x]));
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      await db.query(`SELECT 1 FROM mi_members WHERE user_id = $1 FOR UPDATE`, [userId]);
      const now = await signIns(db, userId);
      // What is signed is the list that was on the screen, person by person.
      if (said.size !== now.length || now.some((p) => said.get(p.id)?.level !== p.level)) throw new Refused(409, 'The team changed while this list was open. Go through it again.', { code: 'STATE_CHANGED' });
      const people = [];
      for (const p of now) {
        const { did, to } = said.get(p.id);
        if (!DID.includes(did)) throw new Refused(400, `Choose Keep, Change level or Remove for ${p.email}.`, { field: 'people' });
        if (did !== 'Keep' && p.owner) throw new Refused(400, `${p.email} owns this inventory, so this sign-in stays.`, { field: 'people' });
        if (did !== 'Keep' && p.id === me) throw new Refused(400, 'You cannot change your own access while you sign. Ask another Admin.', { field: 'people' });
        if (did === 'Change level' && (!A.LEVELS.includes(to) || to === p.level)) throw new Refused(400, `Choose a new level for ${p.email}.`, { field: 'people' });
        if (did === 'Remove') { await dropMember(db, userId, p.id); await event(db, userId, req, 'team', null, { did: 'removed', email: p.email, was: p.level }); }
        if (did === 'Change level') { await db.query(`UPDATE mi_members SET access = $3 WHERE member_id = $1 AND user_id = $2`, [p.id, userId, to]); await event(db, userId, req, 'team', null, { did: 'access changed', email: p.email, was: p.level, access: to }); }
        people.push({ email: p.email, owner: p.owner, level: p.level, joined_at: p.joined_at, last_wrote_at: p.last_wrote_at, code_on: p.code_on, did, level_after: did === 'Remove' ? null : did === 'Change level' ? to : p.level });
      }
      if (people.some((p) => p.did !== 'Keep')) await keepSecond(db, userId, Refused);
      await db.query(`INSERT INTO mi_access_reviews (user_id, people, note, signed_by, account_email) VALUES ($1, $2, $3, $4, $5)`, [userId, JSON.stringify(people), note, by, email(req)]);
      await event(db, userId, req, 'team', null, { did: 'signed off who has access', by, people: people.length, changed: people.filter((p) => p.did !== 'Keep').length });
    });
    res.status(201).json(await access(req));
  }));
}

module.exports = { addPeopleRoutes };
