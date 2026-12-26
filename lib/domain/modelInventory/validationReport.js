'use strict';
// lib/domain/modelInventory/validationReport.js — one validation as a PDF: the
// recorded facts, the sections people wrote or accepted, and the findings.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');

/** Pieces short enough to break across pages. */
function pieces(body) {
  return body.split(/\n+/).map((p) => p.trim()).filter(Boolean).flatMap((p) => {
    const out = [];
    let rest = p;
    while (rest.length > 1200) { const cut = Math.max(rest.lastIndexOf('. ', 1200) + 1, rest.lastIndexOf(' ', 1200), 0) || 1200; out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim(); }
    return rest ? [...out, rest] : out;
  });
}

/** data: { organisation, today, model, validation, sections: [{ title, body, written_by, on, ai }], findings, check, preparedBy } */
function validationReport({ organisation, today, model, validation: v, sections, findings, check, preparedBy }) {
  const { at, write, para, h2, table, finish } = openPdf({ title: `Validation report, ${model.name}`, organisation });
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
    { h: 'Finding', w: 4, get: (f) => f.title }, { h: 'Severity', w: 1.2, get: (f) => f.severity, color: (f) => (f.severity === 'High' ? BAD : INK) }, { h: 'Owner', w: 1.8, get: (f) => f.owner || 'Not named', color: (f) => (f.owner ? INK : BAD) },
    { h: 'Due', w: 1.4, get: (f) => day(f.due_on) || 'Not set', color: (f) => (f.due_on ? INK : BAD) }, { h: 'Now', w: 2, get: (f) => (f.status === 'Open' ? 'Open' : `${f.status} ${day(f.closed_on)}`) },
  ], findings, 'None recorded.');
  if (check) {
    h2(v.reported_on ? 'Performance check when it was reported' : 'Latest performance check', `${check.label}, data up to ${day(check.data_to)}. Result: ${check.state === 'Over' ? 'outside its limits' : check.state === 'Watch' ? 'watch' : 'within its limits'}.`);
    const f = (x) => (x === null || x === undefined ? 'Not worked out' : x.toFixed(2));
    table([{ h: 'Rows', w: 1, get: (r) => r.rows }, { h: 'PSI', w: 1, get: (r) => f(r.psi) }, { h: 'Gini', w: 1, get: (r) => f(r.gini) }, { h: 'KS', w: 1, get: (r) => f(r.ks) }], [check.result]);
  }
  para('Halvor holds this record. The validator, not Halvor, validated the model.', { size: 8.5, color: SOFT });
  return finish(`${organisation}. ${model.model_ref}, validation of ${day(v.finished_on)}. Printed ${day(today)}${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

module.exports = { validationReport };
