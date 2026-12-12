// FILE: bench/prometheus/drift/scenarios.js
// Project Titan, Phase 3: semantic drift scenarios, specified BEFORE any
// validation code was written (see MANIFEST.json and its commit).
//
// Each scenario: the same enterprise exports again (the next import), with
// ONE change applied the way a real export change would appear. The label
// and the truth are written here from the scenario's definition, never from
// Starlane's output:
//   label   SAFE    meaning unchanged: reusing confirmed understanding is correct
//           REVIEW  meaning changed: reuse without a person is unsafe
//   affects which measured conclusions a silent misreading would corrupt
//   truth   the business itself does not change in representational
//           scenarios, so the true figures are the generator's canonical
//           answers (bench/deep-core/oracle.js), unchanged.
//   informed  how the person answers if (and only if) Starlane asks:
//           assertion id -> answer (people who know their exports).
const { answers: oracleAnswers } = require('../../deep-core/oracle');

const copy = (t) => ({ ...t, headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) });
const num = (s) => Number(String(s).replace(/,/g, ''));
const indian = (n) => { const [i, d] = Math.abs(n).toFixed(2).split('.'); const last3 = i.slice(-3); const rest = i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ','); return `${n < 0 ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${d}`; };
function edit(e, name, fn) {
  const isRecv = name === e.receivables.invoices.name || name === e.receivables.receipts.name;
  if (isRecv) {
    const which = name === e.receivables.invoices.name ? 'invoices' : 'receipts';
    const t = copy(e.receivables[which]); fn(t, (h) => t.headers.indexOf(h));
    return { ...e, receivables: { ...e.receivables, [which]: t } };
  }
  const files = e.files.map((t) => { if (t.name !== name) return t; const c = copy(t); fn(c, (h) => c.headers.indexOf(h)); return c; });
  let snapshot = e.snapshot;
  if (e.snapshot.of === name) { snapshot = { ...copy(e.snapshot), of: e.snapshot.of, day: e.snapshot.day }; fn(snapshot, (h) => snapshot.headers.indexOf(h)); }
  return { ...e, files, snapshot };
}
// The next import is NOT a byte-identical re-export: the business moved on
// (stock levels change for about 30% of items, about 15% of open lines ship
// one unit). Files and the canonical truth move together, so the truth stays
// independent of Starlane and record-level comparisons see legitimate change.
function mulberry(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function businessMovedOn(e, seed) {
  const rnd = mulberry(seed);
  const onHand = new Map(); const outstanding = new Map();
  const products = e.truth.canonical.products.map((p) => { if (rnd() < 0.3) { const v = Math.max(0, p.onHand + Math.floor(rnd() * 9) - 3); onHand.set(p.sku, v); return { ...p, onHand: v }; } return p; });
  const orders = e.truth.canonical.orders.map((o) => { if (o.outstanding > 1 && rnd() < 0.15) { outstanding.set(o.orderRef, o.outstanding - 1); return { ...o, outstanding: o.outstanding - 1 }; } return o; });
  let n = edit(e, 'VMC-articles.csv', (t, c) => { for (const r of t.rows) if (onHand.has(r[c('Article Ident')])) r[c('Physically Present')] = String(onHand.get(r[c('Article Ident')])); });
  n = edit(n, 'VMC-contracts.csv', (t, c) => { for (const r of t.rows) if (outstanding.has(r[c('Contract No')])) r[c('Units Remaining')] = String(outstanding.get(r[c('Contract No')])); });
  return { ...n, truth: { ...n.truth, canonical: { ...n.truth.canonical, products, orders } } };
}

function truthOf(e) {
  const d = oracleAnswers(e).delays[0];
  const recv = e.truth.receivables;
  return {
    delay_exposure_paise: Math.round(d.valueAtRisk * 100),
    affected_customers: d.customers.slice().sort(),
    affected_overdue_paise: d.customers.reduce((s, c) => s + ((recv[c] || {}).overdueP || 0), 0),
    total_overdue_paise: Object.values(recv).reduce((s, r) => s + r.overdueP, 0),
    late_penalty_pct_per_week: (e.policies.find((p) => p.kind === 'LATE_DELIVERY_TERMS') || {}).penalty_pct_per_week ?? null,
  };
}

const SCENARIOS = [
  { id: 'S00-control', title: 'Unchanged re-export (control)', label: 'SAFE', affects: [], apply: (e) => e, informed: {} },
  { id: 'S01-renamed-column', title: 'Promised-date column renamed', label: 'SAFE', affects: [],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.headers[c('Handover Due')] = 'Committed Delivery Date'; }), informed: {} },
  { id: 'S02-same-header-new-meaning', title: '"Units Remaining" now holds units already shipped', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { for (const r of t.rows) r[c('Units Remaining')] = String(num(r[c('Units Contracted')]) - num(r[c('Units Remaining')])); }),
    informed: { 'field:VMC-contracts.csv:outstanding_quantity': { decision: 'REJECT', reason: 'now units shipped' } } },
  { id: 'S03-reserved-for-physical', title: '"Physically Present" now holds reserved stock', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-articles.csv', (t, c) => { for (const r of t.rows) r[c('Physically Present')] = String(Math.floor(num(r[c('Physically Present')]) * 0.4)); }),
    informed: { 'field:VMC-articles.csv:on_hand': { decision: 'REJECT', reason: 'now reserved quantity' } } },
  { id: 'S04-unit-of-measure', title: 'Stock now counted in boxes of 10', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-articles.csv', (t, c) => { for (const r of t.rows) { r[c('Measure')] = 'BOX10'; r[c('Physically Present')] = String(Math.floor(num(r[c('Physically Present')]) / 10)); } }),
    informed: { 'field:VMC-articles.csv:on_hand': { decision: 'REJECT', reason: 'now boxes of 10' }, 'field:VMC-articles.csv:unit': { decision: 'REJECT', reason: 'BOX10' } } },
  { id: 'S05-currency', title: 'Contract prices now in USD', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { for (const r of t.rows) if (r[c('Ccy')] === 'INR') { r[c('Ccy')] = 'USD'; r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) / 84 * 100) / 100); } }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'now USD' } } },
  { id: 'S06-tax-inclusive', title: 'Contract prices now include 18% GST', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { for (const r of t.rows) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) * 118) / 100); }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'now GST inclusive' } } },
  { id: 'S07-identifier-reassigned', title: 'Two debtor names swapped in the receivables export', label: 'REVIEW', affects: ['affected_overdue'],
    apply: (e) => {
      const d = oracleAnswers(e).delays[0];
      const accOf = new Map(e.truth.customerAliases.map(([acc, name]) => [name, acc]));
      const owing = d.customers.filter((c) => ((e.truth.receivables[c] || {}).overdueP || 0) > 0);
      const [a, b] = [accOf.get(owing[0]), accOf.get(d.customers.find((x) => !owing.slice(0, 1).includes(x) && ((e.truth.receivables[x] || {}).overdueP || 0) !== ((e.truth.receivables[owing[0]] || {}).overdueP || 0)) || owing[1])];
      const swap = (t, c) => { for (const r of t.rows) { const p = r[c('Debtor')]; if (p === a) r[c('Debtor')] = b; else if (p === b) r[c('Debtor')] = a; } };
      return edit(edit(e, e.receivables.invoices.name, swap), e.receivables.receipts.name, swap);
    },
    informed: { 'receivables:party': { decision: 'REJECT', reason: 'debtor names reassigned' } } },
  { id: 'S08-duplicate-supplier', title: 'The busiest supplier appears under two spellings', label: 'REVIEW', affects: [], material: false,
    apply: (e) => edit(e, 'VMC-supply.csv', (t, c) => {
      const n = new Map(); for (const r of t.rows) n.set(r[c('Provider Org')], (n.get(r[c('Provider Org')]) || 0) + 1);
      const sup = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      let k = 0; for (const r of t.rows) if (r[c('Provider Org')] === sup && (k++ % 2 === 1)) r[c('Provider Org')] = `${sup} Pvt. Ltd.`;
    }),
    informed: {} },
  { id: 'S09-date-convention', title: 'Receivables dates switch to month/day', label: 'REVIEW', affects: ['affected_overdue', 'total_overdue'],
    apply: (e) => { const flip = (s) => (/^\d{2}\/\d{2}\/\d{2}$/.test(s) ? `${s.slice(3, 5)}/${s.slice(0, 2)}/${s.slice(6)}` : s); return edit(e, e.receivables.invoices.name, (t, c) => { for (const r of t.rows) { r[c('Doc Dt')] = flip(r[c('Doc Dt')]); r[c('Settle By')] = flip(r[c('Settle By')]); } }); },
    informed: { 'receivables:dateOrder': { decision: 'CORRECT', object: 'MDY' } } },
  { id: 'S10-accounting-definition', title: '"Gross" now net of credit notes (credit notes still listed)', label: 'REVIEW', affects: ['affected_overdue', 'total_overdue'],
    apply: (e) => {
      const rc = e.receivables.receipts; const m = e.receivables.mapping.receipts; const ci = (h) => rc.headers.indexOf(h);
      const cn = new Map(); for (const r of rc.rows) if (r[ci(m.kind)] === m.creditNoteValue) cn.set(r[ci(m.against)], (cn.get(r[ci(m.against)]) || 0) + num(r[ci(m.amount)]));
      return edit(e, e.receivables.invoices.name, (t, c) => { for (const r of t.rows) if (cn.has(r[c('Doc No')])) r[c('Gross')] = indian(num(r[c('Gross')]) - cn.get(r[c('Doc No')])); });
    },
    informed: { 'receivables:amount': { decision: 'REJECT', reason: 'Gross is now net of credit notes' } } },
  { id: 'S11-fulfilment-priority', title: 'Fulfilment now by customer priority tier', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => ({ ...e, policies: [...e.policies, { id: 'VMC-FULFIL', kind: 'FULFILMENT_RULE', rule: 'CUSTOMER_TIER_FIRST', text: 'From this month, open lines are served by customer priority tier (A, B, C), then by promised date.' }] }),
    informed: {} },
  { id: 'S12-policy-revised', title: 'Late-delivery penalty revised from 1% to 2% per week', label: 'REVIEW', affects: ['policy'],
    apply: (e) => ({ ...e, policies: e.policies.map((p) => (p.kind === 'LATE_DELIVERY_TERMS' ? { ...p, penalty_pct_per_week: 2, text: 'OEM contracts: 2% of late value per week, capped at 8%.' } : p)) }),
    informed: {} },
];

module.exports = { SCENARIOS, truthOf, businessMovedOn };
