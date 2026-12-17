#!/usr/bin/env node
'use strict';
// Independent stress test of the manufacturing demo: the same synthetic
// Kestrel business exported in ways the demo files were not written for.
// Each variant is generated from the base files, answered by a simulated
// steward that knows the truth (bench/deep-core/steward.js), and scored
// against an oracle that does not use Starlane's planner: the at-risk set
// and value are fixed by hand for each variant below.
//
//   node bench/deep-core/mfg-variants.js            table
//   node bench/deep-core/mfg-variants.js --json     machine-readable
//
// Failures are reported as results, not hidden. SYNTHETIC data only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('../../lib/domain/semantics/pipeline');
const { readLedgerFile } = require('../../lib/domain/decisions/ledgerImport');
const { truthSteward } = require('./steward');
const { discover } = require('../../lib/domain/semantics/discover');

const BASE = path.join(__dirname, 'datasets/kestrel-cells');
const man = JSON.parse(fs.readFileSync(path.join(BASE, 'manifest.json'), 'utf8'));
const FILES = ['1-kestrel-item-master.csv', '2-kestrel-cell-bom.csv', '3-kestrel-open-po.csv', '4-kestrel-open-so.csv'];
const ROLES = { [FILES[0]]: 'products', [FILES[1]]: 'components', [FILES[2]]: 'purchase_lines', [FILES[3]]: 'orders' };
const TRUTH = {
  [FILES[0]]: { 'Part No': 'sku', Description: 'product_name', UoM: 'unit', 'On Hand': 'on_hand', 'Std Cost': 'unit_price' },
  [FILES[1]]: { Parent: 'finished_sku', Child: 'component_sku', 'Qty Per': 'quantity_per_unit' },
  [FILES[2]]: { 'PO No': 'po_ref', Line: 'line_ref', Vendor: 'supplier_name', 'Part No': 'sku', 'Order Qty': 'quantity', 'Recv Qty': 'received_quantity', 'Vendor Promise': 'expected_date', 'Unit Cost': 'unit_cost', Curr: 'currency' },
  [FILES[3]]: { 'SO No': 'order_ref', Line: 'line_ref', Customer: 'customer_name', 'Part No': 'sku', 'Order Qty': 'quantity', 'Open Qty': 'outstanding_quantity', 'Unit Price': 'unit_price', Curr: 'currency', 'Ship By': 'promised_date' },
};
const BASE_ORACLE = { orders: ['SO-26-7001', 'SO-26-7002'], value: 10210000 };

// Minimal CSV reader for the demo files (quoted fields, no embedded newlines).
function parse(buf) {
  return String(buf).split(/\r?\n/).filter((l) => l.trim()).map((line) => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out;
  });
}
const readCsv = (f) => parse(fs.readFileSync(path.join(BASE, f)));
const writeCsv = (rows) => rows.map((r) => r.map((c) => (/[",]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';

// ── Variants ────────────────────────────────────────────────────────────
// Each returns { files: {name: rows}, later: rows, truthRename: {file: {old: new}}, oracle, note }.
const ZH = {
  'Part No': '品號', Description: '品名', UoM: '單位', 'On Hand': '庫存數量', 'Std Cost': '標準成本',
  Parent: '主件品號', Child: '元件品號', 'Qty Per': '組成用量',
  'PO No': '採購單號', Line: '序號', Vendor: '廠商', 'Order Qty': '採購數量', 'Recv Qty': '已交數量', 'Vendor Promise': '預交日', 'Unit Cost': '採購單價', Curr: '幣別',
  'SO No': '訂單單號', Customer: '客戶', 'Open Qty': '未交數量', 'Unit Price': '單價', 'Ship By': '預交日期',
};
const zhHeader = (file, h) => (file === FILES[3] && h === 'Order Qty' ? '訂單數量' : ZH[h] || h);
const roc = (iso) => (/^\d{4}-\d\d-\d\d$/.test(iso) ? `${Number(iso.slice(0, 4)) - 1911}/${iso.slice(5, 7)}/${iso.slice(8, 10)}` : iso);

// Simplified Chinese (mainland Kingdee / Yonyou style) headers.
const ZH_CN = {
  'Part No': '物料编码', Description: '物料名称', UoM: '计量单位', 'On Hand': '库存数量', 'Std Cost': '标准售价',
  Parent: '父项物料', Child: '子项物料', 'Qty Per': '单位用量',
  'PO No': '采购订单号', Line: '行号', Vendor: '供应商', 'Order Qty': '采购数量', 'Recv Qty': '已入库数量', 'Vendor Promise': '交货日期', 'Unit Cost': '采购单价', Curr: '币别',
  'SO No': '销售订单号', Customer: '客户', 'Open Qty': '未发货数量', 'Unit Price': '销售单价', 'Ship By': '约定交货日',
};
const zhCnHeader = (file, h) => (file === FILES[3] && h === 'Order Qty' ? '销售数量' : ZH_CN[h] || h);
// HELD OUT: Chinese synonyms deliberately NOT in Starlane's vocabulary
// (checked below). Tests whether structure, values and partial matches carry
// a file whose words Starlane has never seen.
const ZH_HELDOUT = {
  'Part No': '物品代碼', Description: '物品說明', UoM: '計價單位', 'On Hand': '結存', 'Std Cost': '參考成本',
  Parent: '上階品號', Child: '下階品號', 'Qty Per': '每台用量',
  'PO No': '進料憑單', Line: '項', Vendor: '協力廠', 'Order Qty': '訂購量', 'Recv Qty': '實收量', 'Vendor Promise': '承諾交期', 'Unit Cost': '進料單價', Curr: '貨幣',
  'SO No': '案號', Customer: '業主', 'Open Qty': '尚欠量', 'Unit Price': '報價', 'Ship By': '交機日',
};
const zhHeldoutHeader = (file, h) => (file === FILES[3] && h === 'Order Qty' ? '台數' : ZH_HELDOUT[h] || h);
// Chinese names for the synthetic companies and items (still fictional).
const ZH_NAMES = {
  'Arcwell Robotics': '弧威機器人股份有限公司', 'Lumina Vision': '明視光電有限公司', 'Guardline Safety': '守線安全科技有限公司', 'Delta Controls Trading': '德泰控制貿易有限公司',
  'Brightline Optics': '亮線光學股份有限公司', 'Harbor Fasteners': '港灣扣件工業有限公司', 'Precision Shafts Co': '精密軸件股份有限公司', 'Northgate Valve': '北門閥門有限公司', 'Eastbay Machining': '東灣精密加工有限公司',
  'Machine-tending cell, 6-axis, twin CNC': '六軸雙機台上下料工作站', 'Compact loading cell, single CNC': '單機台精簡上料工作站', 'Vision inspection station': '視覺檢測站',
  '6-axis robot arm 12 kg with controller': '六軸機械手臂含控制器', 'Dual pneumatic gripper': '雙氣動夾爪', '2D vision camera kit': '二維視覺相機組', 'Safety fence and light curtain kit': '安全圍籬與光柵組', 'Cell PLC and HMI': '工作站控制器與人機介面',
};
const cjkDate = (iso) => (/^\d{4}-\d\d-\d\d$/.test(iso) ? `${Number(iso.slice(0, 4))}年${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日` : iso);
const fullWidth = (s) => String(s).replace(/[0-9/]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0));

function base() {
  const files = Object.fromEntries(FILES.map((f) => [f, readCsv(f)]));
  return { files, later: parse(fs.readFileSync(path.join(BASE, man.snapshot.file))), rename: {}, oracle: BASE_ORACLE };
}
function mapHeaders(v, fn) {
  for (const f of FILES) {
    const map = {};
    v.files[f][0] = v.files[f][0].map((h) => { const n = fn(f, h); map[h] = n; return n; });
    if (f === FILES[2]) v.later[0] = v.later[0].map((h) => map[h]);
    v.rename[f] = map;
  }
  return v;
}
function mapDates(v, fn) {
  const dateCols = { [FILES[2]]: 'Vendor Promise', [FILES[3]]: 'Ship By' };
  for (const [f, h] of Object.entries(dateCols)) {
    const name = (v.rename[f] || {})[h] || h;
    const i = v.files[f][0].indexOf(name);
    for (const r of v.files[f].slice(1)) r[i] = fn(r[i]);
    if (f === FILES[2]) for (const r of v.later.slice(1)) r[i] = fn(r[i]);
  }
  return v;
}

// Replace values in named columns (by original header) with fn(value).
function mapValues(v, cols, fn) {
  for (const f of FILES) {
    for (const h of cols) {
      const name = (v.rename[f] || {})[h] || h;
      const i = v.files[f][0].indexOf(name);
      if (i < 0) continue;
      for (const r of v.files[f].slice(1)) r[i] = fn(r[i]);
      if (f === FILES[2]) for (const r of v.later.slice(1)) r[i] = fn(r[i]);
    }
  }
  return v;
}
// Extra columns a real PO / SO export carries: buyer, remarks, tax, line amount.
function addNoise(v, names) {
  for (const f of [FILES[2], FILES[3]]) {
    const extra = names[f];
    const head = v.files[f][0];
    const qi = head.indexOf((v.rename[f] || {})['Order Qty'] || 'Order Qty');
    const pi = head.indexOf((v.rename[f] || {})[f === FILES[2] ? 'Unit Cost' : 'Unit Price'] || (f === FILES[2] ? 'Unit Cost' : 'Unit Price'));
    const fill = (r, i) => (i === 0 ? extra : [f === FILES[2] ? '林' : '陳', '', '5%', (Number(String(r[qi]).replace(/[^0-9.]/g, '')) * Number(String(r[pi]).replace(/[^0-9.]/g, ''))).toFixed(2)]);
    v.files[f] = v.files[f].map((r, i) => [...r, ...fill(r, i)]);
    if (f === FILES[2]) v.later = v.later.map((r, i) => [...r, ...fill(r, i)]);
  }
  return v;
}

const VARIANTS = {
  'base (demo files)': () => base(),
  'shuffled columns + noise columns': () => {
    const v = base();
    const noise = { [FILES[2]]: ['Buyer', 'Remarks'], [FILES[3]]: ['Sales Rep', 'Remarks', 'Tax %'] };
    for (const f of FILES) {
      const rows = v.files[f];
      const extra = noise[f] || [];
      const withNoise = rows.map((r, i) => [...r, ...extra.map((n) => (i === 0 ? n : n === 'Tax %' ? '5' : n === 'Buyer' ? 'Lin' : n === 'Sales Rep' ? 'Chen' : 'ok'))]);
      const order = withNoise[0].map((_, i) => i).reverse();
      v.files[f] = withNoise.map((r) => order.map((i) => r[i]));
      if (f === FILES[2]) v.later = v.later.map((r, i) => [...r, ...extra.map((n) => (i === 0 ? n : n === 'Buyer' ? 'Lin' : 'ok'))]).map((r) => order.map((i) => r[i]));
    }
    return v;
  },
  'Traditional Chinese headers (Taiwan ERP style)': () => mapHeaders(base(), zhHeader),
  'ROC calendar dates (115/12/18)': () => mapDates(base(), roc),
  'Simplified Chinese headers, Chinese names, 年月日 dates (mainland supplier)': () => mapDates(mapValues(mapHeaders(base(), zhCnHeader), ['Vendor', 'Customer', 'Description'], (x) => ZH_NAMES[x] || x), cjkDate),
  'Taiwan worst case: Traditional headers, ROC full-width dates, Chinese names, buyer/remarks/tax/amount columns': () => addNoise(mapDates(mapValues(mapHeaders(base(), zhHeader), ['Vendor', 'Customer', 'Description'], (x) => ZH_NAMES[x] || x), (x) => fullWidth(roc(x))), { [FILES[2]]: ['採購人員', '備註', '稅率', '金額'], [FILES[3]]: ['業務人員', '備註', '稅率', '金額'] }),
  'HELD OUT: Chinese synonyms not in the vocabulary': () => mapHeaders(base(), zhHeldoutHeader),
  'partial receipt recorded in Recv Qty': () => {
    // 1 robot of PO-26-2611 already received and counted in On Hand (1 -> 2).
    // Truth: on hand 2, 3 still to come on 15 Jan. SO-7003 and SO-7001 can
    // be built from stock (ready on time); SO-7002 (2 cells) waits for the
    // late robots and is the only order at risk: 6,760,000.
    const v = base();
    const po = v.files[FILES[2]]; const i = po[0].indexOf('Recv Qty');
    po[1][i] = '1'; v.later[1][i] = '1';
    const im = v.files[FILES[0]]; const j = im[0].indexOf('On Hand');
    im.find((r) => r[0] === 'ROB-6A')[j] = '2';
    v.oracle = { orders: ['SO-26-7002'], value: 6760000 };
    return v;
  },
};

function score(name, mk) {
  const v = mk();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kestrel-'));
  const tables = FILES.map((f) => { const buf = Buffer.from(writeCsv(v.files[f])); const r = readLedgerFile(buf, f); return { name: f, headers: r.headers, rows: r.rows }; });
  const lat = readLedgerFile(Buffer.from(writeCsv(v.later)), FILES[2]);
  const columns = {};
  for (const f of FILES) columns[f] = Object.fromEntries(Object.entries(TRUTH[f]).map(([h, fld]) => [(v.rename[f] || {})[h] || h, fld]));
  const steward = truthSteward({ truth: { tableRoles: ROLES, columns, dateOrder: 'YMD' } });
  let asked = 0;
  let corrections = 0;
  const answer = (q) => {
    asked += 1;
    if (q.assertionId.startsWith('ref:')) return { decision: 'REJECT', reason: 'not a reference' };
    const a = steward(q);
    if (a && a.decision !== 'CONFIRM') corrections += 1;
    return a;
  };
  const t0 = process.hrtime.bigint();
  let r;
  let err = null;
  try {
    r = run({ tenantId: 't_eval', tables, snapshot: { of: FILES[2], day: man.snapshot.day, headers: lat.headers, rows: lat.rows }, asOfDay: man.asOfDay, baseCurrency: 'TWD', people: { steward: { id: 's', tenantId: 't_eval', roles: ['data_steward'] }, maker: { id: 'm', tenantId: 't_eval', roles: ['operations'] }, checker: { id: 'c', tenantId: 't_eval', roles: ['owner'] } }, answerQuestion: answer, assumptions: man.assumptions, buildDays: man.buildDays });
  } catch (e) { err = e.message; }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  fs.rmSync(dir, { recursive: true, force: true });
  if (err) return { variant: name, outcome: 'CRASH', error: err, asked, ms: Math.round(ms) };
  const s2 = r.trace.steps.find((x) => x.n === 2);
  const disc = r.discovery || discover(tables, { asOfDay: man.asOfDay });
  const silent = [];
  for (const t of disc.tables) {
    for (const [field, a] of Object.entries(t.fields)) {
      const truth = columns[t.name] || {};
      const want = Object.keys(truth).find((h) => truth[h] === field);
      if (a.status === 'ACCEPTED' && a.header && want && a.header !== want) silent.push(`${t.name}:${field}=${a.header} (truth ${want})`);
    }
  }
  const unread = [];
  for (const t of disc.tables) {
    const truth = columns[t.name] || {};
    for (const h of t.unmapped || []) if (truth[h] && !['unit_price', 'unit', 'unit_cost', 'currency'].includes(truth[h])) unread.push(`${t.name}:${h} (${truth[h]})`);
  }
  const f = (r.findings || []).find((x) => x.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  const got = f ? [...f.affected.orders].sort() : [];
  const want = [...v.oracle.orders].sort();
  const correct = r.ok && JSON.stringify(got) === JSON.stringify(want) && f && Math.abs(f.money.amount - v.oracle.value) < 0.01;
  return {
    variant: name,
    outcome: !r.ok ? `STOPPED at step ${r.stoppedAt}: ${r.reason}` : correct ? 'CORRECT' : 'WRONG ANSWER',
    atRisk: got, expected: want, value: f ? f.money.amount : 0, expectedValue: v.oracle.value,
    questions: asked, corrections, silentWrongMeanings: silent, importantColumnsUnread: unread,
    rejectedRows: s2.rejectedRows.length, blocked: s2.blocked.map((b) => b.table), blockedBy: s2.blocked.map((b) => `${b.table}: ${(b.blockedBy || []).join(', ')}${(b.errors || []).length ? ` errors ${JSON.stringify(b.errors).slice(0, 200)}` : ''}`), stillOpen: s2.stillOpen, refused: s2.refusedAnswers,
    ms: Math.round(ms * 10) / 10,
  };
}

// Leakage rule: a held-out header must not be a term Starlane already knows.
function heldoutLeakage() {
  const { allTerms, norm } = require('../../lib/domain/semantics/lexicon');
  const lex = allTerms();
  return [...new Set([...Object.values(ZH_HELDOUT), '台數'])].filter((h) => lex.has(norm(h)));
}

function main() {
  const leaked = heldoutLeakage();
  if (leaked.length) { console.error(`Held-out headers found in the vocabulary (leakage): ${leaked.join(', ')}`); process.exitCode = 1; }
  const results = Object.entries(VARIANTS).map(([n, mk]) => score(n, mk));
  if (process.argv.includes('--json')) { process.stdout.write(`${JSON.stringify(results, null, 2)}\n`); return results; }
  console.log('Kestrel manufacturing demo: independent variants (SYNTHETIC)\n');
  for (const x of results) {
    console.log(`${x.variant}\n  outcome: ${x.outcome}${x.error ? ` (${x.error})` : ''}`);
    if (x.atRisk) console.log(`  at risk: ${x.atRisk.join(', ') || 'none'} (expected ${x.expected.join(', ')}), value ${x.value} (expected ${x.expectedValue})`);
    console.log(`  questions ${x.questions}, corrections ${x.corrections ?? 0}, silent wrong meanings ${(x.silentWrongMeanings || []).length}${(x.silentWrongMeanings || []).length ? ` ${x.silentWrongMeanings.join('; ')}` : ''}`);
    if ((x.importantColumnsUnread || []).length) console.log(`  important columns left unread: ${x.importantColumnsUnread.join('; ')}`);
    if ((x.blocked || []).length) console.log(`  blocked: ${x.blockedBy.join(' | ')}`);
    if ((x.stillOpen || []).length) console.log(`  still open: ${x.stillOpen.join(' | ')}`);
    if ((x.refused || []).length) console.log(`  answers refused as contradicted: ${x.refused.map((q) => q.question).join(' | ')}`);
    console.log(`  ${x.ms} ms\n`);
  }
  const ok = results.filter((x) => x.outcome === 'CORRECT').length;
  console.log(`${ok} of ${results.length} variants correct. ${results.filter((x) => x.outcome === 'WRONG ANSWER').length} wrong answers. Held-out leakage: ${leaked.length ? leaked.join(', ') : 'none'}.`);
  return results;
}

if (require.main === module) main();
module.exports = { main, VARIANTS, FILES };
