'use strict';
// lib/domain/modelInventory/handover.js — the end of an engagement: one file
// with everything in the inventory, and the record of its deletion.

const crypto = require('crypto');
const { zip } = require('./docx');
const { openPdf, day, SOFT, BLOOD, L } = require('./pdfKit');

// Every table that holds a lender's data, in the order it is deleted. Models go
// first, because deleting one writes a last line of history. The ledger goes last.
// A test compares this list with the database, so a new table cannot be forgotten.
const TABLES = [
  ['mi_models', 'Models'], ['mi_proof_files', 'Contents of proof files'], ['mi_proof_withdrawals', 'Proof files taken back'], ['mi_proofs', 'Proof files'], ['mi_claims', 'Details behind each yes'], ['mi_go_live', 'Approvals to go live'], ['mi_kind_checks', 'Model or rule answers'], ['mi_validations', 'Validations'], ['mi_findings', 'Findings'], ['mi_changes', 'Changes'], ['mi_checks', 'Performance checks'], ['mi_fairness', 'Tests for unequal treatment'], ['mi_challenges', 'Tests against a second score'], ['mi_overrides', 'Reviews of decisions against a model'],
  ['mi_problems', 'Problems that users reported'], ['mi_incident_steps', 'Steps on incidents'], ['mi_incidents', 'Incidents'], ['mi_tier_decisions', 'Tier decisions'], ['mi_switch_tests', 'Switch-off tests'], ['mi_deep_tests', 'Deep tests'], ['mi_scorecards', 'Approved points tables'], ['mi_drill_steps', 'Steps in switch-off drills'], ['mi_drills', 'Switch-off drills'], ['mi_switch_actions', 'Switch-offs'], ['mi_gateways', 'Call routing'], ['mi_gateway_counts', 'Counts of routed calls'],
  ['mi_report_sections', 'Validation report sections'], ['mi_ai_draft_decisions', 'Decisions on AI drafts'], ['mi_ai_drafts', 'AI drafts'], ['mi_ai_switch', 'AI switch'],
  ['mi_suggestion_decisions', 'Decisions on suggestions'], ['mi_suggestions', 'Suggestions'], ['mi_gaps', 'RBI gap tracker'], ['mi_readiness', 'Readiness checks'],
  ['mi_review_finals', 'Final reviews'], ['mi_review_items', 'Review documents, people, tests and judgements'], ['mi_reviews', 'Reviews'],
  ['mi_vendors', 'Vendors and partners'], ['mi_imports', 'Imports'], ['mi_policies', 'Board policy'], ['mi_access_reviews', 'Sign-offs of who has access'], ['mi_former_members', 'People who left the team'], ['mi_limit_decisions', 'Decisions on limits that are passed'], ['mi_settings', 'Settings'], ['mi_account', 'Team rules'], ['mi_invites', 'Open invitations'], ['mi_members', 'Team members'],
  ['mi_sign_log', 'Sign-ins and files taken out'], ['mi_model_versions', 'Earlier versions of models'], ['mi_lifecycle_versions', 'Earlier versions of validations, findings, changes and checks'], ['mi_events', 'History'], ['mi_ledger', 'Tamper check lines'],
];
// These move without anyone changing the record. The ledger's last line stands in for the first two.
const MOVING = new Set(['mi_events', 'mi_ledger', 'mi_gateway_counts', 'mi_sign_log']);
// Fingerprints of secrets are of no use to the lender and should not travel.
const SECRET = ['key_hash', 'code_hash'];

/** Every row of one account: Map table → rows. A proof file is here by its fingerprint; the copy holds the file itself. */
async function readAll(db, userId) {
  const out = new Map();
  for (const [t] of TABLES) if (t === 'mi_proof_files') out.set(t, (await db.query(`SELECT proof_id, octet_length(bytes) AS size, encode(sha256(bytes), 'hex') AS sha256 FROM mi_proof_files WHERE user_id = $1 ORDER BY proof_id`, [userId])).rows);
  else out.set(t, (await db.query(`SELECT to_jsonb(x) - $2::text[] AS r FROM ${t} x WHERE x.user_id = $1 ORDER BY to_jsonb(x)::text COLLATE "C"`, [userId, SECRET])).rows.map((x) => x.r));
  return out;
}
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
/** Changes when anything in the record changes. */
const digest = (all) => sha(JSON.stringify([...all].filter(([t]) => !MOVING.has(t))));

/** A name that is safe in any folder. */
const clean = (s) => String(s).normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._ -]+/gu, '-').replace(/\.{2,}/g, '.').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'file';

/** { company, today, all, files: [[name, Buffer]], pdfs: { shown, total } } → zip */
/** `sign`: signs the list of fingerprints, so that every file in the copy hangs on one signature. */
async function handoverZip({ company, today, all, files, pdfs, sign }) {
  const seen = new Set();
  const list = files.map(([dir, name, ext, buf]) => {
    let path = '';
    for (let i = 1; !path || seen.has(path.toLowerCase()); i++) path = `${dir ? `${dir}/` : ''}${clean(name)}${i > 1 ? ` (${i})` : ''}.${ext}`;
    seen.add(path.toLowerCase());
    return [path, buf];
  });
  for (const [t, label] of TABLES) list.push([`Records/${label}.json`, Buffer.from(`${JSON.stringify(all.get(t), null, 1)}\n`)]);
  const readme = [
    `Everything in the model inventory of ${company}`, `Copied on ${day(today)}.`, '',
    'Model inventory.xlsx      every model with its tier, validations, findings and changes',
    'Board report.pdf          the report for the Board, as of today',
    'RBI evidence report.pdf   what is on record for each paragraph of the guidance',
    'Reviews                   the report and the slides of each full review',
    'Validation reports        one PDF for each validation',
    'Proof files               every file attached as proof, with the Model ID in front',
    'Records                   every line that Halvor holds, as JSON files that any system can read',
    'SHA256SUMS.txt            the fingerprint of each file, to show later that none was changed',
    'SHA256SUMS...json         the signature of that list. The PDFs hold their own',
    'How to check....txt       the same check by hand, what the record files hold, and facts for a certificate in court',
    'Check a file....html      a page that checks a file and its signature, with no account and no network', '',
    ...(pdfs.total > pdfs.shown ? [`Only the latest ${pdfs.shown} of ${pdfs.total} validation reports are here as a PDF. All of them are in Records.`, ''] : []),
    'What is not here: documents sent for a full review, because Halvor keeps only their names and fingerprints, and secret keys, because Halvor keeps only a hash of them.',
    'The file holds names, email addresses and findings about your models. Keep it as you keep the originals.', '',
  ].join('\r\n');
  list.unshift(['Read me first.txt', Buffer.from(readme)], ['How to check this copy.txt', Buffer.from(RECIPE(company, today))]);
  const sums = Buffer.from(list.map(([n, b]) => `${sha(b)}  ${n}\n`).join(''));
  list.push(['SHA256SUMS.txt', sums], ['SHA256SUMS.txt.signature.json', Buffer.from(JSON.stringify(await sign(sums), null, 1))]);
  return zip(list);
}

/** The proof that is kept, as a page. */
function erasureRecord({ company, erased_by: by, elsewhere, counts, copy_sha256: copy, copy_on: copyOn, seal, account_email: account, at }) {
  const { write, para, h2, table, at: pos, finish } = openPdf({ title: `Record of deletion, ${company}`, organisation: company });
  const rows = TABLES.map(([t, label]) => [label, counts[t] || 0]).filter(([, n]) => n);
  write(company, L, pos.y, { size: 10, color: SOFT }); pos.y += 24;
  para('Record of deletion', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`The model inventory of ${company} was deleted from Halvor on ${at}, India time.`, { size: 11, after: 14 });
  table([{ h: 'What happened', w: 2, get: (r) => r[0] }, { h: '', w: 5, get: (r) => r[1] }], [
    ['Deleted by', by], ['Signed in as', account || 'Not recorded'], ['Copy given first', `Made on ${day(copyOn)}, after the last change. Fingerprint (SHA-256): ${copy}`],
    ['Last line of the history', `Line ${seal.entries}. Seal: ${seal.hash}`], ['Copies outside Halvor', elsewhere || 'Nothing was written down about these.'],
  ]);
  h2('What was deleted', 'After the deletion Halvor counted again and found none of these left.');
  table([{ h: 'Kind', w: 5, get: (r) => r[0] }, { h: 'Lines', w: 1, get: (r) => r[1].toLocaleString('en-IN'), align: 'right' }], rows, 'Nothing was on record.');
  h2('What this does not cover', undefined, 150);
  para('Backups of the database. They still hold the data until they run out, unless the line "Copies outside Halvor" says otherwise.');
  para('Sign-in accounts, the server\'s own logs, and anything kept in other parts of Halvor than the model inventory.');
  para('Files that anyone downloaded, printed or sent by email.');
  para('Halvor keeps the facts on this page until the account is closed, so that the deletion can be shown later. It keeps nothing else from the inventory.');
  return finish(`${company}. Record of deletion. Prepared in Halvor.`);
}

/** What a stranger needs to check the copy without Halvor. */
const RECIPE = (company, today) => [
  `How to check this copy without Halvor`, '',
  '1. The files. SHA256SUMS.txt has one line for each file: its fingerprint (SHA-256), two spaces and its name.', '   On Linux or a Mac, in this folder:  sha256sum -c SHA256SUMS.txt   or   shasum -a 256 -c SHA256SUMS.txt', '',
  '2. The history. Records/Tamper check lines.json holds one link for each line of history, in the order of seq.', '   hash = SHA-256 of  prev_hash|seq|line_table|line_id|line_hash , joined with the sign | and read as UTF-8.', '   prev_hash is the hash of the link before, and empty for the first one. This Python script checks them all:', '',
  '   import json, hashlib', '   before = ""', '   for x in sorted(json.load(open("Records/Tamper check lines.json", encoding="utf8")), key=lambda x: int(x["seq"])):', '       text = "|".join([before, str(x["seq"]), x["line_table"], x["line_id"], x["line_hash"]])',
  '       assert x["prev_hash"] == before and x["hash"] == hashlib.sha256(text.encode()).hexdigest(), x["seq"]', '       before = x["hash"]', '   print("The chain holds. Its last link is", before)', '',
  '   Compare that last link with the seal on an older signed report. The older seal must be a link in this chain too.', '   line_hash is made inside the database from the whole line, so a changed line shows in Halvor under Record check, and not with this script.', '',
  '3. What the record files hold. Each file in Records is a list with one entry for each line of one table.', '   id           the number of the line', '   model_id     the model it belongs to: the same id as in Models.json', '   user_id      the account that owns the inventory', '   account_email, signed in as   the sign-in that wrote it', '   ..._by, said_by   the name that person typed', '   ..._on       a day, year first', '   created_at   the moment it was written, in UTC', '   detail       the rest of what was written, by name', '   row_data     how the whole line looked at that moment (earlier versions)', '   sha256       the fingerprint of an attached file, which is in the folder Proof files', '',
  '4. If this copy goes to a court in India', `   Section 63(4) of the Bharatiya Sakshya Adhiniyam, 2023 asks for a certificate, in the form printed in the Schedule of that Act.`, '   These are the facts it needs from here. Halvor does not write the certificate, and this is not legal advice.', `   Whose record:           ${company}`, `   Copied on:              ${day(today)}`, '   Made by the program:    Halvor, on the computer: [name, make and serial number]', '   Fingerprint method:     SHA-256', '   Fingerprints:           SHA256SUMS.txt, and of that file itself: [run sha256sum on it]', '   In charge of the computer: [name and position]', '   Working properly in that time: [yes, or what went wrong and when]', '   Who may sign the part for the expert is not settled. Ask your lawyer before you rely on a certificate.', '',
].join('\r\n');

module.exports = { RECIPE, clean, TABLES, readAll, digest, sha, handoverZip, erasureRecord };
