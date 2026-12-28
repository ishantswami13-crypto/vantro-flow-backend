'use strict';
// lib/domain/modelInventory/lifecycle.js — what a model's validations,
// findings, changes and checks mean for it today. Pure functions.

const { settle } = require('./incidents');
const { inWords: fairInWords } = require('./fairness');

const REASONS = ['Before going live', 'Periodic', 'After a change', 'Something looked wrong'];
const OUTCOMES = ['Fit for use', 'Fit with conditions', 'Not fit for use'];
const SOURCES = ['Validation', 'Performance check', 'Audit', 'Incident', 'Near miss', 'Complaint'];
const SEVERITY = ['High', 'Medium', 'Low'];
const KINDS = { mi_validations: 'validations', mi_findings: 'findings', mi_changes: 'changes', mi_checks: 'checks', mi_fairness: 'fairness', mi_challenges: 'challenges', mi_overrides: 'overrides', mi_incidents: 'incidents' };
// Paragraph 32: findings go before the committee, or its delegate, within three months of finishing.
const REPORT_MONTHS = 3;

const empty = () => ({ validations: [], findings: [], changes: [], checks: [], fairness: [], challenges: [], overrides: [], incidents: [] });
const newest = (key) => (a, b) => String(b[key]).localeCompare(String(a[key])) || String(b.created_at).localeCompare(String(a.created_at));

/** Rows of { kind, model_id, row_data } → Map of model id to its lists, newest first. */
function group(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.model_id)) by.set(r.model_id, empty());
    const { user_id: _tenant, ...row } = r.row_data;
    by.get(r.model_id)[KINDS[r.kind]].push(row);
  }
  for (const l of by.values()) { l.validations.sort(newest('finished_on')); l.findings.sort(newest('raised_on')); l.changes.sort(newest('asked_on')); l.checks.sort(newest('data_to')); l.fairness.sort(newest('data_to')); l.challenges.sort(newest('data_to')); l.overrides.sort(newest('data_to')); l.incidents = l.incidents.map(settle).sort(newest('noticed_on')); }
  return by;
}

/** The newest test for each kind of group. A test of approvals alone says nothing about prices, so the newest one that compared prices stays beside it, for its prices only. */
const newestFairness = (l) => {
  const same = (a) => (x) => x.attribute.toLowerCase() === a.attribute.toLowerCase();
  return l.fairness.filter((f, i) => l.fairness.findIndex(same(f)) === i).flatMap((f) => {
    const p = !f.result.price?.tested && l.fairness.find((x) => same(f)(x) && x.result.price?.tested);
    return p ? [f, { ...p, state: p.result.price.state, prices_only: true }] : [f];
  });
};

/** The newest result for each second score, so that a weak one cannot take the place of a strong one. */
const newestChallenges = (l) => l.challenges.filter((x, i) => l.challenges.findIndex((y) => y.other.trim().toLowerCase() === x.other.trim().toLowerCase()) === i);

/** The newest test of each kind besides the performance check, in words for a report: { what, data_to, state, text }. */
const otherTests = (l) => [
  ...newestFairness(l).map((f) => ({ what: `${f.prices_only ? 'What each group pays' : 'Equal treatment'}, ${f.attribute}`, data_to: f.data_to, state: f.state, text: f.prices_only ? f.result.price.why.join(' ') : fairInWords(f) })),
  ...newestChallenges(l).map((x) => ({ what: `Against a second score, ${x.other}`, data_to: x.data_to, state: x.state, text: x.result.reasons.join(' ') })),
  ...l.overrides.slice(0, 1).map((x) => ({ what: 'Decisions against the model', data_to: x.data_to, state: x.state, text: x.result.reasons.join(' ') })),
];

const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, ' ').trim();
const sameName = (a, b) => !!plain(a) && plain(a) === plain(b);
/**
 * Why "independent" cannot be recorded for this validator, or null. `account` is
 * the sign-in recording it: { email, name }. `scoredFrom` is the sign-in, or the sign-ins, that
 * gave the model its scores.
 */
function notIndependent(m, validator, account, scoredFrom) {
  for (const [k, word] of [['owner', 'owner'], ['developer', 'developer']]) if (sameName(m[k], validator)) return `${validator} is the ${word} of this model, so this validation cannot be recorded as independent. Answer No, or name the person who really checked it.`;
  const mine = [account.email, account.name].filter(Boolean), role = ['owner', 'developer'].find((k) => mine.some((x) => sameName(m[k], x)));
  if (role) return `This sign-in belongs to the ${role} of the model, so it cannot record a validation as independent. Ask the validator to record it from their own sign-in, or answer No.`;
  if (account.email && [].concat(scoredFrom || []).some((x) => x && plain(x) === plain(account.email))) return 'This sign-in scored the model, so it cannot record a validation as independent. Ask the validator to record it from their own sign-in, or answer No.';
  return null;
}

/** The few facts the inventory needs from these lists. */
/** Another model or revision was put under it after the last validation, whatever the version says. */
function baseMoved(m) {
  const at = m.claims?.built_on?.changed_on, last = m.life?.validations?.[0]?.finished_on || m.last_validated_on;
  return !!at && !!last && last < at;
}
/** Whether the last validation covers the version in use. A small change that was approved and made does not ask for a new one. */
function coversVersion(m, v) {
  if (!v?.version || !m.version || v.version === m.version) return true;
  let at = m.version;
  for (const c of m.life.changes.filter((x) => x.status === 'Made').sort((a, b) => b.made_on.localeCompare(a.made_on) || String(b.created_at).localeCompare(String(a.created_at)))) {
    if (c.version_after !== at || c.size !== 'Small') return false;
    at = c.version_before;
    if (at === v.version) return true;
  }
  return false;
}

/** Days that a customer may wait for an answer to a complaint, before Halvor says so. A date given with the complaint counts instead. */
const REPLY_DAYS = 30;
/** The days that the lender promises in its own letter, where that is sooner. */
const replyDays = (m) => Math.min(Number(m?.claims?.reasons?.detail?.reply_days) || REPLY_DAYS, REPLY_DAYS);
const plusDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
function signals(l, model, today, addMonths) {
  const open = l.findings.filter((f) => f.status === 'Open');
  const last = l.validations[0] || null, incidents = l.incidents.filter((i) => i.state !== 'Mistake');
  const validated = [model.last_validated_on, last?.finished_on].filter((d) => d && d <= today).sort().pop() || null;
  const big = l.changes.filter((c) => c.status === 'Made' && c.size === 'Big').map((c) => c.made_on).sort().pop() || null;
  const check = l.checks.find((c) => !c.is_reference) || null;
  // The latest test of each kind of group counts.
  const fairness = newestFairness(l), rank = { Over: 0, Watch: 1, Within: 2 }, worst = [...newestChallenges(l)].sort((a, b) => rank[a.state] - rank[b.state])[0];
  const unreported = l.validations.filter((v) => !v.reported_on).map((v) => ({ id: v.id, finished_on: v.finished_on, due_on: addMonths(v.finished_on, REPORT_MONTHS) }));
  return {
    any: l.validations.length + l.findings.length > 0,
    open: open.length, overdue: open.filter((f) => f.due_on && f.due_on < today).length,
    findings: open.map((f) => ({ id: f.id, title: f.title, owner: f.owner, due_on: f.due_on, severity: f.severity })),
    unreported, lateReport: unreported.some((u) => u.due_on < today),
    outcome: last?.outcome || null,
    bigChangeOpen: big && (!validated || validated < big) ? big : null,
    // With no validation on record, only its date, a version that came after that date was not validated either.
    otherVersion: baseMoved({ ...model, life: l }) || (last ? !coversVersion({ ...model, life: l }, last) : !!model.last_validated_on && !!model.version_since && model.version_since > model.last_validated_on),
    waiting: l.changes.filter((c) => c.status === 'Asked').length,
    // Refused, it is still in place until somebody writes down that it was taken back.
    madeFirst: l.changes.filter((c) => c.already_on && ['Asked', 'Approved', 'Refused'].includes(c.status)).length,
    check: check ? { state: check.state, data_to: check.data_to, version: check.result.source?.version || null } : null,
    challenge: worst ? { other: worst.other, state: worst.state, data_to: worst.data_to } : null,
    overrides: l.overrides[0] ? { state: l.overrides[0].state, rate: l.overrides[0].result.rate, data_to: l.overrides[0].data_to } : null,
    incidents: incidents.filter((i) => i.state !== 'Closed').length,
    unanswered: incidents.filter((i) => i.kind === 'Customer complaint' && !i.answered_on && (i.reply_due_on || plusDays(i.noticed_on, replyDays(model))) < today).length,
    fairness: fairness.map((f) => ({ ...(f.prices_only && { prices_only: true }), attribute: f.attribute, state: f.state, data_to: f.data_to })),
  };
}

module.exports = { replyDays, baseMoved, REPLY_DAYS, plusDays, sameName, coversVersion, REASONS, OUTCOMES, SOURCES, SEVERITY, REPORT_MONTHS, notIndependent, group, signals, otherTests, empty };
