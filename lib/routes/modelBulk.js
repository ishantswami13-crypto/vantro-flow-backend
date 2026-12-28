'use strict';
// lib/routes/modelBulk.js — one change, or one decision, for many models at
// once. A committee looks at thirty models in one meeting and writes one
// minute, so nobody should have to type it thirty times. Mounted inside
// modelInventory.js, so the feature flag, the sign-in and the team rules
// (access.js) already apply.
//
//   POST /bulk/fields   fill in owner, developer, validator, approver ... or say "model" or "fixed rule"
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
const { same: samePerson } = require('../domain/modelInventory/people');
const { openIfLive, beforeLive } = require('../domain/modelInventory/proof');

// A decision checks more at each model, so fewer fit in one step.
const MOST = 100, MOST_FIELDS = 500;
const isNamed = (v) => !!v && v !== 'Not public';
const SETS = ['owner', 'developer', 'validator', 'approver', 'business_area', 'switch_off_by'];
const WHAT = ['tier', 'ask', 'approve'];
const EXCEPTION = 'Live with exception';

function addBulkRoutes(router, { pool, uid, email, safely, tx, locked, event, updateModel, trueDates, readSettings, tierStep, goLiveStep, Refused }) {
  const idsOf = (list, most = MOST) => {
    if (!Array.isArray(list) || !list.length) throw new Refused(400, 'Tick at least one model.');
    const ids = [...new Set(list.map(String))];
    if (ids.length > most) throw new Refused(400, `Do up to ${most} models in one step.`);
    return ids;
  };
  /** A refusal says which model it is about. */
  const named = async (m, fn) => {
    try { return await fn(); } catch (err) { if (err instanceof Refused) throw new Refused(err.status, `${m.name} (${m.model_ref}): ${err.message}`, { ...(err.extra || {}), model_id: m.id }); throw err; }
  };

  router.post('/bulk/fields', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, ids = idsOf(b.ids, MOST_FIELDS), given = {};
    for (const k of SETS) if (typeof b.set?.[k] === 'string' && b.set[k].trim()) given[k] = b.set[k];
    const kind = b.set?.kind, rule = kind === 'Rule';
    if (kind !== undefined && !rule && kind !== 'Model') throw new Refused(400, 'Only "model" or "fixed rule" can be set for many entries at once.', { field: 'kind' });
    if (!kind && !Object.keys(given).length) throw new Refused(400, 'Fill in at least one field.');
    const v = V.modelFields(given, { partial: true });
    if (v.error) throw new Refused(400, v.error, { field: v.field });
    const why = kind ? V.text(b.set.kind_reason, rule ? 'Why they are fixed rules' : 'Why they are models', 4000, { required: true, long: true, explain: true }) : { value: null };
    if (why.error) throw new Refused(400, why.error, { field: 'kind_reason' });
    const out = await tx(async (db) => {
      let changed = 0, waiting = 0; const kept = new Set(), own = new Set();
      for (const id of ids) {
        const m = await locked(db, userId, id), set = {};
        // A name that is there stays, unless the person said to replace it.
        for (const [k, value] of Object.entries(v.value)) if (m[k] !== value) { if (!m[k] || m[k] === 'Not public' || b.replace === true) set[k] = value; else kept.add(m.id); }
        // One entry corrected by an Editor is a correction. A list of live models that stop being models is a decision.
        if (rule && m.kind !== 'Rule' && logic.isLive(m) && !allows(req.mi.access, 'Approver')) throw new Refused(409, `${m.name} (${m.model_ref}) is live. Only an Approver can call live models fixed rules, many at once.`, { code: 'NEEDS_APPROVAL', model_id: m.id });
        if (kind && m.kind !== kind) Object.assign(set, { kind, kind_reason: why.value });
        // Nobody becomes the validator of a model they own or built just because the box was ticked.
        for (const k of ['owner', 'developer']) {
          const checks = set.validator ?? m.validator;
          if ((set.validator || set[k]) && isNamed(checks) && samePerson(checks, set[k] ?? m[k])) { delete set[set.validator ? 'validator' : k]; own.add(m.id); }
        }
        if (!Object.keys(set).length) continue;
        const changes = await named(m, () => { trueDates({ ...m, ...set }, set); return updateModel(db, userId, m, set, { access: req.mi.access, account: email(req) }); });
        if (changes.status) waiting++;
        if (Object.keys(changes).length) { await event(db, userId, req, 'changed', { ...m, ...set }, { changes, together: ids.length }); changed++; }
      }
      return { changed, kept: kept.size, own: own.size, waiting };
    });
    res.json({ ...out, fields: Object.keys(v.value).map((k) => FIELDS.find((f) => f.key === k).label) });
  }));

  const kindOf = (b) => { if (!WHAT.includes(b.what)) throw new Refused(400, 'Choose what to decide.', { field: 'what' }); return b.what; };
  /** The words that are the same for every model, as the step of one model expects them. */
  const shared = (b, what) => (what === 'tier'
    ? { action: 'approve', decided_by: b.done_by, reason: b.reason }
    : { step: what, to: b.to, ends_on: b.ends_on, not_as_asked: b.not_as_asked === true, committee_later: b.committee_later === true, controls: b.controls, done_by: b.done_by, reason: b.reason, committee: b.committee, committee_on: b.committee_on, committee_minute: b.committee_minute });
  /** With `as_asked`, an exception ends on the day that each model's own request names. */
  const endOf = (b, m) => (b.as_asked === true && m.go_live.ask?.ends_on) || b.ends_on;
  const step = (db, req, m, what, body, count) => named(m, () => (what === 'tier' ? tierStep(db, req, m, body) : goLiveStep(db, req, m, body, { together: count })));
  /** What the screen showed about one model, and sends back with the decision. */
  const seenOf = (m, what, to, settings, today) => (what === 'tier' ? { seen: m.calc && { score: m.calc.score, tier: m.calc.tier, decision: m.decision?.id ?? null } } : { seen: openIfLive(m, to, settings, today), seen_record: beforeLive(m, settings, today).seen });

  router.post('/bulk/look', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, what = kindOf(b), ids = idsOf(b.ids), today = logic.todayIST(), to = b.to === 'Live' ? 'Live' : EXCEPTION, settings = await readSettings(pool, userId);
    // The step itself says whether it would go through, so this can never disagree with it. Everything is undone again.
    const trial = { ...shared({ ...b, to, done_by: 'A person', reason: 'Tried out before the decision.', controls: b.controls || 'Tried out before the decision.', committee: null, committee_on: null, committee_minute: null, committee_later: true }, what) };
    // Without a date yet, the one that was asked for stands in, so a request is never refused for a date nobody chose.
    const ends = (m) => (to === EXCEPTION ? V.isoDate(endOf(b, m)) || m.go_live.ask?.ends_on || logic.addMonths(today, 1) : null);
    const undone = new Error('undone'); const rows = [];
    try {
      await tx(async (db) => {
        for (const id of ids) {
          const m = await locked(db, userId, id), seen = seenOf(m, what, to, settings, today);
          let why = null, code = null;
          await db.query('SAVEPOINT one');
          try { await (what === 'tier' ? tierStep : goLiveStep)(db, req, m, { ...trial, ...(what === 'tier' ? {} : { ends_on: ends(m) }), ...seen }); } catch (err) { if (!(err instanceof Refused)) throw err; why = err.message; code = err.extra?.code || null; }
          await db.query('ROLLBACK TO SAVEPOINT one');
          rows.push({ id: m.id, name: m.name, model_ref: m.model_ref, status: m.status, tier: m.tier, score: m.calc?.score ?? null, calc_tier: m.calc?.tier || null, committee: what === 'tier' ? null : beforeLive(m, settings, today).committee[to], open: what === 'tier' ? [] : seen.seen, ...seen, asked: what === 'tier' || !m.go_live.ask ? null : { to: m.go_live.ask.to_status, ends_on: m.go_live.ask.ends_on }, ok: !why, why, code });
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
      for (const id of ids) { const m = await locked(db, userId, id), r = by.get(id); await step(db, req, m, what, { ...body, ...(what === 'tier' ? {} : { ends_on: endOf(b, m) }), seen: r.seen, seen_record: r.seen_record }, ids.length); }
    });
    res.status(201).json({ done: ids.length });
  }));
}

module.exports = { addBulkRoutes, MOST };
