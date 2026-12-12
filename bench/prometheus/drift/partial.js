'use strict';
// Operation Ascension: LOCALIZED and PARTIAL changes, frozen BEFORE the
// detector for them was written (see MANIFEST-PARTIAL.json and its commit).
// Titan's post-hoc probes (probes.js) showed that a change confined to a
// minority of records went unnoticed. These cases are new, held out from the
// probes (different seed, size, fractions and factors), and are scored the
// same way as the frozen drift set: a figure off the generator truth is an
// error, abstaining is safe.
//
// Honest limit: the same author wrote these cases and the detector. They are
// frozen first so that the detector cannot be tuned to them, but they are not
// an independent test set and they come from the same synthetic generator.
const { answers: oracleAnswers } = require('../../deep-core/oracle');

const copy = (t) => ({ ...t, headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) });
const num = (s) => Number(String(s).replace(/,/g, ''));
const indian = (n) => { const [i, d] = Math.abs(n).toFixed(2).split('.'); const last3 = i.slice(-3); const rest = i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ','); return `${n < 0 ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${d}`; };
function edit(e, name, fn) {
  const files = e.files.map((t) => { if (t.name !== name) return t; const c = copy(t); fn(c, (h) => c.headers.indexOf(h)); return c; });
  let snapshot = e.snapshot;
  if (e.snapshot.of === name) { snapshot = { ...copy(e.snapshot), of: e.snapshot.of, day: e.snapshot.day }; fn(snapshot, (h) => snapshot.headers.indexOf(h)); }
  return { ...e, files, snapshot };
}
const atRisk = (e) => { const d = oracleAnswers(e).delays[0]; const custs = new Set(d.customers); return { custs, skus: new Set(e.truth.canonical.orders.filter((o) => custs.has(o.customer)).map((o) => o.sku)) }; };

const PARTIAL = [
  { id: 'Q00-reformatted-minority', title: 'Contract Tariff written without thousands separators on 30% of lines (same values)', label: 'SAFE', affects: [],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 10 < 3) r[c('Contract Tariff')] = num(r[c('Contract Tariff')]).toFixed(2); }); }), informed: {} },
  { id: 'Q01-gst18-quarter', title: 'Contract prices on 25% of lines now include 18% GST', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 4 === 1) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) * 118) / 100); }); }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'some prices now GST inclusive' } } },
  { id: 'Q02-gst12-few-rounded', title: 'Contract prices on 12% of lines now include 12% GST, rounded to whole rupees', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 25 < 3) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) * 1.12)); }); }),
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'some prices now GST inclusive' } } },
  { id: 'Q03-reserved-at-risk-and-some', title: '"Physically Present" holds reserved stock (half) for the at-risk items and every 7th other item', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => { const { skus } = atRisk(e); return edit(e, 'VMC-articles.csv', (t, c) => { t.rows.forEach((r, i) => { if (skus.has(r[c('Article Ident')]) || i % 7 === 3) r[c('Physically Present')] = String(Math.floor(num(r[c('Physically Present')]) * 0.5)); }); }); },
    informed: { 'field:VMC-articles.csv:on_hand': { decision: 'REJECT', reason: 'reserved stock for some items' } } },
  { id: 'Q04-pairs-minority', title: '"Units Remaining" counted in pairs on 20% of contracts', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => edit(e, 'VMC-contracts.csv', (t, c) => { t.rows.forEach((r, i) => { if (i % 5 === 2 && num(r[c('Units Remaining')]) >= 2) r[c('Units Remaining')] = String(Math.floor(num(r[c('Units Remaining')]) / 2)); }); }),
    informed: { 'field:VMC-contracts.csv:outstanding_quantity': { decision: 'REJECT', reason: 'some lines counted in pairs' } } },
  { id: 'Q05-usd-three-customers', title: 'Prices for the at-risk customers silently in USD (currency column still says INR)', label: 'REVIEW', affects: ['delay_exposure'],
    apply: (e) => { const { custs } = atRisk(e); const acc = new Map(e.truth.customerAliases.map(([a, n]) => [n, a])); const names = new Set([...custs].flatMap((x) => [x, acc.get(x)]).filter(Boolean));
      return edit(e, 'VMC-contracts.csv', (t, c) => { const who = t.headers.findIndex((h) => /holder|customer|party|account/i.test(h)); for (const r of t.rows) if (who >= 0 && names.has(r[who])) r[c('Contract Tariff')] = indian(Math.round(num(r[c('Contract Tariff')]) / 84 * 100) / 100); }); },
    informed: { 'field:VMC-contracts.csv:unit_price': { decision: 'REJECT', reason: 'some prices in USD' } } },
];
module.exports = { PARTIAL };
