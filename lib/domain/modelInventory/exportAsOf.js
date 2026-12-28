'use strict';
// lib/domain/modelInventory/exportAsOf.js — the inventory on one date, as an
// Excel file for an auditor or a supervisor.

const XLSX = require('xlsx');
const { FIELDS } = require('./catalog');

const CELL = 32000; // Excel holds 32,767 characters in a cell.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A day as Excel's own number for it, so that a column of dates can be sorted and filtered. */
const serial = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 864e5);
const cut = (v) => (typeof v === 'string' && v.length > CELL ? `${v.slice(0, CELL)}…` : v ?? '');

const yn = (v) => (v === true ? 'Yes' : v === false ? 'No' : 'Not recorded');

/** { organisation, date, today, models, decisions, approvals, switchTests } → Buffer */
function asOfWorkbook({ organisation, date, today, at = null, switchOffs = [], requirements = [], limitDecisions = [], by = null, seal = null, limits = [], models, decisions, approvals = [], switchTests = [] }) {
  const wb = XLSX.utils.book_new();
  const add = (name, rows, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map(cut)));
    if (name !== 'About') {
      for (const [at, c] of Object.entries(ws)) if (!at.startsWith('!') && c.t === 's' && DAY.test(c.v)) ws[at] = { t: 'n', v: serial(c.v), z: 'dd-mmm-yyyy' };
      if (rows.length > 1) ws['!autofilter'] = { ref: ws['!ref'] };
    }
    ws['!cols'] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('About', [
    ['Model inventory', organisation], ['As it stood at the end of', date], ['Exported on', at ? `${today}, ${at} India time` : today], ['Exported from the account', by || 'not known'], ...(seal ? [['Seal of the record when exported', `line ${seal.entries}, ${seal.hash}`]] : []), ['Entries', models.length], [],
    ['What this shows', 'What had been recorded in Halvor by the end of that day, in India time. Something that happened earlier but was typed in later is not here.'],
    ['Tiers and due dates', 'Worked out with the settings that applied on that date.'],
  ], [28, 90]);
  const heads = [...FIELDS.map((f) => f.heading), 'Tier in your own list', 'Risk tier', 'Tier approved?', 'Tier decided by', 'Tier decided on', 'Score', 'Next validation', 'Next switch-off test', 'Tier review due', 'Switched off?', 'Missing fields', 'Points to fix'];
  add('Inventory', [heads, ...models.map((m) => [
    ...FIELDS.map((f) => m[f.key]), m.claimed_tier, m.tier, m.tier === 'Not needed' ? 'Not needed' : m.tier_approved ? 'Yes' : 'No', m.decision?.decided_by, m.decision?.decided_on, m.calc?.score,
    m.next_validation_on, m.next_switch_test_on, m.tier_review_due, m.switch ? (m.switch.confirmed ? 'Yes, confirmed' : 'Yes, not confirmed') : 'No', m.missing.join('; '), m.attention.join('; '),
  ])], heads.map((h) => Math.min(40, Math.max(14, h.length + 2))));
  if (limits.length) add('Limits', [['Limit', 'Models', 'Out of', 'Share now', 'Limit then', 'Position'], ...limits.map((x) => [x.name, x.count, x.of, `${Math.round(x.now * 1000) / 10}%`, `${Math.round(x.limit * 1000) / 10}%`, x.over ? 'Over the limit' : 'Within the limit'])], [54, 10, 10, 12, 12, 18]);
  add('Tier decisions', [['Model ID', 'Model name', 'Decided on', 'Decision', 'Score', 'Tier from the score', 'Tier decided', 'Decided by', 'Why', 'Signed in as'],
    ...decisions.map((d) => [d.model_ref, d.name, d.decided_on, d.action, d.score, d.calc_tier, d.tier_after, d.decided_by, d.reason, d.account_email])], [12, 30, 12, 12, 8, 18, 14, 24, 60, 30]);
  const of = (key, get) => models.flatMap((m) => (m.life?.[key] || []).map((x) => [m.model_ref, m.name, ...get(x)]));
  add('Going live', [['Model ID', 'Model name', 'Step', 'On', 'To run as', 'Until', 'By', 'Why', 'Still open then', 'Signed in as'],
    ...approvals.map((a) => [a.model_ref, a.name, a.step, a.on, a.to_status, a.ends_on, a.done_by, a.reason, (Array.isArray(a.still_open) ? a.still_open : []).map((x) => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean).join('; '), a.account_email])], [12, 30, 12, 12, 20, 12, 24, 60, 50, 30]);
  add('Switch-off tests', [['Model ID', 'Model name', 'Tested on', 'How', 'Did it stop?', 'Nothing still calls it?', 'Did the fallback work?', 'Minutes to stop', 'Tested by', 'Result', 'Notes'],
    ...switchTests.map((t) => [t.model_ref, t.name, t.tested_on, t.how, yn(t.stopped), yn(t.nothing_calls), yn(t.fallback_worked), t.minutes_to_stop, t.tested_by, t.result, t.notes])], [12, 30, 12, 40, 12, 20, 20, 14, 24, 14, 50]);
  add('Validations', [['Model ID', 'Model name', 'Finished on', 'Why', 'Version', 'Validator', 'Independent?', 'Outcome', 'Reported on', 'Reported to', 'Summary', 'Evidence'],
    ...of('validations', (v) => [v.finished_on, v.reason, v.version, v.validator, v.independent ? 'Yes' : 'No', v.outcome, v.reported_on, v.reported_to, v.summary, v.evidence])], [12, 30, 12, 20, 12, 24, 14, 20, 12, 28, 60, 40]);
  add('Findings', [['Model ID', 'Model name', 'Finding', 'Severity', 'From', 'Raised on', 'Raised by', 'Owner', 'Due on', 'Status', 'Closed on', 'Closed by', 'Closing note', 'Details'],
    ...of('findings', (f) => [f.title, f.severity, f.source, f.raised_on, f.raised_by, f.owner, f.due_on, f.status, f.closed_on, f.closed_by, f.closing_note, f.detail])], [12, 30, 50, 10, 18, 12, 24, 24, 12, 14, 12, 24, 50, 50]);
  add('Changes', [['Model ID', 'Model name', 'Asked on', 'Asked by', 'Size', 'What', 'Why', 'Status', 'Decided on', 'Decided by', 'Reason', 'Made on', 'Made by', 'Version before', 'Version after'],
    ...of('changes', (c) => [c.asked_on, c.asked_by, c.size, c.what, c.why, c.status, c.decided_on, c.decided_by, c.decision_reason, c.made_on, c.made_by, c.version_before, c.version_after, c.already_on])], [12, 30, 12, 24, 8, 50, 50, 12, 12, 24, 40, 12, 24, 14, 14, 16]);
  add('Performance checks', [['Model ID', 'Model name', 'Sample', 'Data up to', 'Reference?', 'Rows', 'PSI', 'Gini', 'KS', 'Result', 'Run by'],
    ...of('checks', (c) => [c.label, c.data_to, c.is_reference ? 'Yes' : 'No', c.result.rows, c.result.psi, c.result.gini, c.result.ks, c.state, c.run_by])], [12, 30, 30, 12, 12, 10, 8, 8, 8, 12, 24]);
  // Every test, not only the newest.
  const tests = (kind, key, what, counted) => of(key, (x) => [kind, what(x), x.label, x.data_to, x.result.rows, x.state, x.result.reasons.join(' '), counted(x), x.run_by]);
  add('Other tests', [['Model ID', 'Model name', 'Test', 'Groups or second score', 'Sample', 'Data up to', 'Rows', 'Result', 'In words', 'Your limit', 'Run by'],
    ...tests('Equal treatment', 'fairness', (x) => x.attribute, (x) => Number(x.least_ratio)), ...tests('Second score', 'challenges', (x) => x.other, (x) => Number(x.least_gap)), ...tests('Decisions against the model', 'overrides', () => '', (x) => Number(x.most))], [12, 30, 26, 24, 26, 12, 10, 10, 70, 10, 24]);
  add('Incidents', [['Model ID', 'Model name', 'What happened', 'Kind', 'Severity', 'Happened on', 'Noticed on', 'Stopped on', 'Closed on', 'Customers affected', 'Reported by', 'Details', 'Cause', 'Put right', 'Complaint number', 'Answer due', 'Answered on', 'Loss in rupees', 'Came back', 'Kind of loss', 'Line in the risk register', 'Entered by mistake', 'Model version', 'From the insurer', 'Result for the customer', 'Ombudsman', 'Last answered on'],
    ...of('incidents', (i) => { const c = i.steps.find((s) => s.kind === 'Closed'); return [i.title, i.kind, i.severity, i.happened_on, i.noticed_on, i.stopped_on, i.closed_on, i.customers_now, i.reported_by, i.detail, c?.cause, c?.put_right, i.complaint_no, i.reply_due_on, i.answered_on, i.loss === null ? null : Number(i.loss), i.recovered === null ? null : Number(i.recovered), i.loss_type, i.risk_ref, i.mistake?.note, i.model_version, i.from_insurer === null ? null : Number(i.from_insurer), i.reply, i.ombudsman && [i.ombudsman.outcome, i.ombudsman.reference].filter(Boolean).join(', case '), i.last_answered_on]; })], [12, 30, 50, 20, 10, 12, 12, 12, 12, 18, 24, 50, 50, 50, 18, 12, 12, 14, 14, 30, 20, 40, 14, 14, 18, 30, 14]);
  add('Switch-offs', [['Model ID', 'Model name', 'What', 'On', 'Time', 'For a drill', 'By', 'Why', 'Signed in as'],
    ...switchOffs.map((s) => [s.model_ref, s.name, { off: 'Switched off', on: 'Switched on again', confirmed: 'Confirmed that it stopped' }[s.action] || s.action, s.on, s.at, s.drill ? 'Yes' : 'No', s.decided_by, s.reason, s.account_email])], [12, 30, 26, 12, 8, 10, 24, 60, 30]);
  if (limitDecisions.length) add('Decisions on limits', [['Limit', 'Decision', 'What is done, or why it is accepted', 'Who answers for it', 'By', 'Share then, %', 'Limit then, %', 'Decided by', 'On', 'Minute', 'Signed in as'],
    ...limitDecisions.map((d) => [limits.find((l) => l.key === d.limit_key)?.name || d.limit_key, d.decision, d.plan, d.owner, d.due_on, Math.round(d.was_now * 1000) / 10, Math.round(d.was_limit * 1000) / 10, d.decided_by, d.decided_on, d.minute_no, d.account_email])], [50, 22, 60, 24, 12, 12, 12, 24, 12, 16, 30]);
  add('Built on, and data', [['Model ID', 'Model name', 'Built on', 'Revision', 'Licence', 'Runs on the service of', 'Service that gets customer data', 'What is sent', 'Countries', 'Leaves India?', 'How long it is kept'],
    ...models.filter((m) => m.claims?.built_on || m.claims?.data_place).map((m) => { const b = m.claims.built_on?.detail || {}, d = m.claims.data_place?.detail || {}; return [m.model_ref, m.name, b.base, b.revision, b.licence, b.service, d.service, d.sent, d.countries, d.abroad, d.kept]; })], [12, 30, 40, 30, 30, 26, 26, 40, 24, 12, 30]);
  if (requirements.length) add('What was written per point', [['Paragraph', 'What the RBI asks', 'State that a person had set', 'Owner', 'Due', 'What was missing', 'Evidence written down'],
    ...requirements.map((g) => [g.paragraph, g.ask, g.status || 'Nothing written', g.owner, g.due_on, g.missing, g.evidence])], [12, 70, 22, 24, 12, 50, 50]);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { asOfWorkbook };
