// FILE: bench/prometheus/veyra.js
// Prometheus II evaluation company: "Veyra Motion Controls Pvt Ltd".
//
// SYNTHETIC. Invented servo-drive and motion-controller maker. It has never
// appeared in a Starlane demo, and its header vocabulary was checked against
// Deep Core's lexicon before generation (no strong match except the
// currency code "Ccy"). Discovery code was NOT changed after this generator
// was written; the frozen evaluation set (bench/prometheus/frozen/) was
// written and hashed before the final runs.
//
// Complexity planted on purpose (each has a ground-truth answer):
//   departments   Region Desk on sales lines, Buyer Desk on purchase lines
//   customers     6% of records (60 at 1k, 6,000 at 100k), sales and
//                 accounts spell them differently
//   duplicate id  one item code appears twice with different stock; the
//                 importer keeps the first and refuses the second
//   missing value one sales line for an affected assembly has no handover
//                 date: it cannot be planned and must be reported, not guessed
//   conflict      one invoice number appears twice with different amounts
//   conventions   collections ledger mixes receipts (RCPT) and credit notes
//                 (CN) with a Dr/Cr column
//   currencies    a few sales lines in USD (never on delayed items)
//   dates         sales "2026/12/16", purchases "16 Dec 26", ledger "16/12/26"
//   change        a second purchase export moves one encoder PO by 11 days

const { mulberry32 } = require('../../lib/domain/decisions/rng');
const { answers: oracleAnswers } = require('../deep-core/oracle');
const { indian, addDays, int, pick } = require('./enterprise');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const slash = (d) => d.replace(/-/g, '/');
const dMonYY = (d) => { const [y, m, dd] = d.split('-'); return `${dd} ${MON[+m - 1]} ${y.slice(2)}`; };
const ddmmyy = (d) => { const [y, m, dd] = d.split('-'); return `${dd}/${m}/${y.slice(2)}`; };

const PARTS = [['ENC', 'Absolute encoder 23-bit'], ['SVM', 'Servo motor 400W'], ['PCB', 'Power stage PCB'], ['CTL', 'Control board'], ['HSK', 'Aluminium heat sink'], ['CON', 'Connector set M23'], ['CAB', 'Shielded motor cable 5m'], ['ENX', 'IP65 enclosure'], ['FAN', 'Cooling fan 60mm'], ['DSP', 'HMI display 7in']];
const ASSEMBLIES = [['SDR', 'Servo drive'], ['MCU', 'Motion controller'], ['HMI', 'Operator panel'], ['AXS', 'Axis kit']];
const PROVIDERS = ['Rohtak Sensorics', 'Sunderban Magnetics', 'Kumaon Circuits', 'Palghar Metalworks', 'Bastar Cable Co', 'Nashik Enclosures', 'Hampi Displays'];
const CITIES = ['Pune', 'Rajkot', 'Coimbatore', 'Ludhiana', 'Hosur', 'Aurangabad', 'Vapi', 'Faridabad', 'Belgaum', 'Indore', 'Jamshedpur', 'Sanand'];
const KINDS = ['Packaging Machines', 'CNC Retrofits', 'Textile Looms', 'Bottling Systems', 'Press Automation', 'Conveyor Works', 'Robotics Cell', 'Printing Machinery'];
const DESKS = ['North', 'West', 'South', 'East'];

function generateVeyra(opts = {}) {
  const T = opts.records || 1000;
  const rand = mulberry32(opts.seed || 777);
  const asOfDay = opts.asOfDay || '2026-12-09';
  const snapshotDay = addDays(asOfDay, 2);

  const nComp = Math.max(24, Math.round(T * 0.03));
  const nAsm = Math.max(8, Math.round(T * 0.012));
  const nCust = Math.max(60, Math.round(T * 0.06));
  const nSo = Math.round(T * 0.5);

  const comps = [];
  for (let i = 0; i < nComp; i++) {
    const [code, name] = PARTS[i % PARTS.length];
    const costP = int(rand, 30, 2400) * 500;
    comps.push({ sku: `VM-${code}${String(2000 + i)}`, name: `${name} rev ${String.fromCharCode(65 + Math.floor(i / PARTS.length) % 26)}${Math.floor(i / 260) || ''}`, onHand: int(rand, 30, 300), costP, priceP: Math.round(costP * 1.4 / 100) * 100, kit: false, unit: 'PCS' });
  }
  const asms = []; const bom = [];
  for (let i = 0; i < nAsm; i++) {
    const [code, name] = ASSEMBLIES[i % ASSEMBLIES.length];
    const a = { sku: `VM-${code}${String(700 + i)}`, name: `${name} ${['1kW', '2kW', '4kW', 'compact', 'dual axis', 'safety'][i % 6]} g${Math.floor(i / 24) + 1}`, onHand: 0, kit: true, unit: 'SET' };
    const parts = [];
    while (parts.length < int(rand, 3, 5)) { const c = pick(rand, comps); if (!parts.includes(c)) parts.push(c); }
    let costP = 0;
    for (const c of parts) { const per = int(rand, 1, 3); bom.push({ finished: a.sku, component: c.sku, perUnit: per }); costP += c.costP * per; }
    a.costP = costP; a.priceP = Math.round(costP * 1.55 / 100) * 100; asms.push(a);
  }
  const products = [...comps, ...asms];
  const bySku = new Map(products.map((p) => [p.sku, p]));

  // Delay on the most-used encoder.
  const usage = new Map(); for (const b of bom) usage.set(b.component, (usage.get(b.component) || 0) + 1);
  const delayed = comps.filter((c) => c.sku.includes('ENC')).sort((a, b) => (usage.get(b.sku) || 0) - (usage.get(a.sku) || 0) || a.sku.localeCompare(b.sku))[0];
  delayed.onHand = 6;
  const delayDays = 11;
  const eta = addDays(asOfDay, 8);
  const usesDelayed = new Set(bom.filter((b) => b.component === delayed.sku).map((b) => b.finished));
  if (usesDelayed.size < 2) { const extra = asms.find((a) => !usesDelayed.has(a.sku)); bom.push({ finished: extra.sku, component: delayed.sku, perUnit: 1 }); usesDelayed.add(extra.sku); }

  const lines = []; let po = 5501;
  const provOf = new Map(comps.map((c) => [c.sku, c === delayed ? PROVIDERS[0] : pick(rand, PROVIDERS.slice(1))]));
  const delayedPo = { poRef: `VSA-${po++}`, supplier: PROVIDERS[0], sku: delayed.sku, quantity: 80, received: 0, cost: delayed.costP / 100, poDate: addDays(asOfDay, -25), expected: eta, desk: 'Electronics' };
  lines.push(delayedPo);
  const others = comps.filter((c) => c !== delayed);
  for (let i = 0; i < Math.max(nComp, Math.round(T * 0.1)) - 1; i++) {
    const c = others[i % others.length]; const qty = int(rand, 4, 30) * 10;
    lines.push({ poRef: `VSA-${po++}`, supplier: provOf.get(c.sku), sku: c.sku, quantity: qty, received: rand() < 0.2 ? int(rand, 1, qty / 10 - 1) * 10 : 0, cost: c.costP / 100, poDate: addDays(asOfDay, -int(rand, 3, 50)), expected: addDays(asOfDay, int(rand, 2, 45)), desk: pick(rand, ['Electronics', 'Mechanical']) });
  }

  const customers = [];
  for (let i = 0; i < nCust; i++) {
    const name = `${CITIES[i % CITIES.length]} ${KINDS[Math.floor(i / CITIES.length) % KINDS.length]}${i >= CITIES.length * KINDS.length ? ` ${Math.floor(i / (CITIES.length * KINDS.length)) + 1}` : ''} Pvt Ltd`;
    customers.push({ name, accounts: name.replace(' Pvt Ltd', ' Private Limited').toUpperCase(), desk: DESKS[i % DESKS.length] });
  }

  const orders = []; let so = 88100;
  const add = (p, qty, promised, x = {}) => {
    const c = x.customer || pick(rand, customers);
    const priceP = x.priceP != null ? x.priceP : p.priceP;
    orders.push({ orderRef: `VC-${so++}`, customer: c.name, desk: c.desk, sku: p.sku, quantity: qty, outstanding: qty, priceP, price: priceP / 100, ccy: x.ccy || 'INR', orderDate: addDays(promised && promised < asOfDay ? promised : asOfDay, -int(rand, 3, 30)), promised });
  };
  const relying = asms.filter((a) => usesDelayed.has(a.sku));
  for (let i = 0; i < 5; i++) add(relying[i % relying.length], int(rand, 2, 5), addDays(eta, int(rand, 1, delayDays - 1)));
  add(relying[0], 3, null); // missing handover date on an affected assembly
  const missingRef = orders[orders.length - 1].orderRef;
  const safeAsm = asms.filter((a) => !usesDelayed.has(a.sku));
  while (orders.length < nSo - 2) {
    const p = rand() < 0.3 && safeAsm.length ? pick(rand, safeAsm) : pick(rand, others);
    const usd = rand() < 0.02 && !p.kit;
    add(p, p.kit ? int(rand, 1, 2) : int(rand, 1, 8), addDays(asOfDay, int(rand, 2, 80)), usd ? { ccy: 'USD', priceP: Math.round(p.priceP / 84) } : {});
  }
  add(pick(rand, others), 4, addDays(asOfDay, -4));
  for (const o of orders.slice(12, 40)) if (o.quantity > 2) o.outstanding = o.quantity - 1;

  const demand = new Map();
  for (const o of orders) {
    const p = bySku.get(o.sku);
    if (p.kit) for (const b of bom.filter((x) => x.finished === p.sku)) demand.set(b.component, (demand.get(b.component) || 0) + o.outstanding * b.perUnit);
    else demand.set(p.sku, (demand.get(p.sku) || 0) + o.outstanding);
  }
  for (const c of others) c.onHand = Math.max(c.onHand, (demand.get(c.sku) || 0) + int(rand, 0, 15));
  const linesAfter = lines.map((l) => (l === delayedPo ? { ...l, expected: addDays(l.expected, delayDays) } : { ...l }));

  // Receivables with a credit-note convention and one conflicting invoice.
  const invoices = []; let inv = 30010;
  for (let i = 0; i < Math.round(T * 0.15); i++) {
    const c = customers[i % customers.length]; const date = addDays(asOfDay, -int(rand, 5, 150));
    invoices.push({ no: `VMC/${inv++}`, party: c.accounts, canonical: c.name, date, due: addDays(date, pick(rand, [30, 45, 60, 90])), amountP: int(rand, 10, 900) * 100 * 50 });
  }
  const conflict = { ...invoices[3], amountP: invoices[3].amountP + 1250000 };
  const coll = []; let rc = 4400;
  for (let i = 0; i < Math.round(T * 0.08); i++) {
    const v = invoices[int(rand, 0, invoices.length - 1)];
    if (v.no === conflict.no) continue;
    const settled = coll.filter((r) => r.against === v.no).reduce((s, r) => s + r.amountP, 0);
    const left = v.amountP - settled; if (left <= 0) continue;
    const cn = rand() < 0.15;
    const amt = cn ? Math.round(left * 0.1 / 100) * 100 : (rand() < 0.5 ? left : Math.round(left * (0.2 + rand() * 0.5) / 100) * 100);
    coll.push({ no: `${cn ? 'CN' : 'RC'}-${rc++}`, kind: cn ? 'CN' : 'RCPT', party: v.party, against: v.no, date: addDays(v.date, int(rand, 5, 60)), amountP: amt });
  }
  const recvTruth = {};
  const conflicted = new Set([conflict.no]);
  for (const v of invoices) {
    if (conflicted.has(v.no)) continue;
    const out = v.amountP - coll.filter((r) => r.against === v.no).reduce((s, r) => s + r.amountP, 0);
    if (out <= 0) continue;
    const t = recvTruth[v.canonical] || (recvTruth[v.canonical] = { outstandingP: 0, overdueP: 0 });
    t.outstandingP += out; if (v.due < snapshotDay) t.overdueP += out;
  }

  const files = []; const truth = { tableRoles: {}, columns: {}, dateOrder: 'DMY' };
  const put = (name, role, cols, rows) => { files.push({ name, headers: cols.map((c) => c[0]), rows: rows.map((r) => cols.map((c) => { const v = c[2](r); return v == null ? '' : String(v); })) }); truth.tableRoles[name] = role; truth.columns[name] = Object.fromEntries(cols.map((c) => [c[0], c[1]])); };
  const itemRows = [...products];
  const dupOf = others[5];
  itemRows.splice(9, 0, { ...dupOf, onHand: dupOf.onHand + 37 }); // duplicate id, different stock (refused)
  put('VMC-articles.csv', 'products', [['Article Ident', 'sku', (p) => p.sku], ['Article Caption', 'product_name', (p) => p.name], ['Measure', 'unit', (p) => p.unit], ['Physically Present', 'on_hand', (p) => p.onHand], ['Tariff Per Piece', 'unit_price', (p) => indian(p.priceP)]], itemRows);
  put('VMC-structure.csv', 'components', [['Parent Article', 'finished_sku', (b) => b.finished], ['Child Article', 'component_sku', (b) => b.component], ['Pieces Per Parent', 'quantity_per_unit', (b) => b.perUnit]], bom);
  put('VMC-contracts.csv', 'orders', [['Contract No', 'order_ref', (o) => o.orderRef], ['Account Holder', 'customer_name', (o) => o.customer], ['Region Desk', null, (o) => o.desk], ['Article Ident', 'sku', (o) => o.sku], ['Units Contracted', 'quantity', (o) => o.quantity], ['Units Remaining', 'outstanding_quantity', (o) => o.outstanding], ['Contract Tariff', 'unit_price', (o) => indian(o.priceP)], ['Ccy', 'currency', (o) => o.ccy], ['Contract Date', 'order_date', (o) => slash(o.orderDate)], ['Handover Due', 'promised_date', (o) => (o.promised ? slash(o.promised) : '')]], orders);
  const poCols = [['Supply Agreement', 'po_ref', (l) => l.poRef], ['Provider Org', 'supplier_name', (l) => l.supplier], ['Buyer Desk', null, (l) => l.desk], ['Article Ident', 'sku', (l) => l.sku], ['Units Agreed', 'quantity', (l) => l.quantity], ['Units In', 'received_quantity', (l) => l.received], ['Provider Tariff', 'unit_cost', (l) => indian(Math.round(l.cost * 100))], ['Ccy', 'currency', () => 'INR'], ['Agreement Date', 'purchase_date', (l) => dMonYY(l.poDate)], ['Arrival Due', 'expected_date', (l) => dMonYY(l.expected)]];
  put('VMC-supply.csv', 'purchase_lines', poCols, lines);
  const later = { headers: poCols.map((c) => c[0]), rows: linesAfter.map((l) => poCols.map((c) => String(c[2](l) ?? ''))) };

  const invoiceFile = { name: 'VMC-receivables.csv', headers: ['Doc No', 'Debtor', 'Doc Dt', 'Settle By', 'Gross'], rows: [...invoices, conflict].map((v) => [v.no, v.party, ddmmyy(v.date), ddmmyy(v.due), indian(v.amountP)]) };
  const receiptFile = { name: 'VMC-collections.csv', headers: ['Vch', 'Kind', 'Debtor', 'Ref Doc', 'Vch Dt', 'Amount', 'Dr/Cr'], rows: coll.map((r) => [r.no, r.kind, r.party, r.against, ddmmyy(r.date), indian(r.amountP), 'Cr']) };

  // Canonical for the oracle: dated lines only (the undated one cannot be planned).
  const canonOrders = orders.filter((o) => o.promised).map((o) => ({ orderRef: o.orderRef, customer: o.customer, sku: o.sku, quantity: o.quantity, outstanding: o.outstanding, price: o.price, orderDate: o.orderDate, promised: o.promised }));
  const ent = {
    id: `veyra-${T}-${opts.seed || 777}`, company: 'Veyra Motion Controls Pvt Ltd (fictional)', asOfDay, snapshotDay,
    files, snapshot: { of: 'VMC-supply.csv', day: snapshotDay, headers: later.headers, rows: later.rows },
    receivables: { invoices: invoiceFile, receipts: receiptFile, mapping: {
      invoices: { bill: 'Doc No', party: 'Debtor', date: 'Doc Dt', due: 'Settle By', amount: 'Gross', dateOrder: 'DMY' },
      receipts: { voucher: 'Vch', party: 'Debtor', against: 'Ref Doc', date: 'Vch Dt', amount: 'Amount', kind: 'Kind', creditNoteValue: 'CN', dateOrder: 'DMY' },
      provenance: 'MANUAL: receivables mapping declared by a person (discovery covers items, BOM, sales and purchase lines).',
    } },
    policies: [
      { id: 'VMC-LATE', kind: 'LATE_DELIVERY_TERMS', penalty_pct_per_week: 1, cap_pct: 8, text: 'OEM contracts: 1% of late value per week, capped at 8%.' },
      { id: 'VMC-EXP', kind: 'APPROVAL_THRESHOLD', applies_to: 'EXPEDITE', currency: 'INR', amount: 100000, approver_role: 'owner', text: 'Expedite above Rs 1,00,000 needs the CEO.' },
      { id: 'VMC-ALT', kind: 'APPROVAL_THRESHOLD', applies_to: 'ALT_SOURCE', currency: 'INR', amount: 0, approver_role: 'owner', text: 'New suppliers always need the CEO.' },
      { id: 'VMC-COMMS', kind: 'EXTERNAL_COMMUNICATION', requires_approval: true, text: 'Nothing is sent to a customer without a named approver.' },
      { id: 'VMC-CREDIT', kind: 'CREDIT_HOLD', overdue_days: 90, text: 'No dispatch to accounts with bills over 90 days overdue without finance.' },
    ],
    departments: { orders: { header: 'Region Desk', values: DESKS }, purchase_lines: { header: 'Buyer Desk', values: ['Electronics', 'Mechanical'] } },
    records: files.reduce((s, f) => s + f.rows.length, 0) + invoiceFile.rows.length + receiptFile.rows.length,
    truth: {
      ...truth,
      canonical: { products: products.map((p) => ({ sku: p.sku, name: p.name, onHand: p.onHand, price: p.priceP / 100, kit: p.kit })), bom: bom.map((b) => ({ ...b })), orders: canonOrders, purchaseLinesBefore: lines.map((l) => ({ ...l })), purchaseLinesAfter: linesAfter.map((l) => ({ ...l })) },
      planted: { delay: { poRef: delayedPo.poRef, sku: delayed.sku, supplier: PROVIDERS[0], days: delayDays }, missingPromised: missingRef, duplicateSku: dupOf.sku, conflictingInvoice: conflict.no, usdLines: orders.filter((o) => o.ccy === 'USD').length },
      receivables: recvTruth, customerAliases: customers.map((c) => [c.accounts, c.name]), deskOf: Object.fromEntries(orders.map((o) => [o.orderRef, o.desk])),
    },
  };
  ent.truth.oracle = oracleAnswers(ent);
  // The shared oracle compares prices without currency. A USD price against
  // an INR cost is not a sale below cost, so those are removed from truth
  // (found on the first 1k run, before freezing; Deep Core already treated
  // them correctly). The removed refs are kept for the record.
  const ccyOf = new Map(orders.map((o) => [o.orderRef, o.ccy]));
  ent.truth.oracle.belowCostOtherCurrency = ent.truth.oracle.belowCost.filter((b) => ccyOf.get(b.orderRef) !== 'INR').map((b) => b.orderRef);
  ent.truth.oracle.belowCost = ent.truth.oracle.belowCost.filter((b) => ccyOf.get(b.orderRef) === 'INR');
  return ent;
}

module.exports = { generateVeyra };
