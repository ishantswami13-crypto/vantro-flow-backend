'use strict';
// lib/domain/modelInventory/validationReport.js — one validation as a PDF or a
// Word file: the recorded facts, the sections people wrote or accepted, the
// findings, the test runs that belong to it with their numbers, and the files
// attached to it. Both are drawn from one list of parts, so they say the same.

const { openPdf, day, signed, INK, SOFT, BLOOD, BAD, L, W } = require('./pdfKit');
const { docx, el } = require('./docx');

/** Pieces short enough to break across pages. */
function pieces(body) {
  return body.split(/\n+/).map((p) => p.trim()).filter(Boolean).flatMap((p) => {
    const out = [];
    let rest = p;
    while (rest.length > 1200) { const cut = Math.max(rest.lastIndexOf('. ', 1200) + 1, rest.lastIndexOf(' ', 1200), 0) || 1200; out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim(); }
    return rest ? [...out, rest] : out;
  });
}

const LONG = 300;
/** What a reader would expect here and does not find. The first page says so. */
function unfinished({ validation: v, unwritten = [], findings, runs = [], runs_why: runsWhy = null, left_out: leftOut = [] }) {
  const open = findings.filter((f) => f.status === 'Open'), bare = open.filter((f) => !f.owner || !f.due_on).length;
  return [
    ...(unwritten.length ? [`No written commentary on: ${unwritten.join(', ')}.`] : []),
    ...(bare ? [`${bare} of ${open.length} open ${open.length === 1 ? 'finding' : 'findings'} ${bare === 1 ? 'has' : 'have'} no owner or no date.`] : []),
    ...(v.outcome === 'Fit with conditions' && !open.length && !findings.length ? ['The outcome has conditions, and none is written down.'] : []),
    ...(runs.some((r) => r.bad) && !findings.length ? [runsWhy ? 'A test found something, and no finding was raised. The reason is in the workpaper.' : 'A test found something, and this report has no finding and no reason for it.'] : []),
    ...(leftOut.length ? [`${leftOut.length === 1 ? 'One test' : `${leftOut.length} tests`} found something and ${leftOut.length === 1 ? 'is' : 'are'} not part of this validation: ${leftOut.slice(0, 6).join('; ')}${leftOut.length > 6 ? `; and ${leftOut.length - 6} more` : ''}.`] : []),
    ...(runs.some((r) => r.no_meaning) ? ['What counts as a bad loan was not written down for a test with outcomes, so nobody can repeat it.'] : []),
    ...(runs.length ? [] : ['No test run is tied to this validation.']),
  ];
}

/**
 * The report as a list of parts: { h2 }, { para, bad?, soft?, small? }, { table: { head, w, rows, empty } } and { gap }.
 * A cell is a text, or [text, true] where it is a problem.
 */
function parts(data) {
  const { model, validation: v, scorers = [], sections, findings, loose = [], runs = [], runs_why: runsWhy = null, files = [], check } = data, out = [];
  const h2 = (t, sub) => { out.push({ h2: t }); if (sub) out.push({ para: sub, soft: true }); }, para = (t, o = {}) => out.push({ para: t, ...o }), table = (head, w, rows, empty) => out.push({ table: { head, w, rows, empty } });
  const lacks = unfinished(data);
  if (lacks.length) { h2('What this report does not hold yet'); lacks.forEach((t) => para(t, { bad: true })); }
  table(['Recorded', ''], [2, 5], [
    ['Outcome', [v.outcome, v.outcome === 'Not fit for use']], ['Finished on', day(v.finished_on)], ['Why it was validated', v.reason], ['Version', [v.version || 'Not recorded', !v.version]],
    ['Validator', `${v.validator}${v.independent ? ', independent of those who build, own and use the model' : ''}`], ...(v.independent ? [] : [['Independence', ['The validator is not independent', true]]]),
    ['Written down from the sign-in', [`${v.account_email || 'Not on record'}${v.account_email && scorers.includes(v.account_email) ? '. The same sign-in scored the risk of this model' : ''}`, !v.account_email || scorers.includes(v.account_email)]],
    ['Risk tier today', [model.tier + (model.tier_approved || model.tier === 'Not scored' ? '' : ', not approved'), model.tier === 'Not scored']],
    ['Reported to a committee', [v.reported_on ? `${v.reported_to}, ${day(v.reported_on)}${v.reported_account ? `. Recorded from the sign-in ${v.reported_account}` : ''}` : 'Not yet', !v.reported_on]], ['Evidence', [v.evidence || 'Not recorded', !v.evidence]],
  ]);
  if (runs.length) {
    h2('The tests at a glance', 'The numbers behind each one are in the workpaper.');
    table(['Test', 'Result', 'What came out', 'Compared with', 'Limit', 'How sure'], [2.2, 1.3, 2.2, 1.8, 1.4, 1.9], runs.map((r) => [`${r.title}${r.data_to ? `\nData up to ${day(r.data_to)}` : ''}`, [r.state, r.bad], ...r.brief]));
  }
  h2('Summary by the validator');
  for (const p of pieces(v.summary)) para(p);
  for (const s of sections) {
    h2(s.title);
    for (const p of pieces(s.body)) para(p);
    para(`${s.ai ? `First drafted by a local AI model (${s.ai}), then checked and accepted by` : 'Written by'} ${s.written_by}, ${day(s.on)}${s.account_email ? `, from the sign-in ${s.account_email}` : ''}.`, { soft: true });
    if (s.late) para(`${s.late === 'changed' ? 'This section was changed' : 'This section was added'} after the validation was reported, so the committee may not have seen this text.`, { bad: true });
  }
  const conditional = v.outcome === 'Fit with conditions';
  h2(conditional ? 'Conditions: the findings from this validation' : 'Findings from this validation', conditional ? 'The model is fit for use only while these are put right by the dates given.' : null);
  table(['Finding', 'Severity', 'Owner', 'Due', 'Now'], [3.6, 1, 1.6, 1.4, 2.6], findings.map((f) => [`${f.title}${f.detail ? `\n${f.detail.length > LONG ? 'The full text is below.' : f.detail}` : ''}${f.source === 'Validation' ? '' : `\nFrom: ${f.source}, ${day(f.raised_on)}`}`,
    [f.severity, f.severity === 'High'], [f.owner || 'Not named', !f.owner], [day(f.due_on) || 'Not set', !f.due_on], f.status === 'Open' ? 'Open' : `${f.status} on ${day(f.closed_on)}, by ${f.closed_by}. ${f.closing_note || ''}`]), 'None recorded.');
  // A condition that is cut short binds nobody, so the long ones are printed in full.
  for (const f of findings) if (f.detail && f.detail.length > LONG) { out.push({ lead: f.title }); for (const p of pieces(f.detail)) para(p); }
  if (loose.length) {
    para('Other open findings on this model, not recorded as part of any validation:', { bad: true });
    for (const f of loose) para(`${f.severity}: ${f.title}. ${f.source}, ${day(f.raised_on)}.`);
  }
  if (runs.length) {
    h2('Workpaper', 'The test runs that the validator tied to this validation. The numbers come from the record.');
    if (runsWhy) para(`What the validator says about the tests that found something: ${runsWhy}`, { strong: true });
    for (const r of runs) {
      out.push({ lead: r.title });
      para(`Result: ${r.state}.`, { bad: r.bad });
      para([r.data_to && `Data up to ${day(r.data_to)}.`, r.by && `${r.kind === 'switch' ? 'Tested' : 'Run'} by ${r.by}.`, r.on && `Recorded on ${day(r.on)}${r.account_email ? `, from the sign-in ${r.account_email}` : ''}.`].filter(Boolean).join(' '), { soft: true });
      table(r.head, r.head.map((_, i) => (i ? 1 : 1.4)), r.rows, 'No numbers on record.');
      for (const t of r.more || []) { para(t.title, { strong: true }); table(t.head, t.head.map((_, i) => (i ? 1 : 1.7)), t.rows, 'No numbers on record.'); }
      for (const t of r.notes) para(t);
      if (r.sha256) para(`Fingerprint of the file that was tested (SHA-256): ${r.sha256}`, { soft: true });
    }
  }
  h2('Attached files');
  table(['File, and its fingerprint (SHA-256)', 'Attached to', 'Added by', 'When'], [4.6, 1.9, 2.1, 1.2], files.map((f) => [`${f.file_name}\n${f.sha256}`, f.about, signed(f.added_by, f.account_email), [`${day(f.on)}${f.late ? ', after it was reported' : ''}`, f.late]]), 'None.');
  if (check && !runs.some((r) => r.kind === 'check')) {
    h2(v.reported_on ? 'Performance check when it was reported' : 'Latest performance check', `${check.label}, data up to ${day(check.data_to)}. Result: ${check.state === 'Over' ? 'outside its limits' : check.state === 'Watch' ? 'watch' : 'within its limits'}.`);
    const f = (x) => (x === null || x === undefined ? 'Not worked out' : x.toFixed(2)), r = check.result;
    table(['Rows', 'PSI', 'Gini', 'KS'], [1, 1, 1, 1], [[String(r.rows), f(r.psi), f(r.gini), f(r.ks)]]);
  }
  para('Halvor holds this record. The validator, not Halvor, validated the model.', { soft: true });
  return out;
}
const said = (c) => (Array.isArray(c) ? c[0] : c), wrong = (c) => Array.isArray(c) && !!c[1];

/** data: { organisation, today, model, validation, sections: [{ title, body, written_by, on, ai }], unwritten, findings, loose, runs, files, check, preparedBy } */
function validationReport(data) {
  const { organisation, today, model, validation: v, preparedBy } = data;
  const { doc, at, write, room, para, h2, table, finish } = openPdf({ title: `Validation report, ${model.name}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Validation report', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`${model.name} (${model.model_ref})`, { size: 12, after: 16 });
  for (const p of parts(data)) {
    if (p.h2) h2(p.h2);
    else if (p.lead) { room(110); at.y += 6; para(p.lead, { f: 'bold', size: 10, after: 2 }); }
    else if (p.para) para(p.para, p.soft ? { size: 8.5, color: SOFT, after: 6 } : { size: 9.5, f: p.strong ? 'bold' : 'sans', color: p.bad ? BAD : INK, after: 5 });
    else table(p.table.head.map((h, i) => ({ h, w: p.table.w[i], get: (r) => said(r[i]), color: (r) => (wrong(r[i]) ? BAD : INK) })), p.table.rows, p.table.empty);
  }
  // The name above is as typed. A signature is what stands behind it.
  // Says what is signed, so that a page with nothing but signatures cannot be put behind another report.
  room(140); at.y += 6;
  para('Signatures', { f: 'bold', size: 10, after: 2 });
  para(`For the validation of ${model.name} (${model.model_ref})${v.version ? `, version ${v.version}` : ''}, finished on ${day(v.finished_on)}: ${v.outcome.charAt(0).toLowerCase()}${v.outcome.slice(1)}.`, { size: 9.5, after: 3 });
  para('Attach the signed copy to this validation in Halvor. Until then the name above is only what somebody typed.', { size: 8.5, color: SOFT, after: 26 });
  for (const who of ['Validator', 'Received for the committee']) {
    const y = at.y;
    [[`${who}: name and position`, 0, 0.42], ['Signature', 0.46, 0.3], ['Date', 0.8, 0.2]].forEach(([t, x, w]) => { doc.moveTo(L + W * x, y).lineTo(L + W * (x + w), y).lineWidth(0.6).strokeColor(SOFT).stroke(); write(t, L + W * x, y + 4, { size: 8, color: SOFT, width: W * w }); });
    at.y += 38;
  }
  return finish(`${organisation}. ${model.model_ref}, validation of ${day(v.finished_on)}. Printed ${day(today)}${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

/** The same as a Word file, for a second person to comment on. Changes in it do not reach Halvor. */
function validationWord(data) {
  const { organisation, today, model, validation: v } = data;
  const body = parts(data).map((p) => (p.h2 ? el.h1(p.h2) : p.lead ? el.lead(p.lead) : p.para ? (p.soft ? el.soft(p.para) : el.text(p.para)) : p.table.rows.length ? el.table(p.table.head, p.table.rows.map((r) => r.map(said)), p.table.w) : el.text(p.table.empty)));
  return docx({ footer: `${organisation}. ${model.model_ref}, validation of ${day(v.finished_on)}. Copy made ${day(today)}.`, body: [
    el.title('Validation report'), el.text(`${model.name} (${model.model_ref}), ${organisation}`), el.soft(`A working copy of ${day(today)}, for comments. The record is in Halvor, and changes made here do not reach it.`), ...body,
  ] });
}

module.exports = { validationReport, validationWord, unfinished };
