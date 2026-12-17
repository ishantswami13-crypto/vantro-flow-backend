// Supplier-delay replay on a customer's own exports (scripts/deep-core/replay.js):
// questions first, answers kept between runs, then the same answer the
// Kestrel demo gives. SYNTHETIC files only; pure, no network.
// Run: node tests/deepCoreReplay.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { replay, boardCsv } = require('../scripts/deep-core/replay');

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const KESTREL = path.join(ROOT, 'bench/deep-core/datasets/kestrel-cells');
let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(dir, f));
const man = JSON.parse(fs.readFileSync(path.join(KESTREL, 'manifest.json'), 'utf8'));
const args = [dir, '--as-of', '2026-12-10', '--currency', 'TWD', '--delay', 'PO-26-2611=2027-01-15', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7'];

try {
  check('first run asks, writes questions.md and an answers template, runs nothing', () => {
    const r = replay(args);
    assert.equal(r.status, 'QUESTIONS');
    assert.equal(r.exitCode, 2);
    assert.ok(r.questions.length >= 1);
    const t = JSON.parse(fs.readFileSync(r.answersFile, 'utf8'));
    for (const q of r.questions) assert.equal(t.answers[q.id].decision, '', 'no answer is pre-filled');
    // "Std Cost" (2,450,000.00) is money, not an identifier: "Unit Cost" on the PO is read as the
    // unit cost, not offered as a reference to the item master.
    assert.ok(!r.questions.some((q) => q.id === 'ref:3-kestrel-open-po.csv:Unit Cost'), 'no money column is treated as a key');
    assert.ok(fs.existsSync(path.join(dir, 'northmore-replay/questions.md')));
    assert.ok(!fs.existsSync(path.join(dir, 'northmore-replay/replay-summary.md')));
  });
  check('a blank or unknown decision is not taken as an answer', () => {
    const f = path.join(dir, 'northmore-replay/answers.json');
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    const first = Object.keys(t.answers)[0];
    t.answers[first].decision = 'yes please';
    fs.writeFileSync(f, JSON.stringify(t));
    assert.equal(replay(args).status, 'QUESTIONS');
  });
  check('answered: same at-risk orders and value as the Kestrel demo (NT$10,210,000)', () => {
    const f = path.join(dir, 'northmore-replay/answers.json');
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const id of Object.keys(t.answers)) t.answers[id].decision = (man.answers[id] || { decision: 'CONFIRM' }).decision;
    fs.writeFileSync(f, JSON.stringify(t));
    const r = replay(args);
    assert.equal(r.status, 'DONE', r.error || '');
    const fnd = r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
    assert.deepEqual([...fnd.affected.orders].sort(), ['SO-26-7001', 'SO-26-7002']);
    assert.equal(fnd.money.amount, 10210000);
    const md = fs.readFileSync(path.join(dir, 'northmore-replay/replay-summary.md'), 'utf8');
    assert.match(md, /TWD 10,210,000/);
    assert.match(md, /PLACEHOLDER/, 'default contract terms are labelled');
    assert.match(md, /0 messages sent/);
    // Telling the customers is the recommendation: one draft each, with the new date (robots 15 Jan + 21 days).
    assert.match(md, /- \*\*Precision Shafts Co\*\*: "A note about SO-26-7001 \(1 x Machine-tending cell, 6-axis, twin CNC\), due 20 Jan 2027: we now expect to ship it by 5 Feb 2027\. The reason: a delivery from our supplier is arriving late\./);
    assert.doesNotMatch(md, /Arcwell[^\n]*"A note/, 'the supplier is not named in a customer note');
    assert.match(md, /## In short\n\n- \*\*TWD 10,210,000\*\* of customer orders \(SO-26-7001, SO-26-7002\) become late because Arcwell Robotics moved PO-26-2611 by 28 days\./);
    const html = fs.readFileSync(path.join(dir, 'northmore-replay/replay-report.html'), 'utf8');
    assert.match(html, /<h1>Supplier-delay replay<\/h1>/);
    assert.match(html, /TWD 10,210,000/);
    assert.match(html, /<table>/);
    assert.doesNotMatch(html, /<script|https?:\/\//, 'offline page: no scripts, no network');
  });
  check('a PO that is not in the file is an error, never a silent no-op', () => {
    const r = replay([...args.slice(0, 5), '--delay', 'PO-NOPE=2027-01-15']);
    assert.equal(r.status, 'ERROR');
    assert.match(r.error, /PO-NOPE/);
  });
  check('a later export works the same as a stated delay', () => {
    const r = replay([dir, '--as-of', '2026-12-10', '--currency', 'TWD', '--later', path.join(KESTREL, 'later/3-kestrel-open-po.csv'), '--later-day', '2026-12-11', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7']);
    assert.equal(r.status, 'DONE');
    assert.equal(r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 10210000);
  });
  check('with a receivables export: what each at-risk customer already owes (hand-checked)', () => {
    const rf = path.join(os.tmpdir(), `outstanding-${process.pid}.csv`);
    fs.writeFileSync(rf, 'Party,Bill Ref,Bill Date,Due on,Pending Amount\nNorthgate Valve Pvt Ltd,INV-7710,15/09/2026,15/10/2026,"1,240,000.00"\nPrecision Shafts Co,INV-7744,20/11/2026,20/12/2026,"350,000.00"\nHarbor Fasteners,INV-7701,01/09/2026,01/10/2026,"90,000.00"\n');
    try {
      const r = replay([...args, '--receivables', rf]);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'northmore-replay/replay-result.json'), 'utf8'));
      const by = Object.fromEntries(json.cash.customers.map((x) => [x.customer, x]));
      // "Northgate Valve Pvt Ltd" in accounts = "Northgate Valve" in orders (legal-name key).
      assert.equal(by['Northgate Valve Pvt Ltd'].orderValueAtRisk, 6760000);
      assert.equal(by['Northgate Valve Pvt Ltd'].overdue, 1240000);
      assert.equal(by['Northgate Valve Pvt Ltd'].oldestOverdueBill.daysOverdue, 56); // 15 Oct -> 10 Dec
      assert.equal(by['Northgate Valve Pvt Ltd'].exposureIfDispatched, 8000000);
      assert.equal(by['Northgate Valve Pvt Ltd'].carryingCostPerDay, 407.67); // 1,240,000 x 12% / 365
      assert.equal(by['Precision Shafts Co'].overdue, 0, 'not yet due is outstanding, not overdue');
      assert.ok(!by['Harbor Fasteners'], 'a customer with no late order is not listed');
    } finally { fs.rmSync(rf, { force: true }); }
  });
  check('one integration bay for CELL-MT6: a different at-risk set, hand-checked', () => {
    // Planned (robots 18 Dec): 7001 builds 18 Dec-8 Jan; 7002's two cells
    // 8-29 Jan and 29 Jan-19 Feb (already late vs 29 Jan); 7005 19 Feb-12 Mar.
    // Robots 15 Jan: 7001 ready 5 Feb (late, promised 20 Jan); 7005 ready
    // 9 Apr (late, promised 15 Mar). New risk 3,450,000 + 3,520,000.
    const r = replay([...args, '--slots', 'CELL-MT6=1']);
    assert.equal(r.status, 'DONE');
    const f = r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
    assert.deepEqual([...f.affected.orders].sort(), ['SO-26-7001', 'SO-26-7005']);
    assert.equal(f.money.amount, 6970000);
    assert.deepEqual(f.assessment.alreadyAtRisk.map((l) => [l.orderId, l.plannedReadyAt]), [['SO-26-7002', '2027-02-19']]);
    assert.match(r.summary, /Already late before this delay/);
  });
  check('quotes and contract terms as flags give the HHO demo\'s base-case totals', () => {
    const r = replay([...args, '--expedite', '2026-12-28:60000', '--alt-source', '10:95000:Local distributor', '--penalty', '0.5:5', '--cost-of-money', '4']);
    assert.equal(r.status, 'DONE');
    const tot = Object.fromEntries(r.result.comparison.options.map((o) => [o.key, o.money.totalBase]));
    // Same numbers as scripts/deep-core/mfg-demo.js (manifest base case).
    assert.equal(Math.round(tot.DO_NOTHING), 84464);
    assert.equal(tot.EXPEDITE, 60000);
    assert.equal(Math.round(tot.REALLOCATE), 118720);
    assert.equal(tot.ALT_SOURCE, 285000);
    assert.equal(r.result.comparison.recommendation.key, 'EXPEDITE');
    assert.doesNotMatch(r.summary, /PLACEHOLDER/, 'every term was given');
    assert.doesNotMatch(r.summary, /Notes to customers/, 'the expedite keeps the orders on time: no late notes');
  });
  const HIST = path.join(KESTREL, 'history/grn-history.csv');
  check('receipt history alone: track record and the usual-slip outlook, hand-checked', () => {
    // Arcwell lateness 8,10,12,15,20: p80 = 4th of 5 = 15 days, so PO-26-2611
    // 18 Dec -> 2 Jan. SO-26-7001 (21-day build) ready 23 Jan vs promised 20 Jan.
    // SO-26-7002's two cells: 23 Jan, still before 29 Jan. Lumina +8 and
    // Delta +3 are absorbed by stock (3 cameras, 2 PLCs on hand).
    const r = replay([...args.filter((x, i) => !(x === '--delay' || args[i - 1] === '--delay')), '--history', HIST]);
    assert.equal(r.status, 'DONE', r.error || '');
    const arc = r.track.find((t) => t.supplier === 'Arcwell Robotics');
    assert.deepEqual([arc.receipts, arc.medianLateDays, arc.p80LateDays, arc.maxLateDays], [5, 12, 15, 20]);
    assert.deepEqual(r.outlook.moved.map((m) => [m.poRef, m.to]), [['PO-26-2611', '2027-01-02'], ['PO-26-2612', '2026-12-24'], ['PO-26-2614', '2026-12-20']]);
    const c = r.outlook.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAYS_COMBINED');
    assert.deepEqual(c.affected.orders, ['SO-26-7001']);
    assert.equal(c.money.amount, 3450000);
    assert.match(r.summary, /TWD 3,450,000/);
    assert.match(r.summary, /projection from the track record, not a date the supplier has given/);
    // Room per PO: robots 18 Dec + 21-day build = 8 Jan vs SO-26-7001's 20 Jan,
    // so 12 days; Arcwell usually slips 15, so it is flagged.
    const t = Object.fromEntries(r.tolerance.map((x) => [x.poRef, x.slackDays]));
    assert.deepEqual(t, { 'PO-26-2611': 12, 'PO-26-2614': 22, 'PO-26-2612': 23, 'PO-26-2613': 63 });
    assert.match(r.summary, /\| PO-26-2611 \| Arcwell Robotics \| 2026-12-18 \| 12 days \(until 2026-12-30\) \| 15 days \| \*\*Ask now\*\*/);
    assert.doesNotMatch(r.summary, /PO-26-2614[^\n]*Ask now/, 'Delta usually slips 3 days and has 22');
    // Only Arcwell's line is tight against its usual slip: one drafted question, nothing sent.
    assert.match(r.summary, /- \*\*Arcwell Robotics\*\*: "Please confirm the delivery date for PO-26-2611 \(4 x ROB-6A\), due 18 Dec 2026: we need it by 30 Dec 2026 at the latest\. Can you hold this date\?"/);
    assert.doesNotMatch(r.summary, /\*\*Lumina Vision\*\*: "Please/);
    // The top-of-page summary comes before the file list and names the tightest PO.
    assert.ok(r.summary.indexOf('## In short') > -1 && r.summary.indexOf('## In short') < r.summary.indexOf('## What the files are'));
    assert.match(r.summary, /Least room: PO-26-2611 \(Arcwell Robotics\) can arrive 12 days late before SO-26-7001 goes late, and this supplier usually slips 15/);
  });
  check('a supplier getting later: projected with its recent receipts, said in short, hand-checked', () => {
    // Arcwell, 15 receipts by GRN date: the first 10 run 0-2 days late (median 1, p80 1),
    // the last 5 run 13-16 (median 14, p80 15). Whole record p80 = 12th of 15 sorted = 14 days.
    // The recent 15 days moves PO-26-2611 18 Dec -> 2 Jan: SO-26-7001 late (room 12).
    const late = [1, 0, 1, 2, 0, 1, 1, 0, 2, 1, 13, 14, 15, 14, 16];
    const hf = path.join(dir, 'grn-trend.csv');
    const day = (d) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
    fs.writeFileSync(hf, 'GRN No,PO No,Vendor,Part No,Due Date,GRN Date\n' + late.map((n, i) => {
      const due = new Date(Date.UTC(2026, 3, 1 + i * 12));
      return `GRN-${i},PO-H${i},Arcwell Robotics,ROB-6A,${day(due)},${day(new Date(due.getTime() + n * 864e5))}`;
    }).join('\n') + '\n');
    try {
      const r = replay([...args.filter((x, i) => !(x === '--delay' || args[i - 1] === '--delay')), '--history', hf]);
      assert.equal(r.status, 'DONE', r.error || '');
      const arc = r.track.find((t) => t.supplier === 'Arcwell Robotics');
      assert.deepEqual([arc.receipts, arc.p80LateDays, arc.trend, arc.recent.receipts, arc.recent.medianLateDays, arc.recent.p80LateDays, arc.before.medianLateDays, arc.usualLateDays], [15, 14, 'LATER', 5, 14, 15, 1, 15]);
      assert.deepEqual(r.outlook.moved.map((m) => [m.poRef, m.to, m.byDays, !!m.recentlyLater]), [['PO-26-2611', '2027-01-02', 15, true]]);
      assert.match(r.summary, /\*\*Arcwell Robotics is getting later\.\*\* Its last 5 receipts \(since 2026-08-12\) were typically 14 days late, 80% within 15 days late; the 10 before were typically 1 day late, 80% within 1 day late\. Its open lines are projected with the recent figure \(15 days\)\./);
      assert.match(r.summary, /\*\*Getting later:\*\* Arcwell Robotics \(typically 14 days late lately, 1 day late before\)/);
      assert.match(r.summary, /\| PO-26-2611 \| Arcwell Robotics \| 2026-12-18 \| 12 days \(until 2026-12-30\) \| 15 days \(lately\) \| \*\*Ask now\*\*/);
      assert.match(r.summary, /this supplier lately slips 15/);
      // The same 15 receipts in a shuffled file give the same answer: order is by GRN date.
      const rows = fs.readFileSync(hf, 'utf8').trim().split('\n');
      fs.writeFileSync(hf, [rows[0], ...rows.slice(1).reverse()].join('\n') + '\n');
      const r2 = replay([...args.filter((x, i) => !(x === '--delay' || args[i - 1] === '--delay')), '--history', hf]);
      assert.equal(r2.track.find((t) => t.supplier === 'Arcwell Robotics').usualLateDays, 15);
    } finally { fs.rmSync(hf, { force: true }); }
  });
  check('with a stated delay, the projection leaves the stated PO alone and adds nothing here', () => {
    const r = replay([...args, '--history', HIST]);
    assert.equal(r.status, 'DONE');
    assert.equal(r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 10210000, 'the delay answer is unchanged');
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'northmore-replay/replay-result.json'), 'utf8'));
    assert.deepEqual(json.history.projection.moved.map((m) => m.poRef), ['PO-26-2612', 'PO-26-2614']);
    assert.deepEqual(json.history.projection.findings, []);
    assert.match(r.summary, /On top of that: if suppliers slip as usual/);
    // 18 Dec -> 15 Jan is 28 days; Arcwell's worst past receipt was 20 days late.
    assert.match(r.summary, /For Arcwell Robotics, the 28-day move of PO-26-2611 is longer than anything in its 5 past receipts \(worst 20 days late\)\./);
    assert.match(r.summary, /0 messages sent\.$/, 'the run-time line stays last');
  });
  check('a history file without a received-date column is refused, naming its headers', () => {
    const hf = path.join(os.tmpdir(), `hist-${process.pid}.csv`);
    fs.writeFileSync(hf, 'Vendor,Due Date,Posting Date\nLumina Vision,01/11/2026,03/11/2026\n');
    try {
      const r = replay([...args, '--history', hf]);
      assert.equal(r.status, 'ERROR');
      assert.match(r.error, /received.*Posting Date/);
      const ok = replay([...args, '--history', hf, '--history-columns', 'received=Posting Date']);
      assert.equal(ok.status, 'DONE');
    } finally { fs.rmSync(hf, { force: true }); }
  });
  check('Meridian (Allzone files): part shipments shown only where units can still ship, hand-checked', () => {
    const MER = path.join(ROOT, 'bench/deep-core/datasets/meridian');
    const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-mer-'));
    try {
      for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(MER, f), path.join(md, f));
      const mm = JSON.parse(fs.readFileSync(path.join(MER, 'manifest.json'), 'utf8'));
      const margs = [md, '--as-of', '2026-11-23', '--later', path.join(MER, 'later/3-meridian-open-purchase-orders.csv'), '--later-day', '2026-11-24'];
      assert.equal(replay(margs).status, 'QUESTIONS');
      const af = path.join(md, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], ...(mm.answers[id] || { decision: 'CONFIRM' }) };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(margs);
      assert.equal(r.status, 'DONE', r.error || '');
      const f = r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
      // SO-102 150 x 1,250.50 = 187,575 and SO-103 5 x 15,000 = 75,000.
      assert.equal(f.money.amount, 262575, 'the at-risk value is unchanged');
      // 10 of SO-102's panels can still ship by 29 Nov: late part 140 x 1,250.50 + 75,000.
      assert.deepEqual(f.partialShipment.lines, [{ orderId: 'SO-102', onTimeQty: 10, quantity: 150 }]);
      assert.equal(f.partialShipment.amountIfAccepted, 250070);
      assert.match(r.summary, /the late part is INR 250,070: SO-102 can ship 10 of 150 on time/);
      assert.match(r.summary, /- \*\*Pioneer Builders\*\*: "A note about SO-102 \(150 x LED Panel 40W\), due 29 Nov 2026: we now expect to ship it by 2 Dec 2026\. We can ship 10 of the 150 by 29 Nov 2026 and the rest by 2 Dec 2026, if a part shipment helps you\./);
      assert.match(r.summary, /## In short\n[\s\S]*If customers take part shipments, the late part is INR 250,070: SO-102 can ship 10 of 150 on time\.[\s\S]*## What the files are/);
      // The Allzone files carry a duplicate SKU row and a PO line of -5: both are named, not silently dropped.
      assert.match(r.summary, /Rows left out because they could not be used \(2\):/);
      assert.match(r.summary, /3-meridian-open-purchase-orders\.csv, row 5: ordered quantity "-5" is negative/);
      assert.match(r.summary, /## In short\n[\s\S]*- 1 purchase-order row and 1 item-master or BOM row could not be used and are not in these figures[\s\S]*## What the files are/);
      // Promise check on the same files: SO-106 is in stock and only its date (21 Nov) has passed,
      // so its note offers to ship now and gives no supplier reason.
      const o = replay([md, '--as-of', '2026-11-23']);
      assert.equal(o.status, 'DONE', o.error || '');
      assert.match(o.summary, /- \*\*Kiran Electricals\*\*: "A note about SO-106 \(10 x LED Panel 40W\), due 21 Nov 2026: it is ready and we can ship it now\. Sorry it has gone past the date\. Shall we send it today\?"/);
    } finally { fs.rmSync(md, { recursive: true, force: true }); }
  });
  check('no change given: the promise check, every open order as the plan stands, hand-checked', () => {
    const r = replay(args.filter((x, i) => !(x === '--delay' || args[i - 1] === '--delay')));
    assert.equal(r.status, 'DONE', r.error || '');
    const by = Object.fromEntries(r.board.lines.map((l) => [l.orderId, l]));
    // SO-26-7001: robots 18 Dec + 21 days = 8 Jan vs 20 Jan. SO-26-7006 has no promise date.
    assert.deepEqual([by['SO-26-7001'].state, by['SO-26-7001'].slackDays], ['SAFE', 12]);
    assert.equal(by['SO-26-7006'].state, 'UNKNOWN');
    assert.equal(r.board.totals.SAFE.value, 16570000);
    assert.match(r.summary, /# Promise check/);
    assert.match(r.summary, /No supplier change was given/);
    assert.match(r.summary, /\| PO-26-2611 \| Arcwell Robotics \| 2026-12-18 \| 12 days \(until 2026-12-30\) \| then SO-26-7001/);
    assert.match(r.summary, /Add --history/);
  });
  check('two promise checks a day apart: what got worse and which PO moved, hand-checked', () => {
    const sd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-since-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(sd, f));
      fs.mkdirSync(path.join(sd, 'northmore-replay'));
      fs.copyFileSync(path.join(dir, 'northmore-replay/answers.json'), path.join(sd, 'northmore-replay/answers.json'));
      const sargs = (day) => [sd, '--as-of', day, '--currency', 'TWD', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7'];
      const r1 = replay(sargs('2026-12-10'));
      assert.equal(r1.status, 'DONE', r1.error || '');
      assert.equal(r1.changes, null, 'first check: nothing to compare with');
      assert.doesNotMatch(r1.summary, /Since the last check/);
      // Next day's export: Arcwell's PO-26-2611 now says 15 Jan instead of 18 Dec.
      fs.copyFileSync(path.join(KESTREL, 'later/3-kestrel-open-po.csv'), path.join(sd, '3-kestrel-open-po.csv'));
      const r2 = replay(sargs('2026-12-11'));
      assert.equal(r2.status, 'DONE', r2.error || '');
      // Robots 15 Jan + 21-day build = 5 Feb: SO-26-7001 (20 Jan) 16 days late, SO-26-7002 (29 Jan) 7 days late.
      assert.deepEqual(r2.changes.worse.map((l) => [l.orderId, l.from, l.to, l.slackFrom, l.slackTo]), [['SO-26-7001', 'SAFE', 'BROKEN', 12, -16], ['SO-26-7002', 'SAFE', 'BROKEN', 21, -7]]);
      assert.deepEqual(r2.changes.poMoves.map((m) => [m.poRef, m.from, m.to, m.days]), [['PO-26-2611', '2026-12-18', '2027-01-15', 28]]);
      assert.deepEqual([r2.changes.better, r2.changes.newLines, r2.changes.closedLines], [[], [], []]);
      assert.match(r2.summary, /## In short\n\n- Since the check on 2026-12-10: 2 promises got worse \(SO-26-7001, SO-26-7002\); 1 PO date moved later \(PO-26-2611 by 28 days\)\./);
      assert.match(r2.summary, /- SO-26-7001 \(Precision Shafts Co, [^)]*TWD 3,450,000\): safe to \*\*late\*\*, 12 days to spare then, 16 days late now/);
      assert.match(r2.summary, /- PO-26-2611 \(Arcwell Robotics, ROB-6A\): 2026-12-18 to 2027-01-15, 28 days later/);
      // Same value as the stated-delay replay: the two routes agree.
      assert.equal(r2.board.totals.BROKEN.value, 10210000);
      // A rerun the same day still compares with the earlier day, not itself.
      assert.equal(replay(sargs('2026-12-11')).changes.since, '2026-12-10');
      // --since with a file that is not a promise check is refused.
      const bad = path.join(sd, 'not-a-check.json');
      fs.writeFileSync(bad, '{"hello":1}');
      const r3 = replay([...sargs('2026-12-12'), '--since', bad]);
      assert.equal(r3.status, 'ERROR');
      assert.match(r3.error, /not a promise check/);
    } finally { fs.rmSync(sd, { recursive: true, force: true }); }
  });
  check('Apex (Tally files), no quotes given: the summary says plainly that no option compared saves an order', () => {
    const APX = path.join(ROOT, 'bench/deep-core/datasets/apex-tally');
    const td = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-apex-'));
    try {
      for (const f of fs.readdirSync(APX).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(APX, f), path.join(td, f));
      const am = JSON.parse(fs.readFileSync(path.join(APX, 'manifest.json'), 'utf8'));
      const targs = [td, '--as-of', '2026-12-08', '--later', path.join(APX, 'later/3-apex-po-outstanding.csv'), '--later-day', '2026-12-09'];
      assert.equal(replay(targs).status, 'QUESTIONS');
      const af = path.join(td, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], ...(am.answers[id] || { decision: 'CONFIRM' }) };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(targs);
      assert.equal(r.status, 'DONE', r.error || '');
      assert.equal(r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 993000, 'same as the Tally demo');
      assert.match(r.summary, /In money it is a tie with doing nothing/);
      assert.match(r.summary, /"Give available stock to the at-risk orders first" saves no order here/);
      assert.match(r.summary, /only an earlier delivery can\. To compare that, ask Shree Motors what delivering earlier would cost and get a price and lead time from another supplier\./);
      // SO/26-27/0419: 6 of 10 motors on time; late part 4 x 24,900 + 744,000.
      assert.match(r.summary, /the late part is INR 843,600: SO\/26-27\/0419 can ship 6 of 10 on time/);
      assert.match(r.summary, /"Pending" in 4-apex-so-outstanding\.csv looks like the quantity still to deliver and was not read; on every row it equals the ordered quantity, so nothing changes\./);
      // A part-delivered order: 4 of 10 motors still to deliver.
      const so = path.join(td, '4-apex-so-outstanding.csv');
      fs.writeFileSync(so, fs.readFileSync(so, 'utf8').replace('MTR-5HP,10,10,', 'MTR-5HP,10,4,'));
      const r2 = replay(targs);
      assert.equal(r2.status, 'DONE', r2.error || JSON.stringify(r2.questions));
      // Where it disagrees, discovery reads it as the open quantity without a question: never
      // above ordered, and equal to it on the lines not yet touched. SO/26-27/0419 now needs 4 motors,
      // all from stock, and only the pump sets (12 x 62,000) are put at risk.
      assert.doesNotMatch(r2.summary, /was not read/);
      assert.equal(r2.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 744000);
    } finally { fs.rmSync(td, { recursive: true, force: true }); }
  });
  check('a long order book: the promise check lists what needs attention and counts the rest', () => {
    const bd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-long-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(bd, f));
      // 80 more open orders for vision stations far in the future: all safe.
      const so = path.join(bd, '4-kestrel-open-so.csv');
      fs.appendFileSync(so, Array.from({ length: 80 }, (_, i) => `SO-26-8${String(i).padStart(3, '0')},1,Brightline Optics,GRP-DUAL,1,1,"52,000.00",TWD,2027-06-30\n`).join(''));
      fs.mkdirSync(path.join(bd, 'northmore-replay'));
      fs.copyFileSync(path.join(dir, 'northmore-replay/answers.json'), path.join(bd, 'northmore-replay/answers.json'));
      const r = replay([bd, '--as-of', '2026-12-10', '--currency', 'TWD', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7']);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      assert.equal(r.board.lines.length, 86);
      assert.match(r.summary, /\d+ more order line\(s\) not listed here/);
      assert.doesNotMatch(r.summary, /SO-26-8079/, 'safe lines are counted, not listed');
      const json = JSON.parse(fs.readFileSync(path.join(bd, 'northmore-replay/replay-result.json'), 'utf8'));
      assert.equal(json.promises.lines.length, 86, 'every line is in the JSON');
    } finally { fs.rmSync(bd, { recursive: true, force: true }); }
  });
  check('Excel exports (real date cells, numbers as numbers, a title row) give the same answer', () => {
    const XLSX = require('xlsx');
    const xd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-xlsx-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) {
        const wb = XLSX.read(fs.readFileSync(path.join(KESTREL, f), 'utf8'), { type: 'string', raw: false });
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
        const cells = aoa.map((r, i) => (i === 0 ? r : r.map((v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? new Date(`${v}T00:00:00Z`) : /^-?[\d,]+(\.\d+)?$/.test(v) ? Number(v.replace(/,/g, '')) : v))));
        const out = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(out, XLSX.utils.aoa_to_sheet([[`Kestrel Automation Co., Ltd. - ${f}`], [], ...cells], { cellDates: true }), 'Sheet1');
        XLSX.writeFile(out, path.join(xd, f.replace('.csv', '.xlsx')));
      }
      const xargs = [xd, ...args.slice(1)];
      const q = replay(xargs);
      assert.equal(q.status, 'QUESTIONS');
      const toX = (v) => JSON.parse(JSON.stringify(v).replace(/\.csv/g, '.xlsx'));
      const ans = Object.fromEntries(Object.entries(man.answers).map(([k, v]) => [k.replace(/\.csv/g, '.xlsx'), toX(v)]));
      const af = path.join(xd, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], ...(ans[id] || { decision: 'CONFIRM' }) };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(xargs);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      const f = r.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
      assert.deepEqual([...f.affected.orders].sort(), ['SO-26-7001', 'SO-26-7002']);
      assert.equal(f.money.amount, 10210000);
    } finally { fs.rmSync(xd, { recursive: true, force: true }); }
  });
  check('promise check with receivables: customers who owe overdue money and have orders ready soon, hand-checked', () => {
    const rf = path.join(os.tmpdir(), `outstanding-ship-${process.pid}.csv`);
    fs.writeFileSync(rf, 'Party,Bill Ref,Bill Date,Due on,Pending Amount\nNorthgate Valve Pvt Ltd,INV-7710,15/09/2026,15/10/2026,"1,240,000.00"\nPrecision Shafts Co,INV-7744,20/11/2026,20/12/2026,"350,000.00"\nBrightline Optics,INV-7690,01/10/2026,31/10/2026,"210,000.00"\n');
    try {
      const r = replay([...args.filter((x, i) => !(x === '--delay' || args[i - 1] === '--delay')), '--receivables', rf]);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'northmore-replay/replay-result.json'), 'utf8'));
      // Brightline: 210,000 due 31 Oct, 40 days overdue; SO-26-7004 (860,000) ready 17 Dec,
      // within 14 days. Northgate owes more but its cells are ready 8 Jan: not listed.
      // Precision Shafts is not yet due: not listed.
      assert.deepEqual(json.beforeYouShip.customers.map((c) => [c.customer, c.overdue, c.oldestOverdueBill.daysOverdue, c.orders.map((o) => o.orderId), c.exposureIfShippedUnpaid]),
        [['Brightline Optics', 210000, 40, ['SO-26-7004'], 1070000]]);
      assert.match(r.summary, /## Before you ship/);
      assert.match(r.summary, /does not hold or send anything/);
      // By customer, with every overdue amount (not only before-you-ship customers):
      // Northgate: two cells 6,760,000 (SO-26-7002) + grippers 104,000 (SO-26-7006, no date);
      // owes 1,240,000 overdue as "Northgate Valve Pvt Ltd". Precision Shafts owes 350,000, not yet due: blank.
      assert.match(r.summary, /\| Precision Shafts Co \| 1 \| TWD 3,450,000 \|  \|  \| 2027-01-20 \|  \|/);
      assert.match(r.summary, /\| Northgate Valve \| 2 \| TWD 6,864,000 \|  \|  \| 2027-01-29 \| TWD 1,240,000 \|/);
      assert.ok(!('recv' in json.beforeYouShip), 'the full receivables ledger is not copied into the result');
      const csv = fs.readFileSync(path.join(dir, 'northmore-replay/promise-check.csv'), 'utf8');
      assert.ok(csv.startsWith('\ufeffOrder,Customer,Item,Quantity,Value'), 'BOM for Excel, then the header');
      assert.match(csv, /\r\nSO-26-7001,Precision Shafts Co,"Machine-tending cell, 6-axis, twin CNC",1,3450000,TWD,2027-01-20,2027-01-08,12,safe,"PO-26-2611 \(Arcwell Robotics, due 2026-12-18\)",1\r\n/);
      assert.match(csv, /\r\nSO-26-7004,Brightline Optics,Vision inspection station,1,860000,TWD,2026-12-30,2026-12-17,13,safe,stock,1\r\n/);
      assert.equal(csv.trim().split('\r\n').length, 7, 'header + 6 open lines');
    } finally { fs.rmSync(rf, { force: true }); }
  });
  check('Taiwan worst case (Traditional headers, Chinese names, full-width ROC dates) with a Chinese GRN history', () => {
    const { VARIANTS, FILES } = require('../bench/deep-core/mfg-variants');
    const v = VARIANTS[Object.keys(VARIANTS).find((k) => k.startsWith('Taiwan worst'))]();
    const tw = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-tw-'));
    try {
      const csv = (rows) => `${rows.map((r) => r.map((c) => (/[,"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n')}\n`;
      for (const f of FILES) fs.writeFileSync(path.join(tw, f), csv(v.files[f]));
      const targs = [tw, '--as-of', '2026-12-10', '--currency', 'TWD', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7', '--history', path.join(KESTREL, 'history/grn-history-zh-tw.csv')];
      const q = replay(targs);
      assert.equal(q.status, 'QUESTIONS');
      assert.ok(!q.questions.some((x) => /金額/.test(x.question)), 'the line amount is not proposed as the unit cost');
      const af = path.join(tw, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id].decision = 'CONFIRM';
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(targs);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      // Same outlook as the English files: the Arcwell (弧威) line has 12 days of room
      // and usually slips 15, so SO-26-7001 (3,450,000) is flagged.
      assert.equal(r.tolerance.find((x) => x.poRef === 'PO-26-2611').slackDays, 12);
      assert.equal(r.track.find((x) => x.supplier === '弧威機器人股份有限公司').p80LateDays, 15);
      assert.match(r.summary, /\*\*Ask now\*\*: a usual slip makes SO-26-7001 late \(TWD 3,450,000\)/);
      const d = replay([...targs, '--delay', 'PO-26-2611=2027-01-15']);
      assert.equal(d.result.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').money.amount, 10210000);
      assert.match(d.summary, /For 弧威機器人股份有限公司, the 28-day move of PO-26-2611 is longer than anything in its 5 past receipts/);
    } finally { fs.rmSync(tw, { recursive: true, force: true }); }
  });
  check('no --currency: the base currency is read from the files and the report says how', () => {
    const r = replay([dir, '--as-of', '2026-12-10', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7']);
    assert.equal(r.status, 'DONE');
    assert.match(r.summary, /Currency TWD: the most common code in the files' currency columns \(TWD 10\)\./);
    assert.equal(r.board.totals.SAFE.value, 16570000, 'TWD amounts added as the base currency, not set aside as another currency');
  });
  check('no bill of materials (trading files): confirming a question with nothing proposed is refused with what to do', () => {
    const MER = path.join(ROOT, 'bench/deep-core/datasets/meridian');
    const nd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-nobom-'));
    try {
      for (const f of ['1-meridian-item-master.csv', '3-meridian-open-purchase-orders.csv', '4-meridian-open-sales-orders.csv']) fs.copyFileSync(path.join(MER, f), path.join(nd, f));
      const nargs = [nd, '--as-of', '2026-11-23'];
      const q = replay(nargs);
      assert.equal(q.status, 'QUESTIONS');
      const af = path.join(nd, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id].decision = 'CONFIRM';
      fs.writeFileSync(af, JSON.stringify(t));
      const bad = replay(nargs);
      assert.equal(bad.status, 'ERROR');
      assert.match(bad.error, /has no proposal to confirm\. Use CORRECT with "object" set to the right column \(one of: Ordered\)/);
      const qid = 'field:3-meridian-open-purchase-orders.csv:quantity';
      t.answers[qid].decision = 'CORRECT';
      t.answers[qid].object = '';
      fs.writeFileSync(af, JSON.stringify(t));
      assert.match(replay(nargs).error, /marked CORRECT but "object" is empty/);
      t.answers[qid].object = 'Ordered';
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(nargs);
      assert.equal(r.status, 'DONE', r.error || '');
      // Without the kit BOM, the kit order cannot be built from anything on record.
      assert.match(r.summary, /\| SO-103 \|[^\n]*\*\*Not covered\*\* \| short: 5 x KIT-OFF \|/);
    } finally { fs.rmSync(nd, { recursive: true, force: true }); }
  });
  check('printed exports: repeated page headers and total rows are left out by name, same promise check', () => {
    const MER = path.join(ROOT, 'bench/deep-core/datasets/meridian');
    const mm = JSON.parse(fs.readFileSync(path.join(MER, 'manifest.json'), 'utf8'));
    const run = (mangle) => {
      const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-print-'));
      try {
        for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv'))) fs.writeFileSync(path.join(md, f), mangle(fs.readFileSync(path.join(MER, f), 'utf8')));
        const margs = [md, '--as-of', '2026-11-23'];
        let r = replay(margs);
        if (r.status === 'QUESTIONS') {
          const af = path.join(md, 'northmore-replay/answers.json');
          const t = JSON.parse(fs.readFileSync(af, 'utf8'));
          for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], ...(mm.answers[id] || { decision: 'CONFIRM' }) };
          fs.writeFileSync(af, JSON.stringify(t));
          r = replay(margs);
        }
        return r;
      } finally { fs.rmSync(md, { recursive: true, force: true }); }
    };
    const plain = run((x) => x);
    // Every file: the header again after the second data row (a page break), and a total at the end.
    const printed = run((x) => { const l = x.trimEnd().split('\n'); return `${[l[0], l[1], l[2], l[0], ...l.slice(3)].join('\n')}\nGrand Total,,,,999,999,"99,999.00",,\n`; });
    assert.equal(printed.status, 'DONE', printed.error || '');
    const sig = (r) => r.board.lines.map((l) => [l.orderId, l.state, l.slackDays, l.value]);
    assert.deepEqual(sig(printed), sig(plain));
    assert.match(printed.summary, /4-meridian-open-sales-orders\.csv: 1 repeated header row and 1 total row \("Grand Total"\) not read as data\./);
    // The kit's LED line twice: counted once (the importer's rule) and said, since in a
    // bill of materials two rows may be two positions of the same part.
    const dup = run((x) => (/^Kit SKU/.test(x) ? x.replace(/KIT-OFF,LED-40W,10\r?\n/, (m) => m + m) : x));
    assert.deepEqual(sig(dup), sig(plain));
    assert.match(dup.summary, /2-meridian-kit-bom\.csv: 1 row is the same as an earlier row and counted once \(row 3\)\. If a part is really needed on both rows, put the total in one row's quantity\./);
    // Stock listed per godown: LED-40W on two rows (Main 80, Branch 40) is added up to 120,
    // said, and gives the same promise check as the single-row master.
    const gd = run((x) => (/^Item Code/.test(x) ? 'Item Code,Description,Godown,UOM,Closing Qty,Sale Rate\nLED-40W,LED Panel 40W,Main,pcs,80,"1,250.50"\nDRV-24V,LED Driver 24V,Main,pcs,0,480\nCBL-2.5,Cable 2.5mm,Main,m,1000.5,32.75\nKIT-OFF,Office Lighting Kit,Main,kit,0,15000\nLED-40W,LED Panel 40W,Branch,pcs,40,"1,250.50"\n' : x));
    assert.equal(gd.status, 'DONE', gd.error || '');
    assert.deepEqual(sig(gd), sig(plain));
    assert.match(gd.summary, /1-meridian-item-master\.csv: LED-40W is listed per godown \(Main 80, Branch 40\); stock added up to 120\./);
    assert.doesNotMatch(gd.summary, /item-master or BOM row/, 'nothing refused');
    // Negative stock, as Tally shows it ("(20)"): counted as 0 and said, instead of the importer
    // refusing the item and the "LED Panel 40W duplicate" row (stock 5) taking its place.
    const neg = run((x) => (/^Item Code/.test(x) ? x.replace('LED-40W,LED Panel 40W,pcs,120,', 'LED-40W,LED Panel 40W,pcs,(20),') : x));
    assert.equal(neg.status, 'DONE', neg.error || '');
    assert.match(neg.summary, /1-meridian-item-master\.csv: negative stock counted as 0 \(more issued than received\): LED-40W \(20\)\./);
    assert.match(neg.summary, /row 6: SKU LED-40W appears again with different values/, 'the junk duplicate is still the refused row');
    // No stock column recognised: said first, since every order then looks short.
    const nos = run((x) => (/^Item Code/.test(x) ? x.replace('Closing Qty', 'Bal') : x));
    assert.equal(nos.status, 'DONE', nos.error || '');
    assert.match(nos.summary, /## In short\n\n- \*\*No stock column was read from 1-meridian-item-master\.csv\*\*/);
    // Dates saved from a spreadsheet as day numbers (46353 = 27 Nov 2026): same promise check.
    const ser = run((x) => x.replace(/(\d{4})-(\d\d)-(\d\d)/g, (m) => String(Math.round((Date.parse(`${m}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000))));
    assert.equal(ser.status, 'DONE', ser.error || '');
    assert.deepEqual(sig(ser), sig(plain));
    assert.match(ser.summary, /3-meridian-open-purchase-orders\.csv: "ETA" held spreadsheet day numbers \(46353 = 2026-11-27\); read as dates\./);
    // Prices written with their unit ("1,250.50/pcs"): read as the number, same promise check and values.
    const pu = run((x) => x.replace(/"([\d,]+\.\d\d)"/g, (m, v) => `"${v}/pcs"`));
    assert.equal(pu.status, 'DONE', pu.error || '');
    assert.deepEqual(sig(pu), sig(plain));
    assert.match(pu.summary, /4-meridian-open-sales-orders\.csv: "Rate" is written with its unit \("1,250\.50\/pcs"\); read as the number\./);
    // Zero written "Nil" in the stock column: read as 0 and said, not the whole column unread.
    const nil = run((x) => (/^Item Code/.test(x) ? x.replace(/,0,/g, ',Nil,') : x));
    assert.equal(nil.status, 'DONE', nil.error || '');
    assert.deepEqual(sig(nil), sig(plain));
    assert.match(nil.summary, /1-meridian-item-master\.csv: "Closing Qty" has "Nil" on 2 rows; read as 0\./);
    assert.doesNotMatch(nil.summary, /No stock column was read/);
    // One customer and one supplier written two ways: one row in "By customer", one supplier draft.
    const nm = run((x) => x.replace('SO-101,1,Kiran Electricals', 'SO-101,1,M/s KIRAN ELECTRICALS PVT LTD').replace('PO-A2,1,Volta Components', 'PO-A2,1,LUMEN IMPORTS PVT. LTD.'));
    assert.equal(nm.status, 'DONE', nm.error || '');
    assert.match(nm.summary, /\| Kiran Electricals \| 2 \| INR 137,555 \|/);
    assert.match(nm.summary, /counted as one customer .*"Kiran Electricals" = "M\/s KIRAN ELECTRICALS PVT LTD"\./);
    assert.match(nm.summary, /- \*\*Lumen Imports\*\* \(also written "LUMEN IMPORTS PVT\. LTD\."\): "Please confirm the delivery dates for PO-A1 .*; and PO-A2 /);
    assert.equal((nm.summary.match(/^- \*\*Lumen Imports/gm) || []).length, 1);
    // A PO line with no expected date is not supply: said first, with the order it leaves uncovered and a draft asking for a date.
    const nd = run((x) => x.replace('PO-A2,1,Volta Components,DRV-24V,200,50,2026-11-26', 'PO-A2,1,Volta Components,DRV-24V,200,50,'));
    assert.equal(nd.status, 'DONE', nd.error || '');
    assert.match(nd.summary, /- \*\*1 open PO line has no expected date\*\* and is not counted as supply: PO-A2 \(Volta Components, 150 x DRV-24V\)\. Orders that need it show late or not covered until a date is added: SO-103\. Ask the supplier for a date\./);
    assert.match(nd.summary, /- \*\*Volta Components\*\*: "Please give us a delivery date for PO-A2 \(150 x DRV-24V\): we have none on record\. When will you deliver\?"/);
    // An order in Box against stock counted in pcs: said first. Nos = pcs, Mtr = m, Kit = kit are the same unit.
    const un = run((x) => (/^SO,/.test(x) ? x.split('\n').map((l, i) => (!l ? l : i === 0 ? `${l},UOM` : `${l},${l.startsWith('SO-101') ? 'Box' : l.includes('CBL') ? 'Mtr' : l.includes('KIT') ? 'Kit' : 'Nos'}`)).join('\n') : x));
    assert.equal(un.status, 'DONE', un.error || '');
    assert.deepEqual(sig(un), sig(plain));
    assert.match(un.summary, /## In short\n\n- \*\*Units differ on 1 line\*\*: SO-101 is in Box, LED-40W is counted in pcs\. Quantities are compared as written, with no conversion/);
    assert.doesNotMatch(plain.summary, /Units differ/);
    // A year typo (2016 for 2026) is said first and gets no customer note; a 2062 ETA too.
    const yt = run((x) => x.replace('2026-11-29', '2016-11-29').replace('PO-A3,1,Lumen Imports,CBL-2.5,500,,2026-12-03', 'PO-A3,1,Lumen Imports,CBL-2.5,500,,2062-12-03'));
    assert.equal(yt.status, 'DONE', yt.error || '');
    assert.match(yt.summary, /## In short\n\n- \*\*2 dates look mistyped\*\*: SO-102 promised 2016-11-29 \(10 years before the export\); PO-A3 expected 2062-12-03 \(36 years after the export\)\. They are used as written/);
    assert.doesNotMatch(yt.summary, /- \*\*Pioneer Builders\*\*: "A note/);
    assert.doesNotMatch(plain.summary, /mistyped/);
    // Stock written with its unit ("1000.5 Mtr", "0 Kit", "120 Pcs"): read, same promise check.
    const su = run((x) => (/^Item Code/.test(x) ? x.split('\n').map((l, i) => (i === 0 || !l ? l : l.replace(/^([^,]*,[^,]*,([^,]*),)([\d.]+),/, (m, pre, u, q) => `${pre}${q} ${u === 'm' ? 'Mtr' : u === 'kit' ? 'Kit' : 'Pcs'},`))).join('\n') : x));
    assert.equal(su.status, 'DONE', su.error || '');
    assert.deepEqual(sig(su), sig(plain));
    assert.doesNotMatch(su.summary, /is not a quantity/);
    // A PO line delivered in two parts (same row but date and quantity, no line column): both
    // deliveries are supply on their own dates, said, and the supplier draft names the second one plainly.
    const split = (x) => x.replace(/PO-A1,1,Lumen Imports,LED-40W,300,0,2026-11-27,900,INR\r?\n/, 'PO-A1,1,Lumen Imports,LED-40W,150,0,2026-11-27,900,INR\nPO-A1,1,Lumen Imports,LED-40W,150,0,2026-12-10,900,INR\n');
    const sp = run(split);
    assert.equal(sp.status, 'DONE', sp.error || '');
    assert.match(sp.summary, /3-meridian-open-purchase-orders\.csv: PO-A1 has 2 deliveries of LED-40W \(2026-11-27: 150, 2026-12-10: 150\); each is planned on its own date, the later ones shown as PO-A1 #2\./);
    assert.match(sp.summary, /\| SO-104 \| Orion Hotels \| LED Panel 40W \| USD 600 \| 2026-12-13 \| 2026-12-10 \| 3 days \| Tight \| PO-A1 #2 \(Lumen Imports\) \|/);
    assert.match(sp.summary, /PO-A1 \(delivery 2\) \(150 x LED-40W\), due 10 Dec 2026/);
    assert.doesNotMatch(sp.summary, /appears again with different values \(row 2\)/);
    // A row that also differs in price is still refused.
    const sp2 = run((x) => x.replace(/PO-A1,1,Lumen Imports,LED-40W,300,0,2026-11-27,900,INR\r?\n/, 'PO-A1,1,Lumen Imports,LED-40W,150,0,2026-11-27,900,INR\nPO-A1,1,Lumen Imports,LED-40W,150,0,2026-12-10,950,INR\n'));
    assert.match(sp2.summary, /the same line \(PO-A1 LED-40W\) appears again with different values/);
    assert.doesNotMatch(sp2.summary, /PO-A1 #2/);
    // Headings in capitals, or with a colon: the person's correction "Ordered" names "ORDERED" / "Ordered:".
    for (const fx of [(h) => h.toUpperCase(), (h) => h.split(',').map((c) => `${c}:`).join(',')]) {
      const up = run((x) => { const [h, ...rest] = x.split('\n'); return [fx(h), ...rest].join('\n'); });
      assert.equal(up.status, 'DONE', up.error || '');
      assert.deepEqual(sig(up), sig(plain));
    }
    // Extra files in the folder. One with the same columns as the order file is read with it
    // (rows in both counted once); a summary sheet the person answers as none of the lists is left
    // out instead of blocking the check.
    {
      const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-extra-'));
      try {
        for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv'))) fs.writeFileSync(path.join(md, f), fs.readFileSync(path.join(MER, f), 'utf8'));
        const so = fs.readFileSync(path.join(MER, '4-meridian-open-sales-orders.csv'), 'utf8').split(/\r?\n/);
        fs.writeFileSync(path.join(md, '5-orders-part-2.csv'), `${so[0]}\n${so[1]}\n`);
        fs.writeFileSync(path.join(md, '6-summary.csv'), 'Party,Orders,Value\nKiran Electricals,2,137555\nPioneer Builders,1,187575\n');
        const nargs = [md, '--as-of', '2026-11-23'];
        const q = replay(nargs);
        const rq = q.questions.find((x) => x.id === 'role:6-summary.csv');
        assert.ok(rq && rq.proposed === null, 'the summary sheet is asked about, with nothing proposed');
        assert.ok(!q.questions.some((x) => x.id.includes('5-orders-part-2')), 'the second part is not asked about');
        const af = path.join(md, 'northmore-replay/answers.json');
        const t = JSON.parse(fs.readFileSync(af, 'utf8'));
        for (const id of Object.keys(t.answers)) t.answers[id] = id.includes('6-summary') ? { ...t.answers[id], decision: 'REJECT' } : { ...t.answers[id], ...(mm.answers[id] || { decision: 'CONFIRM' }) };
        fs.writeFileSync(af, JSON.stringify(t));
        const r = replay(nargs);
        assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
        assert.deepEqual(sig(r), sig(plain));
        assert.match(r.summary, /4-meridian-open-sales-orders\.csv: 5-orders-part-2\.csv has the same columns and is read with it as one list/);
        assert.match(r.summary, /4-meridian-open-sales-orders\.csv: 1 row is the same as an earlier row and counted once \(row 8\)/);
        assert.match(r.summary, /- 6-summary\.csv: left out \(answered as none of these lists\)/);
        assert.match(r.summary, /6-summary\.csv was left out, as answered/);
      } finally { fs.rmSync(md, { recursive: true, force: true }); }
    }
    // One workbook, one list per sheet: every sheet is read (named "file.xlsx [Sheet]"), same promise check.
    {
      const XLSX = require('xlsx');
      const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-wb-'));
      try {
        const wb = XLSX.utils.book_new();
        for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv')).sort()) {
          const w = XLSX.read(fs.readFileSync(path.join(MER, f), 'utf8'), { type: 'string', raw: true });
          XLSX.utils.book_append_sheet(wb, w.Sheets[w.SheetNames[0]], f.replace(/^\d-meridian-|\.csv$/g, ''));
        }
        XLSX.writeFile(wb, path.join(md, 'meridian.xlsx'));
        const nargs = [md, '--as-of', '2026-11-23'];
        const q = replay(nargs);
        assert.deepEqual(q.questions.map((x) => x.id).sort(), ['field:meridian.xlsx [open-purchase-orders]:quantity', 'field:meridian.xlsx [open-sales-orders]:promised_date']);
        const af = path.join(md, 'northmore-replay/answers.json');
        const t = JSON.parse(fs.readFileSync(af, 'utf8'));
        t.answers['field:meridian.xlsx [open-purchase-orders]:quantity'] = { ...t.answers['field:meridian.xlsx [open-purchase-orders]:quantity'], decision: 'CORRECT', object: 'Ordered' };
        t.answers['field:meridian.xlsx [open-sales-orders]:promised_date'].decision = 'CONFIRM';
        fs.writeFileSync(af, JSON.stringify(t));
        const r = replay(nargs);
        assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
        assert.deepEqual(sig(r), sig(plain));
        assert.match(r.summary, /- meridian\.xlsx \[kit-bom\]: bill of materials/);
      } finally { fs.rmSync(md, { recursive: true, force: true }); }
    }
    // No usable price in the order file: "Ln" is proposed (it matches the junk item row's price 1),
    // the person rejects it, and the report says no values are shown instead of showing 0s.
    {
      const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-noprice-'));
      try {
        for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv'))) {
          let x = fs.readFileSync(path.join(MER, f), 'utf8');
          if (/^SO,/.test(x)) x = x.replace(/"([\d,]+\.\d\d)"/g, '"see quote"').replace(/,(\d+(?:\.\d+)?),(INR|USD),/g, ',see quote,$2,');
          fs.writeFileSync(path.join(md, f), x);
        }
        const nargs = [md, '--as-of', '2026-11-23'];
        const q = replay(nargs);
        assert.equal(q.questions.find((x) => x.id === 'field:4-meridian-open-sales-orders.csv:unit_price').proposed, 'Ln');
        const af = path.join(md, 'northmore-replay/answers.json');
        const t = JSON.parse(fs.readFileSync(af, 'utf8'));
        for (const id of Object.keys(t.answers)) t.answers[id] = id.endsWith(':unit_price') ? { ...t.answers[id], decision: 'REJECT' } : { ...t.answers[id], ...(mm.answers[id] || { decision: 'CONFIRM' }) };
        fs.writeFileSync(af, JSON.stringify(t));
        const r = replay(nargs);
        assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
        assert.match(r.summary, /## In short\n\n- \*\*No price was read from the order file\*\*, so no values are shown or added up\./);
      } finally { fs.rmSync(md, { recursive: true, force: true }); }
    }
    // An item code typed differently in the SO export ("LED 40W" for LED-40W) is never linked
    // by guess: the lines are counted as not checked, and the likely match is named.
    const typo = run((x) => (/^SO,/.test(x) ? x.replace(/LED-40W/g, 'LED 40W') : x));
    assert.equal(typo.status, 'DONE', typo.error || '');
    assert.deepEqual(typo.board.lines.filter((l) => l.state === 'UNKNOWN').map((l) => l.orderId).sort(), ['SO-101', 'SO-102', 'SO-104', 'SO-106']);
    assert.match(typo.summary, /## In short\n[\s\S]*\*\*4 lines could not be checked\*\* \(4 with an item not found in the item master\)/);
    assert.match(typo.summary, /- "LED 40W" on SO-106, SO-101, SO-102 and 1 more \(4-meridian-open-sales-orders\.csv, rows 2, 3, 4, 6\); probably LED-40W \(same letters and digits\)/);
  });
  check('a PO line the export marks cancelled is not counted as supply, and is named', () => {
    const cd = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-cancel-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) {
        let t = fs.readFileSync(path.join(KESTREL, f), 'utf8');
        if (/open-po/.test(f)) t = `${t.trimEnd().split(/\r?\n/).map((l, i) => (i === 0 ? `${l},Status` : `${l},${l.startsWith('PO-26-2611') ? 'Cancelled' : 'Open'}`)).join('\n')}\n`;
        fs.writeFileSync(path.join(cd, f), t);
      }
      fs.mkdirSync(path.join(cd, 'northmore-replay'));
      fs.copyFileSync(path.join(dir, 'northmore-replay/answers.json'), path.join(cd, 'northmore-replay/answers.json'));
      const r = replay([cd, '--as-of', '2026-12-10', '--currency', 'TWD', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7']);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      // Without Arcwell's 4 robots (2 in stock), the three cell orders that need robots cannot all be covered.
      const by = Object.fromEntries(r.board.lines.map((l) => [l.orderId, l.state]));
      assert.deepEqual([by['SO-26-7001'], by['SO-26-7002'], by['SO-26-7005']], ['NOT_COVERED', 'NOT_COVERED', 'NOT_COVERED']);
      assert.match(r.summary, /3-kestrel-open-po\.csv: PO-26-2611 \(cancelled\) is marked so in the file and not counted as supply\./);
      assert.match(r.summary, /## In short\n[\s\S]*PO-26-2611 is marked closed or cancelled in the PO export and not counted as supply\./);
    } finally { fs.rmSync(cd, { recursive: true, force: true }); }
  });
  check('POs past their date and not received: counted as arriving today, named, room from today', () => {
    const od = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-overdue-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(od, f));
      const oargs = [od, '--as-of', '2026-12-20', '--currency', 'TWD', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7'];
      const q = replay(oargs);
      assert.equal(q.status, 'QUESTIONS');
      // Ten days later most PO dates are past, so "mostly in the future" no longer points at the
      // expected date; as the file's only date column it is still proposed, for a person to confirm.
      assert.equal(q.questions.find((x) => x.id === 'field:3-kestrel-open-po.csv:expected_date').proposed, 'Vendor Promise');
      const af = path.join(od, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], decision: (man.answers[id] || { decision: 'CONFIRM' }).decision };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(oargs);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      // Robots due 18 Dec, counted from 20 Dec; SO-26-7001 needs a cell by 20 Jan, 21-day build: by 30 Dec, 10 days.
      const arc = r.tolerance.find((x) => x.poRef === 'PO-26-2611');
      assert.deepEqual([arc.overdueDays, arc.slackDays, arc.lastSafeDay], [2, 10, '2026-12-30']);
      assert.match(r.summary, /\*\*3 open PO lines are past their date and not received\*\*: PO-26-2611 \(Arcwell Robotics, 2 days over\), PO-26-2612 \(Lumina Vision, 4 days over\), PO-26-2614 \(Delta Controls Trading, 3 days over\)\. The plan counts them as arriving today; ask for a date\./);
      assert.match(r.summary, /\| PO-26-2611 \| Arcwell Robotics \| 2026-12-18 \(\*\*2 days overdue\*\*\) \| 10 days \(until 2026-12-30\) \|/);
      assert.match(r.summary, /- \*\*Arcwell Robotics\*\*: "Please confirm the delivery date for PO-26-2611 \(4 x ROB-6A\), due 18 Dec 2026 and not yet received: we need it by 30 Dec 2026 at the latest\. When will you deliver\?"/);
    } finally { fs.rmSync(od, { recursive: true, force: true }); }
  });
  check('one column given two meanings is refused plainly; a rejected guess frees it; a harmless delay says so', () => {
    const od = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-nolate-'));
    try {
      for (const f of fs.readdirSync(KESTREL).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(KESTREL, f), path.join(od, f));
      // On 31 Dec every PO date is past, so "Vendor Promise" is guessed as the purchase date.
      const oargs = [od, '--as-of', '2026-12-31', '--currency', 'TWD', '--delay', 'PO-26-2613=2027-01-02', '--build', 'CELL-MT6=21', '--build', 'CELL-CL3=14', '--build', 'STN-VIS=7'];
      assert.equal(replay(oargs).status, 'QUESTIONS');
      const af = path.join(od, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      const PD = 'field:3-kestrel-open-po.csv:purchase_date';
      const ED = 'field:3-kestrel-open-po.csv:expected_date';
      assert.equal(t.answers[PD].proposed, 'Vendor Promise');
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], decision: (man.answers[id] || { decision: 'CONFIRM' }).decision };
      t.answers[ED] = { ...t.answers[ED], decision: 'CORRECT', object: 'Vendor Promise' };
      fs.writeFileSync(af, JSON.stringify(t));
      const bad = replay(oargs);
      assert.equal(bad.status, 'ERROR');
      assert.equal(bad.exitCode, 1);
      assert.match(bad.error, /"Vendor Promise" in 3-kestrel-open-po\.csv is given as both the purchase date and the expected date\. A column means one thing: REJECT one of the two/);
      t.answers[PD] = { ...t.answers[PD], decision: 'REJECT' };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(oargs);
      assert.equal(r.status, 'DONE', r.error || JSON.stringify(r.questions));
      // Orders due 30 Dec and 8 Jan are late already; the fence two days later makes no other order late.
      assert.match(r.summary, /## Result: this delay makes no order late/);
      assert.match(r.summary, /No customer order that was on time becomes late from this change\./);
      assert.match(r.summary, /Orders already late before it are in the promise check \(run without --delay\)\./);
    } finally { fs.rmSync(od, { recursive: true, force: true }); }
  });
  check('key customers: where they stand, what serving them first saves and costs, and who is hit by a delay, hand-checked', () => {
    const MER = path.join(ROOT, 'bench/deep-core/datasets/meridian');
    const md = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-key-'));
    try {
      for (const f of fs.readdirSync(MER).filter((x) => x.endsWith('.csv'))) fs.copyFileSync(path.join(MER, f), path.join(md, f));
      // Orion's 40 panels promised 25 Nov instead of 13 Dec, priced in USD.
      const so = path.join(md, '4-meridian-open-sales-orders.csv');
      fs.writeFileSync(so, fs.readFileSync(so, 'utf8').replace('USD,2026-12-13', 'USD,2026-11-25'));
      const mm = JSON.parse(fs.readFileSync(path.join(MER, 'manifest.json'), 'utf8'));
      const base = [md, '--as-of', '2026-11-23'];
      const margs = [...base, '--key-customer', 'Orion Hotels', '--key-customer', 'Acme Ltd'];
      assert.equal(replay(margs).status, 'QUESTIONS');
      const af = path.join(md, 'northmore-replay/answers.json');
      const t = JSON.parse(fs.readFileSync(af, 'utf8'));
      for (const id of Object.keys(t.answers)) t.answers[id] = { ...t.answers[id], ...(mm.answers[id] || { decision: 'CONFIRM' }) };
      fs.writeFileSync(af, JSON.stringify(t));
      const r = replay(margs);
      assert.equal(r.status, 'DONE', r.error || '');
      // 120 panels in stock, earliest promise first: SO-106 (10, 21 Nov, already past), then
      // SO-101 (100) and SO-104 (40), both 25 Nov: 150 > 120, so SO-104 waits for PO-A1 on 27 Nov.
      // Orion first: SO-104 gets 40 today; SO-101 then has 70 of 100 and waits for 27 Nov.
      assert.match(r.summary, /- \*\*Key customers: 1 of 1 line late\*\* \(SO-104, USD 600\)\. Serving them first saves SO-104 and makes SO-101 late instead \(INR 125,050\)\. No open order found for "Acme Ltd"\./);
      assert.match(r.summary, /\| SO-104 \| Orion Hotels \| LED Panel 40W \| USD 600 \| 2026-11-25 \| 2026-11-27 \| 2026-11-23 \(on time\) \|/);
      assert.match(r.summary, /Puts back on time: SO-104 \(Orion Hotels, USD 600\)\./);
      assert.match(r.summary, /Makes late instead: SO-101 \(Kiran Electricals, INR 125,050, promised 2026-11-25, ready 2026-11-27\)\. Those customers would need telling\./);
      // Kiran named too ("M/s" is the same company): both are key, so Orion no longer jumps
      // ahead. SO-106's promise is past; SO-104 competes with Kiran's SO-101 for the panels.
      const both = replay([...margs, '--key-customer', 'M/s Kiran Electricals']);
      assert.match(both.summary, /- \*\*Key customers: 2 of 3 lines late\*\* \(SO-106, SO-104, INR 12,505 \+ USD 600\)\. SO-104 competes with another key customer for the same stock: which comes first is your call\./);
      assert.match(both.summary, /SO-106: the promise date has already passed, so it is late whatever the order of serving\./);
      // A delay: PO-A1 to 5 Dec makes SO-102 (Pioneer) and SO-103 (Sai) late; neither is key.
      const d = replay([...margs, '--delay', 'PO-A1=2026-12-05']);
      assert.equal(d.status, 'DONE', d.error || '');
      assert.match(d.summary, /No key customer is among the orders made late \(Orion Hotels, Acme Ltd\)\./);
      const d2 = replay([...base, '--key-customer', 'Pioneer Builders', '--delay', 'PO-A1=2026-12-05']);
      assert.match(d2.summary, /- \*\*Key customer hit:\*\* Pioneer Builders \(SO-102\)\./);
      assert.doesNotMatch(replay(base).summary, /Key customer/);
      // If one supplier stopped: Lumen's panels and cable go, so SO-102 and SO-103 (kit) are not
      // covered (10 panels left after SO-106 and SO-101). SO-104 is late already, so not counted.
      // Volta's drivers: SO-103.
      assert.match(r.summary, /\| Lumen Imports \| 2 \| SO-102, SO-103 \(2 customers\) \| INR 262,575 \| LED-40W, CBL-2\.5 \|/);
      assert.match(r.summary, /\| Volta Components \| 1 \| SO-103 \(1 customer\) \| INR 75,000 \| DRV-24V \|/);
      assert.match(r.summary, /- Most depended-on supplier: \*\*Lumen Imports\*\*\. If it stopped delivering, 2 orders on time now \(INR 262,575, 2 customers\) would be late; it is the only open source for LED-40W, CBL-2\.5\./);
      assert.throws(() => replay([...base, '--key-customer', ' ']), /--key-customer needs a customer name/);
    } finally { fs.rmSync(md, { recursive: true, force: true }); }
  });
  check('the spreadsheet does not run formulas from customer text; negative margins stay numbers', () => {
    const l = { orderId: '=HYPERLINK("http://x")', customerName: '@SUM(A1)', productName: '+cmd', quantity: 1, value: 5, currency: 'INR', neededBy: '2026-12-01', readyAt: '2026-12-04', slackDays: -3, state: 'BROKEN', waitsOn: [], shortfalls: [], onTimeQty: 0 };
    const csv = boardCsv({ lines: [l] });
    assert.match(csv, /\r\n"'=HYPERLINK\(""http:\/\/x""\)",'@SUM\(A1\),'\+cmd,1,5,INR,2026-12-01,2026-12-04,-3,late,stock,0\r\n$/);
  });
  check('bad arguments are refused with a usage message', () => {
    assert.throws(() => replay([...args, '--expedite', '28/12/2026:60000']), /--expedite/);
    assert.throws(() => replay([...args, '--slots', 'CELL-MT6=0']), /--slots/);
    assert.throws(() => replay([dir, '--delay', 'X=2027-01-01']), /--as-of/);
    assert.throws(() => replay([dir, '--as-of', '2026-12-10', '--delay', 'X=15/01/2027']), /PO=YYYY-MM-DD/);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed`);
