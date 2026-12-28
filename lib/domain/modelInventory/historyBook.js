'use strict';
// lib/domain/modelInventory/historyBook.js — every line of history between two
// days, for all models at once, as an Excel file for an auditor.

const XLSX = require('xlsx');
const C = require('./catalog');

const KIND = {
  added: 'Added', edited: 'Record changed', deleted: 'Deleted', scored: 'Scored', imported: 'Imported', validated: 'Validation', reported: 'Validation reported', finding: 'Finding', finding_edited: 'Finding changed', finding_status: 'Finding closed or opened',
  change: 'Change', check: 'Performance check', fairness: 'Equal treatment', challenge: 'Second score', overrides: 'Decisions against it', incident: 'Incident', incident_step: 'Step on an incident', problem: 'Problem reported', problem_answer: 'Answer to a problem', staff_page: 'Page for users', drill: 'Switch-off drill', switch_test: 'Switch-off test',
  proof: 'Proof file', claim: 'Detail behind a yes', kind_check: 'Model or rule', go_live: 'Going live', handed_over: 'Handed over', gap: 'RBI requirement', settings: 'Settings', policy: 'Board policy', limit_decision: 'Decision on a limit', team: 'Team', exported: 'List downloaded', report: 'Board report', evidence_report: 'Evidence report',
  handover: 'Copy of everything', gateway: 'Routing', deep_test: 'Deep test', scorecard: 'Approved points table',
};
const LABEL = { by: 'By', why: 'Why', did: 'What', step: 'Step', now: 'Now', was: 'Before', on: 'On', to: 'To', from: 'From', file: 'File', sha256: 'Fingerprint', title: 'Title', severity: 'Severity', claim: 'About', said: 'Written down', gap_key: 'Requirement', about: 'About', state: 'Result', label: 'Name' };
const SKIP = new Set(['signature', 'proof_id', 'finding_id', 'incident_id', 'validation_id', 'change_id', 'check_id']);
const words = (k) => LABEL[k] || (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, ' ');
const show = (v) => (v === null || v === undefined || v === '' ? 'nothing' : Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${words(k)}: ${show(x)}`).join(', ') : v === true ? 'yes' : v === false ? 'no' : String(v));
/** The detail of one line as sentences. `changes` holds [before, after] for each field. */
function inWords(detail, names = new Map()) {
  const out = [];
  for (const [k, v] of Object.entries(detail || {})) {
    if (SKIP.has(k) || v === null || v === undefined || v === '') continue;
    if ((k === 'changes' || k === 'fields') && typeof v === 'object' && !Array.isArray(v)) { for (const [f, pair] of Object.entries(v)) {
      if (Array.isArray(pair)) out.push(`${names.get(f) || words(f)}: ${show(pair[0])} became ${show(pair[1])}`);
      else if (pair && typeof pair === 'object') for (const [x, y] of Object.entries(pair)) if (Array.isArray(y)) out.push(`${C.GAPS.find((g) => g.key === f)?.paragraph ? `Paragraph ${C.GAPS.find((g) => g.key === f).paragraph}` : words(f)}, ${words(x).toLowerCase()}: ${show(y[0])} became ${show(y[1])}`);
    } continue; }
    out.push(`${words(k)}: ${show(v)}`);
  }
  return out.join('. ');
}

const CELL = 32000, cut = (v) => (typeof v === 'string' && v.length > CELL ? `${v.slice(0, CELL)}…` : v ?? '');
/** rows: { at, kind, model_ref, name, detail, account_email, seq, hash } in time order. → Buffer */
function historyWorkbook({ organisation, from, to, exported, by, seal, rows, names, cutOff = 0 }) {
  const wb = XLSX.utils.book_new();
  const add = (name, list, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(list.map((r) => r.map(cut)));
    if (name !== 'About' && list.length > 1) ws['!autofilter'] = { ref: ws['!ref'] };
    ws['!cols'] = widths.map((wch) => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('About', [
    ['History of the model inventory', organisation], ['From', from], ['Up to and including', to], ['Exported', `${exported}, India time`], ['Exported from the account', by || 'not known'], ['Lines', rows.length],
    ...(cutOff ? [['Not here', `${cutOff} more lines. Choose fewer days.`]] : []), ...(seal ? [['Seal of the record when exported', `line ${seal.entries}, ${seal.hash}`]] : []), [],
    ['What this shows', 'Each line as Halvor wrote it down, for all models, deleted ones too. Halvor only adds lines. "Line in the chain" and its fingerprint are the ones that the record check goes by.'],
    ['Not here', 'Tier decisions and switch-offs are on their own sheets of "The inventory on a date". Sign-ins are under Team and security.'],
  ], [34, 110]);
  add('History', [['Date', 'Time', 'Model ID', 'Model', 'What', 'In words', 'Sign-in', 'Line in the chain', 'Its fingerprint'],
    ...rows.map((r) => [r.at.slice(0, 10), r.at.slice(11), r.model_ref || '', r.name || 'Whole company', KIND[r.kind] || words(r.kind), inWords(r.detail, names), r.account_email || '', r.seq ?? '', r.hash || ''])], [12, 10, 12, 30, 22, 90, 30, 10, 66]);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { historyWorkbook, inWords };
