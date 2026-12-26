'use strict';
// lib/domain/modelInventory/proof.js — what stands behind an answer: the files,
// the detail behind a yes, and who let a model go live. Pure functions.

const { day } = require('./pdfKit');
const { todayIST, isLive, computeModel } = require('./logic');

// What a file can be about. The first four belong to one line of the record.
const LINES = { validation: 'mi_validations', finding: 'mi_findings', incident: 'mi_incidents', drill: 'mi_drills' };
const ABOUT = [...Object.keys(LINES), 'contract', 'notice', 'fallback', 'go_live', 'gap'];

const ZIP = (b) => b.subarray(0, 4).toString('latin1') === 'PK\x03\x04', OLE = (b) => b.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1', TEXT = (b) => !b.includes(0);
// Extension → type to serve it as, and what the first bytes must look like.
const FILES = {
  pdf: ['application/pdf', (b) => b.subarray(0, 1024).includes('%PDF-')],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ZIP], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ZIP],
  xls: ['application/vnd.ms-excel', OLE], msg: ['application/vnd.ms-outlook', OLE], eml: ['message/rfc822', TEXT], csv: ['text/csv', TEXT], txt: ['text/plain', TEXT],
  png: ['image/png', (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'], jpg: ['image/jpeg', (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff'],
};
FILES.jpeg = FILES.jpg;
/** What a person typed, closed with a full stop so that the next sentence can follow. */
const end = (t) => { const x = String(t || '').trim(); return !x || /[.!?]$/.test(x) ? x : `${x}.`; };
const MAX_FILE = 20 * 1024 * 1024, MAX_ALL = 500 * 1024 * 1024;

/** { type } to serve the file as, or { error }. The content must match the name. */
function fileType(name, bytes) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1]?.toLowerCase(), hit = Object.hasOwn(FILES, ext || '') ? FILES[ext] : null;
  if (!hit) return { error: 'Choose a PDF, Excel, Word, CSV or text file, an email (.eml or .msg) or a picture.' };
  if (!bytes.length) return { error: 'This file is empty.' };
  return hit[1](bytes) ? { type: hit[0] } : { error: `This is not a real .${ext} file. Open it, save it again and attach that copy.` };
}

// The detail behind each yes. `fills`: the fields of the record that follow from it.
// [key, label, kind, options] as in the spec reader of modelProof.js.
const CLAIMS = {
  contract: {
    name: 'Vendor contract',
    spec: [['contract', 'The contract and its date', 'short', { required: true }], ['documents', 'The clause on documents', 'short'], ['audit', 'The clause on audit rights', 'short'], ['exit', 'The clause on leaving', 'short']],
    fills: (d) => ({ vendor_contract: d.documents && d.audit && d.exit ? 'Yes' : 'No' }),
    whole: (d) => !!(d.documents && d.audit && d.exit),
    say: (d) => `${end(d.contract)} Documents: ${end(d.documents || 'no clause')} Audit: ${end(d.audit || 'no clause')} Exit: ${end(d.exit || 'no clause')}`,
  },
  notice: {
    name: 'What customers are told',
    spec: [['words', 'The words customers see', 'long', { required: true }], ['place', 'Where they see them', 'short', { required: true }], ['person', 'How they reach a person', 'long', { required: true }]],
    fills: () => ({ customer_facing: 'Yes', customers_told: 'Yes' }),
    whole: () => true,
    say: (d) => `"${d.words}" Shown: ${end(d.place)} To reach a person: ${end(d.person)}`,
  },
  fallback: {
    name: 'What takes over',
    spec: [['what', 'What takes over', 'long', { required: true }], ['run_by', 'Who runs it by hand', 'short', { required: true }], ['tried_on', 'The date it was last tried', 'date', { past: true }], ['went', 'How it went', 'long']],
    fills: (d) => ({ fallback: d.what }),
    whole: (d) => !!d.tried_on,
    say: (d) => `${end(d.what)} Run by hand by ${end(d.run_by)} ${d.tried_on ? `Last tried on ${day(d.tried_on)}${d.went ? `: ${end(d.went)}` : '.'}` : 'No date for the last try.'}`,
  },
};

/** The newest line of each claim, and whether it is complete. A passed switch-off drill also shows that the fallback was tried. */
const claimOf = (m, k) => m.claims?.[k] || null;
function backed(m, k) {
  const c = claimOf(m, k);
  return !!c && (CLAIMS[k].whole(c.detail) || (k === 'fallback' && !!m.last_switch_test_on));
}

/** Rows of mi_go_live for one model, in time order → what holds now. */
function goLive(rows) {
  let approval = null, ask = null, refused = null;
  for (const r of rows) {
    if (r.step === 'Asked') { ask = r; refused = null; }
    if (r.step === 'Approved') { approval = r; ask = null; refused = null; }
    if (r.step === 'Refused') { refused = r; ask = null; }
    if (r.step === 'Ended') { approval = null; ask = null; }
  }
  return { approval, ask, refused, any: rows.length > 0 };
}
/** What would still be open if this model were live today: shown to the person who approves, and kept with the approval. */
function openIfLive(m, to, settings, today) {
  const now = computeModel({ ...m, status: to, exception_ends_on: to === 'Live with exception' ? today : null }, { life: m.life, decision: m.decision, lastPass: m.last_switch_test_on, switched: m.switch, settings, today });
  return [...(now.tier === 'Not scored' ? ['Risk tier not scored'] : []), ...now.attention];
}

// ---- the proof behind one requirement ------------------------------------
const added = (at) => (at ? todayIST(new Date(at)) : null);
const filesOf = (m, about, ref) => (m.proofs || []).filter((p) => !p.taken_back && p.about === about && (!ref || p.ref_id === ref));
const item = (m, claim, by, x, files = []) => ({ model: { id: m.id, name: m.name, model_ref: m.model_ref }, claim, by: by || null, account: x.account_email || null, on: added(x.created_at), files });

const SAY = {
  tier: (m) => (m.decision ? [item(m, `${m.decision.tier_after} tier ${m.decision.action === 'Changed' ? 'chosen instead of the score' : 'approved'}: ${end(m.decision.reason)}`, m.decision.decided_by, m.decision)] : []),
  validations: (m) => m.life.validations.map((v) => item(m, `Validation finished on ${day(v.finished_on)}: ${v.outcome}.${v.independent ? '' : ' The validator was not independent.'}${v.reported_on ? ` Reported to ${v.reported_to} on ${day(v.reported_on)}.` : ''}`, v.validator, v, filesOf(m, 'validation', v.id))),
  findings: (m) => m.life.findings.map((f) => item(m, `Finding, ${f.severity}: ${f.title}. ${f.status}${f.status === 'Open' ? '' : ` on ${day(f.closed_on)}: ${end(f.closing_note)}`}`.trim(), f.closed_by || f.raised_by, f, filesOf(m, 'finding', f.id))),
  incidents: (keep) => (m) => m.life.incidents.filter(keep).map((i) => item(m, `${i.kind}, ${day(i.happened_on)}: ${i.title}. ${i.state === 'Closed' ? 'Closed with a cause.' : 'Not closed.'}`, i.reported_by, i, filesOf(m, 'incident', i.id))),
  changes: (m) => m.life.changes.map((c) => item(m, `${c.size} change: ${c.what}. ${c.status}.`, c.decided_by || c.asked_by, c)),
  checks: (m) => m.life.checks.filter((c) => !c.is_reference).slice(0, 1).map((c) => item(m, `Performance check on data to ${day(c.data_to)}: ${{ Within: 'within its limits', Watch: 'to watch', Over: 'outside its limits' }[c.state] || c.state}.`, c.run_by, c)),
  fairness: (m) => m.life.fairness.map((f) => item(m, `Approvals compared by ${f.attribute.toLowerCase()}, data to ${day(f.data_to)}: ${{ Within: 'no large gap', Watch: 'a gap to watch', Over: 'a large gap' }[f.state] || f.state}.`, f.run_by, f)),
  seconds: (m) => m.life.challenges.map((c) => item(m, `Tested against ${c.other}, data to ${day(c.data_to)}.`, c.run_by, c)),
  overrides: (m) => m.life.overrides.map((o) => item(m, `Decisions against it reviewed, data to ${day(o.data_to)}.`, o.run_by, o)),
  drills: (m) => (m.drills || []).map((d) => item(m, `Switch-off drill on ${day(added(d.created_at))}, ${d.place.toLowerCase()}: ${{ Pass: 'passed', Partly: 'partly passed', Fail: 'not passed' }[d.result]}${d.minutes === null ? '' : `, stopped in ${d.minutes} min`}.`, d.done_by || d.started_by, d, filesOf(m, 'drill', d.id))),
  claim: (k) => (m) => { const c = claimOf(m, k), files = filesOf(m, k); return c ? [item(m, CLAIMS[k].say(c.detail), c.said_by, c, files)] : files.length ? [item(m, `${CLAIMS[k].name}: a file, with no detail written down.`, files[0].added_by, files[0], files)] : []; },
  live: (m) => { const a = m.go_live?.approval; return a ? [item(m, `Approved to go ${a.to_status.toLowerCase()}${a.ends_on ? ` until ${day(a.ends_on)}` : ''}: ${end(a.reason)}${a.still_open?.length ? ` Still open that day: ${a.still_open.join('; ')}.` : ''}`, a.done_by, a, filesOf(m, 'go_live'))] : []; },
};
const contract = SAY.claim('contract'), notice = SAY.claim('notice'), fallback = SAY.claim('fallback');
const complaint = (i) => i.kind === 'Customer complaint';
// Requirement in the gap tracker → the lines of the record that bear on it.
const BEHIND = {
  tiering: [SAY.tier], tier_review: [SAY.tier], independent: [SAY.validations], validate: [SAY.validations], findings: [SAY.validations, SAY.findings], go_live: [SAY.live], senior_committee: [SAY.live], monitor: [SAY.checks], drift: [SAY.checks],
  changes: [SAY.changes], fallbacks: [fallback, SAY.drills], responsibility: [contract], contracts: [contract], black_box: [SAY.seconds], bias: [SAY.fairness], stress: [SAY.drills], switch_off: [SAY.drills], tell_customers: [notice],
  no_harm: [SAY.incidents(complaint)], people: [SAY.overrides, SAY.incidents((i) => !complaint(i))],
};
// Point of one model → the requirement with the same proof. The others are fields of the record.
const POINT = { tier: 'tiering', validated: 'validate', monitored: 'monitor', fallback: 'fallbacks', contract: 'contracts', fair: 'bias', drilled: 'stress', told: 'tell_customers' };
const POINT_FIELDS = { listed: ['model_ref', 'name'], model_or_rule: ['kind', 'kind_reason'], people: ['owner', 'developer', 'validator', 'approver'], details: ['intended_use', 'commissioned_on', 'last_validated_on', 'inputs_from', 'feeds_into', 'past_findings'], type: ['model_type'], switch_off: ['switch_off_by'] };

const behind = (key, models) => (BEHIND[key] || []).flatMap((say) => models.flatMap(say));

module.exports = { LINES, ABOUT, CLAIMS, MAX_FILE, MAX_ALL, fileType, claimOf, backed, goLive, openIfLive, behind, POINT, POINT_FIELDS, isLive };
