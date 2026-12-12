// FILE: lib/intelligence/workspace.js
// Project Prometheus, Stage I: compile one tenant's authorised exports into a
// read-only "enterprise workspace" that tools can query without re-reading
// the raw files.
//
// This is NOT a second intelligence engine. Every step below calls the
// existing Deep Core modules (PR #106) unchanged:
//   discover.js / model.js / materialize.js  semantic compilation + validation
//   exceptions.js / commitments.js           consequence of a supplier delay
//   interventions.js                         economic comparison
//   receivables.js                           bill-wise receivables (PR #107)
//   entityResolution.js                      conservative name matching
// What is new here is only the indexing a tool interface needs: stable
// entity ids, a source-row index for evidence, a token index for search,
// integer-paise money for exact totals, and a content digest so callers can
// tell whether two answers came from the same data.
//
// Pure: no database, no network, no model, nothing sent. Synthetic data only
// in Stage I.

const crypto = require('crypto');
const { discover } = require('../domain/semantics/discover');
const M = require('../domain/semantics/model');
const { materialize, plannerInputs, buildGraph, snapshotEvents } = require('../domain/semantics/materialize');
const { discoverExceptions } = require('../domain/discovery/exceptions');
const { billwise } = require('../domain/discovery/receivables');
const { normalizeName } = require('../domain/ingestion/entityResolution');
const { parsePrice } = require('../domain/operations/operationalImport');
const { parseDateWithOrder } = require('../domain/decisions/ledgerImport');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isoOf = (ms) => (ms == null ? null : new Date(ms).toISOString().slice(0, 10));
/** Exact money: integer paise (BigInt) from any cell the importer accepts. */
function paiseOf(raw) {
  const p = parsePrice(raw);
  if (p.micro == null) return null;
  return p.micro / 10000n; // micro-units -> paise; source values carry at most 2 decimals
}
/** Exact product of a quantity (integer or decimal string) and a 2-dp price, in paise. */
function linePaise(qty, price) {
  const q = String(qty);
  const pp = BigInt(Math.round(Number(price) * 100)); // price has <= 2 decimals in every source
  if (/^\d+$/.test(q)) return BigInt(q) * pp;
  const [i, f = ''] = q.split('.');
  const scale = 10n ** BigInt(f.length);
  return (BigInt(i + f) * pp) / scale;
}
const fmtPaise = (p) => { const neg = p < 0n; const a = neg ? -p : p; return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`; };

function receivablesRows(spec) {
  if (!spec) return null;
  const { invoices, receipts, mapping } = spec;
  const col = (t, h) => t.headers.indexOf(h);
  const rows = [];
  const src = [];
  const conflicts = [];
  const im = mapping.invoices;
  // The same bill number twice: identical rows are one bill; different
  // amounts, parties or dates are a contradiction. A contradicted bill is
  // excluded from every total and reported, never silently picked.
  const seen = new Map();
  for (let i = 0; i < invoices.rows.length; i++) {
    const r = invoices.rows[i];
    const amount = paiseOf(r[col(invoices, im.amount)]);
    const row = { type: 'Sales', party: r[col(invoices, im.party)], voucherNo: r[col(invoices, im.bill)], date: isoOf(parseDateWithOrder(r[col(invoices, im.date)], im.dateOrder)), dueDate: isoOf(parseDateWithOrder(r[col(invoices, im.due)], im.dateOrder)), amount: Number(amount) / 100, bills: [{ type: 'new', name: r[col(invoices, im.bill)] }], _file: invoices.name, _row: i + 2, _paise: amount };
    const prev = seen.get(row.voucherNo);
    if (!prev) { seen.set(row.voucherNo, row); rows.push(row); continue; }
    if (prev._conflict) { prev._conflict.evidence.push({ file: row._file, row: row._row }); continue; }
    if (prev.party === row.party && prev._paise === row._paise && prev.date === row.date && prev.dueDate === row.dueDate) continue;
    prev._conflict = { bill: row.voucherNo, reason: 'SAME_BILL_NUMBER_DIFFERENT_VALUES', values: [{ party: prev.party, amount_paise: String(prev._paise), date: prev.date }, { party: row.party, amount_paise: String(row._paise), date: row.date }], evidence: [{ file: prev._file, row: prev._row }, { file: row._file, row: row._row }] };
    conflicts.push(prev._conflict);
  }
  const kept = rows.filter((r) => !r._conflict);
  rows.length = 0; rows.push(...kept);
  const conflicted = new Set(conflicts.map((c) => c.bill));
  const rm = mapping.receipts;
  const kindCol = rm.kind ? col(receipts, rm.kind) : -1;
  const parked = [];
  for (let i = 0; i < receipts.rows.length; i++) {
    const r = receipts.rows[i];
    const amount = paiseOf(r[col(receipts, rm.amount)]);
    const against = r[col(receipts, rm.against)];
    const type = kindCol >= 0 && r[kindCol] === rm.creditNoteValue ? 'Credit Note' : 'Receipt';
    const row = { type, party: r[col(receipts, rm.party)], voucherNo: r[col(receipts, rm.voucher)], date: isoOf(parseDateWithOrder(r[col(receipts, rm.date)], rm.dateOrder)), amount: Number(amount) / 100, bills: against ? [{ type: 'against', name: against, amount: Number(amount) / 100 }] : [], _file: receipts.name, _row: i + 2, _paise: amount };
    if (against && conflicted.has(against)) { parked.push(row); continue; } // settles a contradicted bill: held with it
    rows.push(row);
  }
  src.push(invoices, receipts);
  return { rows, src, provenance: mapping.provenance, conflicts, parked };
}

/** Exact receivables per party in paise, independent of billwise()'s float rounding. */
function receivablesExact(rows, asOfDay, canon = (p) => normalizeName(p)) {
  // A receipt settles a bill when the bill number matches and both parties
  // are the same customer: equal after normalisation, or linked by a person.
  const bills = new Map();
  for (const r of rows) if (r.type === 'Sales') bills.set(`${canon(r.party)}|${r.bills[0].name}`, { party: r.party, bill: r.bills[0].name, due: r.dueDate, raised: r._paise, settled: 0n, evidence: [{ file: r._file, row: r._row }] });
  const onAccount = [];
  for (const r of rows) {
    if (r.type !== 'Receipt' && r.type !== 'Credit Note') continue;
    const b = r.bills[0] && bills.get(`${canon(r.party)}|${r.bills[0].name}`);
    if (!b) { onAccount.push({ party: r.party, against: r.bills[0] ? r.bills[0].name : null, paise: r._paise, evidence: { file: r._file, row: r._row } }); continue; }
    b.settled += r._paise; b.evidence.push({ file: r._file, row: r._row });
  }
  const byParty = new Map();
  for (const b of bills.values()) {
    const out = b.raised - b.settled;
    if (out <= 0n) continue;
    const p = byParty.get(b.party) || { party: b.party, outstanding: 0n, overdue: 0n, over90: 0n, bills: [], evidence: [] };
    p.outstanding += out;
    const daysOver = b.due ? Math.round((Date.parse(`${asOfDay}T00:00:00Z`) - Date.parse(`${b.due}T00:00:00Z`)) / 86400000) : null;
    if (daysOver != null && daysOver > 0) p.overdue += out;
    if (daysOver != null && daysOver > 90) p.over90 += out;
    p.bills.push({ bill: b.bill, outstanding: out, due: b.due, daysOverdue: daysOver });
    p.evidence.push(...b.evidence);
    byParty.set(b.party, p);
  }
  return { byParty, onAccount };
}

/**
 * spec: { tenantId, company, asOfDay, baseCurrency, tables, snapshot,
 *         answerQuestion(q) -> answer|null, receivables?, policies?, assumptions?, buildDays? }
 */
function compileWorkspace(spec, opts = {}) {
  const t0 = process.hrtime.bigint();
  const ms = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
  const timings = {};
  const { tenantId, tables, snapshot, asOfDay, baseCurrency = 'INR' } = spec;
  if (!tenantId) throw new Error('tenantId required');
  const steward = { id: 'steward', tenantId, roles: ['data_steward'] };
  const digest = sha(JSON.stringify({ tables: tables.map((t) => [t.name, t.headers, t.rows]), snapshot, recv: spec.receivables ? [spec.receivables.invoices.rows, spec.receivables.receipts.rows] : null, policies: spec.policies || null, links: spec.entityLinks || null, knowledge: spec.knowledge || null, decisions: spec.decisionsDigest || null, review: spec.requireReview && spec.requireReview.length ? spec.requireReview : undefined })).slice(0, 16); // decisionsDigest: a hash of the people's answers, when they come from a store

  // 1. Semantic compilation (Deep Core, unchanged).
  // Prometheus IV study (opts.memo, OFF in every production path): the
  // semantic stage depends only on the base tables, the day, the tenant and
  // the people's answers. When none of those changed (e.g. only the supplier
  // export moved a date), it can be reused. Allowed only when answers come
  // from a store (decisionsDigest), so the cache key covers them.
  const memoKey = opts.memo && spec.decisionsDigest
    ? sha(JSON.stringify({ tables: tables.map((t) => [t.name, t.headers, t.rows]), asOfDay, tenantId, baseCurrency, decisions: spec.decisionsDigest })) : null;
  if (memoKey && opts.memo.key === memoKey) {
    return compileRest(spec, opts.memo.stage1, { t0, ms, timings: { reused_semantic: true }, digest, steward });
  }
  const d = discover(tables, { asOfDay });
  const model = M.createModel(d, { tenantId, sourceDay: asOfDay });
  // Titan: assertions whose continuity could not be established go back to a person.
  for (const r of spec.requireReview || []) M.requireReview(model, r.id, r.reason);
  const asked = M.questions(model).map((q) => ({ id: q.assertionId, text: q.text, proposed: q.proposed }));
  const answered = [];
  const refused = [];
  for (let round = 0; round < 3; round++) {
    const qs = M.questions(model);
    if (!qs.length) break;
    let progress = false;
    for (const q of qs) {
      const ans = spec.answerQuestion ? spec.answerQuestion(q) : null;
      if (!ans) continue;
      try { M.answer(model, q.assertionId, ans, steward); answered.push({ id: q.assertionId, decision: ans.decision }); progress = true; } catch (e) {
        if (e.code !== 'CONTRADICTED') throw e;
        refused.push({ id: q.assertionId, reason: e.message });
      }
    }
    if (!progress) break;
  }
  timings.semantic = ms();
  const rec = materialize(model, tables, { strict: true, currency: baseCurrency, asOfDay });
  const stage1 = { d, model, asked, answered, refused, rec };
  if (memoKey) { opts.memo.key = memoKey; opts.memo.stage1 = stage1; }
  return compileRest(spec, stage1, { t0, ms, timings, digest, steward });
}

function compileRest(spec, stage1, { ms, timings, digest }) {
  const { tenantId, tables, snapshot, asOfDay, baseCurrency = 'INR' } = spec;
  const { d, model, asked, answered, refused } = stage1;
  // Titan: a declared fulfilment rule the planner does not implement blocks
  // every plan-based conclusion instead of being silently ignored.
  const ruleBlocks = (spec.policies || []).filter((p) => p.kind === 'FULFILMENT_RULE' && p.rule !== 'PROMISED_DATE_FIRST')
    .map((p) => ({ table: `policy ${p.id}`, reason: `declared fulfilment rule ${p.rule} is not implemented by the planner` }));
  const rec = ruleBlocks.length ? { ...stage1.rec, blocked: [...stage1.rec.blocked, ...ruleBlocks] } : stage1.rec;
  const status = rec.blocked.length ? 'NEEDS_CLARIFICATION' : 'READY';

  // 2. Living model inputs, events, graph, exceptions (Deep Core, unchanged).
  let inputs = null; let events = []; let graph = { nodes: [], edges: [] }; let findings = [];
  const day = snapshot ? snapshot.day : asOfDay;
  if (status === 'READY') {
    inputs = plannerInputs(rec);
    if (snapshot) {
      const later = materialize(model, tables.map((t) => (t.name === snapshot.of ? { name: t.name, headers: snapshot.headers, rows: snapshot.rows } : t)), { strict: true, currency: baseCurrency, asOfDay: snapshot.day });
      events = snapshotEvents(rec.purchase_lines, later.purchase_lines, { beforeDay: asOfDay, afterDay: snapshot.day, file: snapshot.of })
        .map((e) => ({ ...e, evidence: e.evidence.map((x) => ({ ...x, file: x.snapshot === snapshot.day ? `${snapshot.of}@${snapshot.day}` : snapshot.of })) }));
      inputs.inbound = plannerInputs({ ...rec, purchase_lines: later.purchase_lines }).inbound;
    }
    if (spec.buildDays) {
      inputs.buildDays = {};
      for (const [sku, v] of Object.entries(spec.buildDays)) { const p = inputs.products.find((x) => String(x.sku).toLowerCase() === sku.toLowerCase()); if (p) inputs.buildDays[String(p.id)] = typeof v === 'object' ? Number(v.days) : Number(v); }
    }
    graph = buildGraph(inputs);
    findings = discoverExceptions(inputs, events, { asOfDay: day, baseCurrency });
  }
  timings.model = ms();

  // 3. Receivables (manual mapping declared in the dataset; billwise() from #107).
  const rv = receivablesRows(spec.receivables);
  const linkCanon = new Map((spec.entityLinks || []).map((l) => [normalizeName(l.party), normalizeName(l.customer)]));
  const canon = (p) => { const n = normalizeName(p); return linkCanon.get(n) || n; };
  const receivables = rv ? { billwise: billwise(rv.rows, { asOfDay: day }), exact: receivablesExact(rv.rows, day, canon), provenance: rv.provenance, conflicts: rv.conflicts, parked: rv.parked } : null;

  // Column meanings as they stand after the steward's answers (model, not raw discovery).
  const meaning = {};
  for (const a of M.current(model).values()) {
    if (a.predicate !== 'columnMeaning') continue;
    const t = (meaning[a.subject.table] = meaning[a.subject.table] || { confirmed: [], open: [] });
    if (a.object && M.USABLE.has(a.status)) t.confirmed.push(a.subject.field); else if (a.required || a.object) t.open.push(a.subject.field);
  }
  const roleStatus = {};
  for (const a of M.current(model).values()) if (a.predicate === 'tableRole') roleStatus[a.subject.table] = { role: a.object, status: a.status };

  // 4. Indexes for the tool interface.
  const eid = (type, key) => `${type.slice(0, 3)}_${sha(`${tenantId}|${type}|${key}`).slice(0, 10)}`;
  const entities = new Map();
  const byKey = new Map();
  const put = (type, key, label, extra = {}) => {
    const k = `${type}|${key}`;
    if (byKey.has(k)) { const e = entities.get(byKey.get(k)); if (extra.source) e.sources.push(extra.source); if (extra.alias && !e.aliases.includes(extra.alias)) e.aliases.push(extra.alias); return e.id; }
    const id = eid(type, key);
    entities.set(id, { id, type, key, label, aliases: extra.alias ? [extra.alias] : [], sources: extra.source ? [extra.source] : [], attrs: extra.attrs || {} });
    byKey.set(k, id);
    return id;
  };
  const nodeToEntity = new Map();
  if (inputs) {
    for (const n of graph.nodes) {
      const type = { item: 'item', supplier: 'supplier', customer: 'customer', purchase_line: 'purchase_line', order_line: 'order_line' }[n.type];
      const src = n.sources[0] ? { file: n.sources[0].table, row: n.sources[0].row } : undefined;
      nodeToEntity.set(n.id, put(type, n.id, n.label, { source: src }));
    }
    for (const p of inputs.products) { const e = entities.get(nodeToEntity.get(`item:${p.id}`)); if (e) e.attrs = { sku: p.sku, kind: inputs.bom.some((b) => b.finished_product_id === p.id) ? 'ASSEMBLY' : 'ITEM' }; if (e && p.sku) e.aliases.push(String(p.sku)); }
    for (const o of inputs.orderLines) { const e = entities.get(nodeToEntity.get(`order_line:${o.orderLineId}`)); if (e) e.attrs = { order_ref: o.orderId, customer: o.customerName, sku: o.sku, open_quantity: o.quantity, promised: o.neededBy, unit_price: o.unitPrice, currency: o.currency || baseCurrency }; }
    for (const l of inputs.inbound) { const e = entities.get(nodeToEntity.get(`po_line:${l.purchaseLineId}`)); if (e) e.attrs = { po_ref: l.poRef, supplier: l.supplier, open_quantity: l.quantity - l.receivedQuantity, expected: l.expectedAt, unit_cost: l.unitCost, currency: l.currency || baseCurrency }; }
  }
  // Accounts names resolve to the sales customer only on an exact normalised
  // match (entityResolution's rule: never merge on similarity alone).
  const custByNorm = new Map([...entities.values()].filter((e) => e.type === 'customer').map((e) => [normalizeName(e.label), e.id]));
  // A person can link an accounts name to a sales customer when the names
  // differ (entity correction). Links are explicit, attributed and listed.
  const linked = new Map();
  for (const l of spec.entityLinks || []) {
    const cid = custByNorm.get(normalizeName(l.customer));
    if (cid) linked.set(normalizeName(l.party), { cid, by: l.decided_by || 'unknown', at: l.at || null });
  }
  const partyToCustomer = new Map();
  const salesCustomers = new Set(custByNorm.values());
  const invoiceIdx = [];
  if (rv) {
    for (const r of rv.rows.filter((x) => x.type === 'Sales')) {
      const norm = normalizeName(r.party);
      const link = linked.get(norm);
      let cid = link ? link.cid : custByNorm.get(norm);
      if (cid && salesCustomers.has(cid)) partyToCustomer.set(norm, { label: entities.get(cid).label, basis: link ? 'CONFIRMED_BY_PERSON' : 'EXACT_NORMALISED_NAME_MATCH', ...(link ? { decided_by: link.by } : {}) });
      if (!cid) { cid = put('customer', `acct:${norm}`, r.party, { alias: r.party }); custByNorm.set(norm, cid); } else { const c = entities.get(cid); if (!c.aliases.includes(r.party)) c.aliases.push(r.party); }
      const iid = put('invoice', r.voucherNo, r.voucherNo, { source: { file: r._file, row: r._row }, attrs: { party: r.party, date: r.date, due: r.dueDate, amount_paise: r._paise.toString() } });
      invoiceIdx.push({ id: iid, customer: cid, basis: link ? 'CONFIRMED_BY_PERSON' : salesCustomers.has(cid) ? 'EXACT_NORMALISED_NAME_MATCH' : 'ACCOUNTS_NAME_ONLY' });
    }
  }
  const edges = [];
  if (inputs) for (const e of graph.edges) {
    const from = nodeToEntity.get(e.from); const to = nodeToEntity.get(e.to);
    if (from && to) edges.push({ from, to, type: e.type, basis: 'REFERENCE_IN_SOURCE', ...(e.qty != null ? { qty: e.qty } : {}) });
  }
  for (const x of invoiceIdx) edges.push({ from: x.customer, to: x.id, type: 'BILLED', basis: x.basis });
  const adj = new Map();
  for (const e of edges) { (adj.get(e.from) || adj.set(e.from, []).get(e.from)).push(e); (adj.get(e.to) || adj.set(e.to, []).get(e.to)).push(e); }

  const tokens = new Map();
  const tok = (s) => normalizeName(s).split(' ').filter((w) => w.length > 1);
  for (const e of entities.values()) for (const w of new Set([...tok(e.label), ...e.aliases.flatMap(tok), ...tok(e.key.replace(/^[a-z_]+:/, ''))])) (tokens.get(w) || tokens.set(w, new Set()).get(w)).add(e.id);

  const sources = new Map();
  for (const t of tables) sources.set(t.name, t);
  if (snapshot) sources.set(`${snapshot.of}@${snapshot.day}`, { name: `${snapshot.of}@${snapshot.day}`, headers: snapshot.headers, rows: snapshot.rows });
  if (rv) for (const s of rv.src) sources.set(s.name, s);
  // Which header holds which meaning (from the confirmed model), for redaction.
  const fieldOfHeader = new Map();
  for (const t of d.tables) for (const [field, f] of Object.entries(t.fields)) if (f && f.header) fieldOfHeader.set(`${t.name}|${f.header}`, field);
  if (snapshot) for (const [k, v] of [...fieldOfHeader]) if (k.startsWith(`${snapshot.of}|`)) fieldOfHeader.set(`${snapshot.of}@${snapshot.day}|${k.split('|')[1]}`, v);
  if (spec.receivables) {
    const m = spec.receivables.mapping;
    fieldOfHeader.set(`${spec.receivables.invoices.name}|${m.invoices.amount}`, 'receivable_amount');
    fieldOfHeader.set(`${spec.receivables.receipts.name}|${m.receipts.amount}`, 'receivable_amount');
  }

  // Record attributes declared by a person (e.g. which desk owns a sales
  // line). Used only for record-level authorisation.
  const orderAttr = new Map(); const customerAttr = new Map();
  for (const ra of spec.recordAttributes || []) {
    const t = tables.find((x) => x.name === ra.table);
    if (!t || ra.applies !== 'order') continue;
    const ki = t.headers.indexOf(ra.key); const ai = t.headers.indexOf(ra.attribute);
    for (const r of t.rows) orderAttr.set(r[ki], r[ai]);
    if (inputs) for (const o of inputs.orderLines) { const v = orderAttr.get(o.orderId); if (v == null) continue; const k = normalizeName(o.customerName); (customerAttr.get(k) || customerAttr.set(k, new Set()).get(k)).add(v); }
  }

  // Data issues: what the workspace could not use, and why. Reported, never
  // guessed around (missing dates, refused duplicates, contradicted bills,
  // amounts in another currency that are not added into base totals).
  const gaps = [];
  for (const r of rec.rejected || []) gaps.push({ kind: 'ROW_REFUSED', reason: r.reason, evidence: [{ file: r.table, row: r.row }] });
  if (inputs) {
    for (const o of inputs.orderLines) if (!o.neededBy) gaps.push({ kind: 'ORDER_LINE_WITHOUT_PROMISED_DATE', order_ref: o.orderId, sku: o.sku, product_id: o.productId, reason: 'no promised date: cannot be planned or judged late; excluded from delay consequences', evidence: [{ file: o._table, row: o._row }] });
    const other = new Map();
    for (const o of inputs.orderLines) if (o.currency && o.currency !== baseCurrency) { const x = other.get(o.currency) || { lines: 0, evidence: [] }; x.lines++; if (x.evidence.length < 5) x.evidence.push({ file: o._table, row: o._row }); other.set(o.currency, x); }
    for (const [ccy, x] of other) gaps.push({ kind: 'OTHER_CURRENCY_NOT_SUMMED', currency: ccy, lines: x.lines, reason: `order lines in ${ccy} are listed but never added into ${baseCurrency} totals (no exchange rate was supplied)`, evidence: x.evidence });
  }
  if (receivables) for (const u of receivables.exact.onAccount) if (u.against) gaps.push({ kind: 'UNAPPLIED_RECEIPT', party: u.party, bill: u.against, amount_paise: String(u.paise), reason: 'a receipt or credit note names a bill that is not on record for the same customer (different spelling or missing invoice); not applied to any bill until a person links the names', evidence: [u.evidence] });
  for (const c of (rv && rv.conflicts) || []) gaps.push({ kind: 'CONFLICTING_BILL', bill: c.bill, reason: 'the same bill number appears with different values; excluded from receivables totals until a person says which is right', values: c.values, evidence: c.evidence, settlements_held: rv.parked.filter((p) => p.bills[0] && p.bills[0].name === c.bill).map((p) => ({ file: p._file, row: p._row })) });

  // Exact exposure per finding, in paise, cross-checked against Deep Core.
  for (const f of findings) {
    const lines = f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY' ? f.assessment.atRisk.map((l) => inputs.orderLines.find((o) => o.orderLineId === l.orderLineId)) : [];
    if (!lines.length) continue;
    const inBase = lines.filter((o) => !o.currency || o.currency === baseCurrency);
    if (inBase.some((o) => o.unitPrice == null || o.unitPrice === '')) { f._exactPaise = null; f._priceUnknown = true; f._exactAgrees = false; continue; } // Titan: unknown, not zero
    const exact = inBase.reduce((s, o) => s + linePaise(o.quantity, o.unitPrice), 0n);
    f._exactPaise = exact;
    f._exactAgrees = fmtPaise(exact) === Number(f.money.amount).toFixed(2);
  }
  const findingIds = new Map(findings.map((f, i) => [`exc_${sha(`${digest}|${tenantId}|${f.type}|${f.title}|${i}`).slice(0, 10)}`, f])); // bound to the data: a change retires every id
  timings.indexed = ms();

  return {
    tenantId, company: spec.company || null, digest, status, meaning, roleStatus, asOfDay, day, baseCurrency,
    discovery: d, model, asked, answered, refused, rec, inputs, events, graph, findings, findingIds,
    receivables, receivablesSpec: spec.receivables ? { invoices: { name: spec.receivables.invoices.name }, receipts: { name: spec.receivables.receipts.name }, mapping: spec.receivables.mapping } : null, recordAttributes: spec.recordAttributes || [], gaps, partyToCustomer, orderAttr, customerAttr, entityLinks: spec.entityLinks || [], knowledge: spec.knowledge || [], policies: spec.policies || [], assumptions: spec.assumptions || {},
    entities, edges, adj, tokens, sources, fieldOfHeader, timings,
    exportsSeen: [...tables.map((t) => ({ file: t.name, day: asOfDay, rows: t.rows.length })), ...(snapshot ? [{ file: snapshot.of, day: snapshot.day, rows: snapshot.rows.length }] : []), ...(rv ? rv.src.map((s) => ({ file: s.name, day: asOfDay, rows: s.rows.length })) : [])],
  };
}

module.exports = { compileWorkspace, paiseOf, linePaise, fmtPaise };
