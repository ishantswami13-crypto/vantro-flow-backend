'use strict';
// lib/domain/modelInventory/importReceipt.js — what one saved import did: added,
// changed with before and after, and everything that was left out and why. Kept
// in mi_imports, whose lines nobody can change, and offered as a CSV. Pure functions.

const { FIELDS } = require('./ownList');

const LABEL = { ...Object.fromEntries(FIELDS.map((f) => [f.key, f.label])), scores: 'Risk score' };
const at = (r) => ({ line: r.line, ...(r.sheet && { sheet: r.sheet }), model_ref: r.model_ref, name: r.name });

/** The preview that was saved → { counts, detail } for mi_imports. */
function receipt(p, { read_as }) {
  const changed = p.rows.filter((r) => r.action === 'update').map((r) => ({ ...at(r), changes: { ...r.was, ...(r.scored && { scores: [r.old_points, r.points] }) } }));
  const warnings = p.rows.flatMap((r) => r.warnings.map((text) => ({ ...at(r), text })));
  return {
    counts: { ...p.counts, warnings: warnings.length, missing: p.missing.length, gaps: p.gaps, tests: p.tests },
    detail: {
      added: p.rows.filter((r) => r.action === 'new').map((r) => ({ ...at(r), ...(r.waits && { waits: true }), ...(r.claimed && { claimed_tier: r.claimed }) })),
      ...(p.answered?.length && { answered: p.answered }), ...(p.looks?.length && { looks: p.looks.map((l) => ({ line: l.line, ...(l.sheet && { sheet: l.sheet }), model_ref: l.model_ref, name: l.name, same: l.like.find((x) => x.id === l.said) || null, like: l.like[0] })) }), changed, left_out: p.skipped, warnings, missing: p.missing, unread: p.unread, read_as, notes: p.notes, settings: p.settings,
    },
  };
}

/** A cell that starts with = + - or @ would run as a formula in Excel. */
const safe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
const cell = (v) => { const s = safe(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const points = (v) => (Array.isArray(v) ? v.join(' ') : v);

/** The receipt as CSV text, with the mark that lets Excel read every script. */
function asCsv(detail) {
  const rows = [['What', 'Sheet', 'Row', 'Model ID', 'Model name', 'Field', 'Before', 'After', 'Note']];
  const add = (what, r, field = '', was = '', now = '', note = '') => rows.push([what, r.sheet, r.line, r.model_ref, r.name, field, was, now, note]);
  for (const r of detail.added) add('Added', r, r.claimed_tier && LABEL.claimed_tier, '', r.claimed_tier, r.waits ? 'Live in the file. Saved as To confirm until an Approver decides.' : '');
  for (const r of detail.answered || []) for (const [k, v] of Object.entries(r.set)) add('Answered on the screen', r, LABEL[k] || k, '', v, 'Not in the file. Chosen by the person who imported it.');
  for (const r of detail.looks || []) add('Answered on the screen', r, 'Same as an entry here', '', r.same ? `Yes: ${r.same.model_ref}, ${r.same.name}` : 'No, a new entry', r.same ? r.same.because : `It looked like ${r.like.model_ref}, ${r.like.name}.`);
  for (const r of detail.changed) for (const [k, [was, now]] of Object.entries(r.changes)) add('Changed', r, LABEL[k] || k, points(was), points(now));
  for (const r of detail.left_out) add('Row left out', r, '', '', '', r.reason);
  for (const r of detail.warnings) add('Cell to check', r, '', '', '', r.text);
  for (const r of detail.missing) add('Not in this file', r, '', '', '', 'Nothing happened to it.');
  for (const h of detail.unread) add('Column not read', {}, h);
  for (const [h, f] of detail.read_as) add('Column read as', {}, h, '', f);
  for (const n of detail.notes) add('Note', {}, '', '', '', n);
  if (detail.settings) add('Note', {}, '', '', '', 'The settings were replaced by those in the file.');
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

module.exports = { receipt, asCsv, safe };
