'use strict';
// lib/domain/modelInventory/proof.js — what stands behind an answer: the files,
// the detail behind a yes, and who let a model go live. Pure functions.

const crypto = require('crypto');
const { coversVersion, baseMoved } = require('./lifecycle');
const { day } = require('./pdfKit');
const { todayIST, addMonths, isLive, actsAlone, computeModel, whatIs, ROUTES, dateOnly } = require('./logic');
const { inWords } = require('./kindCheck');
const { inWords: fairInWords } = require('./fairness');
const { readCodes } = require('./reasonCodes');
const { among } = require('./scorers');
const { isClause } = require('./validate');
const { unzipOne } = require('./documentText');

// What a file can be about. The first four belong to one line of the record.
const LINES = { validation: 'mi_validations', finding: 'mi_findings', incident: 'mi_incidents', drill: 'mi_drills' };
const ABOUT = [...Object.keys(LINES), 'contract', 'notice', 'fallback', 'agent', 'reasons', 'stress', 'explain', 'retired', 'built_on', 'data_place', 'exit_plan', 'training', 'document', 'approved_file', 'go_live', 'gap'];

const ZIP = (b) => b.subarray(0, 4).toString('latin1') === 'PK\x03\x04', OLE = (b) => b.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1', TEXT = (b) => !b.includes(0);
// Extension → type to serve it as, and what the first bytes must look like.
const FILES = {
  pdf: ['application/pdf', (b) => b.subarray(0, 1024).includes('%PDF-')],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ZIP], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ZIP],
  // Macros stay as they are: the file is only ever handed back as a download, and its line says that it holds them.
  xlsm: ['application/vnd.ms-excel.sheet.macroEnabled.12', ZIP], xlsb: ['application/vnd.ms-excel.sheet.binary.macroEnabled.12', ZIP], ods: ['application/vnd.oasis.opendocument.spreadsheet', ZIP],
  xls: ['application/vnd.ms-excel', OLE], msg: ['application/vnd.ms-outlook', OLE], eml: ['message/rfc822', TEXT], csv: ['text/csv', TEXT], txt: ['text/plain', TEXT],
  // The workings of a validation. Always a plain text download, so nothing in them runs or opens.
  ...Object.fromEntries(['py', 'ipynb', 'r', 'sas', 'sql', 'json'].map((x) => [x, ['text/plain', TEXT]])),
  png: ['image/png', (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'], jpg: ['image/jpeg', (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff'],
};
FILES.jpeg = FILES.jpg;
// The one part that every real file of this kind holds. A zip of anything else is not one.
const INSIDE = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', xlsm: 'xl/workbook.xml', xlsb: 'xl/workbook.bin', ods: 'content.xml' };
const whole = (part, bytes) => { try { return !!unzipOne(bytes, part)?.length; } catch { return false; } };
const MACROS = /vbaProject\.bin/;
/** What a person typed, closed with a full stop so that the next sentence can follow. */
const end = (t) => { const x = String(t || '').trim(); return !x || /[.!?]$/.test(x) ? x : `${x}.`; };
const MAX_FILE = 20 * 1024 * 1024, MAX_ALL = 500 * 1024 * 1024;

/** { type } to serve the file as, or { error }. The content must match the name. */
function fileType(name, bytes) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1]?.toLowerCase(), hit = Object.hasOwn(FILES, ext || '') ? FILES[ext] : null;
  if (!hit) return { error: 'Choose a PDF, Excel, OpenDocument, Word, CSV or text file, an email (.eml or .msg), a picture, or code (.py, .ipynb, .r, .sas, .sql or .json).' };
  if (!bytes.length) return { error: 'This file is empty.' };
  if (hit[1] === TEXT && !/[\p{L}\p{N}]/u.test(bytes.toString('utf8'))) return { error: 'There is nothing to read in this file.' };
  const broken = { error: `This .${ext} file is damaged or incomplete, so it would prove nothing later. Open it, save it again and attach that copy.` };
  if (INSIDE[ext] && ZIP(bytes)) {
    if (!whole(INSIDE[ext], bytes)) return broken;
    if ((ext === 'docx' || ext === 'xlsx') && MACROS.test(bytes.toString('latin1'))) return { error: `This .${ext} file holds macros, which a real .${ext} file cannot. Save it again without them, or as an .xlsm file.` };
  }
  // Every PDF ends by saying where its parts are. One that was cut off while copying does not.
  if (ext === 'pdf' && hit[1](bytes) && !(bytes.includes('startxref') && bytes.includes('%%EOF'))) return broken;
  return hit[1](bytes) ? { type: hit[0] } : { error: `This is not a real .${ext} file. Open it, save it again and attach that copy.` };
}

/** Each system an agent can reach, one on a line, ending in what it may do there: { rows: [{ system, access }] } or { error }. */
function readReach(text) {
  const rows = [];
  for (const [i, raw] of String(text || '').split('\n').entries()) {
    const t = raw.trim();
    if (!t) continue;
    const m = /^(.*?\S)(?:\s*[:=,]\s*|\s+(?:[-\u2013]\s+)?)(read only|read and write|write and read|read\s*[/,&+]\s*write|read|write)\.?$/i.exec(t);
    if (!m) return { error: `Line ${i + 1} does not say what it may do there. End each line with read, write, or read and write, like this: Loan system: read.` };
    const a = m[2].toLowerCase();
    rows.push({ system: m[1], access: a.includes('read') && a.includes('write') ? 'read and write' : a.includes('write') ? 'write' : 'read' });
  }
  return { rows };
}
/** Models that can refuse credit, set a price or start recovery, by the lender's own scores. */
const canHarm = (m) => !!m.scores && m.scores[0] >= 2 && m.scores[2] === 3;
/** What it is used for, without what somebody says it is not used for. */
const usedFor = (t) => String(t || '').replace(/\b(not|never) (to be |be |being )?(used|meant|intended|allowed|for|to)\b[^.;\n]*/gi, ' ').replace(/\b(does|do|may|must|can|will) ?not\b[^.;\n]*/gi, ' ');
/** "The chance of going 90 days overdue" is what a score for new loans predicts, and not what the model works on. */
const FALLS_LATE = /\b(go(es|ing)?|becom(e|es|ing)|turn(s|ing)?|fall(s|ing)?|be(ing)?|chance of|probability of|risk of|likelihood of) (\d+\+? )?(or more )?(days? )?(or more )?overdue\b/gi;
/** It works on loans that are already given: whom to call, and what to say. */
const chases = (m) => /\b(collections?|collecting|recover(y|ies)|dunning|overdue|repayment remind\w*|payment remind\w*|field visits?)\b/i.test(`${m.name || ''} ${m.business_area || ''} ${usedFor(m.intended_use)}`.replace(FALLS_LATE, ' '));
/** Of those, one that only decides whom to call refuses nobody, so there is no refusal to explain. */
/** All lines of the claims table, oldest first → { [model]: { [claim]: the newest line } }. It keeps the day the base last changed, and earlier trainings. */
function newestClaims(rows) {
  const out = new Map(), revision = new Map(), kept = new Map(), flat = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  for (const { claim, ...r } of rows) {
    if (!out.has(r.model_id)) out.set(r.model_id, {});
    const mine = out.get(r.model_id), was = mine[claim];
    if (claim === 'built_on') {
      const other = !!was && flat(was.detail.base) !== flat(r.detail.base), now = flat(r.detail.revision), before = other ? '' : revision.get(r.model_id) || '';
      const moved = other || (now && before && now !== before);
      revision.set(r.model_id, now || before); // a revision left empty once does not hide that the next one is another
      r.changed_on = moved ? todayIST(new Date(r.created_at)) : was?.changed_on || null;
    }
    if (claim === 'training') r.earlier = was ? [...(was.detail.trained_on !== r.detail.trained_on ? [was.detail] : []), ...was.earlier] : [];
    // The day of the test decides which one is the newest, not the day it was written down. A correction takes the place of the entry that counted until then.
    if (claim === 'stress') {
      const all = (kept.get(r.model_id) || []).filter((x) => !(r.detail.corrects && x === was));
      all.push(r); kept.set(r.model_id, all);
      mine[claim] = all.reduce((a, x) => ((x.detail.tested_on || '') >= (a.detail.tested_on || '') ? x : a));
      continue;
    }
    mine[claim] = r;
  }
  return out;
}
const canRefuse = (m) => canHarm(m) && !(chases(m) && !/\b(new loans?|loan applications?|applicants?|sanction\w*|approv\w*|refus\w*|reject\w*|declin\w*|underwrit\w*|eligib\w*|pric(e|es|ing)|interest rates?|credit limits?|top.?ups?|settle\w*|waiv\w*|restructur\w*)\b/i.test(`${m.name || ''} ${usedFor(m.intended_use)}`));
/** The steps as they will be shown, or what is wrong with them. */
function tidySteps(d) {
  const steps = String(d.steps || '').split('\n').map((s) => s.trim()).filter(Boolean), t = d.target_minutes;
  if (steps.length > 20) return { error: 'Keep it to 20 steps, one on a line. Someone has to follow them at night.', field: 'steps' };
  if (t && !(/^\d{1,5}$/.test(t) && Number(t) >= 1 && Number(t) <= 10080)) return { error: 'The target must be a whole number of minutes.', field: 'target_minutes' };
  d.steps = steps.join('\n');
  return null;
}
const reasonCodes = (d) => readCodes(d?.codes).codes || [];

/** How far a result can be explained, the furthest first. Paragraph 49(1) asks for a level that fits the use, and controls where it is not reached. */
const EXPLAIN = ['Each result, in full', 'The main reasons for each result', 'Only how it works in general', 'Not at all'];
/** What paragraph 45 asks a contract for. */
const CLAUSES = ['documents', 'audit', 'continuity', 'exit'];
const clausesOf = (d) => CLAUSES.filter((k) => isClause(d?.[k]));
/** "Not logged" in the box for the log says that there is none. */
const NO_LOG = /^(no|none|nil|nothing|n\.?\/?a\.?|not applicable|nowhere|unknown|not known|(it is |they are |is |are )?not (logged|recorded|kept|yet|stored|tracked)\b.*|no (logs?|logging|record)\b.*|(the |its |any )?(logs?|logging|actions?|records?)( \w+)? (is|are|was|were|has|have) (not|never|no)\b.*)[.!]?$/i;
/** The clauses on record win over a Yes that somebody typed in. */
const contractSays = (m) => (m.claims?.contract && clausesOf(m.claims.contract.detail).length < CLAUSES.length ? { vendor_contract: 'No' } : {});
const contractEnded = (d, today = todayIST()) => !!d?.ends_on && d.ends_on < today;

// The detail behind each yes. `fills`: the fields of the record that follow from it.
// `only`: why it does not belong on this model. `check`: { error, field }, and it
// may tidy the detail. `lacks`: what is still missing, one sentence part each.
// [key, label, kind, options] as in the spec reader of modelProof.js.
const IN_INDIA = /\b(indian?|bharat|mumbai|thane|delhi|noida|gurugram|gurgaon|hyderabad|chennai|pune|bengaluru|bangalore|kolkata|ahmedabad|gandhinagar|jaipur|lucknow|kochi|coimbatore|visakhapatnam|bhubaneswar|indore|nagpur|chandigarh|maharashtra|telangana|karnataka|tamil nadu|kerala|gujarat|rajasthan|haryana|punjab|uttar pradesh|madhya pradesh|andhra pradesh|west bengal|odisha|goa|bihar|jharkhand|chhattisgarh|assam|sikkim|tripura|meghalaya|manipur|mizoram|nagaland|arunachal pradesh|himachal pradesh|uttarakhand|jammu|kashmir|ladakh|puducherry|pondicherry|lakshadweep|vizag|mangaluru|mangalore|mysuru|mysore|surat|vadodara|patna|ranchi|guwahati|dehradun|bhopal|ap-south-[12]|asia-south[12])\b/i;
/** The name of any other country, the places where most cloud data stands, and words that mean "not here". */
const elsewhere = (() => {
  const name = new Intl.DisplayNames(['en'], { type: 'region' }), letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], countries = letters.flatMap((a) => letters.map((b) => a + b)).filter((c) => !['IN', 'ZZ', 'XA', 'XB', 'QO'].includes(c)).map((c) => [c, name.of(c)]).filter(([c, n]) => n && n !== c).map(([, n]) => n.replace(/[^\p{L}\p{N} ]/gu, '.'));
  const other = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:us|eu|ca|sa|me|af|il|ap-southeast|ap-northeast|ap-east|asia-east|asia-southeast|asia-northeast|australia)-?[a-z]*-?\\d|${countries.join('|')}|usa|u\\.s\\.?a?|america|uk|u\\.k|england|uae|dubai|eu|europe|virginia|oregon|ohio|california|iowa|frankfurt|london|dublin|paris|amsterdam|tokyo|osaka|seoul|sydney|hong kong|turkey|myanmar|burma|macau|macao|ivory coast|congo|palestine|holland|scotland|asia pacific|manila|jakarta|bangkok|kuala lumpur|colombo|dhaka|kathmandu|karachi|lahore|shanghai|beijing|taipei|toronto|montreal|zurich|milan|madrid|stockholm|warsaw|oslo|riyadh|doha|tel aviv|johannesburg|cape town|lagos|nairobi|cairo|new york|texas|chicago|seattle|washington|melbourne|(?:west|north|east|central|south|southeast|northeast)-?(?:us|europe|asia)\\d?|(?:west|east|central)us\\d?|outside|abroad|overseas|foreign|except|not in)(?![\\p{L}\\p{N}])`, 'iu');
  return (text) => (other.exec(text) || /\bUS\b/.exec(text))?.[0] || null; // "with us" is not a country
})();
const DATA_ABROAD = (d) => (d.abroad === 'Yes' && !d.allowed ? { error: 'Data leaves India, so write who agreed to that and on what ground.', field: 'allowed' } : null);
const CLAIMS = {
  contract: {
    name: 'Vendor contract',
    spec: [['contract', 'The contract and its date', 'short', { required: true, explain: true }], ['documents', 'The clause on documents', 'short', { clause: true }], ['audit', 'The clause on audit rights', 'short', { clause: true }], ['continuity', 'The clause on keeping the service running', 'short', { clause: true }], ['exit', 'The clause on leaving', 'short', { clause: true }],
      ['mitigants', 'The risk of what the vendor does not give, and what you do about it', 'long', { explain: true }], ['ends_on', 'The date the contract ends', 'date'], ['register', 'Its line in your outsourcing register', 'short']],
    fills: (d) => ({ vendor_contract: clausesOf(d).length === CLAUSES.length ? 'Yes' : 'No' }),
    whole: (d, today) => clausesOf(d).length === CLAUSES.length && !contractEnded(d, today),
    say: (d) => `${end(d.contract)} Documents: ${end(d.documents || 'no clause')} Audit: ${end(d.audit || 'no clause')} Keeping it running: ${end(d.continuity || 'no clause')} Exit: ${end(d.exit || 'no clause')}${d.register ? ` In the outsourcing register: ${end(d.register)}` : ''}${d.mitigants ? ` What is not given, and what is done about it: ${end(d.mitigants)}` : ''}${d.ends_on ? ` ${d.ends_on < todayIST() ? 'Ended' : 'Runs until'} ${day(d.ends_on)}.` : ''}`,
  },
  notice: {
    name: 'What customers are told',
    spec: [['words', 'The words customers see', 'long', { required: true, explain: true }], ['place', 'Where they see them', 'short', { required: true, explain: true }], ['person', 'How they reach a person', 'long', { required: true, explain: true }]],
    fills: () => ({ customer_facing: 'Yes', customers_told: 'Yes' }),
    whole: () => true,
    say: (d) => `"${d.words}" Shown: ${end(d.place)} To reach a person: ${end(d.person)}`,
  },
  fallback: {
    name: 'What takes over',
    spec: [['what', 'What takes over', 'long', { required: true, explain: true }], ['run_by', 'Who runs it by hand', 'short', { required: true }], ['tried_on', 'The date it was last tried', 'date', { past: true }], ['went', 'How it went', 'long']],
    fills: (d) => ({ fallback: d.what }),
    whole: (d) => !!d.tried_on,
    say: (d) => `${end(d.what)} Run by hand by ${end(d.run_by)} ${d.tried_on ? `Last tried on ${day(d.tried_on)}${d.went ? `: ${end(d.went)}` : '.'}` : 'No date for the last try.'}`,
  },
  agent: {
    name: 'What this agent may do',
    spec: [['alone', 'What it may do alone', 'long', { required: true, explain: true }], ['person', 'What needs a person first', 'long'], ['never', 'What it must never do', 'long'], ['reach', 'What it can reach', 'long'],
      ['limits', 'Limits on money or volume', 'long'], ['allowed_by', 'Who allowed it', 'short'], ['allowed_on', 'The date it was allowed', 'date', { past: true }], ['log', 'Where its actions are logged', 'long'], ['reviewed_on', 'The date its access was last reviewed', 'date', { past: true }], ['reviewed_by', 'Who reviewed it', 'short'], ['review_result', 'What the review found', 'long'], ['next_review', 'The next review', 'date', { ahead: true }]],
    fills: () => ({}),
    only: (m) => (actsAlone(m) ? null : { error: 'These limits are for AI that acts by itself. Answer "Yes" to "Can it act or use other systems by itself?" first.', field: 'acts_alone' }),
    check: (d) => { const r = readReach(d.reach); if (r.error) return { error: r.error, field: 'reach' }; d.reach = r.rows.map((x) => `${x.system}: ${x.access}`).join('\n') || null; if (d.next_review && d.next_review > addMonths(todayIST(), 12)) return { error: 'Set the next review within a year. What an agent can reach changes faster than that.', field: 'next_review' }; if (d.review_result && !d.reviewed_on) return { error: 'Give the date of that review.', field: 'reviewed_on' }; return null; },
    lacks: (d, today) => [[d.alone, 'What it may do alone'], [d.person, 'What needs a person first'], [d.never, 'What it must never do'], [d.reach, 'Which systems it can reach'], [d.limits, 'Limits on money or volume, or that there are none'], [d.allowed_by, 'Who allowed it'], [d.log && !NO_LOG.test(d.log), 'Where its actions are logged'], [d.next_review, 'When its access is next reviewed'], [!d.next_review || d.next_review >= today, 'A new review of its access, which is overdue']].filter(([v]) => !v).map(([, t]) => t),
    whole: (d, today) => !CLAIMS.agent.lacks(d, today).length,
    say: (d) => `May do alone: ${end(d.alone)} Needs a person first: ${end(d.person || 'not written down')} Must never: ${end(d.never || 'not written down')} Can reach: ${end((d.reach || 'not written down').split('\n').join('; '))}${d.limits ? ` Limits: ${end(d.limits)}` : ''} Allowed by: ${end(`${d.allowed_by || 'not written down'}${d.allowed_on ? ` on ${day(d.allowed_on)}` : ''}`)} Logged in: ${end(d.log || 'not written down')} ${d.reviewed_on ? `Access last reviewed on ${day(d.reviewed_on)}${d.reviewed_by ? ` by ${d.reviewed_by}` : ''}${d.review_result ? `: ${end(d.review_result)}` : '.'} ` : ''}${d.next_review ? `Next review ${day(d.next_review)}.` : 'No date for the next review.'}`,
  },
  reasons: {
    name: 'Reasons for a refusal',
    spec: [['method', 'How the main reasons are found', 'long', { required: true, explain: true }], ['codes', 'The list of reasons', 'long', { required: true, max: 12000 }], ['who', 'Who can explain a single case', 'short'], ['kept', 'How long the reasons are kept', 'short'], ['officer', 'The grievance officer, and how to reach them', 'short'], ['reply_days', 'Within how many days a complaint is answered', 'short', { max: 3 }], ['checked_on', 'The date they were last checked against real cases', 'date', { past: true }]],
    fills: () => ({}),
    only: (m) => (canRefuse(m) || !m.scores ? null : { error: 'The record does not say that this model can refuse a customer or set a price. Look at its risk score and its intended use.', field: 'scores' }),
    check: (d) => { const r = readCodes(d.codes); if (r.error) return { error: r.error, field: 'codes' }; d.codes = r.codes.map((c) => `${c.code}: ${c.words}`).join('\n'); if (d.reply_days && !(/^\d+$/.test(d.reply_days) && Number(d.reply_days) >= 1)) return { error: 'The days must be a whole number, such as 30.', field: 'reply_days' }; if (Number(d.reply_days) > 30) return { error: 'After 30 days without an answer a customer can go to the RBI Ombudsman, so promise 30 days at most.', field: 'reply_days' }; return null; },
    lacks: (d) => [[d.method, 'How the main reasons are found'], [reasonCodes(d).length, 'The reasons in words a customer understands'], [d.who, 'Who can explain a single case'], [d.kept, 'How long the reasons are kept'], [d.checked_on, 'When the reasons were last checked against real cases']].filter(([v]) => !v).map(([, t]) => t),
    whole: (d) => !CLAIMS.reasons.lacks(d).length,
    say: (d) => { const c = reasonCodes(d); return `${c.length} reasons with the words a customer sees, such as "${c[0]?.words}" How they are found: ${end(d.method)} Explained by: ${end(d.who || 'nobody named')} Kept: ${end(d.kept || 'not written down')} ${d.checked_on ? `Last checked against real cases on ${day(d.checked_on)}.` : 'No date for a check against real cases.'}`; },
  },
  stress: {
    name: 'Test with wrong, extreme or hostile input',
    spec: [['tried', 'What was tried', 'long', { required: true, explain: true }], ['tested_on', 'The date of the test', 'date', { required: true, past: true }], ['tested_by', 'Who tested it', 'short', { required: true }], ['found', 'What happened', 'long', { required: true, explain: true }], ['held', 'Whether it held up', ['Yes', 'Partly', 'No']], ['next', 'What must change', 'long'], ['corrects', 'If this corrects the entry before: what was wrong in it', 'short']],
    fills: () => ({}),
    only: (m) => (m.model_type ? null : { error: 'Set the type of model first.', field: 'model_type' }),
    check: (d) => (d.held !== 'Yes' && !d.next ? { error: 'It did not hold up fully, so write what must change.', field: 'next' } : null),
    whole: (d) => d.held === 'Yes',
    say: (d) => `${d.corrects ? `This corrects the entry before: ${end(d.corrects)} ` : ''}Tested on ${day(d.tested_on)} by ${end(d.tested_by)} Tried: ${end(d.tried)} What happened: ${end(d.found)} ${{ Yes: 'It held up.', Partly: 'It held up only in part.', No: 'It did not hold up.' }[d.held]}${d.next ? ` Must change: ${end(d.next)}` : ''}`,
  },
  explain: {
    name: 'How far its results can be explained',
    spec: [['needed', 'What its use needs', EXPLAIN], ['reached', 'What it can do now', EXPLAIN], ['why', 'Why that is enough for its use', 'long', { required: true, explain: true }], ['controls', 'What you do about the difference', 'long']],
    fills: () => ({}),
    check: (d) => (EXPLAIN.indexOf(d.reached) > EXPLAIN.indexOf(d.needed) && !d.controls ? { error: 'It explains less than its use needs. Write what you do about that, such as a person who decides each case.', field: 'controls' } : null),
    whole: () => true,
    say: (d) => `Its use needs: ${d.needed.toLowerCase()}. It can explain: ${d.reached.toLowerCase()}. ${end(d.why)}${d.controls ? ` Because of the difference: ${end(d.controls)}` : ''}`,
  },
  retired: {
    name: 'Taken out of use',
    spec: [['retired_on', 'The date it went out of use', 'date', { required: true, past: true }], ['why', 'Why', 'long', { required: true, explain: true }], ['approved_by', 'Who approved it', 'short', { required: true }], ['checked', 'How you know that nothing still uses it', 'long', { required: true, explain: true }], ['told', 'Who was told', 'short'], ['replaced_by', 'What took its place', 'short'], ['keep_until', 'The date until when its records are kept', 'date', { ahead: true }]],
    fills: (d) => ({ status: 'Decommissioned', decommissioned_on: d.retired_on }),
    whole: () => true,
    say: (d) => `Out of use since ${day(d.retired_on)}: ${end(d.why)} Approved by ${end(d.approved_by)} Nothing uses it any more: ${end(d.checked)}${d.told ? ` Told: ${end(d.told)}` : ''}${d.replaced_by ? ` Replaced by: ${end(d.replaced_by)}` : ''}${d.keep_until ? ` Its records are kept until ${day(d.keep_until)}.` : ''}`,
  },
  built_on: {
    name: 'What it is built on',
    spec: [['base', 'The exact model and who published it', 'long', { required: true, explain: true }], ['revision', 'The revision, and the fingerprint of its files', 'long'], ['licence', 'The licence, and what it allows', 'long'], ['libraries', 'The main libraries, with versions', 'long', { max: 12000 }], ['service', 'The company whose service it runs on', 'short'], ['watched', 'How you learn that the base changed', 'long']],
    fills: () => ({}),
    lacks: (d) => [[d.revision, 'The revision of the base, and the fingerprint of its files'], [d.licence, 'The licence of the base, and what it allows'], [d.service, 'The company whose service it runs on, or "our own servers"'], [d.watched, 'How you learn that the base changed']].filter(([v]) => !v).map(([, t]) => t),
    whole: (d) => !CLAIMS.built_on.lacks(d).length,
    say: (d) => `Built on: ${end(d.base)} Revision: ${end(d.revision || 'not written down')} Licence: ${end(d.licence || 'not written down')}${d.libraries ? ` Libraries: ${end(d.libraries.split('\n').filter(Boolean).join('; '))}` : ''} Runs on: ${end(d.service || 'not written down')}${d.watched ? ` Changes of the base: ${end(d.watched)}` : ''}`,
  },
  data_place: {
    name: 'Where customer data goes',
    spec: [['service', 'The cloud or AI service that gets the data', 'short', { required: true, explain: true }], ['sent', 'What is sent', 'long', { required: true, explain: true }], ['countries', 'The countries where it is processed and kept', 'short', { required: true, explain: true }], ['abroad', 'Whether any of it leaves India', ['No', 'Yes', 'Not known']], ['kept', 'How long the service keeps it, and whether it trains on it', 'long'], ['allowed', 'Who agreed to that, and on what ground', 'long']],
    fills: () => ({}),
    check: (d) => {
      const away = d.abroad === 'No' && d.countries.split(/[,;/&\n]|\band\b/i).map((x) => x.trim()).filter(Boolean).find((x) => !IN_INDIA.test(x));
      const other = d.abroad === 'No' && elsewhere(d.countries);
      if (other) return { error: `You wrote "${other}", and that no data leaves India. Correct one of the two.`, field: 'countries' };
      if (away) return { error: `"${away.slice(0, 60)}" does not say that it is in India. If it is, add the word India. If not, some data leaves India.`, field: 'countries' };
      return DATA_ABROAD(d);
    },
    whole: (d) => d.abroad !== 'Not known' && !!d.kept,
    say: (d) => `${end(d.service)} gets: ${end(d.sent)} Processed and kept in: ${end(d.countries)} ${{ No: 'Nothing leaves India.', Yes: 'Some of it leaves India.', 'Not known': 'Whether any of it leaves India is not known.' }[d.abroad]}${d.kept ? ` Kept: ${end(d.kept)}` : ''}${d.allowed ? ` Agreed by: ${end(d.allowed)}` : ''}`,
  },
  exit_plan: {
    name: 'How to leave this vendor',
    spec: [['replacement', 'What would take its place', 'long', { required: true, explain: true }], ['notice', 'The notice the contract asks for', 'short', { required: true }], ['time', 'How long the move takes', 'short', { required: true }], ['data_back', 'How you get your data and records back', 'long', { required: true, explain: true }], ['owner', 'Who leads the move', 'short', { required: true }], ['rehearsed_on', 'The date it was last rehearsed', 'date', { past: true }], ['review_on', 'The next review of the plan', 'date', { ahead: true }]],
    fills: () => ({}),
    lacks: (d, today) => [[d.rehearsed_on, 'When the way out was last rehearsed'], [d.review_on, 'When the plan is next reviewed'], [!d.review_on || d.review_on >= today, 'A review of the plan, which is overdue']].filter(([v]) => !v).map(([, t]) => t),
    whole: (d, today) => !CLAIMS.exit_plan.lacks(d, today).length,
    say: (d) => `Takes its place: ${end(d.replacement)} Notice: ${end(d.notice)} The move takes: ${end(d.time)} Data back: ${end(d.data_back)} Led by: ${end(d.owner)} ${d.rehearsed_on ? `Rehearsed on ${day(d.rehearsed_on)}.` : 'Never rehearsed.'}${d.review_on ? ` Next review on ${day(d.review_on)}.` : ''}`,
  },
  training: {
    name: 'Who was trained on it',
    spec: [['who', 'Who was trained, and how many', 'long', { required: true, explain: true }], ['what', 'What they learned', 'long', { required: true, explain: true }], ['trained_on', 'The date of the training', 'date', { required: true, past: true }], ['by', 'Who trained them', 'short', { required: true }], ['checked', 'How you know that they understood', 'long'], ['next_due', 'The next training', 'date']],
    fills: () => ({}),
    check: (d) => (d.next_due && d.next_due <= d.trained_on ? { error: 'The next training must come after the last one.', field: 'next_due' } : null),
    lacks: (d, today) => [[d.next_due, 'When the next training is due'], [!d.next_due || d.next_due >= today, 'The next training, which is overdue']].filter(([v]) => !v).map(([, t]) => t),
    whole: (d, today) => !CLAIMS.training.lacks(d, today).length,
    say: (d) => `Trained on ${day(d.trained_on)} by ${end(d.by)} Who: ${end(d.who)} What: ${end(d.what)}${d.checked ? ` Checked by: ${end(d.checked)}` : ''}${d.next_due ? ` Next training due on ${day(d.next_due)}.` : ''}`,
  },
  document: {
    name: 'The finished model document',
    spec: [['where', 'The name of the document, and where it is kept', 'long', { required: true, explain: true }], ['written_by', 'Who wrote it', 'short', { required: true }], ['written_on', 'The date of this version', 'date', { required: true, past: true }], ['agreed_by', 'Who read it and agreed', 'short']],
    fills: () => ({}),
    lacks: (d) => (d.agreed_by ? [] : ['Who read the model document and agreed']),
    whole: (d) => !!d.agreed_by,
    say: (d) => `${end(d.where)} Written by ${d.written_by} on ${day(d.written_on)}. ${d.agreed_by ? `Read and agreed by ${end(d.agreed_by)}` : 'Nobody is named who read it and agreed.'}`,
  },
  approved_file: {
    name: 'The approved file',
    spec: [['place', 'Where the approved file is kept', 'short', { required: true, explain: true }], ['who_changes', 'Who may change it', 'short', { required: true }], ['checked_on', 'The date the file in use was last compared with it', 'date', { past: true }], ['differs', 'What differed', 'long']],
    fills: () => ({}),
    whole: (d) => !!d.checked_on,
    say: (d) => `Kept in: ${end(d.place)} May be changed by: ${end(d.who_changes)} ${d.checked_on ? `The file in use was last compared with it on ${day(d.checked_on)}${d.differs ? `: ${end(d.differs)}` : ', and nothing differed.'}` : 'No date for a comparison with the file in use.'}`,
  },
  switch_off: {
    name: 'How to switch it off',
    spec: [['steps', 'The steps, one on a line', 'long', { required: true, explain: true }], ['stand_in', 'Who else may do it', 'short'], ['reach', 'How to reach them at any hour', 'short'], ['target_minutes', 'The target, in minutes', 'short'], ['back_on', 'Who agrees before it starts again', 'long']],
    fills: () => ({}),
    check: tidySteps,
    whole: () => true,
    say: (d) => `${d.steps.split('\n').map((s, i) => `${i + 1}. ${end(s)}`).join(' ')}${d.stand_in ? ` Stand-in: ${end(d.stand_in)}` : ''}${d.reach ? ` To reach them: ${end(d.reach)}` : ''}${d.target_minutes ? ` Target: ${d.target_minutes} min.` : ''}`,
  },
};

/** The newest line of each claim, and whether it is complete. A passed switch-off drill also shows that the fallback was tried. */
const claimOf = (m, k) => m.claims?.[k] || null;
/** These answers are about one version of the model. When another is in use, they have to be given again. */
const PER_VERSION = ['reasons', 'stress', 'explain', 'built_on', 'document', 'approved_file'];
const olderVersion = (m, k) => { const v = claimOf(m, k)?.model_version; return PER_VERSION.includes(k) && v && m.version && v !== m.version ? v : null; };
function backed(m, k, today = todayIST()) {
  const c = claimOf(m, k);
  return !!c && !olderVersion(m, k) && (CLAIMS[k].whole(c.detail, today) || (k === 'fallback' && !!m.switch_proved));
}

/** Rows of mi_go_live for one model, in time order → what holds now. */
function goLive(rows) {
  let approval = null, ask = null, refused = null;
  for (const r of rows) {
    // Asking again does not take the first person's name off the request.
    if (r.step === 'Asked') { ask = { ...r, askers: [...new Set([...(ask?.askers || []), r.account_email || null])] }; refused = null; }
    // A committee that said no afterwards takes the approval away. The line itself stays in the history.
    if (r.step === 'Approved' && r.committee_refused) {
      const { committee, committee_on, committee_minute } = r.record, x = r.committee_added;
      approval = null; ask = null;
      refused = { ...r, step: 'Refused', done_by: x.by, account_email: x.account_email, created_at: x.created_at, reason: `${committee} did not agree on ${day(committee_on)}, minute ${committee_minute}: ${end(x.note)} ${r.done_by} had approved it on ${day(added(r.created_at))}.` };
      continue;
    }
    if (r.step === 'Approved') { approval = r; ask = null; refused = null; }
    if (r.step === 'Refused') { refused = r; ask = null; }
    if (r.step === 'Ended') { approval = null; ask = null; }
  }
  return { approval, ask, refused, any: rows.length > 0, history: rows };
}
/**
 * The same rows, with what each approval shows about who took part.
 * `same_person`: the sign-in that approved it also scored it or asked for it.
 * null where the record does not say, which is the case for older lines.
 */
function readLines(lines) {
  let askers = [];
  const rows = [];
  // The committee's decision that came later belongs to the approval before it. Who approved, and when, stays as it was.
  for (const r of lines) {
    if (r.step !== 'Committee') { rows.push(r); continue; }
    const i = rows.findLastIndex((x) => x.step === 'Approved'), { committee, committee_on, committee_minute, outcome } = r.record || {};
    if (i >= 0) rows[i] = { ...rows[i], record: { ...rows[i].record, committee, committee_on, committee_minute }, committee_added: { by: r.done_by, account_email: r.account_email, created_at: r.created_at, note: r.reason }, ...(outcome === 'Not agreed' && { committee_refused: true }) };
  }
  return rows.map((r) => {
    const a = askers;
    askers = r.step === 'Asked' ? [...a, r.account_email || null] : [];
    if (r.step !== 'Approved') return r;
    const by = r.record?.accounts, is = (x) => among([].concat(x || []), r.account_email), same = { scored: is(by?.scored), tier: is(by?.tier), asked: a.length ? is(a) : false };
    return { ...r, same, same_person: same.scored || same.asked || (same.scored === null || same.asked === null ? null : false), committee_missing: !!r.record?.needs_committee && !(r.record.committee && r.record.committee_on) };
  });
}
const EXCEPTION = 'Live with exception', EXCEPTION_MONTHS = 12;
/** Is `x` wider than what was asked for? Live is the widest, then the exception that runs longest. */
const wider = (x, ask) => ask.to_status === EXCEPTION && (x.to !== EXCEPTION || !!ask.ends_on && x.ends_on > ask.ends_on);
const asAsked = (x, ask) => x.to === ask.to_status && (x.ends_on || null) === (ask.ends_on || null);
/** Open findings in words: each High one by name, the rest as a number. */
function openFindings(m) {
  const list = m.signals?.findings || [], high = list.filter((f) => f.severity === 'High'), rest = list.length - high.length;
  return [...high.map((f) => `Open High finding: ${f.title}`), ...(rest ? [`${rest} ${high.length ? 'other ' : ''}open ${rest === 1 ? 'finding' : 'findings'}, not High`] : [])];
}
/** What would still be open if this model were live today: shown to the person who approves, and kept with the approval. */
const ifLive = (m, to, settings, today) => computeModel({ ...m, status: to, exception_ends_on: to === EXCEPTION ? today : null }, { life: m.life, decision: m.decision, lastPass: m.last_switch_test_on, lastTest: m.last_switch_test, switched: m.switch, settings, today });
function openIfLive(m, to, settings, today) {
  const now = ifLive(m, to, settings, today), v = m.life.validations[0];
  const other = v?.version && m.version && v.version !== m.version ? [`Last validation was of version ${v.version}, not ${m.version}`] : [];
  const typed = dateOnly(m) ? ['The date of the last validation was typed in, with no validation on record behind it'] : [];
  return [...(now.tier === 'Not scored' ? ['Risk tier not scored'] : []), ...openFindings(m), ...now.attention, ...typed, ...other];
}
/**
 * What an approval needs first, in sentences. `tier` stops every approval.
 * `Live` stops plain Live only: paragraph 30 asks for a validation before use,
 * and lets an exception through with an approval and controls. The validation
 * must be written down here, because a typed date does not say what was found.
 */
function beforeLive(m, settings, today) {
  const v = m.life.validations[0], months = settings.months[m.tier]?.validate, due = v && months ? addMonths(v.finished_on, months) : null, live = [];
  if (!v) live.push(m.last_validated_on ? `The record gives ${day(m.last_validated_on)} as the last validation, but not who did it or what they found.` : 'No validation is on record.');
  else if (v.outcome === 'Not fit for use') live.push(`The last validation, on ${day(v.finished_on)}, found it not fit for use.`);
  else if (due && due < today) live.push(`The last validation was on ${day(v.finished_on)}. The next one was due on ${day(due)}.`);
  // A newer "Fit" does not undo an older "Not fit" while what was found then is still open.
  const unfit = m.life.validations.find((x) => x !== v && x.outcome === 'Not fit for use' && m.life.findings.some((f) => f.validation_id === x.id && f.severity === 'High' && f.status === 'Open'));
  if (unfit) live.push(`The validation of ${day(unfit.finished_on)} found it not fit for use, and a High finding from it is still open.`);
  if (v && baseMoved(m)) live.push(`What it is built on changed on ${day(m.claims.built_on.changed_on)}, after the last validation.`);
  if (v && !coversVersion(m, v)) live.push(`The last validation was of version ${v.version}. Version ${m.version} is not validated yet.`);
  const why = (to) => (ifLive(m, to, settings, today).route !== ROUTES[0] ? null : to === EXCEPTION ? 'It is an exception.' : m.tier === 'High' ? 'It is a High risk model.' : m.model_type === 'Generative AI' ? 'It is a generative AI model.' : 'It is an AI agent, treated here like generative AI.');
  return {
    tier: m.tier === 'Not scored' ? ['The risk tier is not scored yet.'] : m.tier_approved ? [] : [`The ${m.tier} risk tier is not approved yet.`],
    Live: live, committee: { Live: why('Live'), [EXCEPTION]: why(EXCEPTION) }, seen: seenPrint(m),
  };
}
/** A short print of what the person deciding was shown, so that a page that is out of date is refused. */
const seenPrint = (m) => { const { ask } = m.go_live, v = m.life.validations[0]; return crypto.createHash('sha256').update(JSON.stringify([whatIs(m), ask && [ask.created_at, ask.to_status, ask.ends_on], m.tier, m.tier_approved, v ? [v.id, v.outcome] : null])).digest('hex').slice(0, 16); };

// ---- the proof behind one requirement ------------------------------------
const added = (at) => (at ? todayIST(new Date(at)) : null);
const filesOf = (m, about, ref) => (m.proofs || []).filter((p) => !p.taken_back && p.about === about && (!ref || p.ref_id === ref));
const item = (m, claim, by, x, files = []) => ({ model: { id: m.id, name: m.name, model_ref: m.model_ref }, claim, by: by || null, account: x.account_email || null, on: added(x.created_at), files });

/** Whether the record still says what was signed. */
const kindHolds = (m) => m.kind === m.kind_check.chosen && m.kind_reason === m.kind_check.reason;

const SAY = {
  tier: (m) => (m.decision ? [item(m, `${m.decision.tier_after} tier ${m.decision.action === 'Changed' ? 'chosen instead of the score' : 'approved'}: ${end(m.decision.reason)}`, m.decision.decided_by, m.decision)] : []),
  validations: (m) => m.life.validations.map((v) => item(m, `Validation finished on ${day(v.finished_on)}: ${v.outcome}.${v.independent ? '' : ' The validator was not independent.'}${v.reported_on ? ` Reported to ${v.reported_to} on ${day(v.reported_on)}.` : ''}`, v.validator, v, filesOf(m, 'validation', v.id))),
  findings: (m) => m.life.findings.map((f) => item(m, `Finding, ${f.severity}: ${f.title}. ${f.status}${f.status === 'Open' ? '' : ` on ${day(f.closed_on)}: ${end(f.closing_note)}`}`.trim(), f.closed_by || f.raised_by, f.closed_by ? { account_email: f.closed_account, created_at: f.closed_on } : f, filesOf(m, 'finding', f.id))),
  incidents: (keep) => (m) => m.life.incidents.filter((i) => i.state !== 'Mistake' && keep(i)).map((i) => item(m, `${i.kind}, ${day(i.happened_on)}: ${i.title}. ${i.state === 'Closed' ? 'Closed with a cause.' : 'Not closed.'}${i.answered_on ? ` The customer was answered on ${day(i.answered_on)}.` : ''}`, i.reported_by, i, filesOf(m, 'incident', i.id))),
  changes: (m) => m.life.changes.map((c) => item(m, `${c.size} change: ${c.what}. ${c.status}.`, c.decided_by || c.asked_by, c.decided_by ? { account_email: c.decided_account, created_at: c.decided_on || c.created_at } : c)),
  checks: (m) => m.life.checks.filter((c) => !c.is_reference).slice(0, 1).map((c) => item(m, `Performance check on data to ${day(c.data_to)}: ${{ Within: c.result.gini === null ? 'little shift, and whether it tells good from bad was not tested' : 'within its limits', Watch: 'to watch', Over: 'outside its limits' }[c.state] || c.state}.`, c.run_by, c)),
  fairness: (m) => m.life.fairness.map((f) => item(m, `Customers compared by ${f.attribute.toLowerCase()}, data to ${day(f.data_to)}: ${{ Within: 'no large gap', Watch: 'a gap to watch', Over: 'a large gap' }[f.state] || f.state}. ${fairInWords(f)}`.trim(), f.run_by, f)),
  seconds: (m) => m.life.challenges.map((c) => item(m, `Tested against ${c.other}, data to ${day(c.data_to)}.`, c.run_by, c)),
  overrides: (m) => m.life.overrides.map((o) => item(m, `Decisions against it reviewed, data to ${day(o.data_to)}.`, o.run_by, o)),
  drills: (m) => (m.drills || []).map((d) => item(m, `Switch-off drill on ${day(added(d.created_at))}, ${d.place.toLowerCase()}: ${{ Pass: 'passed', Partly: 'partly passed', Fail: 'not passed' }[d.result]}${d.minutes === null ? '' : `, stopped in ${d.minutes} min`}.`, d.done_by || d.started_by, d, filesOf(m, 'drill', d.id))),
  claim: (k) => (m) => { const c = claimOf(m, k), files = filesOf(m, k); return c ? [item(m, `${CLAIMS[k].say(c.detail)}${k === 'training' && c.earlier?.length ? ` Earlier: ${c.earlier.slice(0, 5).map((e) => `${day(e.trained_on)}, ${e.who.slice(0, 200)}`).join('; ')}.` : ''}${olderVersion(m, k) ? ` This was written for version ${olderVersion(m, k)}. Version ${m.version} is in use now.` : ''}`, c.said_by, c, files)] : files.length ? [item(m, `${CLAIMS[k].name}: a file, with no detail written down.`, files[0].added_by, files[0], files)] : []; },
  // What was signed that day. A later change of the record is said, so an old answer never stands in for the present one.
  kind: (m) => { const k = m.kind_check; return k ? [item(m, `${{ Model: 'A model', Rule: 'A fixed rule', Unsure: 'Not decided' }[k.chosen]}${k.chosen === k.suggested ? '' : `, although the answers pointed to ${k.suggested}`}: ${end(k.reason)} The answers: ${inWords(k.answers)}${kindHolds(m) ? '' : ' The record was changed after this.'}`, k.decided_by, k)] : m.kind && m.kind_reason ? [item(m, `${m.kind}: ${end(m.kind_reason)} The questions were not answered in Halvor.`, null, {})] : []; },
  live: (m) => {
    const a = m.go_live?.approval, r = a?.record || {}, changed = m.go_live?.changed || [];
    if (!a) return [];
    const say = [`Approved to go ${a.to_status.toLowerCase()}${a.ends_on ? ` until ${day(a.ends_on)}` : ''}: ${end(a.reason)}`, r.committee && `Decided by ${r.committee}${r.committee_on ? ` on ${day(r.committee_on)}` : ''}${r.committee_minute ? `, minute ${r.committee_minute}` : ''}.${a.committee_added ? ` That was after the approval, and ${a.committee_added.by} added it on ${day(added(a.committee_added.created_at))}.` : ''}`, r.controls && `Controls until then: ${end(r.controls)}`,
      a.still_open?.length && `Still open that day: ${a.still_open.join('; ')}.`, changed.length && `Changed since: ${changed.map((c) => c.label).join('; ')}.`];
    return [item(m, say.filter(Boolean).join(' '), a.done_by, a, filesOf(m, 'go_live'))];
  },
};
const agents = (say) => (m) => (actsAlone(m) ? say(m) : []);
const contract = SAY.claim('contract'), notice = SAY.claim('notice'), fallback = SAY.claim('fallback');
const complaint = (i) => i.kind === 'Customer complaint';
// Requirement in the gap tracker → the lines of the record that bear on it.
const BEHIND = {
  tiering: [SAY.tier], tier_review: [SAY.tier], independent: [SAY.validations], validate: [SAY.validations], findings: [SAY.validations, SAY.findings], go_live: [SAY.live], senior_committee: [SAY.live], monitor: [SAY.checks], drift: [SAY.checks],
  documents: [SAY.claim('document'), SAY.claim('approved_file')], concentration: [SAY.claim('built_on'), SAY.claim('exit_plan')],
  changes: [SAY.changes], fallbacks: [fallback, SAY.drills], responsibility: [contract, SAY.claim('data_place')], contracts: [contract, SAY.claim('exit_plan')], black_box: [SAY.seconds], bias: [SAY.fairness], stress: [SAY.claim('stress'), SAY.drills], switch_off: [SAY.drills], tell_customers: [notice],
  model_or_rule: [SAY.kind], agents: [agents(SAY.claim('agent')), agents(SAY.drills)], explain: [SAY.claim('explain'), SAY.claim('reasons')], full_list: [SAY.claim('retired')],
  no_harm: [SAY.incidents(complaint)], people: [SAY.claim('training'), SAY.overrides, SAY.incidents((i) => !complaint(i))],
};
// Point of one model → the requirement with the same proof. The others are fields of the record.
const POINT = { tier: 'tiering', validated: 'validate', monitored: 'monitor', fallback: 'fallbacks', contract: 'contracts', fair: 'bias', drilled: 'stress', told: 'tell_customers', findings: 'findings', approved: 'senior_committee', changed: 'changes', went_wrong: 'people', agent_limits: 'agents', reasons: 'explain', stressed: 'stress', explained: 'explain', overruled: 'people', documented: 'documents', built_on: 'concentration', exit: 'contracts', trained: 'people' };
const POINT_FIELDS = { listed: ['model_ref', 'name'], model_or_rule: ['kind', 'kind_reason'], people: ['owner', 'developer', 'validator', 'approver'], details: ['intended_use', 'commissioned_on', 'last_validated_on', 'inputs_from', 'feeds_into', 'past_findings'], type: ['model_type'], agent_limits: ['acts_alone'], switch_off: ['switch_off_by'] };

// A fixed rule stands behind one requirement only: the decision that it is a rule.
const behind = (key, models) => { const list = models.filter((m) => key === 'model_or_rule' || m.kind !== 'Rule'); return (BEHIND[key] || []).flatMap((say) => list.flatMap(say)); };

module.exports = { contractSays, newestClaims, EXPLAIN, olderVersion, canHarm, chases, contractEnded, CLAUSES, clausesOf, EXCEPTION_MONTHS, day, LINES, ABOUT, CLAIMS, MAX_FILE, MAX_ALL, fileType, claimOf, backed, goLive, readLines, openIfLive, openFindings, coversVersion, beforeLive, seenPrint, wider, asAsked, behind, filesOf, kindHolds, canRefuse, readReach, reasonCodes, POINT, POINT_FIELDS, isLive };
