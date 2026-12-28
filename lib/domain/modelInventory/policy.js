'use strict';
// lib/domain/modelInventory/policy.js — the model risk policy the Board
// approved (paragraphs 8 to 10), against what Halvor is set to today. It says
// what differs and changes neither. Pure functions.

const { TIERS } = require('./catalog');
const { day } = require('./pdfKit');

const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const GROUP = { Materiality: 'materiality', Complexity: 'complexity', Other: 'the other factors' };
const HIGH = { decidesAndHarms: 'a model that decides and can seriously harm a customer', bigMoneyRegulated: 'a model that moves big money for a regulated duty' };
const LIMIT = { overdueValidation: 'have a validation missing or overdue', exceptions: 'run with an exception', oneVendor: 'rely on one vendor', outside: 'be outside their performance limits', incidents: 'have a serious or repeated incident' };

/** One sentence for each number that is not the same in both. */
function differences(policy, now) {
  const out = [], add = (a, b, say) => { if (a !== undefined && a !== b) out.push(say(a, b)); };
  for (const t of ['High', 'Medium']) add(policy.cutoffs?.[t], now.cutoffs[t], (a, b) => `Your policy says ${t} from ${a}. Halvor is set to ${b}.`);
  for (const g of Object.keys(GROUP)) add(policy.weights?.[g], now.weights[g], (a, b) => `Your policy weighs ${GROUP[g]} at ${pct(a)}. Halvor is set to ${pct(b)}.`);
  for (const k of Object.keys(HIGH)) add(policy.alwaysHigh?.[k], now.alwaysHigh[k], (a) => (a ? `Your policy says ${HIGH[k]} is always High. In Halvor that rule is off.` : `Your policy has no rule that ${HIGH[k]} is always High. In Halvor that rule is on.`));
  for (const t of TIERS) {
    add(policy.months?.[t]?.validate, now.months[t].validate, (a, b) => `Your policy says to validate ${t} models every ${a} months. Halvor is set to ${b}.`);
    add(policy.months?.[t]?.check, now.months[t].check, (a, b) => `Your policy says to check the performance of ${t} models every ${a} months. Halvor is set to ${b}.`);
    add(policy.months?.[t]?.switchOff, now.months[t].switchOff, (a, b) => `Your policy says to test the switch-off of ${t} models every ${a} months. Halvor is set to ${b}.`);
  }
  for (const k of Object.keys(LIMIT)) add(policy.limits?.[k], now.limits[k], (a, b) => `Your policy lets ${pct(a)} of live models ${LIMIT[k]}. Halvor is set to ${pct(b)}.`);
  return out;
}

/** The newest line is the one in force. `rows` are newest first, each with the files attached to it. */
function inForce(rows, now, today) {
  const p = rows[0];
  if (!p) return null;
  return {
    id: p.id, version: p.version, approved_on: p.approved_on, approved_by: p.approved_by, minute_no: p.minute_no, review_on: p.review_on,
    limits: p.settings?.limits || null, files: p.files.filter((f) => !f.taken_back).length, review_due: !!p.review_on && p.review_on <= today, differs: differences(p.settings, now),
  };
}

/**
 * The settings that every count of the limits is judged by. Where the policy of the
 * Board is stricter than Settings, the policy counts: a number that somebody
 * changed in Settings must not turn a broken limit into "Within".
 */
function judgedBy(settings, policy) {
  const by = {}, limits = { ...settings.limits };
  for (const k of Object.keys(limits)) if (typeof policy?.limits?.[k] === 'number' && policy.limits[k] < limits[k] - 1e-9) { by[k] = limits[k]; limits[k] = policy.limits[k]; }
  return Object.keys(by).length ? { ...settings, limits, by_policy: by } : settings;
}
/** The same, from the rows of the tracker, which carry the policy. */
const judgedRows = (settings, rows) => judgedBy(settings, rows.find((r) => (r.gap_key || r.key) === 'policy')?.policy);

const end = (t) => String(t).trim().replace(/\.+$/, '');
/** What the record shows for the requirement "policy". `p` is null when none is on record. */
function policyEvidence(p) {
  const point = (text) => ({ text, models: [] });
  if (!p) return { lines: [], open: [point('No policy that the Board approved is on record')] };
  return {
    proves: p.files > 0,
    lines: [
      `Policy version ${end(p.version)}, approved on ${day(p.approved_on)} by ${end(p.approved_by)}. Minute: ${end(p.minute_no)}.`,
      p.files ? `${p.files === 1 ? '1 file' : `${p.files} files`} attached.` : 'The signed policy is not attached.',
      p.review_on ? `Next review: ${day(p.review_on)}.` : 'No review date is set.',
    ],
    open: [...(p.review_due ? [point(`The policy was due for review on ${day(p.review_on)}`)] : []), ...p.differs.map((t) => point(end(t)))],
  };
}

module.exports = { judgedBy, judgedRows, differences, inForce, policyEvidence };
