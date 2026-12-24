'use strict';
// lib/domain/modelInventory/exportAsOf.js — the inventory on one date, as an
// Excel file for an auditor or a supervisor.

const XLSX = require('xlsx');
const { FIELDS } = require('./catalog');

const CELL = 32000; // Excel holds 32,767 characters in a cell.
const cut = (v) => (typeof v === 'string' && v.length > CELL ? `${v.slice(0, CELL)}…` : v ?? '');

/** { organisation, date, today, models, decisions } → Buffer */
function asOfWorkbook({ organisation, date, today, models, decisions }) {
  const wb = XLSX.utils.book_new();
  const add = (name, rows, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map(cut)));
    ws['!cols'] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('About', [
    ['Model inventory', organisation], ['As it stood at the end of', date], ['Exported on', today], ['Entries', models.length], [],
    ['What this shows', 'What had been recorded in Halvor by the end of that day, in India time. Something that happened earlier but was typed in later is not here.'],
    ['Tiers and due dates', 'Worked out with the settings that applied on that date.'],
  ], [28, 90]);
  const heads = [...FIELDS.map((f) => f.heading), 'Risk tier', 'Tier approved?', 'Tier decided by', 'Tier decided on', 'Score', 'Next validation', 'Next switch-off test', 'Tier review due', 'Switched off?', 'Missing fields', 'Points to fix'];
  add('Inventory', [heads, ...models.map((m) => [
    ...FIELDS.map((f) => m[f.key]), m.tier, m.tier === 'Not needed' ? 'Not needed' : m.tier_approved ? 'Yes' : 'No', m.decision?.decided_by, m.decision?.decided_on, m.calc?.score,
    m.next_validation_on, m.next_switch_test_on, m.tier_review_due, m.switch ? (m.switch.confirmed ? 'Yes, confirmed' : 'Yes, not confirmed') : 'No', m.missing.join('; '), m.attention.join('; '),
  ])], heads.map((h) => Math.min(40, Math.max(14, h.length + 2))));
  add('Tier decisions', [['Model ID', 'Model name', 'Decided on', 'Decision', 'Score', 'Tier from the score', 'Tier decided', 'Decided by', 'Why', 'Signed in as'],
    ...decisions.map((d) => [d.model_ref, d.name, d.decided_on, d.action, d.score, d.calc_tier, d.tier_after, d.decided_by, d.reason, d.account_email])], [12, 30, 12, 12, 8, 18, 14, 24, 60, 30]);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { asOfWorkbook };
