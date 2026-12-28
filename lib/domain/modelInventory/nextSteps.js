'use strict';
// lib/domain/modelInventory/nextSteps.js — what to do first. The record shows
// many open points at once. This puts them in one order, the same for every
// lender: what can hurt somebody today, then what everything else rests on,
// then the rest. At most five are shown. Pure functions.

const { isLive, nameIn, whatFailed } = require('./logic');
const { day } = require('./pdfKit');

const SHOWN = 5;
const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const known = (v) => (v && v !== 'Not public' ? v : null);
const TIER = { High: 0, Medium: 1, Low: 2 };
// The RBI requirement that a step belongs to. Its owner and date stand in where the models name nobody.
const GAP = { policy: 'policy', policy_file: 'policy', confirm: 'full_list', kind: 'model_or_rule', score: 'tiering', owner: 'fields', tier: 'tiering', approve: 'senior_committee', validate: 'validate', finding: 'findings', told: 'tell_customers', contract: 'contracts', stop: 'switch_off', unsafe: 'switch_off' };
const riskOf = (m) => TIER[m.tier] ?? TIER[m.claimed_tier] ?? 3;

/**
 * { models, gaps, policy } → every step that is open, the first one first:
 * { key, what, why, who, models: [{ id, name, model_ref }], more, href }.
 * `who` is a name only when one person answers for all of it, and `due` the day that is on record for it.
 */
function steps({ models, gaps, policy = null, settingsSaved = true }) {
  const out = [], called = nameIn(models), use = models.filter((m) => m.status !== 'Decommissioned'), real = use.filter((m) => m.kind !== 'Rule');
  const add = (key, list, what, why, o = {}) => {
    if (!list.length && !o.always) return;
    const sorted = [...list].sort((a, b) => riskOf(a) - riskOf(b) || a.name.localeCompare(b.name)), names = new Set(sorted.map((m) => known(m[o.by || 'owner'])));
    const one = sorted.length === 1 ? sorted[0] : null, gap = gaps.find((g) => g.key === GAP[key]), days = o.due ? sorted.map(o.due).filter(Boolean).sort() : [];
    out.push({ key, what, why, who: o.who || (names.size === 1 && !names.has(null) ? [...names][0] : null) || gap?.owner || null, due: days[0] || gap?.due_on || null, due_from: days[0] ? 'model' : gap?.due_on ? 'gap' : null, models: sorted.slice(0, 3).map((m) => ({ id: m.id, name: called(m), model_ref: m.model_ref })), more: Math.max(0, sorted.length - 3), href: one && !o.only ? `/models/${one.id}${o.at || ''}` : o.href });
  };
  const has = (k) => real.filter((m) => m.attention.includes(k)), filter = (k) => `/models?attention=${encodeURIComponent(k)}`;

  if (!models.length) { add('list', [], 'List the models you use', 'Bought scores, spreadsheets that decide something and AI tools all count.', { always: true, href: '/models/import' }); return out; }

  // What can hurt somebody today.
  const unfit = has('Not fit for use, but live');
  add('unfit', unfit, `Decide if ${n(unfit.length, 'model')} may stay in use`, 'The last validation found it not fit for use, and it is live.', { href: filter('Not fit for use, but live') });
  const wrong = has('Incident not closed');
  add('incident', wrong, `Close the incidents on ${n(wrong.length, 'model')}`, 'Something went wrong, and the cause is not written down yet.', { href: filter('Incident not closed'), at: '?tab=incidents' });
  const worse = has('Performance outside its limits');
  add('worse', worse, `Act on the results of ${n(worse.length, 'model')}`, worse.length === 1 ? 'At the last check it was outside its limits, and it still decides.' : 'At the last check they were outside their limits, and they still decide.', { href: filter('Performance outside its limits'), at: '?tab=performance' });
  const unfair = has('One group approved much less often');
  add('unfair', unfair, `Look at how ${n(unfair.length, 'model')} ${unfair.length === 1 ? 'treats' : 'treat'} one group`, 'One group of customers does much worse at the last test. Find out why, and write it down.', { href: filter('One group approved much less often'), at: '?tab=fairness' });
  const untested = has('Last switch-off test not passed');
  add('unsafe', untested, `Fix and test again: ${n(untested.length, 'model')} did not pass the last switch-off test`, untested.length === 1 ? `On ${day(untested[0].last_switch_test.on)}, ${whatFailed(untested[0].last_switch_test)}. Until a test passes, nobody can say it can be stopped.` : 'Until a test passes, nobody can say that they can be stopped.', { by: 'switch_off_by', href: filter('Last switch-off test not passed'), at: '?tab=switch' });
  const ended = has('Exception has ended');
  add('ended', ended, `Decide on ${n(ended.length, 'exception')} that ended`, 'The date has passed, and the model still runs.', { href: filter('Exception has ended'), at: '#mi-live-h', due: (m) => m.exception_ends_on });

  // What everything else rests on.
  if (!policy) add('policy', [], 'Record the model risk policy that your Board approved', 'The RBI asks for it first, and the tiers and dates in Halvor should follow it.', { always: true, href: '/models/settings#policy' });
  else if (!policy.files) add('policy_file', [], 'Attach the signed copy of your model risk policy', `Version ${policy.version} is on record without the document itself.`, { always: true, href: '/models/settings#policy' });
  if (policy && !settingsSaved) add('numbers', [], 'Confirm your tiers, intervals and limits', 'Halvor works with its own starting values until someone saves them in Settings.', { always: true, href: '/models/settings' });
  const ask = use.filter((m) => m.status === 'To confirm');
  add('confirm', ask, `Say which of ${n(ask.length, 'entry', 'entries')} ${ask.length === 1 ? 'is' : 'are'} in use`, 'Until then Halvor cannot tell what is late or missing on them.', { href: '/models/in-use', only: true });
  const undecided = use.filter((m) => m.kind === 'Unsure' || !m.kind);
  add('kind', undecided, `Decide if ${n(undecided.length, 'entry', 'entries')} ${undecided.length === 1 ? 'is a model or a fixed rule' : 'are models or fixed rules'}`, 'Mark them in one step, or answer seven short questions for one that is not clear.', { href: '/models/many?do=model', at: '#mi-rec-h' });
  const raw = real.filter((m) => m.tier === 'Not scored'), high = raw.filter((m) => m.claimed_tier === 'High').length;
  add('score', raw, `Score the risk of ${n(raw.length, 'model')}`, high ? `${high} of them ${high === 1 ? 'is' : 'are'} High in your own list. The tier decides how often a model is validated and who approves it.` : 'The tier decides how often a model is validated and who approves it.', { href: '/models/scoring', at: '#mi-tier-h' });
  const nobody = real.filter((m) => !known(m.owner));
  add('owner', nobody, `Name an owner for ${n(nobody.length, 'model')}`, 'Nobody answers for a model without one.', { href: '/models/many?do=names&missing=Owner', at: '#mi-rec-h' });

  // Then the rest, the riskiest models first.
  const tier = has('Tier not approved by the risk team');
  add('tier', tier, `Approve ${n(tier.length, 'risk tier')}`, 'A score counts once a person has approved it.', { by: 'approver', href: '/models/many?do=tier', at: '#mi-tier-h' });
  const loose = real.filter((m) => isLive(m) && (m.attention.includes('Live without approval') || m.attention.includes('Changed since approval')));
  add('approve', loose, `Approve ${n(loose.length, 'live model')}`, 'They run without an approval on record, or changed after it.', { by: 'approver', href: '/models/many?do=live', at: '#mi-live-h', due: (m) => (m.status === 'Live with exception' ? m.exception_ends_on : null) });
  const never = real.filter((m) => m.attention.includes('Validation missing') || m.attention.includes('Validation overdue') || m.attention.includes('Not validated since a big change'));
  add('validate', never, `Validate ${n(never.length, 'live model')}`, 'Never validated, late, or changed since the last time.', { by: 'validator', href: '/models/reviews', at: '?tab=validation', due: (m) => [m.next_validation_on, m.status === 'Live with exception' ? m.exception_ends_on : null].filter(Boolean).sort()[0] });
  const late = has('Finding overdue');
  add('finding', late, `Put right the overdue findings on ${n(late.length, 'model')}`, 'The dates you gave have passed.', { href: filter('Finding overdue'), at: '?tab=validation', due: (m) => (m.signals?.findings || []).map((f) => f.due_on).filter(Boolean).sort()[0] });
  const told = has('Customers not told it is AI');
  add('told', told, `Tell customers that ${n(told.length, 'model')} ${told.length === 1 ? 'is' : 'are'} AI`, 'They deal with it, and nothing on record says they know.', { href: filter('Customers not told it is AI') });
  const contract = has('Vendor contract gap');
  add('contract', contract, `Check the vendor contract of ${n(contract.length, 'model')}`, 'It should cover documents, audit and leaving.', { href: filter('Vendor contract gap') });
  const stop = real.filter((m) => (!m.attention.includes('Last switch-off test not passed') && m.attention.includes('Switch-off never passed')) || m.attention.includes('No fallback'));
  add('stop', stop, `Test that ${n(stop.length, 'model')} can be switched off`, 'And write down what takes over.', { by: 'switch_off_by', href: '/models/drills', at: '?tab=switch' });
  const open = gaps.filter((g) => (g.state || 'Open') === 'Open' && !g.owner && g.key !== 'policy');
  if (open.length) add('gaps', [], `Give ${n(open.length, 'open RBI requirement')} an owner`, 'Nobody is working on them yet.', { always: true, href: '/models/gaps' });
  return out;
}

module.exports = { SHOWN, steps };
