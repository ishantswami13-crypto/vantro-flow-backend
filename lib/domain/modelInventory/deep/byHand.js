'use strict';
// lib/domain/modelInventory/deep/byHand.js — what a person set before a test
// ran. A clean result can come from clean data or from a number somebody
// typed, so every report says which. Pure functions.

const { LIMIT: VALUES } = require('./values');
const day = (s) => (/^\d{4}-\d\d-\d\d$/.test(s || '') ? `${s.slice(8)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : String(s));
const has = (v) => v !== undefined && v !== null && v !== '';
const list = (v) => [].concat(v || []).map((x) => String(x).slice(0, 80));
const codes = (o) => Object.entries(o || {}).filter(([, v]) => list(v).length).map(([c, v]) => `${list(v).map((x) => (x === '' ? 'an empty cell' : x)).join(', ')} in "${String(c).slice(0, 80)}"`).join('; ');
const share = (v) => `${Math.round(Number(v) * 1000) / 10}%`;

/** settings: the options kept with the test. → [[what, value]], in the order of the form. Columns are not listed: they say where to read, not how to judge. */
function byHand(kind, settings = {}) {
  const o = settings || {}, out = [], add = (what, v) => { if (has(v) && v !== false) out.push([what, String(v)]); };
  add('Read as blank', codes(o.blanks));
  if (kind === 'replay' || kind === 'weak-spots') add('Amounts are in', o.amount_unit);
  if (kind === 'replay') {
    add('Read as real values, although they stand far apart', codes(o.not_blank));
    add('Units', Object.entries(o.units || {}).map(([c, u]) => `"${String(c).slice(0, 80)}" ${u === 'same' ? 'is in the same unit as the points table' : `multiplied by ${u}`}`).join('; '));
    if (o.rule?.column) add('Rule to check', `${o.rule.column}, row ${Number(o.rule.row) + 1} of the points table${has(o.rule.value) ? `, only ${o.rule.value}` : ''}${has(o.rule.since) ? `, since ${day(o.rule.since)}` : ''}`);
    if (Number(o.tolerance) > 0) add('Difference that counts as the same', `up to ${o.tolerance}`);
  }
  if (kind === 'weak-spots') {
    if (typeof o.higher_is_safer === 'boolean') add('A higher score means', o.higher_is_safer ? 'a safer customer' : 'a riskier customer');
    add('Months until the outcome is known', o.outcome_months);
    if (has(o.as_of)) add('Outcomes recorded up to', day(o.as_of));
    if (o.scope?.length) add('Approved purpose', [].concat(o.scope).map((s) => `${s.column}: ${Array.isArray(s.only) ? list(s.only).join(', ') : [has(s.min) && `from ${s.min}`, has(s.max) && `up to ${s.max}`].filter(Boolean).join(' ')}`).join('; '));
    if (Array.isArray(o.order)) add('Order of causes', o.order.join(', '));
  }
  if (kind === 'retest') {
    if (has(o.move)) add('Largest move that counts as the same', o.move);
    if (has(o.cutoff)) add('Cut-off', o.cutoff);
    if (has(o.share)) add('Share of cases that may move', share(o.share));
    if (o.drop_altered) add('Cases whose inputs changed', 'left out');
    if (Array.isArray(o.inputs) && o.inputs.length) add('Inputs compared', list(o.inputs).join(', '));
  }
  if (kind === 'answers') { add('Limit for made-up answers', `${has(o.made_limit) ? o.made_limit : 5}%${has(o.made_limit) ? '' : ', the value Halvor starts from'}`); add('Limit for wrong and made-up answers together', `${has(o.bad_limit) ? o.bad_limit : 10}%${has(o.bad_limit) ? '' : ', the value Halvor starts from'}`); }
  if (kind === 'values') {
    const or = (v, start) => `${has(v) ? v : start * 100}%${has(v) ? '' : ', the value Halvor starts from'}`;
    add('The two values must be', o.how === 'near' ? 'close' : 'the same');
    if (o.how === 'near') { add('How far off still counts as right', or(o.near, VALUES.near)); add('Limit for values further off', or(o.far, VALUES.far)); add('Limit for the average to one side', or(o.lean, VALUES.lean)); }
    else add('Limit for wrong values', or(o.wrong, VALUES.wrong));
  }
  if (kind === 'provisions') {
    add('Exposure is in', o.unit); add('Months of defaults', o.window_months); add('Months that the PD covers', o.pd_months);
    const rate = { fraction: 'a share', percent: 'a percentage' }; add('PD written as', rate[o.pd_written]); add('LGD written as', rate[o.lgd_written]);
    if (has(o.correlation)) add('Correlation', o.correlation);
    const said = Object.entries(o.confirmed || {}).filter(([, v]) => v === true).length; add('Points confirmed by the person', said || '');
  }
  if ((kind === 'replay' || kind === 'weak-spots') && Array.isArray(o.groups)) add('Groups looked in', list(o.groups).join(', ') || 'none');
  return out;
}

module.exports = { byHand };
