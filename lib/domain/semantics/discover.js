// FILE: lib/domain/semantics/discover.js
// Adaptive semantic discovery: given a handful of export files from a
// business Starlane has never seen, work out what each file is, what each
// column means and how the files refer to each other, with the evidence for
// every claim and an explicit list of what a person still has to confirm.
//
// No language model, no stored answers. Evidence comes from five places and
// every item names which one:
//   NAME        the header matches the importer's vocabulary (lexicon.js)
//   VALUE       the values have the right shape (dates, quantities, money, ids)
//   STRUCTURE   uniqueness and references between files (inclusion of values)
//   CONSTRAINT  relations that must hold row by row (outstanding <= ordered,
//               promised date >= order date, amount = quantity x price)
//   CROSS_TABLE the same item carries the same price in two files
//   DOMAIN_RULE a stated rule of trade (GST slabs, sale price above cost);
//               these are assumptions and are labelled as such
// A claim is ACCEPTED only when independent kinds of evidence agree and no
// rival column comes close; money, quantity and date fields need two kinds
// even with an exact name. Otherwise it is NEEDS_CONFIRMATION with the rival
// readings, or UNRESOLVED. There are no probabilities: support is the list
// of evidence and the margin over the next reading.
//
// Output feeds the existing importer unchanged: toImportMapping() returns the
// { mapping, dateOrders } that operationalImport.validateMapping takes.

const { profileTable, keyValue, publicProfile, splitDrCr } = require('./profile');
const { nameMatch, tableHint, norm } = require('./lexicon');
const { parseQuantity, parsePrice } = require('../operations/operationalImport');
const { parseDateWithOrder } = require('../decisions/ledgerImport');
const { fromMicro } = require('../operations/decimal');
const { ISO_CURRENCIES: ISO } = require('../operations/operationalImport');
const { ORDER_STATUS, PO_STATUS } = require('../operations/operationalImport');
const STATUS_WORDS = new Set([...ORDER_STATUS.keys(), ...PO_STATUS.keys()]);
// Share of a column's distinct values that are status words the importer knows.
const statusShare = (c) => { const k = [...(c._keys || [])]; return k.length ? k.filter((v) => STATUS_WORDS.has(String(v).trim().toLowerCase().replace(/_+/g, ' ').replace(/\s+/g, ' '))).length / k.length : 0; };

const ROLES = ['products', 'components', 'orders', 'purchase_lines'];
// Fields that change money or dates in a decision. An unconfirmed reading of
// one of these blocks a strict import instead of being dropped.
const FINANCIAL = new Set(['unit_price', 'unit_cost', 'quantity', 'outstanding_quantity', 'received_quantity', 'on_hand', 'promised_date', 'expected_date', 'quantity_per_unit', 'currency']);
const REQUIRED = {
  products: ['product_name'],
  components: ['finished_sku', 'component_sku', 'quantity_per_unit'],
  orders: ['order_ref', 'customer_name', 'sku', 'quantity', 'promised_date'],
  purchase_lines: ['po_ref', 'supplier_name', 'sku', 'quantity', 'expected_date'],
};
// Every field a document-line file can carry, for telling a sales term from a
// purchase term (fieldCandidates lists the same).
const DOC_FIELDS = {
  orders: ['order_ref', 'line_ref', 'customer_name', 'sku', 'product_name', 'quantity', 'outstanding_quantity', 'unit_price', 'currency', 'order_date', 'promised_date'],
  purchase_lines: ['po_ref', 'line_ref', 'supplier_name', 'sku', 'product_name', 'quantity', 'received_quantity', 'unit_cost', 'currency', 'purchase_date', 'expected_date'],
};
const UOM = new Set(['nos', 'no', 'pcs', 'pc', 'box', 'kg', 'kgs', 'g', 'gm', 'ltr', 'l', 'ml', 'mtr', 'm', 'set', 'pair', 'roll', 'bag', 'case', 'pack', 'dozen', 'each', 'ea', 'unit', 'units', 'ton', 'sqft']);
// Headers that name the purchasing agent on a PO export and the customer on a
// sales export. Ambiguous, so they are never a contradiction on their own.
const PO_AGENT_WORDS = new Set(['buyer', 'buyer name', 'buyer code', 'purchaser', 'purchasing agent', '採購人員', '采购员']);
const GST_SLABS = new Set([0, 0.25, 3, 5, 12, 18, 28]);

function num(v0) {
  const v = splitDrCr(v0).value;
  const q = parseQuantity(v);
  if (q.micro != null) return Number(fromMicro(q.micro));
  const p = parsePrice(v);
  return p.micro != null ? Number(fromMicro(p.micro)) : null;
}

function ev(kind, text, weight) { return { kind, text, weight }; }
const pct = (x) => `${Math.round(x * 100)}%`;

// ── Types ───────────────────────────────────────────────────────────────
const isDate = (p) => p.dateShare >= 0.9;
const isNumber = (p) => p.numericShare >= 0.9 && p.dateShare < 0.5;
// One stray negative row is tolerated (the importer refuses that row).
const isQuantity = (p) => isNumber(p) && p._nums.filter((x) => x < 0).length <= Math.max(1, Math.floor(0.02 * p._nums.length));
const isText = (p) => p.alphaShare >= 0.8 && p.numericShare < 0.5;
const isIdLike = (p) => !isDate(p) && (p.idShare >= 0.8 || (isNumber(p) && p.integerShare === 1 && p.uniqueShare > 0.5 && p.min >= 100 && p.moneyMarkShare < 0.5));

// ── Structure: keys and references ──────────────────────────────────────
// A key is filled on every row and unique, allowing a stray duplicate in a
// real export (reported as counter-evidence, never silently merged).
// A unique column of whole numbers headed as money ("Sale Rate", "MRP", "Std
// Cost") is a price list, not an identifier: as a key, every order's "Rate"
// that falls among those prices was proposed as a reference to it, and a
// correct "no" then left the order price unread.
const MONEY_HEADER = /(^|[^a-z])(rate|price|cost|amount|amt|mrp|value|valuation)([^a-z]|$)|單價|单价|價格|价格|金額|金额|成本/i;
function findKeys(t) {
  return t.columns.filter((c) => t.rowCount >= 3 && c.fillShare === 1 && (c.filled - c.distinct) <= Math.max(1, Math.floor(0.02 * c.filled)) && isIdLike(c) && !MONEY_HEADER.test(String(c.header))).map((c) => c.header);
}

function findReferences(tables) {
  const refs = [];
  for (const target of tables) {
    for (const keyHeader of target.keys) {
      const keyCol = target.columns.find((c) => c.header === keyHeader);
      for (const src of tables) {
        if (src === target) continue;
        for (const c of src.columns) {
          if (c.distinct < 1 || c.filled < 2 || isDate(c) || (c.distinct === 1 && !isIdLike(c))) continue;
          let hit = 0;
          const missing = [];
          for (const v of c._keys) { if (keyCol._keys.has(v)) hit++; else if (missing.length < 3) missing.push(v); }
          const coverage = hit / c._keys.size;
          if (coverage >= 0.95 && hit >= 1) {
            const dup = keyCol.filled - keyCol.distinct;
            refs.push({ from: { table: src.name, header: c.header }, to: { table: target.name, header: keyHeader }, matched: hit, distinct: c._keys.size, missing, duplicateKeys: dup,
              evidence: [ev('STRUCTURE', `${hit} of ${c._keys.size} distinct values in "${c.header}" (${src.name}) are keys in "${keyHeader}" (${target.name})${missing.length ? `; not found: ${missing.join(', ')}` : ''}${dup ? `; "${keyHeader}" repeats ${dup} value(s), which the import will refuse` : ''}`, hit >= 3 ? 3 : 2)] });
          }
        }
      }
    }
  }
  // A column that itself refers to another file's key is not an item list of
  // its own (open PO lines have one row per item, but they are not the item
  // master). Drop references that point at such a column.
  // When two columns hold the same set of values (every item has an open PO
  // line), the reference points at the file without dates: masters carry no
  // document dates.
  const k = (x) => `${x.table}\u0000${x.header}`;
  const hasDates = (name) => tables.find((t) => t.name === name).columns.some(isDate);
  const mutual = (r) => refs.some((o) => k(o.from) === k(r.to) && k(o.to) === k(r.from));
  const kept = refs.filter((r) => !mutual(r) || (!hasDates(r.to.table) && hasDates(r.from.table)) || hasDates(r.to.table) === hasDates(r.from.table));
  const isFk = new Set(kept.map((r) => k(r.from)));
  return kept.filter((r) => !isFk.has(k(r.to)) || mutual(r));
}

// ── Row helpers ─────────────────────────────────────────────────────────
function colIdx(raw, header) { return raw.headers.indexOf(header); }
function numCol(raw, header) { const i = colIdx(raw, header); return raw.rows.map((r) => num(r[i])); }
function dateCol(raw, header, order) { const i = colIdx(raw, header); return raw.rows.map((r) => { const t = parseDateWithOrder(r[i], order || 'DMY'); return t == null ? null : t; }); }

function pairShare(a, b, pred) {
  let n = 0; let ok = 0;
  for (let i = 0; i < a.length; i++) { if (a[i] == null || b[i] == null) continue; n++; if (pred(a[i], b[i])) ok++; }
  return n ? { share: ok / n, n } : { share: 0, n: 0 };
}

// ── Table roles ─────────────────────────────────────────────────────────
function roleEvidence(t, raw, ctx) {
  const out = Object.fromEntries(ROLES.map((r) => [r, []]));
  const incoming = ctx.refs.filter((r) => r.to.table === t.name);
  const outgoing = ctx.refs.filter((r) => r.from.table === t.name);
  const outToOneTable = {};
  for (const r of outgoing) outToOneTable[r.to.table] = (outToOneTable[r.to.table] || 0) + 1;
  const maxOut = Math.max(0, ...Object.values(outToOneTable));
  const dates = t.columns.filter(isDate).length;
  const textCols = t.columns.filter(isText);
  const nameCol = textCols.find((c) => c.uniqueShare >= 0.9 && c.multiWordShare >= 0.3);

  if (incoming.length) out.products.push(ev('STRUCTURE', `${incoming.length} column(s) in other files hold its "${incoming[0].to.header}" values, so it is the list they refer to`, 3));
  if (nameCol && t.keys.length) out.products.push(ev('VALUE', `one row per "${t.keys[0]}" with a distinct name in "${nameCol.header}"`, 1));
  if (maxOut >= 2 && dates === 0) out.components.push(ev('STRUCTURE', `${maxOut} columns refer to the same item list and there are no dates, the shape of a parent/component list`, 3));
  if (maxOut >= 1 && dates >= 1) {
    for (const r of ['orders', 'purchase_lines']) out[r].push(ev('STRUCTURE', `refers to the item list and carries ${dates} date column(s), the shape of document lines`, 1));
  }
  // Name evidence: file name and header vocabulary.
  const hitsByRole = {};
  for (const r of ROLES) {
    const hint = tableHint(r, t.name.replace(/\.[a-z]+$/i, ''));
    if (hint) out[r].push(ev('NAME', `file name mentions "${hint}"`, 2));
    const fields = { orders: ['customer_name', 'order_ref', 'promised_date', 'outstanding_quantity'], purchase_lines: ['supplier_name', 'po_ref', 'expected_date', 'received_quantity', 'unit_cost'], products: ['on_hand'], components: ['finished_sku', 'component_sku', 'quantity_per_unit'] }[r];
    const hits = [];
    for (const f of fields) for (const h of t.headers) { const m = nameMatch(r, f, h); if (m.strength === 2) hits.push(`"${h}"`); }
    // Only words that belong to one kind count (e.g. "rate" is shared).
    hitsByRole[r] = new Set(hits);
    if (hits.length) out[r].push(ev('NAME', `headers ${[...new Set(hits)].join(', ')} are ${r === 'orders' ? 'sales-order' : r === 'purchase_lines' ? 'purchase-order' : r === 'products' ? 'item-master' : 'bill-of-materials'} terms`, Math.min(2, hits.length)));
  }
  // Cross table: prices equal to the item list's price -> sales; below it -> purchases.
  const pr = ctx.priceRelation[t.name];
  if (pr) {
    if (pr.kind === 'EQUAL') out.orders.push(ev('CROSS_TABLE', `"${pr.header}" equals the item list's "${pr.listHeader}" for ${pr.n} of ${pr.of} lines (same item), as selling prices do`, 2));
    if (pr.kind === 'BELOW') {
      out.purchase_lines.push(ev('DOMAIN_RULE', `"${pr.header}" is below the item list's "${pr.listHeader}" for ${pr.n} of ${pr.of} lines (median ${pct(pr.median)} of it); assumption: purchase costs sit below selling prices`, 1));
    }
  }
  // Headers that name one document kind and not its mirror ("SO No" is a
  // sales term, "PO No" and "Supplier" purchase terms; "Party" and "Rate"
  // belong to both). Kept so a role that such a header contradicts is never
  // accepted without a person, however the scores fall.
  // "Buyer" is the customer on a sales register but the purchasing agent on
  // a PO export (Buyer: Lin), so it never contradicts a purchase reading.
  out._exclusive = {};
  for (const [r, rival] of [['orders', 'purchase_lines'], ['purchase_lines', 'orders']]) {
    const rivalWord = (h) => DOC_FIELDS[rival].some((f) => nameMatch(rival, f, h.slice(1, -1)).strength >= 1);
    out._exclusive[r] = [...(hitsByRole[r] || [])].filter((h) => !rivalWord(h) && !(r === 'orders' && PO_AGENT_WORDS.has(norm(h.slice(1, -1)))));
  }
  return out;
}

// For each document-line table, find a money column that tracks a numeric
// column of the item list for the same item.
function priceRelations(raws, tables, refs) {
  const res = {};
  for (const r of refs) {
    const src = tables.find((t) => t.name === r.from.table);
    const tgt = tables.find((t) => t.name === r.to.table);
    if (!src || !tgt || src.columns.filter(isDate).length === 0) continue;
    // A list price lives in an item list. A table that itself refers to
    // another (a bill of materials, other document lines) holds quantities
    // per line, not prices, so equal numbers there say nothing about sales.
    if (refs.some((o) => o.from.table === tgt.name)) continue;
    const sRaw = raws[src.name];
    const tRaw = raws[tgt.name];
    const keyI = colIdx(tRaw, r.to.header);
    const fkI = colIdx(sRaw, r.from.header);
    let best = null;
    for (const lc of tgt.columns.filter((c) => isNumber(c) && c.header !== r.to.header)) {
      const li = colIdx(tRaw, lc.header);
      const list = new Map(tRaw.rows.map((row) => [keyValue(row[keyI]), num(row[li])]));
      for (const sc of src.columns.filter((c) => isNumber(c) && c.header !== r.from.header)) {
        const si = colIdx(sRaw, sc.header);
        const ratios = [];
        for (const row of sRaw.rows) {
          const lv = list.get(keyValue(row[fkI]));
          const sv = num(row[si]);
          if (lv > 0 && sv != null) ratios.push(sv / lv);
        }
        if (ratios.length < 3) continue;
        const sorted = ratios.slice().sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const equal = ratios.filter((x) => Math.abs(x - 1) <= 0.005).length;
        if (equal / ratios.length >= 0.6 && (!best || best.kind !== 'EQUAL' || equal > best.n)) best = { kind: 'EQUAL', header: sc.header, listHeader: lc.header, n: equal, of: ratios.length, median };
        else if (!best && median >= 0.5 && median < 0.97 && sorted[Math.floor(sorted.length * 0.9)] < 1 && (lc.moneyMarkShare > 0.5 || lc.integerShare < 0.8)) {
          best = { kind: 'BELOW', header: sc.header, listHeader: lc.header, n: ratios.filter((x) => x < 1).length, of: ratios.length, median };
        }
      }
    }
    // Remember which table the list price came from: a source table can
    // reference several tables (items and a BOM), and the list header only
    // exists in this one.
    if (best) res[src.name] = { ...best, toTable: tgt.name };
  }
  return res;
}

function assignRoles(tables, ctx, raws, fixed = {}) {
  // Roles a person already decided are taken first and are not re-scored.
  const taken = new Set();
  const result = {};
  for (const t of tables) {
    const role = fixed[t.name];
    if (!role || !ROLES.includes(role)) continue;
    taken.add(role);
    result[t.name] = { role, status: 'ACCEPTED', score: null, margin: null, evidence: [ev('PERSON', `a person said this file is ${role.replace(/_/g, ' ')}`, 0)], conflicts: [], alternatives: [] };
  }
  const scored = tables.filter((t) => !result[t.name]).map((t) => {
    const evs = roleEvidence(t, raws[t.name], ctx);
    const scores = ROLES.map((r) => ({ role: r, score: evs[r].reduce((s, e) => s + e.weight, 0), evidence: evs[r] })).sort((a, b) => b.score - a.score);
    return { t, scores, exclusive: evs._exclusive };
  });
  // Greedy by margin: the most clear-cut table claims its role first.
  const order = scored.slice().sort((a, b) => (b.scores[0].score - b.scores[1].score) - (a.scores[0].score - a.scores[1].score));
  for (const s of order) {
    const avail = s.scores.filter((x) => !taken.has(x.role) && x.score > 0);
    if (!avail.length) { result[s.t.name] = { role: null, status: 'UNRESOLVED', evidence: [], alternatives: s.scores.filter((x) => x.score > 0).slice(0, 2).map((x) => ({ role: x.role, score: x.score, claimedByAnotherFile: true })) }; continue; }
    const best = avail[0];
    // The margin is measured against every reading of this table, including
    // roles another table already claimed. Exclusivity may pick a role, but
    // it is not evidence for it: a table pushed into a role because its
    // better reading was taken is a question, never an acceptance.
    const rival = s.scores.find((x) => x.role !== best.role);
    const second = rival ? rival.score : 0;
    const kinds = new Set(best.evidence.filter((e) => e.weight > 0).map((e) => e.kind));
    const mirror = { orders: 'purchase_lines', purchase_lines: 'orders' }[best.role];
    const against = mirror ? (s.exclusive[mirror] || []) : [];
    const evidence = best.evidence.slice();
    if (against.length) evidence.push(ev('CONFLICT', `headers ${against.join(', ')} are ${mirror === 'orders' ? 'sales-order' : 'purchase-order'} terms, which contradicts reading this file as ${best.role === 'orders' ? 'customer orders' : 'purchase orders'}`, 0));
    const accepted = best.score - second >= 2 && kinds.size >= 2 && !against.length;
    taken.add(best.role);
    result[s.t.name] = { role: best.role, status: accepted ? 'ACCEPTED' : 'NEEDS_CONFIRMATION', score: best.score, margin: best.score - second, evidence, conflicts: against, alternatives: s.scores.filter((x) => x.role !== best.role && x.score > 0).slice(0, 2).map((x) => ({ role: x.role, score: x.score, ...(taken.has(x.role) ? { claimedByAnotherFile: true } : {}) })) };
  }
  return result;
}

// ── Field roles within a table ──────────────────────────────────────────
function fieldCandidates(role, t, raw, ctx) {
  const cols = t.columns;
  const cand = {}; // field -> [{header, evidence[]}]
  const add = (field, header, e) => { const list = cand[field] || (cand[field] = []); let c = list.find((x) => x.header === header); if (!c) { c = { header, evidence: [] }; list.push(c); } if (!c.evidence.some((x) => x.text === e.text)) c.evidence.push(e); };
  const fkCols = ctx.refs.filter((r) => r.from.table === t.name);
  const fkHeaders = new Set(fkCols.map((r) => r.from.header));
  const pr = ctx.priceRelation[t.name];

  const fields = {
    products: ['sku', 'product_name', 'on_hand', 'unit_price', 'unit', 'category'],
    components: ['finished_sku', 'component_sku', 'quantity_per_unit'],
    orders: ['order_ref', 'line_ref', 'customer_name', 'sku', 'product_name', 'quantity', 'outstanding_quantity', 'unit_price', 'currency', 'order_date', 'promised_date', 'status'],
    purchase_lines: ['po_ref', 'line_ref', 'supplier_name', 'sku', 'product_name', 'quantity', 'received_quantity', 'unit_cost', 'currency', 'purchase_date', 'expected_date', 'status'],
  }[role];

  // NAME + VALUE for every field.
  const typeOk = {
    sku: (c) => isIdLike(c) || fkHeaders.has(c.header), product_name: (c) => isText(c), customer_name: isText, supplier_name: isText,
    order_ref: (c) => isIdLike(c) && !fkHeaders.has(c.header), po_ref: (c) => isIdLike(c) && !fkHeaders.has(c.header),
    quantity: isQuantity, outstanding_quantity: isQuantity, received_quantity: isQuantity, on_hand: isQuantity, quantity_per_unit: (c) => isQuantity(c) && c.max <= 1000,
    unit_price: isQuantity, unit_cost: isQuantity, order_date: isDate, promised_date: isDate, purchase_date: isDate, expected_date: isDate,
    unit: (c) => isText(c) && c.distinct <= 12, category: (c) => isText(c) && c.distinct <= 30,
    finished_sku: (c) => fkHeaders.has(c.header) || isIdLike(c), component_sku: (c) => fkHeaders.has(c.header) || isIdLike(c),
    currency: (c) => c._keys.size > 0 && [...c._keys].every((k) => ISO.has(k)),
    line_ref: (c) => isNumber(c) && c.integerShare === 1 && c.max <= 999 && !fkHeaders.has(c.header),
    // A line status: words the importer knows ("Open", "Cancelled", "Short Closed", 已結案).
    status: (c) => isText(c) && statusShare(c) >= 0.8,
  };
  const numericField = new Set(['quantity', 'outstanding_quantity', 'received_quantity', 'on_hand', 'quantity_per_unit', 'unit_price', 'unit_cost']);
  for (const f of fields) {
    for (const c of cols) {
      const ok = (typeOk[f] ? typeOk[f](c) : true) && !(numericField.has(f) && fkHeaders.has(c.header));
      const m = nameMatch(role, f, c.header);
      if (m.strength && ok) add(f, c.header, ev('NAME', `header "${c.header}" is the term "${m.term}"${m.strength === 1 ? ' (partial)' : ''}`, m.strength === 2 ? 3 : 1));
      if (ok && c.fillShare >= 0.5) add(f, c.header, ev('VALUE', `values fit a ${f.replace(/_/g, ' ')} (${describeType(c)})`, 0.5));
      if (m.strength && !ok) add(f, c.header, ev('VALUE', `named like the ${f.replace(/_/g, ' ')} but values do not fit (${describeType(c)})`, -3));
    }
  }

  // A column with one value everywhere carries no information about which
  // number it is (often a line number that is always 1).
  for (const list of Object.values(cand)) for (const c of list) { const p = cols.find((x) => x.header === c.header); if (p.distinct === 1 && t.rowCount >= 3 && isNumber(p)) c.evidence.push(ev('VALUE', `every row has the same value (${[...p._keys][0]})`, -1)); }
  // Low-fill columns are rarely the field a workflow depends on.
  for (const list of Object.values(cand)) for (const c of list) { const p = cols.find((x) => x.header === c.header); if (p.fillShare < 0.5) c.evidence.push(ev('VALUE', `only ${pct(p.fillShare)} of rows are filled`, -2)); }

  // STRUCTURE: references to the item list.
  for (const r of fkCols) {
    if (role === 'components') { add('finished_sku', r.from.header, r.evidence[0]); add('component_sku', r.from.header, r.evidence[0]); }
    else add('sku', r.from.header, r.evidence[0]);
  }
  if (role === 'products') for (const k of t.keys) { if (ctx.refs.some((r) => r.to.table === t.name && r.to.header === k)) add('sku', k, ev('STRUCTURE', `unique for every row and referenced from other files`, 3)); }
  if (role === 'products') {
    const nameC = cols.filter((c) => isText(c) && c.uniqueShare >= 0.9);
    for (const c of nameC) add('product_name', c.header, ev('STRUCTURE', `a different text value on ${pct(c.uniqueShare)} of rows`, 1.5));
  }
  // Order/PO numbers: ids with a shared prefix that are not item references.
  if (role === 'orders' || role === 'purchase_lines') {
    const f = role === 'orders' ? 'order_ref' : 'po_ref';
    for (const c of cols.filter((x) => isIdLike(x) && !fkHeaders.has(x.header))) add(f, c.header, ev('STRUCTURE', `identifier-shaped and not an item reference${c.idPrefix ? `; values share the prefix "${c.idPrefix}"` : ''}`, c.idPrefix ? 2 : 1));
    // Party: repeated multi-word names, several of them.
    const pf = role === 'orders' ? 'customer_name' : 'supplier_name';
    for (const c of cols.filter((x) => isText(x) && !fkHeaders.has(x.header))) {
      let w = 0; const why = [];
      if (c.distinct >= 3 && c.uniqueShare < 0.9) { w += 1; why.push(`${c.distinct} different values repeated across ${c.filled} rows`); }
      if (c.multiWordShare >= 0.6) { w += 1; why.push(`${pct(c.multiWordShare)} are multi-word names`); }
      if (c.distinct <= 2 && c.filled >= 10) { w -= 2; why.push(`only ${c.distinct} different values in ${c.filled} rows`); }
      if (w) add(pf, c.header, ev('STRUCTURE', why.join('; '), w));
    }
  }
  if (role === 'components') {
    const plain = cols.filter((c) => isQuantity(c) && !fkHeaders.has(c.header));
    if (plain.length === 1) add('quantity_per_unit', plain[0].header, ev('STRUCTURE', 'the only number column besides the item references', 1.5));
    // Parent repeats once per component; the component column varies more.
    const fk = fkCols.map((r) => cols.find((c) => c.header === r.from.header)).filter(Boolean).sort((a, b) => a.distinct - b.distinct);
    if (fk.length >= 2 && fk[0].distinct < fk[1].distinct) {
      add('finished_sku', fk[0].header, ev('CONSTRAINT', `${fk[0].distinct} values each repeated with several "${fk[1].header}" values (a parent has many components)`, 2));
      add('component_sku', fk[1].header, ev('CONSTRAINT', `${fk[1].distinct} different values listed under each "${fk[0].header}"`, 2));
    }
  }

  // VALUE: a column of ISO currency codes is the currency.
  for (const c of cols) if (fields.includes('currency') && typeOk.currency(c)) add('currency', c.header, ev('VALUE', `every value (${[...c._keys].join(', ')}) is an ISO currency code`, 1.5));
  // DOMAIN_RULE: GST slab columns are tax rates, not quantities.
  const gst = new Set(cols.filter((c) => isNumber(c) && c.distinct >= 2 && c.distinct <= 4 && c._nums.every((x) => GST_SLABS.has(x)) && c._nums.some((x) => x > 0)).map((c) => c.header));
  for (const list of Object.values(cand)) for (const c of list) if (gst.has(c.header)) c.evidence.push(ev('DOMAIN_RULE', `every value is a GST slab (${[...cols.find((x) => x.header === c.header)._keys].join(', ')}%); assumption: a tax rate column`, -3));

  // CONSTRAINT: amount = quantity x price identifies the price and the ordered quantity.
  const nums = cols.filter((c) => isQuantity(c) && !gst.has(c.header) && !fkHeaders.has(c.header) && !(role === 'products' && t.keys.includes(c.header)));
  const derived = new Set();
  const priceField = role === 'orders' ? 'unit_price' : role === 'purchase_lines' ? 'unit_cost' : null;
  if (priceField) {
    for (const a of nums) for (const q of nums) for (const p of nums) {
      if (a === q || a === p || q === p) continue;
      const av = numCol(raw, a.header); const qv = numCol(raw, q.header); const pv = numCol(raw, p.header);
      let n = 0; let ok = 0;
      for (let i = 0; i < av.length; i++) { if (av[i] == null || qv[i] == null || pv[i] == null) continue; n++; if (Math.abs(qv[i] * pv[i] - av[i]) <= Math.max(0.011, 0.001 * av[i])) ok++; }
      // A column of 1s multiplies anything into itself; that proves nothing.
      const trivial = qv.filter((x) => x === 1).length >= 0.8 * n || pv.filter((x) => x === 1).length >= 0.8 * n;
      if (n >= 3 && !trivial && q.distinct >= 2 && p.distinct >= 2 && ok / n >= 0.95 && q.integerShare >= p.integerShare) {
        derived.add(a.header);
        add(priceField, p.header, ev('CONSTRAINT', `"${a.header}" = "${q.header}" x "${p.header}" on ${ok} of ${n} rows, so "${p.header}" is the price per unit`, 2));
        add('quantity', q.header, ev('CONSTRAINT', `"${a.header}" = "${q.header}" x "${p.header}" on ${ok} of ${n} rows, so "${q.header}" is the ordered quantity`, 2));
      }
    }
    for (const h of derived) for (const list of Object.values(cand)) for (const c of list) if (c.header === h) c.evidence.push(ev('CONSTRAINT', `"${h}" is quantity x price (a line total), not a field on its own`, -4));
  }
  // CROSS_TABLE: equals the item list's price.
  if (pr && pr.kind === 'EQUAL' && priceField) add(priceField, pr.header, ev('CROSS_TABLE', `equals the item list's "${pr.listHeader}" for ${pr.n} of ${pr.of} lines of the same item`, 2));
  if (pr && pr.kind === 'BELOW' && priceField) add(priceField, pr.header, ev('CROSS_TABLE', `tracks the item list's "${pr.listHeader}" for the same item at a median ${pct(pr.median)} of it`, 1));
  if (role === 'products' && ctx.listPriceHeaders[t.name]) for (const h of ctx.listPriceHeaders[t.name]) add('unit_price', h.header, ev('CROSS_TABLE', `the price on ${h.n} of ${h.of} lines of "${h.table}" equals it for the same item`, 2));
  // Money formatting.
  for (const c of nums) if (c.moneyMarkShare >= 0.5) { for (const f of ['unit_price', 'unit_cost']) if (fields.includes(f)) add(f, c.header, ev('VALUE', `${pct(c.moneyMarkShare)} of values are written as money (two decimals, grouping or a currency sign)`, 1)); }
  for (const c of nums) if (c.moneyMarkShare >= 0.5) for (const f of ['quantity', 'outstanding_quantity', 'received_quantity', 'on_hand']) if (cand[f]) for (const x of cand[f]) if (x.header === c.header) x.evidence.push(ev('VALUE', 'written as money, unlikely to be a count', -1));

  // CONSTRAINT: secondary quantity never exceeds the ordered quantity.
  const secondary = role === 'orders' ? 'outstanding_quantity' : role === 'purchase_lines' ? 'received_quantity' : null;
  if (secondary) {
    const ints = nums.filter((c) => c.moneyMarkShare < 0.5 && !derived.has(c.header));
    // Line numbers (1, 2, 3 ...) are also never above the quantity; a column
    // shaped like one (whole numbers from 1, no gaps to speak of, small)
    // gets no evidence here, so it can never be read as what is still to
    // deliver without a name or a person saying so.
    const lineShaped = (c) => c.integerShare === 1 && c.min >= 1 && c.max <= 99 && c.max <= c.distinct + 1;
    for (const q of ints) for (const s of ints) {
      if (q === s || s.distinct < 2 || q.distinct < 2 || lineShaped(s)) continue;
      const r = pairShare(numCol(raw, s.header), numCol(raw, q.header), (sv, qv) => sv <= qv);
      const strict = pairShare(numCol(raw, s.header), numCol(raw, q.header), (sv, qv) => sv < qv);
      if (r.n >= 3 && r.share === 1 && strict.share > 0) {
        add('quantity', q.header, ev('CONSTRAINT', `never below "${s.header}" on ${r.n} rows`, 1.5));
        // Anchored: an open quantity equals the ordered one on lines not yet
        // touched, a received one is 0 or all of it on some lines. A count
        // that is merely smaller (boxes, cartons) is neither.
        const eq = pairShare(numCol(raw, s.header), numCol(raw, q.header), (sv, qv) => sv === qv).share;
        const zero = pairShare(numCol(raw, s.header), numCol(raw, q.header), (sv) => sv === 0).share;
        const anchored = eq > 0 || (secondary === 'received_quantity' && zero > 0);
        const e = ev('CONSTRAINT', `never above "${q.header}" on ${r.n} rows and below it on ${Math.round(strict.share * r.n)}${anchored ? `; ${eq > 0 ? `equal to it on ${Math.round(eq * r.n)}` : `0 on ${Math.round(zero * r.n)}`}` : ''}`, 1.5);
        if (anchored) e.anchored = true;
        add(secondary, s.header, e);
        if (!nameMatch(role, secondary, s.header).strength) add(secondary, s.header, ev('DOMAIN_RULE', role === 'orders' ? 'assumption: in an open-orders export the smaller quantity is what is still to deliver' : 'assumption: in an open-PO export the smaller quantity is what has been received', 0.5));
      }
    }
  }
  // CONSTRAINT: the due date is on or after the document date; due dates lie ahead of the export.
  const dueField = { orders: 'promised_date', purchase_lines: 'expected_date' }[role];
  const docField = { orders: 'order_date', purchase_lines: 'purchase_date' }[role];
  if (dueField) {
    const ds = cols.filter(isDate);
    for (const d of ds) for (const e of ds) {
      if (d === e) continue;
      const order = d.dateOrder && d.dateOrder.order ? d.dateOrder.order : 'DMY';
      const r = pairShare(dateCol(raw, e.header, order), dateCol(raw, d.header, order), (ev2, dv) => ev2 >= dv);
      if (r.n >= 3 && r.share >= 0.9) {
        add(dueField, e.header, ev('CONSTRAINT', `on or after "${d.header}" on ${pct(r.share)} of ${r.n} rows`, 1.5));
        add(docField, d.header, ev('CONSTRAINT', `on or before "${e.header}" on ${pct(r.share)} of ${r.n} rows`, 1.5));
      }
    }
    // Many open POs run past their date, so "mostly in the future" fails on a
    // late book. The only date column of an open-lines file is usually the due
    // date: enough to propose it (never to accept it; a person confirms).
    if (ds.length === 1 && (ds[0].futureShare == null || ds[0].futureShare < 0.6)) add(dueField, ds[0].header, ev('DOMAIN_RULE', 'the only date column in this file; open-line exports carry the due date', 1));
    for (const d of ds) {
      if (d.futureShare == null) continue;
      if (d.futureShare >= 0.6) add(dueField, d.header, ev('VALUE', `${pct(d.futureShare)} of dates are after the export date`, 1));
      if (d.futureShare <= 0.1) add(docField, d.header, ev('VALUE', `${pct(1 - d.futureShare)} of dates are on or before the export date`, 1));
    }
  }
  if (role === 'products') {
    for (const c of cols.filter((x) => isText(x) && x.distinct <= 8 && x.uniqueShare < 0.6)) {
      const uom = [...c._keys].filter((k) => UOM.has(k.toLowerCase().replace(/\.$/, ''))).length;
      if (uom === c._keys.size) add('unit', c.header, ev('DOMAIN_RULE', `every value (${[...c._keys].join(', ')}) is a common unit of measure`, 1.5));
    }
    // A price column carries decimals or money formatting; stock counts do not.
    for (const c of nums) if (c.integerShare === 1 && c.moneyMarkShare < 0.2) add('on_hand', c.header, ev('VALUE', 'whole numbers, no money formatting', 0.5));
  }
  // Product names in line files: equal to the item list's name for the item.
  return { cand, fields };
}

function describeType(c) {
  if (isDate(c)) return `${pct(c.dateShare)} dates`;
  if (isNumber(c)) return `${pct(c.numericShare)} numbers, ${c.min}–${c.max}`;
  if (isIdLike(c)) return `${pct(c.idShare)} codes`;
  if (isText(c)) return `${c.distinct} distinct text values`;
  return 'mixed values';
}

function scoreOf(c) { return c.evidence.reduce((s, e) => s + e.weight, 0); }

function assignFields(role, t, raw, ctx) {
  const { cand, fields } = fieldCandidates(role, t, raw, ctx);
  const all = [];
  for (const f of fields) for (const c of cand[f] || []) all.push({ field: f, header: c.header, score: scoreOf(c), evidence: c.evidence });
  all.sort((a, b) => b.score - a.score);
  const byField = {};
  const usedCols = new Set();
  for (const c of all) {
    if (c.score < 1 || byField[c.field] || usedCols.has(c.header)) continue;
    byField[c.field] = c;
    usedCols.add(c.header);
  }
  const decide = (f, settled) => {
    const pick = byField[f];
    // A rival already settled as another field is not a rival.
    const rivals = (cand[f] || []).map((c) => ({ header: c.header, score: scoreOf(c) }))
      .filter((c) => (!pick || c.header !== pick.header) && c.score > 0 && !(settled.has(c.header) && settled.get(c.header) !== f))
      .sort((a, b) => b.score - a.score);
    if (!pick) {
      if (REQUIRED[role].includes(f) || rivals.some((x) => x.score >= 1.5)) return { field: f, header: null, status: 'UNRESOLVED', evidence: [], alternatives: rivals.slice(0, 3), required: REQUIRED[role].includes(f) };
      return null;
    }
    // Assumptions (DOMAIN_RULE) never count towards acceptance on their own.
    const kinds = new Set(pick.evidence.filter((e) => e.weight > 0 && e.kind !== 'DOMAIN_RULE').map((e) => e.kind));
    const counter = pick.evidence.filter((e) => e.weight < 0);
    const margin = pick.score - (rivals[0] ? rivals[0].score : 0);
    // Value shape alone is not a reading; it must be joined by a name,
    // structure, constraint or cross-file match.
    const beyondValue = [...kinds].filter((k) => k !== 'VALUE').length;
    // Dr/Cr sides on a money or quantity column: the magnitude is clear, the
    // convention is not. A person confirms it; a column mixing both sides
    // cannot be a price or a quantity, and its Cr rows will be refused.
    const prof = t.columns.find((c) => c.header === pick.header);
    const sides = prof ? (prof.drCount || 0) + (prof.crCount || 0) : 0;
    const evidence = pick.evidence.slice();
    if (sides && FINANCIAL.has(f)) {
      evidence.push(ev('CONVENTION', prof.drCount && prof.crCount
        ? `"${pick.header}" mixes Dr (${prof.drCount}) and Cr (${prof.crCount}) amounts; a ${f.replace(/_/g, ' ')} cannot be negative, so the import will refuse the rows whose side differs`
        : `"${pick.header}" carries a ${prof.drCount ? 'Dr' : 'Cr'} suffix on ${sides} value(s); the amount is read without it once a person confirms the convention`, 0));
    }
    // The open / received quantity changes every total. Many small counts
    // (boxes, cartons, pallets) are also never above the ordered quantity,
    // so without its name, or values that tie it to the ordered quantity
    // (equal on some lines; received 0 on some), a person confirms it.
    const needsName = (f === 'outstanding_quantity' || f === 'received_quantity') && !kinds.has('NAME') && !pick.evidence.some((e) => e.anchored);
    const accepted = kinds.size >= 2 && beyondValue >= 1 && margin >= 1.5 && !counter.length && !(sides && FINANCIAL.has(f)) && !needsName;
    return { field: f, header: pick.header, status: accepted ? 'ACCEPTED' : 'NEEDS_CONFIRMATION', score: Math.round(pick.score * 10) / 10, margin: Math.round(margin * 10) / 10, evidence, alternatives: rivals.slice(0, 3), required: REQUIRED[role].includes(f) };
  };
  let out = {};
  let settled = new Map();
  for (let pass = 0; pass < 3; pass++) {
    out = {};
    for (const f of fields) { const d = decide(f, settled); if (d) out[f] = d; }
    const next = new Map(Object.values(out).filter((x) => x.status === 'ACCEPTED').map((x) => [x.header, x.field]));
    if (next.size === settled.size) break;
    settled = next;
  }
  const unmapped = t.headers.filter((h) => !Object.values(out).some((x) => x.header === h));
  return { fields: out, unmapped };
}

/**
 * tables: [{ name, headers, rows }]
 * opts: { asOfDay } — the export date, used only to read "dates ahead of the export".
 *       { roles: { [table]: role } } — roles a person decided; column meanings
 *       are then derived for that role (used after a role correction).
 */
function discover(rawTables, { asOfDay = null, roles: fixedRoles = {} } = {}) {
  const raws = Object.fromEntries(rawTables.map((t) => [t.name, t]));
  const tables = rawTables.map((t) => { const p = profileTable(t, { asOfDay }); p.keys = findKeys(p); return p; });
  const refs = findReferences(tables);
  const priceRelation = priceRelations(raws, tables, refs);
  const listPriceHeaders = {};
  for (const [tname, pr] of Object.entries(priceRelation)) {
    if (pr.kind !== 'EQUAL') continue;
    const to = pr.toTable;
    (listPriceHeaders[to] = listPriceHeaders[to] || []).push({ header: pr.listHeader, n: pr.n, of: pr.of, table: tname });
  }
  const ctx = { refs, priceRelation, listPriceHeaders };
  const roles = assignRoles(tables, ctx, raws, fixedRoles);

  const out = { asOfDay, tables: [], relationships: [] };
  for (const t of tables) {
    const r = roles[t.name];
    const entry = { name: t.name, rowCount: t.rowCount, role: r.role, roleStatus: r.status, roleEvidence: r.evidence, roleAlternatives: r.alternatives, keys: t.keys, fields: {}, unmapped: t.headers.slice(), dateOrders: {}, profiles: t.columns.map(publicProfile) };
    if (r.role) {
      const f = assignFields(r.role, t, raws[t.name], ctx);
      entry.fields = f.fields;
      entry.unmapped = f.unmapped;
      for (const x of Object.values(f.fields)) {
        if (!x.header) continue;
        const p = t.columns.find((c) => c.header === x.header);
        if (!p) continue; // a header proposed from another table never becomes a date order here
        if (p.dateOrder) entry.dateOrders[x.header] = p.dateOrder;
      }
    }
    out.tables.push(entry);
  }
  for (const r of refs) {
    const from = out.tables.find((t) => t.name === r.from.table);
    const used = from && Object.values(from.fields).some((f) => f.header === r.from.header);
    out.relationships.push({ from: r.from, to: r.to, matched: r.matched, distinct: r.distinct, missing: r.missing, status: used ? 'ACCEPTED' : 'NEEDS_CONFIRMATION', evidence: r.evidence });
  }
  return out;
}

module.exports = { discover, ROLES, REQUIRED, FINANCIAL };
