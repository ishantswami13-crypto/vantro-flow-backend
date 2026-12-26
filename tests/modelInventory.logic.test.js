// FILE: tests/modelInventory.logic.test.js
// Model inventory rules (lib/domain/modelInventory): scoring, tiers, due
// dates, missing fields, limits, the gap tracker and reading the workbook.
// No database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const C = require('../lib/domain/modelInventory/catalog');
const L = require('../lib/domain/modelInventory/logic');
const V = require('../lib/domain/modelInventory/validate');
const { readWorkbook, cellDate } = require('../lib/domain/modelInventory/importWorkbook');
const { boardReport } = require('../lib/domain/modelInventory/report');

const today = '2026-12-24';
const TEMPLATE = path.join(__dirname, '..', 'lib', 'domain', 'modelInventory', 'model-inventory-template.xlsx');
const full = {
  model_ref: 'M-1', name: 'Loan scorecard', kind: 'Model', kind_reason: 'It estimates.', status: 'Live', intended_use: 'New loans', model_type: 'Machine learning', source: 'In-house',
  owner: 'Asha', developer: 'Team A', validator: 'Team V', approver: 'Committee', commissioned_on: '2025-01-01', last_validated_on: '2026-06-01', inputs_from: 'Bureau', feeds_into: 'Offers',
  fallback: 'Officer decides', switch_off_by: 'CRO', past_findings: 'None', scores: [3, 2, 3, 2, 2, 2, 2, 2, 2, 2, 1], scored_on: '2026-08-01',
};
const decision = (m, over = {}) => ({ scores: m.scores, calc_tier: L.calcScore(m.scores).tier, tier_after: L.calcScore(m.scores).tier, decided_on: '2026-08-02', ...over });

test('the score runs from 0 to 100 and the two serious cases are always High', () => {
  assert.equal(L.calcScore(Array(11).fill(1)).score, 0);
  assert.equal(L.calcScore(Array(11).fill(3)).score, 100);
  assert.equal(L.calcScore(Array(11).fill(2)).tier, 'Medium');
  const harm = L.calcScore([3, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(harm.tier, 'High');
  assert.ok(harm.score < 60 && harm.forced);
  assert.equal(L.calcScore([1, 3, 1, 1, 1, 1, 1, 1, 3, 1, 1]).tier, 'High');
  const off = { ...C.DEFAULT_SETTINGS, alwaysHigh: { decidesAndHarms: false, bigMoneyRegulated: false } };
  assert.notEqual(L.calcScore([3, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1], off).tier, 'High');
  assert.equal(L.calcScore([1, 2]), null);
  assert.equal(L.calcScore(null), null);
});

test('months are added like Excel does, and today is the date in India', () => {
  assert.equal(L.addMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(L.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(L.addMonths('2026-12-24', 12), '2027-12-24');
  assert.equal(L.todayIST(new Date('2026-12-24T19:00:00Z')), '2026-12-25');
});

test('a complete, approved model has nothing missing and nothing to fix', () => {
  const m = L.computeModel(full, { decision: decision(full), lastPass: '2026-10-01', today });
  assert.equal(m.tier, 'High');
  assert.equal(m.tier_approved, true);
  assert.deepEqual(m.missing, []);
  assert.deepEqual(m.attention, []);
  assert.equal(m.next_validation_on, '2027-06-01');
  assert.equal(m.next_switch_test_on, '2027-04-01');
});

test('a changed tier counts, and a rescore never lowers the tier until a person approves', () => {
  const changed = L.computeModel(full, { decision: decision(full, { tier_after: 'Medium' }), today });
  assert.equal(changed.tier, 'Medium');
  assert.equal(changed.tier_approved, true);
  const low = { ...full, scores: Array(11).fill(1), scored_on: '2026-12-01' };
  const after = L.computeModel(low, { decision: decision(full), today });
  assert.equal(after.calc.tier, 'Low');
  assert.equal(after.tier, 'High', 'the approved tier holds until someone approves the lower one');
  assert.equal(after.tier_approved, false);
  assert.ok(after.attention.includes('Tier not approved by the risk team'));
  const again = L.computeModel({ ...full, scored_on: '2026-12-01' }, { decision: decision(full), today });
  assert.equal(again.tier_approved, false, 'a yearly rescore needs a new approval, even with the same scores');
});

test('"Not public" is not an answer', () => {
  const m = L.computeModel({ ...full, owner: 'Not public', validator: 'Not public', fallback: 'Not public', switch_off_by: 'Not public', source: 'Vendor', vendor: 'Not public', vendor_contract: 'Not public' }, { decision: decision(full), lastPass: '2026-10-01', today });
  assert.deepEqual(m.missing, ['Owner', 'Validator']);
  assert.deepEqual(m.attention, ['No fallback', 'Nobody named to switch it off', 'Vendor contract gap']);
});

test('a fixed rule needs five things and no tier; a retired model has nothing to fix', () => {
  const rule = L.computeModel({ model_ref: 'R-1', name: 'Minimum age', kind: 'Rule', status: 'Live' }, { today });
  assert.equal(rule.tier, 'Not needed');
  assert.deepEqual(rule.missing, ['Why decided', 'Intended use', 'Owner', 'Approver']);
  assert.deepEqual(rule.attention, []);
  assert.deepEqual(L.computeModel({ ...full, status: 'Decommissioned', fallback: null }, { today }).attention, []);
});

test('the limits count live models only, not rules', () => {
  const live = { ...full, ...L.computeModel({ ...full, last_validated_on: '2020-01-01' }, { decision: decision(full), lastPass: '2026-10-01', today }) };
  const rule = { kind: 'Rule', status: 'Live', vendor: 'X', ...L.computeModel({ kind: 'Rule', status: 'Live' }, { today }) };
  const s = L.summarise([live, rule]);
  assert.equal(s.live, 1);
  assert.equal(s.limits[0].now, 1);
  assert.equal(s.limits[0].over, true);
  assert.equal(L.summarise([]).limits.some((l) => l.over), false);
});

test('gap tracker: every requirement has a paragraph and its check follows the answers', () => {
  assert.equal(C.GAPS.length, 35);
  assert.equal(new Set(C.GAPS.map((g) => g.key)).size, 35);
  assert.ok(C.GAPS.every((g) => /\d/.test(g.paragraph)));
  const rows = [
    { gap_key: 'policy', status: 'Done' }, { gap_key: 'applies', status: 'Done', evidence: 'Legal note' }, { gap_key: 'agents', status: 'Not applicable' },
    { gap_key: 'bias', status: 'In progress', owner: 'Asha', due_on: '2026-12-23' }, { gap_key: 'drift', status: 'In progress', owner: 'Asha', due_on: today }, { gap_key: 'explain', status: 'In progress', owner: 'Asha' },
  ];
  const gaps = L.computeGaps(rows, [], L.summarise([]), today);
  const check = (k) => gaps.find((g) => g.key === k).check;
  assert.deepEqual(['policy', 'applies', 'agents', 'bias', 'drift', 'explain', 'stress'].map(check), ['No evidence', 'Done', 'Say why', 'Overdue', 'On time', 'No due date', 'No owner']);
  const t = L.gapTotals(gaps, today);
  assert.deepEqual([t.total, t.done, t.notApplicable, t.open, t.overdue], [35, 1, 0, 34, 1], 'done without evidence and not applicable without a reason are still open');
});

test('dates: Excel numbers, Indian day-first dates, and nonsense', () => {
  assert.equal(cellDate(46380), '2026-12-24');
  assert.equal(cellDate('24/12/2026'), '2026-12-24');
  assert.equal(cellDate('5-Jan-2027'), '2027-01-05');
  assert.equal(cellDate('2026-02-30'), null);
  assert.equal(cellDate('soon'), null);
  assert.equal(V.isoDate('2026-13-01'), null);
});

test('settings are refused when they do not add up', () => {
  const s = (f) => { const x = JSON.parse(JSON.stringify(C.DEFAULT_SETTINGS)); f(x); return V.settings(x); };
  assert.deepEqual(V.settings(C.DEFAULT_SETTINGS).value, C.DEFAULT_SETTINGS);
  assert.match(s((x) => { x.weights.Other = 0.5; }).error, /100%/);
  assert.match(s((x) => { x.cutoffs.Medium = 70; }).error, /higher/);
  assert.match(s((x) => { x.months.High.validate = 0; }).error, /whole number/);
});

test('the template: wording matches the catalog, and its example rows are not imported', async () => {
  const wb = XLSX.read(fs.readFileSync(TEMPLATE));
  const rows = (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' });
  const heads = rows('Inventory')[3];
  for (const f of C.FIELDS) assert.ok(heads.includes(f.heading), f.heading);
  assert.deepEqual(rows('Risk score')[3].slice(2, 13), C.FACTORS.map((f) => f.name));
  assert.deepEqual(rows('Gap checklist').slice(4, 39).map((r) => [r[0], String(r[1]), r[2]]), C.GAPS.map((g) => [g.area, g.paragraph, g.ask]));
  const book = await readWorkbook(fs.readFileSync(TEMPLATE), 'template.xlsx');
  assert.deepEqual([book.models.length, book.tests.length, book.gaps.length], [0, 0, 0]);
  assert.equal(book.skipped.length, 2);
  assert.deepEqual(book.settings, C.DEFAULT_SETTINGS);
});

test('a CSV with the same headings imports, and bad rows say why', async () => {
  const csv = 'Model ID,Model name,Status,Type of model,Last validated\nA-1,Bureau score,Live,Statistical,01/02/2026\nA-1,Twice,Live,,\n,No ID,Live,,\nA-2,Odd,Sleeping,Magic,soon\n';
  const book = await readWorkbook(Buffer.from(csv), 'x.csv');
  assert.equal(book.models[0].values.last_validated_on, '2026-02-01');
  assert.deepEqual(book.skipped.map((s) => s.reason), ['ID used twice in this file', 'No Model ID']);
  assert.equal(book.models[1].warnings.length, 3);
  assert.ok((await readWorkbook(Buffer.from('a\n1\n'), 'x.csv')).error);
  assert.ok((await readWorkbook(Buffer.from('not a workbook'), 'x.xlsx')).error);
});

test("a lender's own list: the columns are guessed, a person decides, and changed words are reported", async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Notes'], ['Kept by risk']]), 'Read me');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Register of models, FY27'], [], ['Sr', 'Name of the Model', 'Purpose', 'Model Status', 'Built by', 'Technique', 'Model Owner', 'Last Validation Date', 'Go-live date'],
    [1, 'Loan score', 'Approve loans', 'Active', 'Inhouse', 'XGBoost', 'Asha', '05/03/2026', 46000], [2, 'Bureau score', 'Credit check', 'Retired', 'Third party', 'Magic', 'Ravi', null, null], [3, 'loan score', '', 'Active', '', '', '', '', ''], [4, null, 'No name', '', '', '', '', '', '']]), 'Models');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const { match } = await readWorkbook(buf, 'x.xlsx');
  assert.deepEqual([match[0].sheet, match[0].row, match[0].lines], ['Models', 2, 4]);
  assert.deepEqual(match[0].map, { name: 1, intended_use: 2, status: 3, source: 4, model_type: 5, owner: 6, last_validated_on: 7, commissioned_on: 8 });
  const read = (map) => readWorkbook(buf, 'x.xlsx', { columns: JSON.stringify({ sheet: 'Models', row: 2, map }) });
  const book = await read(match[0].map);
  assert.deepEqual(book.models.map((m) => [m.model_ref, m.name, m.values.status, m.values.source, m.values.model_type, m.values.last_validated_on]), [[null, 'Loan score', 'Live', 'In-house', 'Machine learning', '2026-03-05'], [null, 'Bureau score', 'Decommissioned', 'Vendor', undefined, undefined]]);
  assert.ok(book.notes.includes('"Active" in Status was read as Live (1 row).'), book.notes.join('|'));
  assert.equal(book.models[1].warnings.length, 1, 'a word nobody knows is left out and said');
  assert.deepEqual(book.skipped.map((s) => s.line), [6, 7]);
  assert.match((await read({ status: 3 })).error, /model name/);
  assert.match((await read({ name: 1, owner: 1 })).error, /twice/);
  assert.ok((await read({ name: 1, owner: -1 })).error);
  for (const bad of ['{', 'null', '{"sheet":"Nope","row":0,"map":{"name":0}}', '{"sheet":"Models","row":99999,"map":{"name":0}}']) assert.ok((await readWorkbook(buf, 'x.xlsx', { columns: bad })).error, bad);
  // A heading that Halvor does not know always opens the matching screen, and is named after it.
  const odd = Buffer.from('Model ID,Model name,Colour\nA,B,C\n'), first = (await readWorkbook(odd, 'x.csv')).match[0];
  assert.deepEqual((await readWorkbook(odd, 'x.csv', { columns: JSON.stringify({ sheet: first.sheet, row: first.row, map: first.map }) })).unread, ['Colour']);
});

test('the Board report is a PDF for an empty inventory, for long text and for Hindi names', async () => {
  const build = (models) => {
    const summary = L.summarise(models), gaps = L.computeGaps([], models, summary, today);
    return boardReport({ organisation: 'Test Finance', preparedBy: 'a@b.invalid', today, models, summary, gaps, gapTotals: L.gapTotals(gaps, today), settings: C.DEFAULT_SETTINGS, decisions: [{ action: 'Changed', calc_tier: 'High', tier_after: 'Medium', reason: 'word '.repeat(700), decided_by: 'आशा वर्मा', decided_on: today, name: '模型', model_ref: 'M-1' }] });
  };
  const many = Array.from({ length: 60 }, (_, i) => ({ ...full, model_ref: `M-${i}`, name: 'Long name '.repeat(18).trim(), ...L.computeModel(full, { today }) }));
  for (const models of [[], many]) {
    const pdf = await build(models);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 20000);
    // The footers once added two blank pages for every real one.
    const pages = pdf.toString('latin1').match(/\/Type \/Page\b/g).length;
    if (!models.length) assert.ok(pages <= 5, `${pages} pages`);
  }
});
