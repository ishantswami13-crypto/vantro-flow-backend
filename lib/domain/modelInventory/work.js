'use strict';
// lib/domain/modelInventory/work.js — the open work of the inventory by person:
// what each one has to do, on which model, by when, and the same as text to
// send. Halvor sends nothing itself. Pure functions.

const { reviews } = require('./logic');
const { day } = require('./pdfKit');

const AHEAD = 30;
// What a dated review asks its person to do, and what that person is called when nobody is named.
const DATED = {
  Validation: ['Validate the model', 'validator'], 'Tier review': ['Review the risk tier', 'owner'], 'Switch-off test': ['Test the switch-off', 'switch_off_by'], 'Exception ends': ['Decide on the exception', 'owner'], 'Vendor contract ends': ['Renew the vendor contract, or write down the new one', 'owner'],
  'Performance check': ['Check its results again', 'owner'], 'Report to committee': ['Report the validation to the committee', 'validator'], 'Exit plan review': ['Go through the exit plan again', 'owner'], Training: ['Train the people who use it', 'owner'], 'Agent access review': ['Go through what the agent can reach', 'owner'], 'Policy review': ['Take the policy to the Board for its review', 'approver'], Finding: ['Fix the finding', 'owner'], 'RBI requirement': ['Meet the requirement', 'owner'],
};
// Points that have no date of their own. The rest are covered by a dated review above.
const POINTS = {
  'Live without approval': ['approver', 'Approve that it is live, or take it out of use'],
  'Changed since approval': ['approver', 'Approve it as it is now, or have it changed back'],
  'Waiting for approval to go live': ['approver', 'Decide if it can go live'],
  'Tier not approved by the risk team': ['approver', 'Approve the risk tier, or change it'],
  'Validator is not independent': ['owner', 'Name a validator who is independent'],
  'Validation date is in the future': ['owner', 'Put right the date it was last validated: it is in the future'],
  'No fallback': ['owner', 'Write down what takes over when it is switched off'],
  'Nobody named to switch it off': ['owner', 'Name who may switch it off'],
  'Customers not told it is AI': ['owner', 'Tell customers that it is AI, and offer them a person'],
  'Vendor contract gap': ['owner', 'Get the vendor contract to cover documents, audit and exit'],
  'Exception has no end date': ['owner', 'Set an end date for the exception'],
  'Still to decide if it is a model': ['owner', 'Decide if it is a model or a fixed rule'],
  'Switch-off not confirmed': ['switch_off_by', 'Confirm that it has stopped'],
  'Not fit for use, but live': ['owner', 'Decide what happens now: the model is live, but was found not fit for use'],
  'This version was not validated': ['validator', 'Validate the version in use, or correct the version'],
  'Not validated since a big change': ['validator', 'Validate the model again after the big change'],
  'Change waiting for approval': ['approver', 'Decide on the change that is waiting'],
  'Performance outside its limits': ['owner', 'Act on the performance check that is outside its limits'],
  'Performance to watch': ['owner', 'Look at the performance check that needs watching'],
  'Risk tier to look at again': ['approver', 'Look at the risk tier again, because something changed since it was approved'],
  'Change made before it was approved': ['approver', 'Decide on a change that was already made'],
  'Customer not answered in time': ['owner', 'Answer the customer who complained, and write down the date'],
  'Retired, and not written down why': ['approver', 'Write down why it was retired, and how you know that nothing uses it'],
  'Takes a result from a retired model': ['owner', 'Say where its input comes from now: the model it names is retired'],
  'Incident not closed': ['owner', 'Close the incident with the cause and what was put right'],
  'One group approved much less often': ['owner', 'Look at why one group is approved much less often'],
};
const TAB = {
  'Vendor contract ends': 'proof', 'Vendor contract gap': 'proof', Validation: 'validation', Finding: 'validation', 'Report to committee': 'validation', 'Switch-off test': 'switch', 'Switch-off not confirmed': 'switch', 'Change waiting for approval': 'changes', 'Not validated since a big change': 'validation',
  'Not fit for use, but live': 'validation', 'This version was not validated': 'validation', 'Performance outside its limits': 'performance', 'Performance to watch': 'performance', 'Performance check': 'performance', 'Change made before it was approved': 'changes', 'Customer not answered in time': 'incidents', 'Incident not closed': 'incidents', 'One group approved much less often': 'fairness',
};
const NOBODY = { owner: 'no owner is named', validator: 'no validator is named', approver: 'no approver is named', switch_off_by: 'nobody is named to switch it off' };
const named = (v) => (v && v.trim() && v !== 'Not public' ? v.trim() : null);
/** One person is one key, however the name was typed. Empty when nobody is named. */
const nameKey = (v) => (named(v) || '').toLowerCase().replace(/\s+/g, ' ');

/** Everyone with open work, most late first, with what nobody is named for at the top. */
function workByPerson(models, gaps, today) {
  const people = new Map(), byId = new Map(models.map((m) => [m.id, m]));
  const give = (who, model, part, item) => {
    const own = named(who), name = own || named(model?.owner), key = nameKey(name);
    if (!people.has(key)) people.set(key, { name, items: [] });
    people.get(key).items.push({ model_id: model?.id || null, model: model ? `${model.name} (${model.model_ref})` : null, gap_key: null, tab: null, due_on: null, days: null, late: false, note: own ? null : NOBODY[part], ...item });
  };
  for (const r of reviews(models, gaps, today)) {
    if (r.state === 'Due' && r.days > AHEAD) continue;
    const [what, part] = DATED[r.what], m = byId.get(r.model_id);
    give(r.who, m, part, {
      what: r.what === 'Finding' ? `${what}: ${r.name.slice(m.name.length + 2)}` : r.what === 'RBI requirement' ? r.name : what,
      tab: TAB[r.what] || null, gap_key: r.gap_key, due_on: r.due_on, days: r.days, late: r.state === 'Overdue' || r.state === 'Never done',
    });
  }
  for (const m of models) {
    const gone = 'Retired, and not written down why';
    if (m.status === 'Decommissioned') { if (m.attention.includes(gone)) give(m[POINTS[gone][0]], m, POINTS[gone][0], { what: POINTS[gone][1], tab: 'proof' }); continue; }
    // A contract that ended is on the list already, with its date.
    const taken = m.life?.incidents.filter((i) => i.state !== 'Closed' && i.state !== 'Mistake' && i.followed_by) || [];
    for (const i of taken) give(i.followed_by, m, 'owner', { what: `Close the incident with its cause: ${i.title}`, tab: 'incidents' });
    const covered = taken.length && !m.life.incidents.some((i) => i.state !== 'Closed' && i.state !== 'Mistake' && !i.followed_by);
    for (const a of m.attention) if (POINTS[a] && !(a === 'Incident not closed' && covered) && !(a === 'Vendor contract gap' && m.vendor_contract === 'Yes')) give(m[POINTS[a][0]], m, POINTS[a][0], { what: POINTS[a][1], tab: TAB[a] || null });
    if (m.missing.length) give(m.owner, m, 'owner', { what: `Fill in what is missing: ${m.missing.join(', ')}` });
  }
  const list = [...people.values()].map((p) => {
    const items = p.items.map((x, i) => [x, i]).sort(([a, i], [b, j]) => b.late - a.late || (a.due_on || '9999').localeCompare(b.due_on || '9999') || i - j).map(([x]) => x);
    return { name: p.name, late: items.filter((x) => x.late).length, items, text: asText(p.name, items, today) };
  });
  return list.sort((a, b) => !!a.name - !!b.name || b.late - a.late || b.items.length - a.items.length || a.name.localeCompare(b.name));
}

const when = (x) => (x.due_on ? `${x.late ? 'was due' : 'due'} ${day(x.due_on)}` : x.late ? 'never done' : '');
const line = (x, i) => { const end = [when(x), x.note].filter(Boolean).join(', '); return `${i + 1}. ${x.model ? `${x.model}: ` : ''}${x.what}${end ? ` (${end})` : ''}`; };

/** One person's list as plain text, to paste into an email or a chat. */
function asText(name, items, today) {
  const late = items.filter((x) => x.late), rest = items.filter((x) => !x.late);
  return [`Open work on our models for ${name || 'someone still to be named'}, ${day(today)}`, ...(late.length ? ['', 'Late', ...late.map(line)] : []), ...(rest.length ? ['', late.length ? 'Also open' : 'Open', ...rest.map(line)] : [])].join('\n');
}

module.exports = { workByPerson, nameKey, POINTS, AHEAD };
