// FILE: tests/modelInventory.round12.test.js
// What experts in identity checks, bank statements, small loans, gold, vehicles,
// housing, small business, digital lending, outsourcing and risk appetite found:
// an alarm that stayed quiet, a branch that hid in the total, letters printed as
// question marks, and a limit that could be loosened without a word.
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round12.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/domain/modelInventory/performance');
const F = require('../lib/domain/modelInventory/fairness');
const OV = require('../lib/domain/modelInventory/overrides');
const VA = require('../lib/domain/modelInventory/deep/values');
const V = require('../lib/domain/modelInventory/validate');
const { easier, settingsDiff } = require('../lib/domain/modelInventory/inspector');
const { printable, openPdf } = require('../lib/domain/modelInventory/pdfKit');
const { CLAIMS } = require('../lib/domain/modelInventory/proof');
const { otherRules } = require('../lib/domain/modelInventory/points');
const { planFor } = require('../lib/domain/modelInventory/validationPlan');
const { computeModel, summarise, todayIST, addMonths } = require('../lib/domain/modelInventory/logic');
const { DEFAULT_SETTINGS } = require('../lib/domain/modelInventory/catalog');
const { meeting } = require('../lib/domain/modelInventory/waitingPaper');

const today = todayIST();
const LIFE = { validations: [], findings: [], changes: [], checks: [], incidents: [], fairness: [], challenges: [], overrides: [] };
const model = (x) => { const m = { id: '1', name: 'M', model_ref: 'M', kind: 'Model', status: 'Live', proofs: [], claims: {}, scores: null, life: LIFE, ...x }; return { ...m, ...computeModel(m, { life: null }), signals: m.signals || null }; };
const csv = (head, rows) => Buffer.from([head, ...rows].join('\n'));
/** The same numbers on every run. */
const dice = (seed) => { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; };

test('impostors that slip through raise an alarm, even when most are still caught', () => {
  const faces = (wrong) => ({ blank: 0, scores: [...Array.from({ length: 5000 }, (_, i) => (i % 50 ? 1 : 0)), ...Array.from({ length: 1000 }, (_, i) => (i < wrong ? 1 : 0))], bad: [...Array(5000).fill(false), ...Array(1000).fill(true)] });
  const how = { higherIsSafer: true, limits: { ...P.DEFAULT_LIMITS, cutoff: 1, psiWatch: 4, psiOver: 5 } };
  const reference = P.runCheck(faces(10), how).result, run = (wrong) => P.runCheck(faces(wrong), { ...how, reference });
  assert.equal(run(10).state, 'Within');
  assert.equal(run(12).state, 'Within', 'two more in a thousand can be chance');
  const r = run(90);
  assert.equal(r.state, 'Over'); assert.ok(r.result.reasons.some((x) => /slip past the cut-off of 1: 9\.0%, against 1\.0%/.test(x)), r.result.reasons.join('\n'));
});

test('a group that is turned away many times as often shows, although nearly all are approved', () => {
  const groups = (list) => ({ rows: 1, blank: 0, groups: list.map(([name, n, approved]) => ({ name, n, approved, known: 0, bad: 0 })) });
  const r = F.compare(groups([['Under 50', 5000, 4950], ['Over 60', 2000, 1760]]));
  assert.equal(r.state, 'Over'); assert.match(r.result.reasons[0], /Over 60: 12% were turned away, against 1% for Under 50\. That is 12 times as often/); assert.equal(r.result.groups.find((g) => g.name === 'Over 60').low, true);
  assert.equal(F.compare(groups([['A', 5000, 4000], ['B', 5000, 3850]])).state, 'Within', '20% and 23% refused');
  assert.equal(F.compare(groups([['A', 2000, 1900], ['B', 2000, 1780]])).state, 'Watch', '5% and 11% refused');
  assert.equal(F.compare(groups([['A', 150, 150], ['B', 150, 149]])).state, 'Within', 'one refusal is chance');
});

test('a score that fails for one product does not hide behind the others', () => {
  const roll = dice(7), rows = (n, product, lift) => Array.from({ length: n }, () => { const bad = roll() < 0.1; return `${Math.round(500 + 200 * roll() - (bad ? lift : 0))},${bad ? 1 : 0},${product}`; });
  const cols = { score: 's', outcome: 'b', product: 'p' }, read = (list) => P.readScores(csv('s,b,p', list), cols);
  const reference = P.runCheck(read([...rows(6000, 'Car loans', 90), ...rows(2000, 'Tractor loans', 90)]), { higherIsSafer: true });
  assert.equal(reference.state, 'Reference'); assert.equal(reference.result.by_product.length, 2); assert.ok(reference.result.by_product[0].edges);
  const now = P.runCheck(read([...rows(6000, 'Car loans', 90), ...rows(1500, 'tractor loans', 5), ...rows(40, 'Bikes', 90)]), { higherIsSafer: true, reference: reference.result });
  const tractor = now.result.by_product.find((p) => p.name === 'tractor loans');
  assert.equal(tractor.state, 'Over'); assert.equal(now.state, 'Over'); assert.ok(now.result.reasons.some((x) => /^tractor loans: It tells good from bad less well/.test(x)));
  assert.equal(now.result.by_product.find((p) => p.name === 'Car loans').state, 'Within'); assert.equal(now.result.by_product.find((p) => p.name === 'Bikes').few, true);
  const fresh = P.runCheck(read([...rows(6000, 'Car loans', 90), ...rows(500, 'Gold loans', 90)]), { higherIsSafer: true, reference: reference.result });
  assert.ok(fresh.result.reasons.some((x) => /No reference for Gold loans/.test(x)));
  assert.ok(P.runCheck(P.readScores(csv('s,b,p', rows(500, 'Car loans', 90)), { score: 's', outcome: 'b' }), { higherIsSafer: true, reference: reference.result }).result.reasons.some((x) => /split by product and this file is not/.test(x)));
  assert.match(P.readScores(csv('s,b,p', rows(500, 'x', 0)), { score: 's', product: 's' }).error, /column of its own/);
});

test('one branch that goes its own way shows, and luck among many branches does not', () => {
  const file = (branches) => csv('model,final,branch', branches.flatMap(([name, n, over]) => Array.from({ length: n }, (_, i) => `1,${i < over ? 0 : 1},${name}`)));
  const run = (b) => { const r = OV.readDecisions(file(b), { model_said: 'model', decided: 'final', where: 'branch' }); assert.equal(r.error, undefined, r.error); return OV.overrides(r); };
  const r = run([['Pune', 1000, 40], ['Nashik', 100, 45], ['Goa', 10, 5]]);
  assert.equal(r.state, 'Watch'); assert.ok(r.result.reasons.some((x) => /One branch or team is over your limit of 10% by more than chance: Nashik, 45 of 100 \(45%\)/.test(x)));
  assert.equal(r.result.by_place[0].name, 'Nashik'); assert.equal(r.result.by_place.at(-1).few, true);
  const many = run([...Array.from({ length: 40 }, (_, i) => [`B${i}`, 50, i === 3 ? 9 : 4])]);
  assert.equal(many.state, 'Within', many.result.reasons.join('\n'));
});

test('values against the truth: too far off, to one side, and in one group only', () => {
  const file = (rows) => ({ live: csv('case,model value,sale price,city', rows) }), cols = { id: 'case', read: 'model value', real: 'sale price', group: 'city', how: 'near' };
  const roll = dice(3), homes = (n, city, lean, from = 0) => Array.from({ length: n }, (_, i) => { const t = 2000000 + Math.round(roll() * 5e6); return `${city}${i + from},${Math.round(t * (1 + lean + (roll() - 0.5) * 0.12))},${t},${city}`; });
  const good = VA.run(file([...homes(200, 'Pune', 0), ...homes(200, 'Surat', 0)]), cols);
  assert.equal(good.state, 'Within', good.result?.headline || good.error); assert.equal(VA.findings({ ...good, label: 'x' }).length, 0);
  const one = VA.run(file([...homes(300, 'Pune', 0), ...homes(60, 'Surat', 0.2)]), cols);
  assert.equal(one.state, 'Over'); assert.match(one.result.headline, /"Surat" stands out/); assert.match(one.result.points.join('\n'), /lets you lend more than the security is worth/);
  assert.equal(VA.findings({ ...one, label: 'Sales of 2026' }, { tier: 'High' })[0].severity, 'High');
  assert.equal(VA.run(file(homes(400, 'Pune', 0.055)), cols).state, 'Watch', 'all a little too high');
  assert.equal(VA.run(file(homes(30, 'Pune', 0).map((r, i) => (i < 4 ? r.replace(/,\d+,/, ',1,') : r))), { ...cols, lean: 40 }).state, 'Cannot tell', 'four of thirty');
  assert.equal(VA.look(file(homes(40, 'Pune', 0))).guess.real, 'sale price'); assert.equal(VA.look(file(homes(40, 'Pune', 0))).guess.how, 'near');
  assert.match(VA.run(file(homes(40, 'Pune', 0)), { ...cols, how: '' }).error, /must be the same, or only close/);
  assert.match(VA.run(file([...homes(40, 'Pune', 0), 'Pune1,5,5,Pune']), cols).error, /twice for the same group/);

  const page = (n, bank, wrong, none = 0) => Array.from({ length: n }, (_, i) => `${bank}${i},${i < wrong ? '1,20,000' : i < wrong + none ? '' : '"1,25,000.00"'},125000,${bank}`.replace('1,20,000', '"1,20,000"'));
  const same = { ...cols, how: 'same' };
  assert.equal(VA.run(file(page(500, 'SBI', 1)), same).state, 'Within', 'the same amount, written in two ways');
  const r = VA.run(file([...page(900, 'SBI', 2), ...page(60, 'PNB', 6, 4)]), same);
  assert.equal(r.state, 'Over'); assert.match(r.result.points.join('\n'), /Over the limit in "PNB": 10 of 60/); assert.match(r.result.points.join('\n'), /4 values were not given at all/);
  assert.match(VA.run(file(page(40, 'SBI', 0).map((x) => x.replace('SBI', 'SBI '))), same).state, /Cannot tell/);
});

test('nine Indian scripts print, and a second one in the same line is marked', async () => {
  for (const t of ['किरन', 'வங்கி அறிக்கை', 'ব্যাংক', 'ಬ್ಯಾಂಕ್', 'బ్యాంక్', 'ബാങ്ക്', 'બેંક', 'ਬੈਂਕ', 'ବ୍ୟାଙ୍କ']) assert.equal(printable(`Reader (${t}) ₹5`), `Reader (${t}) ₹5`);
  assert.equal(printable('வங்கி क'), 'வங்கி ?'); assert.equal(printable('日本'), '??'); assert.equal(printable(null), ''); assert.equal(printable('ব্যাংক।'), 'ব্যাংক।');
  const p = openPdf({ title: 't', organisation: 'o' }); for (const t of ['வங்கி அறிக்கை', 'ব্যাংক', 'ବ୍ୟାଙ୍କ', 'ਬੈਂਕ']) p.para(t);
  assert.ok((await p.finish('x')).length > 5000);
});

test('a contract needs the four clauses of paragraph 45', () => {
  const d = { contract: 'Agreement', documents: '1', audit: '2', exit: '3' };
  assert.equal(CLAIMS.contract.fills(d).vendor_contract, 'No'); assert.equal(CLAIMS.contract.whole(d, today), false); assert.match(CLAIMS.contract.say(d), /Keeping it running: no clause/);
  assert.equal(CLAIMS.contract.fills({ ...d, continuity: '4' }).vendor_contract, 'Yes'); assert.equal(CLAIMS.contract.whole({ ...d, continuity: '4' }, today), true);
});

test('the plan fits a document reader, a valuation, a face check and a GST score', () => {
  const text = (m) => planFor(model(m)).parts.flatMap((p) => p.steps.map((s) => `${s.text} [${s.test?.text || ''}]`)).join('\n');
  const reader = text({ name: 'Bank statement reader', model_type: 'Machine learning', intended_use: 'Reads bank statements into figures' });
  assert.match(reader, /100 real papers/); assert.match(reader, /Values against the truth/); assert.doesNotMatch(reader, /Performance check|score band/);
  for (const m of [{ name: 'Property value estimate' }, { name: 'Gold purity check' }, { name: 'Income estimate' }, { name: 'AVM', intended_use: 'Estimates the market price of a flat' }]) assert.match(text({ ...m, model_type: 'Machine learning' }), /second valuer/, m.name);
  for (const m of [{ name: 'Personal loan application scorecard', intended_use: 'Estimates the chance of default from income and past loans' }, { name: 'Vehicle loan pricing model', intended_use: 'Sets the margin from past payments' }, { name: 'Loan amount or limit model', intended_use: 'Sets how much a customer can borrow' }]) assert.doesNotMatch(text({ ...m, model_type: 'Statistical' }), /second valuer|100 real papers/, m.name);
  const face = text({ name: 'Face match', model_type: 'Vision or biometric' }); assert.match(face, /played on another screen/); assert.match(face, /each time that the vendor changes the software/);
  assert.match(text({ name: 'Business score', model_type: 'Machine learning', inputs_from: 'GSTR-3B, bank account' }), /returns filed late/);
});

test('other rules are named for a model, and only when a word in the record points to them', () => {
  const about = (m) => otherRules(model(m)).map((o) => o.about);
  assert.deepEqual(about({ name: 'App score', intended_use: 'Uses contacts and call logs' }), ['digital lending']);
  assert.deepEqual(about({ name: 'Limit model', intended_use: 'Automatic credit limit increase each quarter' }), ['digital lending']);
  assert.deepEqual(about({ name: 'Bureau score', source: 'Vendor' }), ['outsourcing']);
  assert.deepEqual(about({ name: 'Face match', source: 'In-house' }), ['knowing your customer']);
  assert.deepEqual(about({ name: 'Personal loan scorecard', source: 'In-house', intended_use: 'Ranks applicants' }), []);
  assert.deepEqual(about({ name: 'App score', intended_use: 'Uses contacts', status: 'Decommissioned' }), []);
});

test('two more limits: outside the thresholds, and incidents that are serious or come back', () => {
  const bad = (n, severity = 'Low', on = today) => ({ ...LIFE, incidents: Array.from({ length: n }, () => ({ severity, noticed_on: on })) });
  const list = [model({ id: 'a', life: bad(1, 'High') }), model({ id: 'b', life: bad(2) }), model({ id: 'c', life: bad(1) }), model({ id: 'd', life: bad(2, 'High', addMonths(today, -14)) })];
  const l = Object.fromEntries(summarise(list).limits.map((x) => [x.key, x]));
  assert.deepEqual([l.incidents.count, l.incidents.over, l.outside.count, l.outside.over], [2, true, 0, false]);
  const { outside: _o, incidents: _i, ...three } = DEFAULT_SETTINGS.limits, old = V.stored({ ...DEFAULT_SETTINGS, limits: three }).value;
  assert.deepEqual(old.unset, ['outside', 'incidents']); assert.equal(old.limits.outside, 0.1); assert.deepEqual(V.toStore(old).limits, three);
  assert.equal(summarise(list, old).limits.find((x) => x.key === 'outside').starting, true); assert.equal(summarise(list).limits.find((x) => x.key === 'outside').starting, undefined);
  assert.equal(V.settings({ ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, outside: 2 } }).error, 'Each limit must be between 0% and 100%.');
  assert.equal(easier({ limits: three }, DEFAULT_SETTINGS), false, 'a limit that was not there before is not a looser one'); assert.match(settingsDiff({ limits: { outside: 0.1 } }, { limits: { outside: 0.2 } })[0], /outside their performance limits: 10% became 20%/);

  const { decide } = meeting({ models: list, gaps: [], settings: DEFAULT_SETTINGS, today, limits: summarise(list).limits });
  const r = decide.find((x) => x.kind === 'limit' && /incident/.test(x.what)); assert.match(r.what, /Over the limit\. Live models with a serious or a repeated incident in 12 months: 2 of 4, 50%\. The limit is 5%/); assert.match(r.why, /paragraph 14/);
});

test('a list exported before still comes in: the older heading, the older wording, and settings without the two later limits', async () => {
  const XLSX = require('xlsx'), fs = require('fs'), path = require('path');
  const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
  const wb = XLSX.read(fs.readFileSync(path.join(__dirname, '../lib/domain/modelInventory/model-inventory-template.xlsx')));
  const put = (sheet, find, v) => { const s = wb.Sheets[sheet], at = Object.keys(s).filter((k) => s[k]?.v === find); assert.equal(at.length, 1, find); s[at[0]] = { t: 's', v }; return at[0]; };
  const col = put('Inventory', 'Vendor contract covers documents, audit, continuity and exit?', 'Vendor contract covers documents, audit and exit?').replace(/\d+/, '');
  Object.assign(wb.Sheets.Inventory, { A7: { t: 's', v: 'Z-1' }, B7: { t: 's', v: 'Old score' }, [`${col}7`]: { t: 's', v: 'Yes' } });
  const at = put('Gap checklist', 'Have contracts that give you documents, audit rights for you and the supervisor, a service that keeps running, and a way out.', 'Have contracts that give you documents, audit rights for you and the supervisor, and a way out.');
  wb.Sheets['Gap checklist'][at.replace('C', 'E')] = { t: 's', v: 'In progress' };
  for (const l of ['Live models outside their performance limits', 'Live models with a serious or a repeated incident in 12 months']) put('Settings', l, '');
  const book = await readWorkbook(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'old.xlsx');
  assert.deepEqual(book.models.map((m) => [m.values.model_ref, m.values.vendor_contract]), [['Z-1', 'Yes']]);
  assert.deepEqual(book.settings_left, ['outside', 'incidents']); assert.equal(book.gaps.find((g) => g.gap_key === 'contracts')?.gap_key, 'contracts');
  assert.deepEqual((await readWorkbook(fs.readFileSync(path.join(__dirname, '../lib/domain/modelInventory/model-inventory-template.xlsx')), 't.xlsx')).settings_left, []);
});
