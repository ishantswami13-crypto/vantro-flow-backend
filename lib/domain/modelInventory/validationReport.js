'use strict';
// lib/domain/modelInventory/validationReport.js — one validation as a PDF: the
// recorded facts, the sections people wrote or accepted, the findings, the test
// runs that belong to it with their numbers, and the files attached to it.

const { openPdf, day, signed, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');

/** Pieces short enough to break across pages. */
function pieces(body) {
  return body.split(/\n+/).map((p) => p.trim()).filter(Boolean).flatMap((p) => {
    const out = [];
    let rest = p;
    while (rest.length > 1200) { const cut = Math.max(rest.lastIndexOf('. ', 1200) + 1, rest.lastIndexOf(' ', 1200), 0) || 1200; out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim(); }
    return rest ? [...out, rest] : out;
  });
}

/** data: { organisation, today, model, validation, sections: [{ title, body, written_by, on, ai }], findings, loose, runs, files, check, preparedBy } */
function validationReport({ organisation, today, model, validation: v, sections, findings, loose = [], runs = [], files = [], check, preparedBy }) {
  const { at, write, room, para, h2, table, finish } = openPdf({ title: `Validation report, ${model.name}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Validation report', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`${model.name} (${model.model_ref})`, { size: 12, after: 16 });
  table([{ h: 'Recorded', w: 2, get: (r) => r[0] }, { h: '', w: 5, get: (r) => r[1], color: (r) => (r[2] ? BAD : INK) }], [
    ['Outcome', v.outcome, v.outcome === 'Not fit for use'], ['Finished on', day(v.finished_on)], ['Why it was validated', v.reason], ['Version', v.version || 'Not recorded', !v.version],
    ['Validator', `${v.validator}${v.independent ? ', independent of those who build, own and use the model' : ''}`], ...(v.independent ? [] : [['Independence', 'The validator is not independent', true]]),
    ['Risk tier today', model.tier + (model.tier_approved ? '' : ', not approved')], ['Reported to a committee', v.reported_on ? `${v.reported_to}, ${day(v.reported_on)}${v.reported_account ? `. Recorded from the sign-in ${v.reported_account}` : ''}` : 'Not yet', !v.reported_on], ['Evidence', v.evidence || 'Not recorded', !v.evidence],
  ]);
  h2('Summary by the validator');
  for (const p of pieces(v.summary)) para(p);
  for (const s of sections) {
    h2(s.title);
    for (const p of pieces(s.body)) para(p);
    para(`${s.ai ? `First drafted by a local AI model (${s.ai}), then checked and accepted by` : 'Written by'} ${s.written_by}, ${day(s.on)}${s.account_email ? `, from the sign-in ${s.account_email}` : ''}.`, { size: 8, color: SOFT });
    if (s.late) para(`${s.late === 'changed' ? 'This section was changed' : 'This section was added'} after the validation was reported, so the committee may not have seen this text.`, { size: 8.5, color: BAD });
  }
  h2('Findings from this validation');
  table([
    { h: 'Finding', w: 3.6, get: (f) => `${f.title}${f.source === 'Validation' ? '' : `\nFrom: ${f.source}, ${day(f.raised_on)}`}` }, { h: 'Severity', w: 1, get: (f) => f.severity, color: (f) => (f.severity === 'High' ? BAD : INK) }, { h: 'Owner', w: 1.6, get: (f) => f.owner || 'Not named', color: (f) => (f.owner ? INK : BAD) },
    { h: 'Due', w: 1.4, get: (f) => day(f.due_on) || 'Not set', color: (f) => (f.due_on ? INK : BAD) }, { h: 'Now', w: 2.6, get: (f) => (f.status === 'Open' ? 'Open' : `${f.status} on ${day(f.closed_on)}, by ${f.closed_by}. ${f.closing_note || ''}`) },
  ], findings, 'None recorded.');
  if (loose.length) {
    para('Other open findings on this model, not recorded as part of any validation:', { color: BAD, after: 4 });
    for (const f of loose) para(`${f.severity}: ${f.title}. ${f.source}, ${day(f.raised_on)}.`, { size: 9, after: 3 });
  }
  if (runs.length) {
    h2('Workpaper', 'The test runs that the validator tied to this validation. The numbers come from the record.');
    for (const r of runs) {
      room(110);
      para(r.title, { f: 'bold', size: 10, after: 2 });
      para(`Result: ${r.state}.`, { size: 9, color: r.bad ? BAD : INK, after: 2 });
      para([r.data_to && `Data up to ${day(r.data_to)}.`, r.by && `${r.kind === 'switch' ? 'Tested' : 'Run'} by ${r.by}.`, r.on && `Recorded on ${day(r.on)}${r.account_email ? `, from the sign-in ${r.account_email}` : ''}.`].filter(Boolean).join(' '), { size: 8.5, color: SOFT, after: 6 });
      table(r.head.map((h, i) => ({ h, w: i ? 1 : 1.4, get: (row) => row[i] })), r.rows, 'No numbers on record.');
      for (const t of r.notes) para(t, { size: 9, after: 4 });
      if (r.sha256) para(`Fingerprint of the file that was tested (SHA-256): ${r.sha256}`, { size: 7.5, color: SOFT, after: 14 });
    }
  }
  h2('Attached files');
  table([
    { h: 'File, and its fingerprint (SHA-256)', w: 4.6, get: (f) => `${f.file_name}\n${f.sha256}` }, { h: 'Attached to', w: 1.9, get: (f) => f.about },
    { h: 'Added by', w: 2.1, get: (f) => signed(f.added_by, f.account_email) }, { h: 'When', w: 1.2, get: (f) => `${day(f.on)}${f.late ? ', after it was reported' : ''}`, color: (f) => (f.late ? BAD : INK) },
  ], files, 'None.');
  if (check && !runs.some((r) => r.kind === 'check')) {
    h2(v.reported_on ? 'Performance check when it was reported' : 'Latest performance check', `${check.label}, data up to ${day(check.data_to)}. Result: ${check.state === 'Over' ? 'outside its limits' : check.state === 'Watch' ? 'watch' : 'within its limits'}.`);
    const f = (x) => (x === null || x === undefined ? 'Not worked out' : x.toFixed(2));
    table([{ h: 'Rows', w: 1, get: (r) => r.rows }, { h: 'PSI', w: 1, get: (r) => f(r.psi) }, { h: 'Gini', w: 1, get: (r) => f(r.gini) }, { h: 'KS', w: 1, get: (r) => f(r.ks) }], [check.result]);
  }
  para('Halvor holds this record. The validator, not Halvor, validated the model.', { size: 8.5, color: SOFT });
  return finish(`${organisation}. ${model.model_ref}, validation of ${day(v.finished_on)}. Printed ${day(today)}${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

module.exports = { validationReport };
