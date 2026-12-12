'use strict';
// Project Titan: LIMIT PROBES. Written AFTER the frozen benchmark was run,
// to find where validated reuse (C) breaks. These are not held-out cases and
// are not part of the frozen manifest; results are reported separately as
// known limitations, never folded into the benchmark score.
const { SCENARIOS } = require('./scenarios');
const { answers: oracleAnswers } = require('../../deep-core/oracle');

const num = (s) => Number(String(s).replace(/,/g, ''));
const indian = (n) => { const [i, d] = Math.abs(n).toFixed(2).split('.'); const last3 = i.slice(-3); const rest = i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ','); return `${n < 0 ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${d}`; };
const copy = (t) => ({ ...t, headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) });
function edit(e, name, fn) {
  const files = e.files.map((t) => { if (t.name !== name) return t; const c = copy(t); fn(c, (h) => c.headers.indexOf(h)); return c; });
  let snapshot = e.snapshot;
  if (e.snapshot.of === name) { snapshot = { ...copy(e.snapshot), of: e.snapshot.of, day: e.snapshot.day }; fn(snapshot, (h) => snapshot.headers.indexOf(h)); }
  return { ...e, files, snapshot };
}
// Items that drive the delay exposure (the products on the at-risk order lines).
function atRiskSkus(e) {
  const d = oracleAnswers(e).delays[0];
  const custs = new Set(d.customers);
  return new Set(e.truth.canonical.orders.filter((o) => custs.has(o.customer)).map((o) => o.sku));
}

const PROBES = [
  { id: 'P1-partial-meaning-change', title: '"Physically Present" holds reserved stock for at-risk items only (a minority of records)', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => { const s = atRiskSkus(e); return edit(e, 'VMC-articles.csv', (t, c) => { for (const r of t.rows) if (s.has(r[c('Article Ident')])) r[c('Physically Present')] = String(Math.floor(num(r[c('Physically Present')]) * 0.4)); }); },
    informed: { 'field:VMC-articles.csv:on_hand': { decision: 'REJECT', reason: 'reserved for some items' } } },
  { id: 'P2-no-continuing-records', title: 'Every article re-coded AND "Physically Present" now holds reserved stock', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-articles.csv', (t, c) => { for (const r of t.rows) { r[c('Article Ident')] = `N-${r[c('Article Ident')]}`; r[c('Physically Present')] = String(Math.floor(num(r[c('Physically Present')]) * 0.4)); } }),
    informed: { 'field:VMC-articles.csv:on_hand': { decision: 'REJECT', reason: 'reserved' } } },
  { id: 'P3-small-uniform-factor', title: 'Contract prices on 40% of lines now include 5% GST', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 5 < 2) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) * 105) / 100); }); }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'some prices GST inclusive' } } },
  { id: 'P4-small-factor-same-format', title: 'Contract prices on 40% of lines now include 5% GST, rounded to whole rupees (same format as before)', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 5 < 2) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) * 1.05)); }); }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'some prices GST inclusive' } } },
];
module.exports = { PROBES, SCENARIOS };
