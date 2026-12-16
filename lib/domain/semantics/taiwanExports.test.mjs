// Taiwan and mainland China exports: ROC (Minguo) calendar dates, 年月日 dates,
// full-width digits, Chinese column headers in the CSV importer and in Deep
// Core discovery, Chinese names as text, a PO "Buyer" column that is not a
// customer, and a corrected file role whose column meanings are re-derived.
// SYNTHETIC files only. Run: node lib/domain/semantics/taiwanExports.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const L = require('../decisions/ledgerImport');
const OI = require('../operations/operationalImport');
const { discover } = require('./discover');
const M = require('./model');
const { run } = require('./pipeline');
const { profileColumn } = require('./profile');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }
const day = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 10));
const csv = (name, text) => { const r = L.readLedgerFile(Buffer.from(text), name); return { name, headers: r.headers, rows: r.rows }; };
const steward = { id: 's', tenantId: 't', roles: ['data_steward'] };

// ── Dates ───────────────────────────────────────────────────────────────
check('ROC year 115 is 2026 (year + 1911), with / - . separators', () => {
  assert.equal(day(L.parseDateWithOrder('115/12/18')), '2026-12-18');
  assert.equal(day(L.parseDateWithOrder('115-01-05')), '2026-01-05');
  assert.equal(day(L.parseDateWithOrder('116.02.28')), '2027-02-28');
  assert.equal(day(L.parseDateWithOrder('115/1/5', 'MDY')), '2026-01-05', 'ROC is year/month/day whatever the day-month order');
});
check('年月日 dates in Gregorian and ROC years, and full-width digits', () => {
  assert.equal(day(L.parseDateWithOrder('2026年12月18日')), '2026-12-18');
  assert.equal(day(L.parseDateWithOrder('115年12月18日')), '2026-12-18');
  assert.equal(day(L.parseDateWithOrder('１１５／１２／１８')), '2026-12-18');
});
check('impossible or ambiguous ROC forms are not guessed', () => {
  assert.equal(L.parseDateWithOrder('115/13/01'), null, 'month 13');
  assert.equal(L.parseDateWithOrder('115/02/30'), null, '30 Feb');
  // Two-digit ROC years collide with day/month/year: 99/12/18 is never read as 2010.
  assert.equal(L.parseDateWithOrder('99/12/18'), null);
  // Existing formats unchanged.
  assert.equal(day(L.parseDateWithOrder('18/12/26')), '2026-12-18');
  assert.equal(day(L.parseDateWithOrder('2026-12-18')), '2026-12-18');
});
check('a column of ROC dates is reported as the ROC calendar, with the reason', () => {
  const d = L.detectDateOrder(['115/12/18', '115/01/02']);
  assert.equal(d.calendar, 'ROC');
  assert.equal(d.verdict, 'NOT_NEEDED');
  assert.match(d.reason, /1911/);
  const p = profileColumn('預交日', ['115/12/18', '１１５／１２／２１', '115年12月30日']);
  assert.equal(p.dateShare, 1);
});

// ── Text values in Chinese ──────────────────────────────────────────────
check('Chinese company names are text and count as multi-word names', () => {
  const p = profileColumn('廠商', ['弧威機器人股份有限公司', '明視光電有限公司', '弧威機器人股份有限公司']);
  assert.ok(p.alphaShare >= 0.99);
  assert.ok(p.multiWordShare >= 0.99);
  const short = profileColumn('單位', ['台', '組', '台']);
  assert.equal(short.multiWordShare, 0, 'a one-character unit is not a name');
});

// ── CSV importer (production path) ──────────────────────────────────────
const PO_DIGIWIN = { headers: ['採購單號', '序號', '廠商', '品號', '採購數量', '已交數量', '預交日', '採購單價', '幣別', '狀態'], rows: [['PO-1', '1', '弧威機器人', 'ROB-6A', '4', '0', '115/12/18', '620000', 'TWD', '未結案']] };
check('importer maps a Digiwin-style purchase order export by its Chinese headers', () => {
  const m = OI.proposeMapping('purchase_lines', PO_DIGIWIN.headers, PO_DIGIWIN.rows);
  const got = Object.fromEntries(Object.entries(m.fields).map(([f, x]) => [f, x.header]));
  assert.equal(got.po_ref, '採購單號');
  assert.equal(got.supplier_name, '廠商');
  assert.equal(got.sku, '品號');
  assert.equal(got.quantity, '採購數量');
  assert.equal(got.received_quantity, '已交數量');
  assert.equal(got.expected_date, '預交日');
  assert.equal(got.unit_cost, '採購單價');
  assert.equal(got.currency, '幣別');
  assert.equal(m.fields.expected_date.verdict, 'CONFIRMED');
  assert.deepEqual(m.missingRequired || [], []);
});
check('importer maps a Kingdee-style sales order export (Simplified Chinese)', () => {
  const headers = ['销售订单号', '客户', '物料编码', '销售数量', '未发货数量', '销售单价', '约定交货日'];
  const m = OI.proposeMapping('orders', headers, [['SO-1', '北门阀门', 'CELL-MT6', '2', '2', '3380000', '2027年1月29日']]);
  const got = Object.fromEntries(Object.entries(m.fields).map(([f, x]) => [f, x.header]));
  assert.deepEqual(got, { order_ref: '销售订单号', customer_name: '客户', sku: '物料编码', quantity: '销售数量', outstanding_quantity: '未发货数量', unit_price: '销售单价', promised_date: '约定交货日' });
});
check('a Chinese header with a unit suffix is a suggestion, never a silent match', () => {
  const m = OI.proposeMapping('purchase_lines', ['採購單號', '廠商', '品號', '採購數量(PCS)', '預交日'], [['PO-1', 'A', 'X', '4', '115/12/18']]);
  assert.equal(m.fields.quantity.header, '採購數量(PCS)');
  assert.equal(m.fields.quantity.verdict, 'SUGGESTED');
});

// ── Deep Core: a PO export with a Buyer column ──────────────────────────
const ITEMS = `Code,Description,Stock,List Price
BRG-6204,Ball Bearing 6204,120,"185.00"
BLT-A42,V Belt A42,60,"240.00"
OIL-20L,Gear Oil 20 litre,15,"3,900.00"
`;
const PO_BUYER = `PO No,Supplier,Code,Ordered,Received,Expected,Cost,Buyer
PO-901,Bharat Bearings,BRG-6204,200,0,2026-12-20,"150.00",Lin
PO-902,Bharat Bearings,BLT-A42,100,40,2026-12-18,"190.00",Lin
PO-903,Lube India,OIL-20L,30,0,2026-12-22,"3,200.00",Lin
`;
const SO = `SO No,Customer,Code,Qty,Pending,Rate,Delivery
SO-1101,Ravi Motors,BRG-6204,50,50,"185.00",2026-12-19
SO-1102,Kiran Tractors,OIL-20L,10,10,"3,900.00",2026-12-21
SO-1103,Ravi Motors,BLT-A42,20,20,"240.00",2026-12-17
`;
check('"Buyer" on a PO export (the purchasing agent) does not contradict reading it as purchase orders', () => {
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO_BUYER), csv('so-open.csv', SO)], { asOfDay: '2026-12-08' });
  const po = d.tables.find((t) => t.name === 'po-open.csv');
  assert.equal(po.role, 'purchase_lines');
  assert.ok(!po.roleEvidence.some((e) => e.kind === 'CONFLICT'), JSON.stringify(po.roleEvidence));
});
check('an "SO No" header on a file read as purchase orders is still a contradiction', () => {
  const d = discover([csv('items.csv', ITEMS), csv('po-open.csv', PO_BUYER.replace('PO No', 'SO No')), csv('so-open.csv', SO)], { asOfDay: '2026-12-08' });
  const po = d.tables.find((t) => t.name === 'po-open.csv');
  if (po.role === 'purchase_lines') assert.ok(po.roleEvidence.some((e) => e.kind === 'CONFLICT'));
  else assert.notEqual(po.roleStatus, 'ACCEPTED');
});

// ── Deep Core: correcting a file's role re-derives its column meanings ──
check('after a person corrects a role, the old role\'s fields are superseded and the new ones derived', () => {
  const tables = [csv('items.csv', ITEMS), csv('po-open.csv', PO_BUYER), csv('so-open.csv', SO)];
  const d = discover(tables, { asOfDay: '2026-12-08' });
  const model = M.createModel(d, { tenantId: 't', sourceDay: '2026-12-08' });
  // Pretend discovery read the PO file the wrong way round and a person fixed it.
  const wrong = { ...d.tables.find((t) => t.name === 'po-open.csv') };
  M.answer(model, 'role:po-open.csv', { decision: 'CORRECT', object: 'orders' }, steward);
  const d2 = discover(tables, { asOfDay: '2026-12-08', roles: { 'po-open.csv': 'orders' } });
  const entry = d2.tables.find((t) => t.name === 'po-open.csv');
  assert.equal(entry.role, 'orders');
  assert.equal(entry.roleEvidence[0].kind, 'PERSON');
  const changed = M.rederiveFields(model, entry, steward);
  assert.ok(changed.length > 0);
  const cur = M.current(model);
  assert.equal(cur.get('field:po-open.csv:po_ref').status, 'SUPERSEDED');
  assert.ok(cur.get('field:po-open.csv:order_ref'), 'order fields derived for the new role');
  // History kept: the old reading is still in the log.
  assert.ok(M.history(model, 'field:po-open.csv:po_ref').length >= 2);
  assert.ok(wrong.fields.po_ref);
  // Only a person with model.correct may trigger it, and only for the role now held.
  assert.throws(() => M.rederiveFields(model, entry, { id: 'v', tenantId: 't', roles: ['viewer'] }), /owner or data steward/);
  assert.throws(() => M.rederiveFields(model, { ...entry, role: 'purchase_lines' }, steward), /not currently read/);
});

// ── End to end: Taiwanese files through the whole pipeline ──────────────
const TW_ITEMS = `品號,品名,單位,庫存數量,標準售價
CELL-MT6,六軸雙機台上下料工作站,set,0,"2,450,000.00"
ROB-6A,六軸機械手臂含控制器,ea,1,"620,000.00"
GRP-DUAL,雙氣動夾爪,ea,6,"38,000.00"
`;
const TW_BOM = `主件品號,元件品號,組成用量
CELL-MT6,ROB-6A,1
CELL-MT6,GRP-DUAL,1
`;
const TW_PO = (eta) => `採購單號,序號,廠商,品號,採購數量,已交數量,預交日,採購單價,幣別,採購人員
PO-26-2611,1,弧威機器人股份有限公司,ROB-6A,4,0,${eta},"620,000.00",TWD,林
PO-26-2615,1,夾持科技有限公司,GRP-DUAL,2,0,115/12/15,"38,000.00",TWD,林
PO-26-2616,1,夾持科技有限公司,GRP-DUAL,2,0,115/12/16,"38,000.00",TWD,林
`;
const TW_SO = `訂單單號,序號,客戶,品號,訂單數量,未交數量,單價,幣別,預交日期
SO-26-7001,1,精密軸件股份有限公司,CELL-MT6,1,1,"3,450,000.00",TWD,116/01/05
SO-26-7002,1,北門閥門有限公司,CELL-MT6,2,2,"3,380,000.00",TWD,116/01/29
SO-26-7006,1,北門閥門有限公司,GRP-DUAL,2,2,"52,000.00",TWD,115/12/30
`;
check('Taiwanese ERP files (Chinese headers, ROC dates, Chinese names) find the at-risk orders', () => {
  const tables = [csv('品號資料.csv', TW_ITEMS), csv('產品結構.csv', TW_BOM), csv('採購單明細.csv', TW_PO('115/12/18')), csv('訂單明細.csv', TW_SO)];
  const later = csv('採購單明細.csv', TW_PO('116/01/15'));
  const people = { steward, maker: { id: 'm', tenantId: 't', roles: ['operations'] }, checker: { id: 'c', tenantId: 't', roles: ['owner'] } };
  const r = run({ tenantId: 't', tables, snapshot: { of: '採購單明細.csv', day: '2026-12-11', headers: later.headers, rows: later.rows }, asOfDay: '2026-12-10', baseCurrency: 'TWD', people, answerQuestion: () => ({ decision: 'CONFIRM' }), assumptions: {}, buildDays: { 'CELL-MT6': 21 } });
  assert.equal(r.ok, true, JSON.stringify(r.trace.steps.find((s) => s.n === 2), null, 1).slice(0, 1500));
  const f = r.findings.find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  assert.ok(f);
  // Hand calculation. Robots move from 18 Dec to 15 Jan 2027 (116/01/15).
  // The one robot on hand goes to the earliest cell order, SO-7001 (due
  // 5 Jan): built by 31 Dec, on time. SO-7002's two cells wait for the late
  // robots: 15 Jan + 21 days build = 5 Feb, after its 29 Jan promise.
  // At risk: SO-7002 only, 2 x 3,380,000 = 6,760,000.
  assert.deepEqual([...f.affected.orders].sort(), ['SO-26-7002']);
  assert.equal(f.money.amount, 6760000);
  // Chinese customer names stay distinct entities (they once all normalised
  // to "" and the path named the wrong customer).
  const path4 = r.trace.steps.find((s) => s.n === 4).paths;
  assert.equal(path4.length, 1);
  assert.match(path4[0], /SO-26-7002 -> 北門閥門有限公司$/);
  const step1 = r.trace.steps.find((s) => s.n === 2);
  const po = step1.tables.find((t) => t.name === '採購單明細.csv');
  assert.equal(po.role, 'purchase_lines');
});

console.log(`\n${passed} passed`);
