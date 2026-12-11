// Prometheus II: organisational change, record-level authorisation, cache
// isolation. Synthetic Veyra data (development seed 777, not the held-out set).
// Every expected number comes from the independent oracle or plain arithmetic
// on the generator's records, never from the code under test.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { fromVeyra } = require('./datasets');
const { createRevisions, change } = require('./revisions');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');
const { answers } = require('../../bench/deep-core/oracle');

const { spec, enterprise: e } = fromVeyra(1000, 777, 'tenant_veyra');
const FULL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ei-change-'));
const revFile = path.join(dir, 'revoked.json');
fs.writeFileSync(revFile, '[]');
const gateFor = (agent, scopes = FULL, extra = {}) => createGate({ principal: { agent_id: agent, tenant_id: 'tenant_veyra', scopes, ...extra }, revocationFile: revFile });
const R = createRevisions(spec);
const K = createKernel(R, gateFor('agent:planner'));
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.result; };
const delayEx = (k = K) => ok(k.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] })).exceptions[0];
const oracleWith = (mut) => { const c = JSON.parse(JSON.stringify(e.truth.canonical)); mut(c); return answers({ ...e, snapshotDay: mut.day || e.snapshotDay, truth: { ...e.truth, canonical: c } }); };
const P = e.truth.planted.delay;
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };

// Baseline
const ex0 = delayEx();
const exp0 = ok(K.call('enterprise_assess_exposure', { exception_id: ex0.id }));
check('baseline exposure equals the oracle', () => assert.equal(exp0.exposure.value, e.truth.oracle.delays[0].valueAtRisk));
ok(K.call('enterprise_compare_interventions', { exception_id: ex0.id })); // fills the comparison cache

// 1. Supplier delay grows: a newer supply export moves the PO a further 6 days.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmt = (d) => { const [y, m, dd] = d.split('-'); return `${dd} ${MON[+m - 1]} ${y.slice(2)}`; };
const add = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10);
const after0 = e.truth.canonical.purchaseLinesAfter.find((l) => l.poRef === P.poRef);
const day2 = add(e.snapshotDay, 1);
R.revise((s) => change.supplyExport(s, day2, { match: (r, c) => r[c('Supply Agreement')] === P.poRef, edit: (r, c) => { r[c('Arrival Due')] = fmt(add(after0.expected, 6)); return r; } }), `${P.poRef} moved a further 6 days`);
const o1 = oracleWith(Object.assign((c) => { c.purchaseLinesAfter.find((l) => l.poRef === P.poRef).expected = add(after0.expected, 6); }, { day: day2 }));
check('1 delay: the old exception id is STALE, not answered', () => { const r = K.call('enterprise_assess_exposure', { exception_id: ex0.id }); assert.equal(r.ok, false); assert.equal(r.error.code, 'STALE'); assert.match(r.error.detail.changed, /further 6 days/); });
check('1 delay: cached comparison is not served for the old id', () => { const r = K.call('enterprise_compare_interventions', { exception_id: ex0.id }); assert.equal(r.error.code, 'STALE'); });
const ex1 = delayEx();
const exp1 = ok(K.call('enterprise_assess_exposure', { exception_id: ex1.id }));
check('1 delay: new exposure equals the oracle for the new date', () => { assert.equal(exp1.exposure.value, o1.delays[0].valueAtRisk); assert.equal(exp1.as_of, day2); assert.notEqual(exp1.workspace_digest, exp0.workspace_digest); });

let movedRef = null; let movedLater = null;
// 4. Commitment change: one at-risk customer agrees to a later date.
const exNow = delayEx();
const lines4 = exNow ? ok(K.call('enterprise_assess_exposure', { exception_id: exNow.id })).lines : [];
if (lines4.length) {
  const moved = lines4[0];
  const later = add(after0.expected, 30);
  R.revise((s) => change.table(s, 'VMC-contracts.csv', (r, c) => r[c('Contract No')] === moved.order_ref, (r, c) => { r[c('Handover Due')] = later.replace(/-/g, '/'); return r; }), `${moved.order_ref} re-promised for ${later}`);
  const o4 = oracleWith(Object.assign((c) => { c.purchaseLinesAfter.find((x) => x.poRef === P.poRef).expected = add(after0.expected, 6); c.orders.find((o) => o.orderRef === moved.order_ref).promised = later; }, { day: day2 }));
  movedRef = moved.order_ref; movedLater = later;
  check('4 commitment change: the re-promised line leaves the exposure; total equals the oracle', () => {
    const ex = delayEx();
    const x = ex ? ok(K.call('enterprise_assess_exposure', { exception_id: ex.id })) : { lines: [], exposure: { value: 0 } };
    assert.ok(!x.lines.some((l) => l.order_ref === moved.order_ref));
    assert.equal(x.exposure.value, o4.delays[0] ? o4.delays[0].valueAtRisk : 0);
  });
} else throw new Error('setup: no line at risk to re-promise');

// 2. Partial receipt: 20 of 80 encoders arrive now (stock +20, Units In 20).
const day3 = add(day2, 1);
R.revise((s) => change.supplyExport(change.table(s, 'VMC-articles.csv', (r, c) => r[c('Article Ident')] === P.sku, (r, c) => { r[c('Physically Present')] = String(Number(r[c('Physically Present')]) + 20); return r; }), day3, { match: (r, c) => r[c('Supply Agreement')] === P.poRef, edit: (r, c) => { r[c('Units In')] = '20'; return r; } }), '20 of 80 encoders received');
const o2 = oracleWith(Object.assign((c) => { c.products.find((p) => p.sku === P.sku).onHand += 20; const l = c.purchaseLinesAfter.find((x) => x.poRef === P.poRef); l.expected = add(after0.expected, 6); l.received = 20; c.orders.find((o) => o.orderRef === movedRef).promised = movedLater; }, { day: day3 }));
check('2 partial receipt: exposure follows the oracle (or the exception disappears when nothing is late)', () => {
  const ex = delayEx();
  if (!o2.delays.length || !o2.delays[0].atRisk.length) assert.equal(ex, undefined);
  else assert.equal(ok(K.call('enterprise_assess_exposure', { exception_id: ex.id })).exposure.value, o2.delays[0].valueAtRisk);
  assert.equal(K.call('enterprise_assess_exposure', { exception_id: ex1.id }).error.code, 'STALE');
  console.log(`   (oracle after receipt: ${o2.delays.length ? o2.delays[0].atRisk.length : 0} line(s) at risk)`);
});

// 3. Invoice correction: accounts re-export without the wrong duplicate of the conflicting bill.
const bill = e.truth.planted.conflictingInvoice;
const conflictedParty = e.receivables.invoices.rows.find((r) => r[0] === bill)[1];
const issues = () => ok(K.call('enterprise_list_data_issues', {})).issues;
check('3 before correction: the conflicting bill is reported and excluded', () => assert.ok(issues().some((i) => i.kind === 'CONFLICTING_BILL' && i.bill === bill)));
const rowsFixed = e.receivables.invoices.rows.filter((r, i, all) => !(r[0] === bill && all.findIndex((x) => x[0] === bill) !== i));
R.revise((s) => change.receivables(s, 'invoices', rowsFixed), `accounts corrected ${bill}`);
check('3 after correction: the bill counts again, exactly once', () => {
  assert.ok(!issues().some((i) => i.kind === 'CONFLICTING_BILL'));
  const fixed = rowsFixed.find((r) => r[0] === bill);
  const paid = e.receivables.receipts.rows.filter((r) => r[3] === bill).reduce((x, r) => x + Math.round(Number(r[5].replace(/,/g, '')) * 100), 0);
  const want = Math.round(Number(fixed[4].replace(/,/g, '')) * 100) - paid;
  const before = R.current().receivables.exact.byParty.get(conflictedParty);
  const bills = before.bills.filter((b) => b.bill === bill);
  assert.equal(bills.length, 1); assert.equal(Number(bills[0].outstanding), want);
});

// 6. Entity correction: a re-export spells one debtor differently; a person links it.
const target = e.truth.customerAliases[0];
const w = target[0].split(' '); w[1] = `${w[1].slice(0, 3)}.`; const odd = w.join(' '); // e.g. PUNE PAC. MACHINES PRIVATE LIMITED
const misspelt = R.spec().receivables.invoices.rows.map((r) => (r[1] === target[0] && r[0] !== bill ? [r[0], odd, ...r.slice(2)] : r));
const recvOf = () => { const w = R.current(); return [...w.receivables.exact.byParty.values()].filter((p) => (w.partyToCustomer.get(require('../domain/ingestion/entityResolution').normalizeName(p.party)) || {}).label === target[1]).reduce((x, p) => x + p.outstanding, 0n); };
const full = recvOf();
R.revise((s) => change.receivables(s, 'invoices', misspelt), 'accounts export with a different debtor spelling');
check('6 before the link: the oddly spelt debtor is NOT merged on similarity', () => { assert.ok(R.current().partyToCustomer.get(require('../domain/ingestion/entityResolution').normalizeName(odd)) === undefined); assert.ok(recvOf() < full || full === 0n); const hasReceipts = e.receivables.receipts.rows.some((r) => r[2] === target[0] && r[3] !== bill); if (hasReceipts) assert.ok(ok(K.call('enterprise_list_data_issues', { kinds: ['UNAPPLIED_RECEIPT'] })).issues.some((i) => i.party === target[0])); });
R.revise((s) => change.link(s, odd, target[1], 'finance@veyra (synthetic)'), `person linked "${odd}" to ${target[1]}`);
check('6 after the link: receivables join with basis CONFIRMED_BY_PERSON', () => { const m = R.current().partyToCustomer.get(require('../domain/ingestion/entityResolution').normalizeName(odd)); assert.equal(m.label, target[1]); assert.equal(m.basis, 'CONFIRMED_BY_PERSON'); assert.equal(recvOf(), full); });

// 5. Revocation: a revoked agent cannot read anything, cached or not.
const exR = delayEx();
if (exR) ok(K.call('enterprise_compare_interventions', { exception_id: exR.id }));
fs.writeFileSync(revFile, JSON.stringify(['agent:planner']));
check('5 revoked: every tool refuses, including a cached comparison', () => {
  for (const [t, a] of [['enterprise_describe', {}], ['enterprise_detect_exceptions', {}], ...(exR ? [['enterprise_compare_interventions', { exception_id: exR.id }]] : [])]) assert.equal(K.call(t, a).error.code, 'REVOKED');
});
fs.writeFileSync(revFile, '[]');

// Record-level authorisation (Region Desk) on the baseline data.
const B = createRevisions(spec);
const full0 = createKernel(B, gateFor('agent:all'));
const exB = delayEx(full0);
const allLines = ok(full0.call('enterprise_assess_exposure', { exception_id: exB.id })).lines;
const desks = e.truth.deskOf;
const desk = desks[allLines[0].order_ref];
const north = createKernel(B, gateFor('agent:desk', FULL, { record_scope: { attribute: 'Region Desk', values: [desk] } }));
const mine = allLines.filter((l) => desks[l.order_ref] === desk);
check('record scope: exposure covers only own-desk lines, and says so', () => {
  const x = ok(north.call('enterprise_assess_exposure', { exception_id: exB.id }));
  assert.deepEqual(x.lines.map((l) => l.order_ref).sort(), mine.map((l) => l.order_ref).sort());
  assert.equal(x.exposure.value_text, (mine.reduce((s, l) => s + Math.round(l.value * 100), 0) / 100).toFixed(2));
  assert.match(x.scope, /RESTRICTED/);
});
check('record scope: no company-wide count leaks through the exception title', () => {
  const t = ok(north.call('enterprise_detect_exceptions', {})).exceptions.find((x) => x.id === exB.id);
  assert.equal(t.orders_affected, mine.length); assert.doesNotMatch(JSON.stringify(t), new RegExp(`${allLines.length} customer order`));
});
const other = allLines.find((l) => desks[l.order_ref] !== desk);
check('record scope: another desk\'s order, customer and source row behave as absent', () => {
  const s = ok(north.call('enterprise_search', { query: other.order_ref }));
  assert.equal(s.results.length, 0);
  assert.equal(north.call('enterprise_get_evidence', { refs: [other.evidence] }).error.code, 'NOT_FOUND');
  const c = ok(north.call('enterprise_query', { entity: 'order_line', measure: 'count', filters: [{ field: 'customer', op: 'eq', value: typeof other.customer === 'string' ? other.customer : 'x' }] }));
  assert.equal(c.rows[0].count, 0);
});
check('record scope: whole-company decisions are refused', () => {
  assert.equal(north.call('enterprise_compare_interventions', { exception_id: exB.id }).error.code, 'FORBIDDEN');
  assert.equal(north.call('enterprise_prepare_decision', { exception_id: exB.id }).error.code, 'FORBIDDEN');
});
check('record scope: receivables totals cover own-desk customers only', () => {
  const all = ok(full0.call('enterprise_query', { entity: 'invoice', measure: 'sum_outstanding' })).rows[0];
  const own = ok(north.call('enterprise_query', { entity: 'invoice', measure: 'sum_outstanding' })).rows[0];
  assert.ok(own.count > 0 && own.count < all.count);
});

// Cache isolation: a comparison cached for a full-scope agent is redacted for a no-costs agent.
const noCost = createKernel(B, gateFor('agent:sales', ['enterprise:read', 'sales:values', 'decisions:prepare']));
ok(full0.call('enterprise_compare_interventions', { exception_id: exB.id }));
check('cache isolation: the cached comparison is not released without purchasing:costs', () => {
  const r = noCost.call('enterprise_compare_interventions', { exception_id: exB.id });
  assert.equal(r.ok, false); assert.equal(r.error.code, 'FORBIDDEN');
});
check('history: every revision is recorded with what changed', () => assert.ok(R.history().length >= 6 && R.history().every((h) => h.note && h.digest)));

console.log(`\nprometheus change + record scope: ${n} checks passed`);
