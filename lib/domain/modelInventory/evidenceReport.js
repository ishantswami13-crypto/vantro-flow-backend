'use strict';
// lib/domain/modelInventory/evidenceReport.js — the RBI evidence report as a PDF.

const { openPdf, day, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');
const { OTHER_RULES, RBI } = require('./catalog');
const { AREAS } = require('./evidence');
const { todayIST } = require('./logic');
const { NONE } = require('./inspector');
const { exhibits, label } = require('./evidencePack');

const added = (f) => todayIST(new Date(f.created_at));
// What a person typed stays as they wrote it while the record moves on, so it carries its day and its sign-in.
const noted = (r, key) => { const x = r.noted?.[key]; return x ? `Your note of ${day(x.on)}${x.by ? `, from ${x.by}` : ''}: ` : 'Your note: '; };
const some = (models) => models.slice(0, 6).map((m) => m.name).join(', ') + (models.length > 6 ? ` and ${models.length - 6} more` : '');

function evidenceReport({ organisation, today, evidence, seal, preparedBy, demo = false }) {
  const { doc, at, write, room, para, h2, table, finish } = openPdf({ title: `RBI evidence report, ${organisation}`, organisation });
  const { rows, counts, byModel, clashes } = evidence;
  write(organisation + (demo ? ' (made-up lender, for demonstration)' : ''), L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('RBI evidence report', { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`What you can show today against each part of the RBI's model risk guidance of ${day(RBI.date)}. Position on ${day(today)}.`, { color: SOFT, size: 10, after: 18 });
  [[counts.shown, 'Shown by the record'], [counts.written, 'Our statement only, no proof'], [counts.open, 'Open'], [counts.na, 'Not applicable']].forEach(([n, label], i) => {
    const tw = (W - 30) / 4, tx = L + i * (tw + 10);
    doc.roundedRect(tx, at.y, tw, 66, 5).fill(WASH);
    write(String(n), tx + 12, at.y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, at.y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  at.y += 82;
  para(`Of ${counts.total} requirements. "Shown" means the record in Halvor shows it and nothing is open. "Written" means people typed it in, and Halvor holds no file or passed test behind it. Everything else is open.`, { after: 4 });
  if (clashes) para(`${clashes === 1 ? 'One requirement is' : `${clashes} requirements are`} marked done, but the record shows something open, so ${clashes === 1 ? 'it counts' : 'they count'} as open. Look at ${clashes === 1 ? 'it' : 'these'} first.`, { color: BAD });

  if (evidence.unconfirmed) para(`${evidence.unconfirmed === 1 ? 'One entry is' : `${evidence.unconfirmed} entries are`} not confirmed as live or not. The lines about live models do not count ${evidence.unconfirmed === 1 ? 'it' : 'them'}, and say so.`, { color: BAD });

  if (byModel.length) {
    h2('What is open, by model', 'The riskiest models come first. The number is the paragraph of the guidance.');
    table([{ h: 'Model', w: 2.4, get: (m) => `${m.name}\n${m.model_ref}` }, { h: 'Open points and paragraphs', w: 6, get: (m) => m.points.map((p) => `${p.text} (${p.paragraph})`).join('; ') }], byModel.slice(0, 200));
    if (byModel.length > 200) para(`${byModel.length - 200} more models have open points. See the inventory.`, { size: 8.5, color: SOFT });
  }
  h2('What an inspector will ask about', 'Found in the record itself. None of these is a fault by itself, but have an answer ready.');
  if (!evidence.inspector.length) para(NONE, { size: 9.5 });
  for (const g of evidence.inspector) {
    room(120);
    para(`${g.title} (${g.rows.length})`, { f: 'bold', size: 9.5, after: 3 });
    table([{ h: 'Model', w: 2.2, get: (x) => (x.model ? `${x.model.name}\n${x.model.model_ref}` : 'Whole company') }, { h: 'What the record shows', w: 5.4, get: (x) => x.text }, { h: 'Sign-in and date', w: 2.4, get: (x) => [x.who, x.on ? day(x.on) : ''].filter(Boolean).join('\n') || '-' }], g.rows.slice(0, 60));
    if (g.rows.length > 60) para(`${g.rows.length - 60} more are on the Whole company page of the RBI check.`, { size: 8.5, color: SOFT });
  }
  for (const area of AREAS) {
    h2(area, undefined, 170);
    table([
      { h: 'Para', w: 0.9, get: (r) => r.paragraph },
      { h: 'What it asks', w: 3, get: (r) => r.ask },
      { h: 'State', w: 1.1, f: 'bold', get: (r) => r.state, color: (r) => (r.state === 'Open' ? BAD : INK) },
      { h: 'On record', w: 3.2, get: (r) => [...r.lines, r.evidence ? `${noted(r, 'evidence')}${r.evidence}` : '', r.state === 'Not applicable' ? `Why: ${r.missing}` : ''].filter(Boolean).join('\n') || 'Nothing in Halvor' },
      { h: 'Open', w: 2.8, get: (r) => [...(r.clash ? [r.against ? 'Marked not applicable, but:' : 'Marked done, but:'] : []), ...r.open.map((o) => `${o.text}${o.models.length ? `: ${some(o.models)}` : ''}`), r.state === 'Open' && r.missing ? `${noted(r, 'missing')}${r.missing}` : '', r.state === 'Open' ? (r.owner ? `${r.owner}${r.due_on ? `, by ${day(r.due_on)}` : ''}` : 'No owner yet') : ''].filter(Boolean).join('\n') || '-', color: (r) => (r.clash ? BAD : INK) },
    ], rows.filter((r) => r.area === area));
  }
  const back = rows.filter((r) => r.state !== 'Not applicable' && r.proof).flatMap((r) => [...r.proof.files.map((f) => ({ r, claim: 'Whole company', by: f.added_by, account: f.account_email, on: added(f), files: [f] })), ...r.proof.items.map((x) => ({ r, ...x }))])
    // A cell holds so much. More files go on lines of their own.
    .flatMap((x) => (x.files.length <= 6 ? [x] : Array.from({ length: Math.ceil(x.files.length / 6) }, (_, i) => ({ ...x, claim: i ? 'The same, more files' : x.claim, files: x.files.slice(i * 6, i * 6 + 6) }))));
  const no = new Map(exhibits(rows).map((x) => [x.file.id, label(x.no)]));
  if (back.length) {
    h2('What stands behind each answer', 'Each line of the record with its file, who gave it and the day it was added. The evidence pack holds each file under its exhibit number. The characters under a file are the start of its fingerprint (SHA-256). A line with no file is what someone wrote in Halvor, and no more.');
    table([
      { h: 'Para', w: 0.9, get: (x) => x.r.paragraph },
      { h: 'Claim', w: 4.4, get: (x) => `${x.model ? `${x.model.name}. ` : ''}${x.claim}` },
      { h: 'File', w: 2.4, get: (x) => x.files.map((f) => `${no.has(f.id) ? `${no.get(f.id)}: ` : ''}${f.file_name}\n${f.sha256.slice(0, 16)}`).join('\n') || 'No file' },
      { h: 'Who and when', w: 2.3, get: (x) => [x.by, x.account && x.account !== x.by ? `Sign-in: ${x.account}` : '', x.on ? day(x.on) : ''].filter(Boolean).join('\n') },
    ], back);
  }
  if (seal) {
    h2('Seal of the record', 'Type this seal in Halvor under Record check to see that nothing up to this report was changed.', 110);
    para(`${seal.entries} lines`, { size: 9, after: 2 });
    para(seal.hash, { size: 9 });
  }
  para(`The guidance: ${RBI.title}, ${day(RBI.date)}, shortened to our own words. "Shown" means the record has it, not that anyone checked it is true. This is not legal advice, and it does not make a lender compliant. ${OTHER_RULES}`, { size: 8.5, color: SOFT });
  return finish(`${organisation}. RBI evidence on ${day(today)}. Prepared in Halvor${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

module.exports = { evidenceReport };
