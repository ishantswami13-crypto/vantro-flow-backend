'use strict';
// lib/domain/modelInventory/people.js — what one person holds in the inventory,
// and what changes when it is handed to somebody else. Paragraph 21 of the RBI
// guidance asks for named people behind each model, so a name that has left
// must not stay there. What someone decided stays in their name. Pure functions.

const crypto = require('crypto');
const { nameKey } = require('./work');

// What can be handed over. The first five are fields of the record.
const FIELD_KINDS = { owner: 'Owner', developer: 'Developer', validator: 'Validator', approver: 'Approver', switch_off_by: 'May switch it off' };
const KINDS = { ...FIELD_KINDS, findings: 'Open findings to fix', changes: 'Changes they asked for', incidents: 'Incidents they follow up', drills: 'Drills they are running', gaps: 'RBI requirements' };

const same = (a, b) => !!nameKey(a) && nameKey(a) === nameKey(b);
/** Stands for a name in an address, so that no name ends up in a server log. */
const idOf = (name) => crypto.createHash('sha256').update(nameKey(name)).digest('hex').slice(0, 16);
const called = (m) => `${m.name} (${m.model_ref})`;

/**
 * Every line that can be handed over, with the person who holds it now:
 * [{ kind, id, who, model, title }]. `handed` maps a change, incident or drill
 * to whoever took it over last. A model that is no longer in use is history.
 */
function held({ models, gaps, drills, handed }) {
  const out = [], put = (kind, id, who, model, title) => { if (nameKey(who)) out.push({ kind, id, who: who.trim(), model, title }); };
  for (const m of models) {
    if (m.status === 'Decommissioned') continue;
    for (const k of Object.keys(FIELD_KINDS)) put(k, m.id, m[k], m, called(m));
    for (const f of m.life.findings) if (f.status === 'Open') put('findings', f.id, f.owner, m, `${f.title}. ${called(m)}`);
    for (const c of m.life.changes) if (c.status === 'Asked' || c.status === 'Approved') put('changes', c.id, handed.get(c.id) || c.asked_by, m, `${c.what}. ${called(m)}`);
    for (const i of m.life.incidents) if (i.state !== 'Closed' && i.state !== 'Mistake') put('incidents', i.id, handed.get(i.id) || i.reported_by, m, `${i.title}. ${called(m)}`);
    for (const d of drills.filter((x) => x.model_id === m.id)) put('drills', d.id, handed.get(d.id) || d.started_by, m, called(m));
  }
  for (const g of gaps) put('gaps', g.key, g.owner, null, `${g.ask} (paragraph ${g.paragraph})`);
  return out;
}

// A committee, a team or a vendor can be named in the record, and none of them leaves.
const NOT_ONE = /\b(committee|board|team|department|dept|desk|vendors?|unit|office|limited|ltd|pvt|llp|inc)\b/i;

/** Everyone who holds something: [{ id, name, count, person }], people first, then by name. */
function holders(lines) {
  const bought = new Set(lines.map((x) => nameKey(x.model?.vendor)).filter(Boolean));
  const by = new Map();
  for (const x of lines) { const id = idOf(x.who); if (!by.has(id)) by.set(id, { id, name: x.who, count: 0, person: !NOT_ONE.test(x.who) && !bought.has(nameKey(x.who)) }); by.get(id).count++; }
  return [...by.values()].sort((a, b) => b.person - a.person || a.name.localeCompare(b.name));
}

/** One person's lines by kind, and the fields that name them together with somebody else. */
function holdings(lines, id) {
  const mine = lines.filter((x) => idOf(x.who) === id), name = mine[0]?.who || null;
  const kinds = Object.entries(KINDS).map(([key, label]) => ({ key, label, items: mine.filter((x) => x.kind === key).map((x) => ({ id: x.id, model_id: x.model?.id || null, title: x.title })) })).filter((k) => k.items.length);
  const word = name && new RegExp(`(^|[^\\p{L}\\p{N}])${nameKey(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u');
  const beside = !name ? [] : lines.filter((x) => idOf(x.who) !== id && word.test(nameKey(x.who))).map((x) => ({ label: KINDS[x.kind], model_id: x.model?.id || null, title: x.title, value: x.who }));
  return { id, name, kinds, beside };
}

/** Models where the new names would make the validator also the owner or developer, and it was not so before. */
function clashes(models, moves) {
  const out = [], roles = (m) => ['owner', 'developer'].filter((k) => same(m.validator, m[k]));
  for (const m of models) {
    const set = moves.get(m.id);
    if (!set || m.kind === 'Rule') continue;
    const now = { ...m, ...set }, was = same(now.validator, m.validator) ? roles(m) : [], bad = roles(now).filter((k) => !was.includes(k));
    if (bad.length) out.push(`${called(m)}: ${now.validator} would be the validator and also the ${bad.join(' and ')}.`);
  }
  return out;
}

module.exports = { KINDS, FIELD_KINDS, idOf, same, held, holders, holdings, clashes };
