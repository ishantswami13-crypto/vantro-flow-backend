'use strict';
// lib/domain/modelInventory/compare.js — what changed in the inventory between
// the end of one day and the end of another, for a committee that last met on
// the first. Both sides come from the kept history, as it was recorded then.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');
const { isLive, whatFailed, VALIDATION_LATE } = require('./logic');
const { inWords } = require('./incidents');
const { inWords: fairInWords } = require('./fairness');

const GOOD = '#2F5D3A';
const shown = (v) => v || 'nothing';
const FIELDS = [['status', 'Status'], ['version', 'Version'], ['owner', 'Owner'], ['validator', 'Validator'], ['vendor', 'Vendor'], ['approver', 'Approver'], ['intended_use', 'Intended use', true], ['fallback', 'What takes over when it stops', true]];
const STATE = { Over: 'outside its limits', Watch: 'worth watching', Within: 'within its limits', Reference: 'kept as the reference' };

// A failed test ends the wait for one, and is no good news.
const ABOUT_SWITCH = ['Switch-off test overdue', 'Switch-off never passed'];
/** Lines for one model that was there on both dates: { text, tone }. */
function changed(a, b) {
  const out = [], say = (text, tone = null) => out.push({ text, tone });
  for (const [k, label, long] of FIELDS) if ((a[k] || '') !== (b[k] || '')) say(long ? `${label} was rewritten.` : `${label} went from ${shown(a[k])} to ${shown(b[k])}.`);
  if (a.tier !== b.tier) say(`Risk tier went from ${a.tier} to ${b.tier}${b.tier_approved ? '' : ', not approved yet'}.`);
  else if (!a.tier_approved && b.tier_approved && b.decision) say(`Risk tier ${b.tier} was approved by ${b.decision.decided_by}${b.decision.account_email ? ` (sign-in ${b.decision.account_email})` : ''}.`, 'good');
  const fresh = (key) => { const had = new Set(a.life[key].map((x) => x.id)); return b.life[key].filter((x) => !had.has(x.id)); };
  for (const v of fresh('validations')) say(`Validated on ${day(v.finished_on)}: ${v.outcome.toLowerCase()}.`, v.outcome === 'Not fit for use' ? 'bad' : 'good');
  for (const f of fresh('findings')) say(`Finding raised, ${f.severity.toLowerCase()}: ${f.title}${f.status === 'Open' ? '' : ', and settled since'}.`, f.status === 'Open' ? 'bad' : null);
  const was = new Map(a.life.findings.map((f) => [f.id, f]));
  for (const f of b.life.findings) { const old = was.get(f.id); if (old && old.status !== f.status) say(`Finding ${f.status === 'Open' ? 'opened again' : f.status.toLowerCase()}: ${f.title}.`, f.status === 'Open' ? 'bad' : 'good'); }
  const step = new Map(a.life.changes.map((c) => [c.id, c.status]));
  for (const c of b.life.changes) if (step.get(c.id) !== c.status) say(`${c.size} change ${c.status === 'Asked' ? 'asked for' : c.status.toLowerCase()}: ${c.what.length > 200 ? `${c.what.slice(0, 200).trimEnd()}…` : c.what}`);
  for (const c of fresh('checks')) say(`Performance checked, data up to ${day(c.data_to)}: ${STATE[c.state]}.`, c.state === 'Over' ? 'bad' : null);
  for (const f of fresh('fairness')) say(`Tested for equal treatment, ${f.attribute}: ${f.state === 'Within' ? 'no large gap' : f.state === 'Over' ? 'a large gap' : 'worth watching'}. ${fairInWords(f)}`, f.state === 'Over' ? 'bad' : null);
  for (const c of fresh('challenges')) say(`Tested against a second score, ${c.other}: ${c.result.reasons.join(' ')}`, c.state === 'Over' ? 'bad' : null);
  for (const o of fresh('overrides')) say(`Decisions against the model were reviewed: ${o.result.reasons.join(' ')}`, o.state === 'Over' ? 'bad' : null);
  const wasOpen = new Map(a.life.incidents.map((i) => [i.id, i.state]));
  for (const i of b.life.incidents) {
    if (i.state === 'Mistake') { if (wasOpen.has(i.id) && wasOpen.get(i.id) !== 'Mistake') say(`Incident entered by mistake: ${i.title}. ${inWords(i)}`); }
    else if (!wasOpen.has(i.id)) say(`Incident, ${i.severity.toLowerCase()}: ${i.title}. ${inWords(i)}`, i.state === 'Closed' ? null : 'bad');
    else if (i.state === 'Closed' && wasOpen.get(i.id) !== 'Closed') say(`Incident closed: ${i.title}. ${inWords(i)}`, 'good');
  }
  if (b.last_switch_test_on && a.last_switch_test_on !== b.last_switch_test_on) say(`Passed a switch-off test on ${day(b.last_switch_test_on)}.`, 'good');
  if (b.last_switch_test && b.last_switch_test.result !== 'Pass' && (a.last_switch_test?.on !== b.last_switch_test.on || a.last_switch_test?.result !== b.last_switch_test.result)) say(`Did not pass a switch-off test on ${day(b.last_switch_test.on)}: ${whatFailed(b.last_switch_test)}.`, 'bad');
  if (!a.switch && b.switch) say(`Switched off${b.switch.drill ? ' for a drill' : ''} by ${b.switch.by}${b.switch.account ? ` (sign-in ${b.switch.account})` : ''}.`, 'bad');
  if (a.switch && !b.switch) say('Switched on again.');
  const opened = b.attention.filter((x) => !a.attention.includes(x)), closed = a.attention.filter((x) => !b.attention.includes(x) && !(ABOUT_SWITCH.includes(x) && b.attention.includes('Last switch-off test not passed')));
  if (opened.length) say(`New ${opened.length === 1 ? 'point' : 'points'} to fix: ${opened.join(', ')}.`, 'bad');
  if (closed.length) say(`No longer a point to fix: ${closed.join(', ')}.`, 'good');
  return out;
}

function totals(models) {
  const real = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned'), live = real.filter(isLive), n = (list, ok) => list.filter(ok).length;
  return [
    ['Models on the list, retired ones left out', real.length, 0], ['Live models', live.length, 0], ['High-risk models', n(real, (m) => m.tier === 'High'), 0], ['Models with no approved risk tier', n(real, (m) => !m.tier_approved), -1],
    ['Live models with validation missing or overdue', n(live, (m) => m.attention.some((x) => VALIDATION_LATE.includes(x))), -1],
    ['Open findings', real.reduce((s, m) => s + (m.signals?.open || 0), 0), -1], ['Points to fix', real.reduce((s, m) => s + m.attention.length, 0), -1], ['Entries with missing fields', n(models, (m) => m.missing.length > 0), -1],
  ];
}

/** before and after: lists of computed models, each with its `life`. `better` is -1 where a lower number is better. */
function compare(before, after) {
  const old = new Map(before.map((m) => [m.id, m])), now = new Map(after.map((m) => [m.id, m]));
  const of = (m, kind, lines) => ({ id: m.id, model_ref: m.model_ref, name: m.name, tier: m.tier, kind, lines });
  const models = [
    ...after.filter((m) => !old.has(m.id)).map((m) => of(m, 'New', [{ text: `Added to the inventory. Status: ${m.status}. Risk tier: ${m.tier}${m.tier === 'Not scored' || m.tier === 'Not needed' || m.tier_approved ? '' : ', not approved yet'}.`, tone: null }, ...(m.attention.length ? [{ text: `Points to fix: ${m.attention.join(', ')}.`, tone: 'bad' }] : [])])),
    ...after.filter((m) => old.has(m.id)).map((m) => of(m, 'Changed', changed(old.get(m.id), m))).filter((m) => m.lines.length),
    ...before.filter((m) => !now.has(m.id)).map((m) => of(m, 'Removed', [{ text: 'The entry was deleted from the inventory.', tone: 'bad' }])),
  ];
  const b = totals(before), a = totals(after);
  return { totals: a.map(([measure, n, better], i) => ({ measure, was: b[i][1], now: n, better })), models, same: after.filter((m) => old.has(m.id)).length - models.filter((m) => m.kind === 'Changed').length };
}

const NOTE = 'Something typed in after the second date is not shown, even if it happened earlier. A point can also appear only because a due date passed.';

function compareReport({ organisation, from, to, first, result, preparedBy, seal, demo }) {
  const { at, write, para, h2, table, finish } = openPdf({ title: `What changed, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('What changed', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`In the model inventory, from the end of ${day(from)} to the end of ${day(to)}.${demo ? ' This lender is made up.' : ''}`, { color: SOFT, size: 10, after: 14 });
  if (first && from < first) para(`The record starts on ${day(first)}, so nothing was held on the first date.`, { color: BAD });
  h2('In numbers');
  const tone = (r) => (!r.better || r.now === r.was ? INK : (r.now - r.was) * r.better > 0 ? GOOD : BAD);
  table([{ h: 'What we count', w: 5, get: (r) => r.measure }, { h: day(from), w: 1.3, align: 'right', get: (r) => r.was }, { h: day(to), w: 1.3, align: 'right', f: 'bold', get: (r) => r.now, color: tone }], result.totals, '');
  for (const [kind, title, none] of [['New', 'New in the inventory', 'No model was added.'], ['Changed', 'Changed', 'No model changed.'], ['Removed', 'Deleted', null]]) {
    const rows = result.models.filter((m) => m.kind === kind);
    if (!rows.length && !none) continue;
    h2(title);
    table([{ h: 'Model', w: 2.2, f: 'bold', get: (r) => (r.head ? `${r.m.name} (${r.m.model_ref})` : '') }, { h: 'What happened', w: 5.8, get: (r) => r.x.text, color: (r) => (r.x.tone === 'bad' ? BAD : r.x.tone === 'good' ? GOOD : INK) }], rows.flatMap((m) => m.lines.map((x, i) => ({ m, x, head: i === 0 }))), none);
  }
  para(`${result.same === 1 ? '1 other entry' : `${result.same} other entries`} did not change. ${NOTE}`, { size: 8.5, color: SOFT });
  if (seal) para(`Record seal, line ${seal.entries}: ${seal.hash}`, { size: 7.5, color: SOFT });
  return finish(`${organisation}. What changed, ${day(from)} to ${day(to)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`);
}

module.exports = { compare, compareReport };
