// FILE: bench/deep-core/generator.js
// Synthetic enterprises for the Deep Core benchmark.
//
// Each enterprise is a set of export files (product master, optional bill of
// materials, open sales order lines, and two snapshots of open purchase lines
// taken a few days apart) plus a ground truth that the system under test
// never sees: which column means what, which columns reference which, and the
// clean canonical records. Exceptions (supplier ETA slips, sales below cost,
// overdue commitments) are planted, and the expected findings are computed
// from the canonical records by an independent oracle (oracle.js), not by
// Starlane's planner.
//
// Leakage controls:
//   - "dev" enterprises use header words that may appear in Starlane's
//     lexicon. "heldout" enterprises use HELDOUT words, and "coded" ones use
//     ERP-style technical column codes. tests/semantics.leakage check proves
//     no held-out word or code is in the lexicon.
//   - Held-out industries are not used by dev enterprises.
//   - File names are uninformative ("export_3.csv") outside dev.
//   - Column order is shuffled and noise columns are added per enterprise.
// All randomness is seeded: the same seed gives byte-identical files.

const { mulberry32 } = require('../../lib/domain/decisions/rng');

const INDUSTRIES = {
  // dev
  pumps: { split: 'dev', kits: true, currency: 'INR', items: ['Impeller', 'Motor 1HP', 'Casing', 'Shaft', 'Seal Kit', 'Coupling', 'Base Plate', 'Gland Packing', 'Bearing 6204', 'Pressure Gauge'] , kitNames: ['Pump Set 1HP', 'Pump Set 2HP', 'Booster Unit'] },
  pharma_distribution: { split: 'dev', kits: false, currency: 'INR', items: ['Paracetamol 500 Strip', 'Amoxicillin 250 Cap', 'ORS Sachet', 'Cough Syrup 100ml', 'Vitamin C Tab', 'Antacid Gel', 'Bandage Roll', 'Insulin Pen', 'Saline 500ml', 'Glucometer Strip'] },
  textiles: { split: 'dev', kits: false, currency: 'INR', items: ['Cotton Yarn 40s', 'Poly Viscose Fabric', 'Denim 12oz', 'Linen Blend', 'Rayon Print', 'Twill Grey', 'Lycra Knit', 'Khadi Weave', 'Silk Dupion', 'Canvas 10oz'] },
  // held out (never generated as dev)
  electronics_assembly: { split: 'heldout', kits: true, currency: 'INR', items: ['PCB Bare Board', 'MCU Chip', 'Capacitor Reel', 'LED Panel', 'Enclosure ABS', 'Power Adapter', 'Cable Harness', 'Sensor Module', 'Relay 12V', 'Connector Strip'], kitNames: ['Smart Meter', 'Controller Board', 'Display Unit'] },
  fmcg_distribution: { split: 'heldout', kits: false, currency: 'INR', items: ['Tea 250g', 'Detergent 1kg', 'Biscuits Family Pack', 'Edible Oil 1L', 'Toothpaste 150g', 'Soap Bar 4pk', 'Instant Noodles 12pk', 'Shampoo 340ml', 'Atta 5kg', 'Salt 1kg'] },
  auto_components: { split: 'heldout', kits: true, currency: 'INR', items: ['Brake Pad', 'Clutch Plate', 'Piston Ring', 'Gasket Set', 'Oil Filter', 'Spark Plug', 'Rubber Bush', 'Steel Bracket', 'Wiring Loom', 'Headlamp Shell'], kitNames: ['Brake Assembly', 'Clutch Kit', 'Engine Service Kit'] },
};

// field -> { dev: [...], heldout: [...], coded: 'CODE' }. `null` field = noise.
const VOCAB = {
  products: {
    sku: { dev: ['Item Code', 'SKU', 'Part No'], heldout: ['Catalogue Ref', 'Itm Cd', 'Mat Ref'], coded: 'MATNR' },
    product_name: { dev: ['Item Name', 'Description', 'Product'], heldout: ['Goods Description', 'Nomenclature', 'Article Title'], coded: 'MAKTX' },
    on_hand: { dev: ['Closing Stock', 'Stock On Hand', 'Qty On Hand'], heldout: ['Godown Balance', 'Units Available Now', 'Shelf Count'], coded: 'LABST' },
    unit_price: { dev: ['Selling Price', 'MRP', 'Rate'], heldout: ['List Tariff', 'Std Sale Value', 'Billing Tariff'], coded: 'KBETR' },
    unit: { dev: ['UOM', 'Unit'], heldout: ['Pack Type', 'Counting Basis'], coded: 'MEINS' },
    'noise:reorder': { dev: ['Reorder Level', 'Min Level'], heldout: ['Safety Floor', 'Refill Trigger'], coded: 'MINBE' },
  },
  components: {
    finished_sku: { dev: ['Parent Item Code', 'FG Code'], heldout: ['Assembly Ref', 'Top Level Cd'], coded: 'MATNR' },
    component_sku: { dev: ['Component Code', 'RM Code'], heldout: ['Input Ref', 'Consumed Item Cd'], coded: 'IDNRK' },
    quantity_per_unit: { dev: ['Qty Per Unit', 'Usage'], heldout: ['Consumption Ratio', 'Per Assembly Need'], coded: 'MENGE' },
  },
  orders: {
    order_ref: { dev: ['SO No', 'Order No', 'Sales Order'], heldout: ['Booking Ref', 'Docket', 'Indent Ref'], coded: 'VBELN' },
    customer_name: { dev: ['Customer', 'Party Name', 'Buyer'], heldout: ['Consignee', 'Dealer', 'Ship-to Account Holder'], coded: 'NAME1' },
    sku: { dev: ['Item Code', 'SKU'], heldout: ['Catalogue Ref', 'Itm Cd'], coded: 'MATNR' },
    quantity: { dev: ['Qty', 'Ordered Qty'], heldout: ['Booked Units', 'Indent Volume'], coded: 'KWMENG' },
    outstanding_quantity: { dev: ['Pending Qty', 'Balance Qty'], heldout: ['Yet To Ship', 'Unfulfilled Units'], coded: 'OFFEN' },
    unit_price: { dev: ['Rate', 'Unit Price'], heldout: ['Agreed Tariff', 'Net Each'], coded: 'NETPR' },
    order_date: { dev: ['Order Date', 'SO Date'], heldout: ['Booked On', 'Indent Raised'], coded: 'AUDAT' },
    promised_date: { dev: ['Delivery Date', 'Promised Date'], heldout: ['Committed Handover', 'Customer Need Day'], coded: 'EDATU' },
    'noise:salesperson': { dev: ['Salesperson', 'Sales Rep'], heldout: ['Account Exec', 'Relationship Lead'], coded: 'ERNAM' },
    'noise:amount': { dev: ['Amount', 'Line Value'], heldout: ['Extended Worth', 'Gross Consideration'], coded: 'NETWR' },
    'noise:tax': { dev: ['GST %', 'Tax Rate'], heldout: ['Levy Pct', 'Duty Slab'], coded: 'MWSKZ' },
    'noise:remarks': { dev: ['Remarks', 'Notes'], heldout: ['Memo', 'Observations'], coded: 'BSTKD' },
  },
  purchase_lines: {
    po_ref: { dev: ['PO No', 'Purchase Order'], heldout: ['Procurement Ref', 'Mill Indent'], coded: 'EBELN' },
    supplier_name: { dev: ['Supplier', 'Vendor'], heldout: ['Mill', 'Source Partner', 'Maker'], coded: 'NAME1' },
    sku: { dev: ['Item Code', 'SKU'], heldout: ['Catalogue Ref', 'Itm Cd'], coded: 'MATNR' },
    quantity: { dev: ['PO Qty', 'Qty'], heldout: ['Contracted Units', 'Indented Volume'], coded: 'MENGE' },
    received_quantity: { dev: ['Received Qty', 'GRN Qty'], heldout: ['Units Landed', 'Inwarded So Far'], coded: 'WEMNG' },
    unit_cost: { dev: ['Purchase Rate', 'Unit Cost'], heldout: ['Landed Tariff', 'Buy Each'], coded: 'NETPR' },
    purchase_date: { dev: ['PO Date'], heldout: ['Raised On', 'Placed Day'], coded: 'BEDAT' },
    expected_date: { dev: ['ETA', 'Expected Date'], heldout: ['Arrival Commit', 'Dock Day'], coded: 'EINDT' },
    'noise:godown': { dev: ['Godown', 'Warehouse'], heldout: ['Bay', 'Storage Point'], coded: 'LGORT' },
    'noise:remarks': { dev: ['Remarks'], heldout: ['Memo'], coded: 'TXZ01' },
  },
};

const CUSTOMERS = ['Shree Ganesh Traders', 'Patel Hardware Mart', 'Kaveri Agencies', 'Om Sai Distributors', 'Lakshmi Enterprises', 'Bharat Supply Co', 'Nandi Retail', 'Sunrise Wholesale', 'Metro Projects', 'Ashoka Builders', 'Royal Stores', 'Krishna Medicos'];
const SUPPLIERS = ['Apex Industries', 'Vardhman Mills', 'Hindustan Components', 'Delta Imports', 'Ganga Manufacturing', 'Zenith Polymers', 'Orient Steel'];
const REPS = ['Rahul', 'Priya', 'Arjun', 'Meena'];
const GODOWNS = ['Main', 'Annex'];

function pick(rand, arr) { return arr[Math.floor(rand() * arr.length)]; }
function int(rand, lo, hi) { return lo + Math.floor(rand() * (hi - lo + 1)); }
function shuffle(rand, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function addDays(day, n) { return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10); }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(day, style) {
  const [y, m, d] = day.split('-');
  if (style === 'ISO') return day;
  if (style === 'MDY') return `${m}/${d}/${y}`;
  if (style === 'MON') return `${d}-${MON[+m - 1]}-${y}`;
  return `${d}/${m}/${y}`; // DMY
}
function indian(n) {
  const [i, f] = n.toFixed(2).split('.');
  const last3 = i.slice(-3);
  const rest = i.slice(0, -3);
  return `${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${last3}.${f}`;
}
function fmtMoney(n, style) {
  if (style === 'INDIAN') return indian(n);
  if (style === 'RUPEE') return `₹ ${indian(n)}`;
  return n.toFixed(2);
}

/**
 * opts: { seed, industry, headerStyle: 'dev'|'heldout'|'coded', dateStyle, moneyStyle, asOfDay }
 */
function generateEnterprise(opts) {
  const rand = mulberry32(opts.seed);
  const ind = INDUSTRIES[opts.industry];
  if (!ind) throw new Error(`unknown industry ${opts.industry}`);
  const headerStyle = opts.headerStyle || 'dev';
  const dateStyle = opts.dateStyle || pick(rand, ['DMY', 'ISO', 'MON', 'MDY']);
  const moneyStyle = opts.moneyStyle || pick(rand, ['PLAIN', 'INDIAN', 'RUPEE']);
  const asOfDay = opts.asOfDay || '2026-12-01';
  const snapshotDay = addDays(asOfDay, 3);
  const prefix = pick(rand, ['', 'IT-', 'P', 'MAT-', 'X']);

  // ── Catalogue ──
  const resale = ind.items.slice(0, int(rand, 7, ind.items.length)).map((name, i) => ({
    sku: `${prefix}${String(100 + i * 7 + int(rand, 0, 5))}`,
    name,
    kit: false,
  }));
  const kits = ind.kits ? ind.kitNames.map((name, i) => ({ sku: `${prefix}${String(900 + i * 11)}`, name, kit: true })) : [];
  const products = [...resale, ...kits].map((p) => {
    const cost = Math.round((50 + rand() * 4000) * 4) / 4;
    return { ...p, cost, price: Math.round(cost * (1.15 + rand() * 0.35) * 100) / 100, onHand: int(rand, 0, 60), unit: pick(rand, ['Nos', 'Pcs', 'Box', 'Kg']), reorder: int(rand, 1, 4) * 10 };
  });
  const bom = [];
  for (const k of kits) {
    const comps = shuffle(rand, resale).slice(0, int(rand, 2, 3));
    for (const c of comps) bom.push({ finished: k.sku, component: c.sku, perUnit: int(rand, 1, 3) });
    const kp = products.find((p) => p.sku === k.sku);
    kp.onHand = int(rand, 0, 2);
    kp.cost = Math.round(comps.reduce((s, c) => s + products.find((p) => p.sku === c.sku).cost * bom.find((b) => b.finished === k.sku && b.component === c.sku).perUnit, 0) * 100) / 100;
    kp.price = Math.round(kp.cost * 1.3 * 100) / 100;
  }
  const bySku = new Map(products.map((p) => [p.sku, p]));

  // ── Purchase lines (snapshot 1) ──
  const purchaseLines = [];
  let poNo = int(rand, 4100, 4800);
  const leafs = products.filter((p) => !p.kit);
  for (const p of shuffle(rand, leafs).slice(0, int(rand, 5, Math.min(9, leafs.length)))) {
    const qty = int(rand, 2, 12) * 10;
    const received = rand() < 0.25 ? int(rand, 1, qty / 10 - 1) * 10 : 0;
    purchaseLines.push({
      poRef: `PO/${poNo++}`, supplier: pick(rand, SUPPLIERS), sku: p.sku, quantity: qty, received,
      cost: p.cost, poDate: addDays(asOfDay, -int(rand, 5, 40)), expected: addDays(asOfDay, int(rand, 3, 18)),
    });
  }

  // ── Plant the supplier delay: a leaf item with a PO, its stock made thin,
  // and orders promised between the original and the slipped date.
  const delayed = purchaseLines[int(rand, 0, purchaseLines.length - 1)];
  const delayDays = int(rand, 6, 14);
  const dItem = bySku.get(delayed.sku);
  dItem.onHand = int(rand, 0, 8);

  // ── Orders ──
  const orders = [];
  let soNo = int(rand, 7000, 7600);
  const custs = shuffle(rand, CUSTOMERS).slice(0, int(rand, 5, 8));
  const addOrder = (sku, qty, promised, extra = {}) => {
    const p = bySku.get(sku);
    const ordered = qty;
    orders.push({
      orderRef: `SO-${soNo++}`, customer: extra.customer || pick(rand, custs), sku, quantity: ordered,
      outstanding: ordered, price: extra.price != null ? extra.price : p.price,
      orderDate: addDays(promised < asOfDay ? promised : asOfDay, -int(rand, 2, 30)), promised,
      rep: pick(rand, REPS), tax: pick(rand, ['5', '12', '18']), remarks: pick(rand, ['', '', 'urgent', 'call before dispatch', 'part ship ok']),
    });
  };
  const rem = delayed.quantity - delayed.received;
  // Two or three orders that rely on the delayed shipment, promised inside the slip window.
  const nRely = int(rand, 2, 3);
  for (let i = 0; i < nRely; i++) {
    addOrder(delayed.sku, Math.max(1, Math.floor((rem + dItem.onHand) / (nRely + 1))), addDays(delayed.expected, int(rand, 1, delayDays - 1)));
  }
  // Kits that use the delayed item, if any.
  for (const b of bom.filter((x) => x.component === delayed.sku)) addOrder(b.finished, int(rand, 1, 3), addDays(delayed.expected, int(rand, 1, delayDays - 1)));
  // Ordinary orders.
  for (let i = 0; i < int(rand, 10, 18); i++) {
    const p = pick(rand, products);
    addOrder(p.sku, int(rand, 1, 12), addDays(asOfDay, int(rand, 2, 35)));
  }
  // Below-cost lines (margin leakage) on items with purchase orders.
  const belowCostPlanted = [];
  for (const pl of shuffle(rand, purchaseLines.filter((x) => x !== delayed)).slice(0, int(rand, 1, 2))) {
    const price = Math.round(pl.cost * (0.7 + rand() * 0.2) * 100) / 100;
    addOrder(pl.sku, int(rand, 5, 20), addDays(asOfDay, int(rand, 10, 30)), { price });
    belowCostPlanted.push(orders[orders.length - 1].orderRef);
  }
  // Overdue commitments.
  for (let i = 0; i < int(rand, 1, 2); i++) {
    const p = pick(rand, resale);
    addOrder(p.sku, int(rand, 1, 5), addDays(asOfDay, -int(rand, 2, 9)));
  }
  // Part-delivered orders: outstanding < ordered.
  for (const o of shuffle(rand, orders).slice(0, 3)) if (o.quantity > 2) o.outstanding = o.quantity - int(rand, 1, o.quantity - 1);

  // ── Snapshot 2 of purchase lines: the delay, plus one receipt.
  const purchaseLinesT2 = purchaseLines.map((l) => ({ ...l }));
  const dl = purchaseLinesT2.find((l) => l.poRef === delayed.poRef && l.sku === delayed.sku);
  dl.expected = addDays(dl.expected, delayDays);

  // ── Render files ──
  let opaqueN = 0;
  const termFor = (kind, field) => {
    const v = VOCAB[kind][field];
    if (headerStyle === 'opaque') return `F${String(++opaqueN).padStart(2, '0')}`;
    if (headerStyle === 'coded') return v.coded;
    return pick(rand, headerStyle === 'heldout' ? v.heldout : v.dev);
  };
  // Same item-code header across files, as one ERP would export.
  const skuHeader = termFor('products', 'sku');
  const render = (kind, fields, rows, toCells) => {
    const order = shuffle(rand, fields);
    const headers = order.map((f) => (f === 'sku' || f === 'finished_sku' ? (f === 'sku' ? skuHeader : termFor(kind, f)) : termFor(kind, f)));
    // Two fields can draw the same coded name (e.g. NAME1 in two files is fine,
    // but not twice in one file); suffix duplicates.
    const seen = {};
    for (let i = 0; i < headers.length; i++) { seen[headers[i]] = (seen[headers[i]] || 0) + 1; if (seen[headers[i]] > 1) headers[i] = `${headers[i]}_${seen[headers[i]]}`; }
    const truthCols = Object.fromEntries(headers.map((h, i) => [h, order[i].startsWith('noise:') ? null : order[i]]));
    return { headers, rows: rows.map((r) => { const c = toCells(r); return order.map((f) => c[f] == null ? '' : String(c[f])); }), truthCols };
  };

  const files = [];
  const truth = { tableRoles: {}, columns: {}, relations: [] };
  const fileNames = headerStyle === 'dev'
    ? { products: 'item_master.csv', components: 'bom.csv', orders: 'open_sales_orders.csv', purchase_lines: 'open_purchase_orders.csv' }
    : Object.fromEntries(shuffle(rand, ['products', 'components', 'orders', 'purchase_lines']).map((k, i) => [k, `export_${i + 1}.csv`]));

  const prodFields = ['sku', 'product_name', 'on_hand', 'unit_price', 'unit', 'noise:reorder'];
  const prod = render('products', prodFields, products, (p) => ({ sku: p.sku, product_name: p.name, on_hand: p.onHand, unit_price: fmtMoney(p.price, moneyStyle), unit: p.unit, 'noise:reorder': p.reorder }));
  files.push({ name: fileNames.products, headers: prod.headers, rows: prod.rows });
  truth.tableRoles[fileNames.products] = 'products';
  truth.columns[fileNames.products] = prod.truthCols;
  const keyHeader = prod.headers[prod.headers.indexOf(Object.keys(prod.truthCols).find((h) => prod.truthCols[h] === 'sku'))];

  if (bom.length) {
    const b = render('components', ['finished_sku', 'component_sku', 'quantity_per_unit'], bom, (r) => ({ finished_sku: r.finished, component_sku: r.component, quantity_per_unit: r.perUnit }));
    files.push({ name: fileNames.components, headers: b.headers, rows: b.rows });
    truth.tableRoles[fileNames.components] = 'components';
    truth.columns[fileNames.components] = b.truthCols;
    for (const f of ['finished_sku', 'component_sku']) truth.relations.push({ from: { table: fileNames.components, header: Object.keys(b.truthCols).find((h) => b.truthCols[h] === f) }, to: { table: fileNames.products, header: keyHeader } });
  }

  const orderFields = ['order_ref', 'customer_name', 'sku', 'quantity', 'outstanding_quantity', 'unit_price', 'order_date', 'promised_date', 'noise:salesperson', 'noise:tax', 'noise:remarks'];
  if (rand() < 0.6) orderFields.push('noise:amount');
  const ord = render('orders', orderFields, orders, (o) => ({
    order_ref: o.orderRef, customer_name: o.customer, sku: o.sku, quantity: o.quantity, outstanding_quantity: o.outstanding,
    unit_price: fmtMoney(o.price, moneyStyle), order_date: fmtDate(o.orderDate, dateStyle), promised_date: fmtDate(o.promised, dateStyle),
    'noise:salesperson': o.rep, 'noise:tax': o.tax, 'noise:remarks': o.remarks, 'noise:amount': fmtMoney(o.price * o.quantity, moneyStyle),
  }));
  files.push({ name: fileNames.orders, headers: ord.headers, rows: ord.rows });
  truth.tableRoles[fileNames.orders] = 'orders';
  truth.columns[fileNames.orders] = ord.truthCols;
  truth.relations.push({ from: { table: fileNames.orders, header: Object.keys(ord.truthCols).find((h) => ord.truthCols[h] === 'sku') }, to: { table: fileNames.products, header: keyHeader } });

  const poFields = ['po_ref', 'supplier_name', 'sku', 'quantity', 'received_quantity', 'unit_cost', 'purchase_date', 'expected_date', 'noise:godown', 'noise:remarks'];
  const poCells = (l) => ({
    po_ref: l.poRef, supplier_name: l.supplier, sku: l.sku, quantity: l.quantity, received_quantity: l.received, unit_cost: fmtMoney(l.cost, moneyStyle),
    purchase_date: fmtDate(l.poDate, dateStyle), expected_date: fmtDate(l.expected, dateStyle), 'noise:godown': pick(rand, GODOWNS), 'noise:remarks': '',
  });
  const randState = opts.seed; // snapshot 2 must reuse the same column order
  const po = render('purchase_lines', poFields, purchaseLines, poCells);
  files.push({ name: fileNames.purchase_lines, headers: po.headers, rows: po.rows });
  truth.tableRoles[fileNames.purchase_lines] = 'purchase_lines';
  truth.columns[fileNames.purchase_lines] = po.truthCols;
  truth.relations.push({ from: { table: fileNames.purchase_lines, header: Object.keys(po.truthCols).find((h) => po.truthCols[h] === 'sku') }, to: { table: fileNames.products, header: keyHeader } });
  // Snapshot 2: same headers and column order, rows re-rendered.
  const fieldOfHeader = (h) => po.truthCols[h] || Object.keys(poCells(purchaseLines[0])).find((f) => f.startsWith('noise:') && termMatches(h, f));
  const termMatches = (h, f) => { const v = VOCAB.purchase_lines[f]; return [v.coded, ...v.dev, ...v.heldout].some((t) => h === t || h.startsWith(`${t}_`)); };
  void randState;
  const laterRows = purchaseLinesT2.map((l) => { const c = poCells(l); return po.headers.map((h) => { const f = fieldOfHeader(h); return c[f] == null ? '' : String(c[f]); }); });
  // Godown is random per render; keep snapshot 1's value so only the planted change differs.
  const gIdx = po.headers.findIndex((h) => fieldOfHeader(h) === 'noise:godown');
  if (gIdx >= 0) laterRows.forEach((r, i) => { r[gIdx] = po.rows[i][gIdx]; });

  return {
    id: `${opts.industry}-${headerStyle}-${opts.seed}`,
    industry: opts.industry,
    split: INDUSTRIES[opts.industry].split,
    headerStyle, dateStyle, moneyStyle, asOfDay, snapshotDay,
    files,
    snapshots: [{ of: fileNames.purchase_lines, day: snapshotDay, headers: po.headers, rows: laterRows }],
    truth: {
      ...truth,
      dateOrder: dateStyle === 'MDY' ? 'MDY' : 'DMY',
      canonical: {
        products: products.map((p) => ({ sku: p.sku, name: p.name, onHand: p.onHand, price: p.price, kit: p.kit })),
        bom: bom.map((b) => ({ ...b })),
        orders: orders.map((o) => ({ orderRef: o.orderRef, customer: o.customer, sku: o.sku, quantity: o.quantity, outstanding: o.outstanding, price: o.price, orderDate: o.orderDate, promised: o.promised })),
        purchaseLinesBefore: purchaseLines.map((l) => ({ ...l })),
        purchaseLinesAfter: purchaseLinesT2.map((l) => ({ ...l })),
      },
      planted: { delay: { poRef: delayed.poRef, sku: delayed.sku, days: delayDays }, belowCost: belowCostPlanted },
    },
  };
}

/** The benchmark suite. Dev enterprises were used while building discovery; held-out ones were not. */
function suite() {
  const dev = [];
  const heldout = [];
  let s = 11;
  for (const industry of ['pumps', 'pharma_distribution', 'textiles']) {
    for (let i = 0; i < 2; i++) dev.push(generateEnterprise({ seed: s++, industry, headerStyle: 'dev' }));
    // Structure-only dev cases: opaque headers (F01, F02...), so tuning on
    // them cannot teach discovery any held-out word or code.
    dev.push(generateEnterprise({ seed: s++, industry, headerStyle: 'opaque' }));
  }
  let h = 5001;
  for (const industry of ['electronics_assembly', 'fmcg_distribution', 'auto_components']) {
    heldout.push(generateEnterprise({ seed: h++, industry, headerStyle: 'heldout' }));
    heldout.push(generateEnterprise({ seed: h++, industry, headerStyle: 'heldout' }));
    heldout.push(generateEnterprise({ seed: h++, industry, headerStyle: 'coded' }));
  }
  return { dev, heldout };
}

module.exports = { generateEnterprise, suite, VOCAB, INDUSTRIES };
