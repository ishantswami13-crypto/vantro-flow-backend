'use strict';
// lib/domain/modelInventory/deep/report.js — one deep test as a PDF, to file as
// evidence. A clean result gets the same report as a bad one.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('../pdfKit');
const { TESTS } = require('./index');
const { byHand } = require('./byHand');

const VERDICT = { Within: 'Nothing found', Watch: 'To watch', Over: 'Something was found', 'Cannot tell': 'Cannot tell' };

function deepReport({ organisation, today, model, test: t, scorecard, preparedBy, seal, demo }) {
  const kind = TESTS[t.kind], r = t.result;
  const { at, write, para, h2, table, finish } = openPdf({ title: `${kind.title}, ${model.name}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para(kind.title, { f: 'serif', size: 32, color: BLOOD, after: 4 });
  para(`${model.name} (${model.model_ref})`, { size: 12, after: 4 });
  para(kind.asks, { color: SOFT, after: 14 });
  if (demo) para('Demo lender. Every name and number is made up.', { color: BAD });
  para(r.headline, { f: 'serif', size: 15, after: 14 });

  const facts = [
    ['Result', VERDICT[t.state], t.state === 'Over'], ['Data', `${t.label}, up to ${day(t.data_to)}`], ['Run by', `${t.run_by}${t.account_email ? `, signed in as ${t.account_email}` : ''}, ${day(t.on)}`],
    ...(scorecard ? [['Approved scorecard', `Version ${scorecard.version}, approved by ${scorecard.approved_by} on ${day(scorecard.approved_on)}. Put in Halvor on ${day(scorecard.on)}${scorecard.account_email ? ` from the account ${scorecard.account_email}` : ''}`]] : []),
    ['RBI guidance', `Paragraphs ${kind.paragraphs}. The guidance gives no numbers; the limits are Halvor's own`],
    ...t.files.map((f, i) => [t.files.length > 1 ? `File ${i + 1}, fingerprint` : 'File, fingerprint', f.sha256]),
  ];
  table([{ h: 'Recorded', w: 2, get: (x) => x[0] }, { h: '', w: 6, get: (x) => x[1], color: (x) => (x[2] ? BAD : INK) }], facts);
  h2('In numbers');
  table([{ h: 'What', w: 3, get: (n) => n.label }, { h: 'Value', w: 2, f: 'bold', get: (n) => n.value }, { h: '', w: 4, get: (n) => n.note || '' }], r.numbers);
  const hand = byHand(t.kind, t.settings);
  h2('What was set by hand', 'Chosen or typed before the run. Another choice can give another result.');
  table([{ h: 'What', w: 3, get: (x) => x[0] }, { h: 'Set to', w: 6, get: (x) => x[1] }], hand, 'Nothing. Halvor worked everything out from the files.');
  h2('What was found');
  for (const p of r.points) para(p, { after: 6 });
  for (const x of r.tables) {
    h2(x.title, x.note);
    if (x.columns.length <= 7) { table(x.columns.map((h, i) => ({ h, w: i ? 1 : 1.7, get: (row) => row[i] })), x.rows, 'None.'); continue; }
    // Too wide for the page: a block for each row, up to five beside each other.
    for (let i = 0; i < x.rows.length; i += 5) { const some = x.rows.slice(i, i + 5); table([{ h: x.columns[0], w: 1.6, get: (k) => x.columns[k] }, ...some.map((row) => ({ h: String(row[0]), w: 1.4, get: (k) => row[k] }))], x.columns.map((_, k) => k).slice(1)); }
  }
  h2('What this test does not show');
  for (const p of r.cannot) para(p, { color: SOFT, after: 5 });
  para(`The files were read and not kept. Anyone with the same files can check their fingerprints (SHA-256) and run the test again.${seal ? ` History at printing: line ${seal.entries}, ${seal.hash}.` : ''}`, { size: 8, color: SOFT });
  return finish(`${organisation}. ${kind.title}, ${model.model_ref}. Printed ${day(today)}${preparedBy ? ` from the account ${preparedBy}` : ''}.`);
}

module.exports = { deepReport };
