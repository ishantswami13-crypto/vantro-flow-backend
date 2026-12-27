'use strict';
// lib/routes/modelBulk.js — one change, or one decision, for many models at
// once. A committee looks at thirty models in one meeting and writes one
// minute, so nobody should have to type it thirty times. Mounted inside
// modelInventory.js, so the feature flag, the sign-in and the team rules
// (access.js) already apply.
//
//   POST /bulk/fields   fill in owner, developer, validator, approver ... or say "fixed rule"
//   POST /bulk/look     what the decision would meet at each model; saves nothing
//   POST /bulk/decide   the tier, the request to go live or the approval, for each model ticked
//
// It is no shortcut round a rule: each model goes through the same step as on
// its own page (tierStep, goLiveStep), gets its own lines in the history, and
// one refusal means that nothing is saved.

const V = require('../domain/modelInventory/validate');
const logic = require('../domain/modelInventory/logic');
const { FIELDS } = require('../domain/modelInventory/catalog');
const { allows } = require('../domain/modelInventory/access');
const { openIfLive, beforeLive } = require('../domain/modelInventory/proof');

const MOST = 100;
const SETS = ['owner', 'developer', 'validator', 'approver', 'business_area', 'switch_off_by'];
const WHAT = ['tier', 'ask', 'approve'];
const EXCEPTION = 'Live with exception';

function addBulkRoutes(router, { pool, uid, email, safely, tx, locked, event, updateModel, trueDates, readSettings, tierStep, goLiveStep, Refused }) {
  const idsOf = (list) => {
    if (!Array.isArray(list) || !list.length) throw new Refused(400, 'Tick at least one model.');
    const ids = [...new Set(list.map(String))];
    if (ids.length > MOST) throw new Refused(400, `Do up to ${MOST} models in one step.`);
    return ids;
  };
  /** A refusal says which model it is about. */
  const named = async (m, fn) => {
    try { return await fn(); } catch (err) { if (err instanceof Refused) throw new Refused(err.status, `${m.name} (${m.model_ref}): ${err.message}`, { ...(err.extra || {}), model_id: m.id }); throw err; }
  };

  router.post('/bulk/fields', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, ids = idsOf(b.ids), given = {};
    for (const k of SETS) if (typeof b.set?.[k] === 'string' && b.set[k].trim()) given[k] = b.set[k];
    const rule = b.set?.kind === 'Rule';
    if (b.set?.kind !== undefined && !rule) throw new Refused(400, 'Only "fixed rule" can be set for many entries at once.', { field: 'kind' });
    if (!rule && !Object.keys(given).length) throw new Refused(400, 'Fill in at least one field.');
    const v = V.modelFields(given, { partial: true });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    const why = rule ? V.text(b.set.kind_reason, 'Why they are fixed rules', 4000, { required: true, long: true, explain: true }) : { value: null };
    if (why.error) throw new Refused(400, why.error, { field: 'kind_reason' });
    const out = await tx(async (db) => {
      let changed = 0; const kept = new Set();
      for (const id of ids) {
        const m = await locked(db, userId, id), set = {};
        // A name that is there stays, unless the person said to replace it.
        for (const [k, value] of Object.entries(v.value)) if (m[k] !== value) { if (!m[k] || m[k] === 'Not public' || b.replace === true) set[k] = value; else kept.add(m.id); }
        // One entry corrected by an Editor is a correction. A list of live models that stop being models is a decision.
        if (rule && m.kind !== 'Rule' && logic.isLive(m) && !allows(req.mi.access, 'Approver')) throw new Refused(409, `${m.name} (${m.model_ref}) is live. Only an Approver can call live models fixed rules, many at once.`, { code: 'NEEDS_APPROVAL', model_id: m.id });
        if (rule && m.kind !== 'Rule') Object.assign(set, { kind: 'Rule', kind_reason: why.value });
        if (!Object.keys(set).length) continue;
        const changes = await named(m, () => { trueDates({ ...m, ...set }, set); return updateModel(db, userId, m, set, { access: req.mi.access, account: email(req) }); });
        if (Object.keys(changes).length) { await event(db, userId, req, 'changed', { ...m, ...set }, { changes, together: ids.length }); changed++; }
      }
      return { changed, kept: kept.size };
    });
    res.json({ ...out, fields: Object.keys(v.value).map((k) => FIELDS.find((f) => f.key === k).label) });
  }));

  const kindOf = (b) => { if (!WHAT.includes(b.what)) throw new Refused(400, 'Choose what to decide.', { field: 'what' }); return b.what; };
  /** The words that are the same for every model, as the step of one model expects them. */
  const shared = (b, what) => (what === 'tier'
    ? { action: 'approve', decided_by: b.done_by, reason: b.reason }
    : { step: what, to: b.to, ends_on: b.ends_on, controls: b.controls, done_by: b.done_by, reason: b.reason, committee: b.committee, committee_on: b.committee_on, committee_minute: b.committee_minute });
  const step = (db, req, m, what, body, count) => named(m, () => (what === 'tier' ? tierStep(db, req, m, body) : goLiveStep(db, req, m, body, { together: count })));
  /** What the screen showed about one model, and sends back with the decision. */
  const seenOf = (m, what, to, settings, today) => (what === 'tier' ? { seen: m.calc && { score: m.calc.score, tier: m.calc.tier } } : { seen: openIfLive(m, to, settings, today), seen_record: beforeLive(m, settings, today).seen });

  router.post('/bulk/look', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, what = kindOf(b), ids = idsOf(b.ids), today = logic.todayIST(), to = b.to === 'Live' ? 'Live' : EXCEPTION, settings = await readSettings(pool, userId);
    // The step itself says whether it would go through, so this can never disagree with it. Everything is undone again.
    const trial = { ...shared({ ...b, to, done_by: 'A person', reason: 'Tried out before the decision.', controls: b.controls || 'Tried out before the decision.', ends_on: to === EXCEPTION ? V.isoDate(b.ends_on) || logic.addMonths(today, 1) : null, committee: null, committee_on: null, committee_minute: null }, what) };
    const undone = new Error('undone'); const rows = [];
    try {
      await tx(async (db) => {
        for (const id of ids) {
          const m = await locked(db, userId, id), seen = seenOf(m, what, to, settings, today);
          let why = null;
          await db.query('SAVEPOINT one');
          try { await (what === 'tier' ? tierStep : goLiveStep)(db, req, m, { ...trial, ...seen }); } catch (err) { if (!(err instanceof Refused)) throw err; why = err.message; }
          await db.query('ROLLBACK TO SAVEPOINT one');
          rows.push({ id: m.id, name: m.name, model_ref: m.model_ref, status: m.status, tier: m.tier, score: m.calc?.score ?? null, calc_tier: m.calc?.tier || null, committee: what === 'tier' ? null : beforeLive(m, settings, today).committee[to], open: what === 'tier' ? [] : seen.seen, ...seen, ok: !why, why });
        }
        throw undone;
      });
    } catch (err) { if (err !== undone) throw err; }
    res.json({ rows });
  }));

  router.post('/bulk/decide', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, what = kindOf(b), rows = Array.isArray(b.rows) ? b.rows : [], ids = idsOf(rows.map((r) => r?.id));
    const by = new Map(rows.map((r) => [String(r.id), r])), body = shared(b, what);
    await tx(async (db) => {
      for (const id of ids) { const m = await locked(db, userId, id), r = by.get(id); await step(db, req, m, what, { ...body, seen: r.seen, seen_record: r.seen_record }, ids.length); }
    });
    res.status(201).json({ done: ids.length });
  }));
}

module.exports = { addBulkRoutes, MOST };
