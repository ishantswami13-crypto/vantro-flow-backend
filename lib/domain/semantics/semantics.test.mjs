// Pure tests for Project Deep Core (no database, no network, no model).
// Run: node lib/domain/semantics/semantics.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../../..');
const { discover } = require('./discover.js');
const M = require('./model.js');
const { allTerms, norm } = require('./lexicon.js');
const { run } = require('./pipeline.js');
const { compareInterventions } = require('../decisions/interventions.js');
const L = require('../decisions/decisionLedger.js');
const A = require('../decisions/preparedAction.js');
const { readLedgerFile } = require('../decisions/ledgerImport.js');
const { generateEnterprise, suite, VOCAB } = require(path.join(root, 'bench/deep-core/generator.js'));
const { answers: oracle } = require(path.join(root, 'bench/deep-core/oracle.js'));
const { truthSteward } = require(path.join(root, 'bench/deep-core/steward.js'));

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${name}`); }

const T = 'tenant_a';
const people = {
  steward: { id: 'steward', tenantId: T, roles: ['data_steward'] },
  maker: { id: 'ops', tenantId: T, roles: ['operations'] },
  checker: { id: 'owner', tenantId: T, roles: ['owner'] },
};

function meridian() {
  const dir = path.join(root, 'bench/deep-core/datasets/meridian');
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const read = (f) => { const r = readLedgerFile(fs.readFileSync(path.join(dir, f)), path.basename(f)); return { headers: r.headers, rows: r.rows }; };
  const tables = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => ({ name: f, ...read(f) }));
  const later = read(man.snapshot.file);
  return { man, tables, snapshot: { of: man.snapshot.of, day: man.snapshot.day, ...later } };
}

check('no held-out header word or ERP code is in the lexicon (benchmark leakage)', () => {
  const lex = allTerms();
  for (const kind of Object.values(VOCAB)) for (const v of Object.values(kind)) for (const t of [...v.heldout, v.coded]) assert.ok(!lex.has(norm(t)), `held-out term "${t}" leaked into the lexicon`);
});

check('discovery code holds no held-out word, code or industry', () => {
  const src = ['discover.js', 'lexicon.js', 'profile.js', 'model.js', 'materialize.js', 'pipeline.js'].map((f) => fs.readFileSync(path.join(here, f), 'utf8')).join('\n').toLowerCase();
  for (const kind of Object.values(VOCAB)) for (const v of Object.values(kind)) for (const t of [...v.heldout, v.coded]) assert.ok(!src.includes(`'${t.toLowerCase()}'`) && !src.includes(`"${t.toLowerCase()}"`), `"${t}" appears in discovery code`);
  for (const ind of ['electronics_assembly', 'fmcg_distribution', 'auto_components']) assert.ok(!src.includes(ind));
});

check('generator is deterministic: same seed, same files', () => {
  const a = generateEnterprise({ seed: 77, industry: 'pumps', headerStyle: 'opaque' });
  const b = generateEnterprise({ seed: 77, industry: 'pumps', headerStyle: 'opaque' });
  assert.deepEqual(a.files, b.files);
  assert.deepEqual(a.snapshots, b.snapshots);
});

check('Meridian (Allzone demo files): roles and references found, only two questions', () => {
  const { tables } = meridian();
  const d = discover(tables, { asOfDay: '2026-11-23' });
  const roles = Object.fromEntries(d.tables.map((t) => [t.name, t.role]));
  assert.deepEqual(roles, { '1-meridian-item-master.csv': 'products', '2-meridian-kit-bom.csv': 'components', '3-meridian-open-purchase-orders.csv': 'purchase_lines', '4-meridian-open-sales-orders.csv': 'orders' });
  const bom = d.tables[1].fields;
  assert.equal(bom.finished_sku.header, 'Kit SKU');
  assert.equal(bom.component_sku.header, 'Part SKU');
  // Regression: a column of line numbers (all 1) must never be read as a quantity.
  for (const t of d.tables) for (const f of Object.values(t.fields)) assert.notEqual(f.header === 'Ln' && f.status === 'ACCEPTED' && /quantity/.test(f.field), true, `${t.name}: Ln accepted as ${f.field}`);
  const qs = M.questions(M.createModel(d, { tenantId: T }));
  assert.equal(qs.length, 2, qs.map((q) => q.text).join(' | '));
});

check('Meridian end to end: PO-A1 slip puts SO-102 and SO-103 at risk, 2,62,575 (the hand-worked figure)', () => {
  const { man, tables, snapshot } = meridian();
  const res = run({ tenantId: T, tables, snapshot, asOfDay: man.asOfDay, people, answerQuestion: (q) => man.answers[q.assertionId] || null, assumptions: man.assumptions });
  assert.equal(res.ok, true, res.reason);
  const top = res.findings[0];
  assert.equal(top.type, 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  assert.deepEqual(top.affected.orders.slice().sort(), ['SO-102', 'SO-103']);
  assert.equal(top.money.amount, 262575);
  assert.deepEqual(top.affected.alreadyLateNotCounted, ['SO-106']);
  assert.ok(top.evidence.every((e) => e.file && e.row), 'every evidence item names a file and row');
  assert.equal(L.verify(res.ledger).ok, true);
  assert.equal(res.verdict.verdict, 'MATCHED');
});

check('dev suite: no field is ACCEPTED with the wrong meaning', () => {
  for (const e of suite().dev) {
    const d = discover(e.files, { asOfDay: e.snapshotDay });
    for (const t of d.tables) for (const f of Object.values(t.fields)) {
      if (f.status !== 'ACCEPTED' || !f.header) continue;
      assert.equal(e.truth.columns[t.name][f.header], f.field, `${e.id} ${t.name}: "${f.header}" accepted as ${f.field}`);
    }
  }
});

check('planner and the independent oracle agree on a generated enterprise', () => {
  const e = generateEnterprise({ seed: 31, industry: 'pumps', headerStyle: 'opaque' });
  const res = run({ tenantId: T, tables: e.files, snapshot: e.snapshots[0], asOfDay: e.asOfDay, people, answerQuestion: truthSteward(e) });
  assert.equal(res.ok, true, res.reason);
  const o = oracle(e);
  const got = res.findings.filter((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY').flatMap((f) => f.affected.orders).sort();
  assert.deepEqual(got, o.delays.flatMap((x) => x.atRisk).sort());
});

check('model: corrections are versioned, history is kept, asOf answers the past', () => {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const clock = () => new Date((t += 1000));
  const e = generateEnterprise({ seed: 13, industry: 'pumps', headerStyle: 'opaque' });
  const m = M.createModel(discover(e.files, { asOfDay: e.snapshotDay }), { tenantId: T, clock });
  const q = M.questions(m)[0];
  const before = new Date(t).toISOString();
  const alt = q.alternatives[0] || 'F99';
  M.answer(m, q.assertionId, { decision: 'CORRECT', object: alt, reason: 'test' }, people.steward);
  const h = M.history(m, q.assertionId);
  assert.equal(h.length, 2);
  assert.equal(h[1].status, 'CORRECTED');
  assert.equal(h[1].actor.id, 'steward');
  assert.equal(M.current(m, { atIso: before }).get(q.assertionId).version, 1);
});

check('model: tenant isolation, permission to correct, money evidence redacted', () => {
  const e = generateEnterprise({ seed: 13, industry: 'pumps', headerStyle: 'dev' });
  const m = M.createModel(discover(e.files, { asOfDay: e.snapshotDay }), { tenantId: T });
  const id = [...M.current(m).keys()][0];
  assert.throws(() => M.view(m, { id: 'x', tenantId: 'other', roles: ['owner'] }), /another tenant/);
  assert.throws(() => M.answer(m, id, { decision: 'CONFIRM' }, { id: 'v', tenantId: T, roles: ['viewer'] }), /Only an owner or data steward/);
  const ops = M.view(m, { id: 'o', tenantId: T, roles: ['operations'] });
  const price = ops.find((a) => a.predicate === 'columnMeaning' && a.subject.field === 'unit_price');
  assert.ok(price.evidence.every((x) => x.text.startsWith('[redacted')));
  const fin = M.view(m, { id: 'f', tenantId: T, roles: ['finance'] });
  assert.ok(!fin.find((a) => a.id === price.id).evidence[0].text.startsWith('[redacted'));
});

check('strict import is blocked while a money or date field is unconfirmed', () => {
  const e = generateEnterprise({ seed: 13, industry: 'pumps', headerStyle: 'opaque' });
  const m = M.createModel(discover(e.files, { asOfDay: e.snapshotDay }), { tenantId: T });
  const ordersFile = Object.keys(e.truth.tableRoles).find((k) => e.truth.tableRoles[k] === 'orders');
  const id = `field:${ordersFile}:unit_price`;
  const cur = M.current(m).get(id);
  // Force the price back to unconfirmed and check it blocks.
  m.log.push({ ...cur, version: cur.version + 1, status: 'NEEDS_CONFIRMATION' });
  const r = M.toImportMapping(m, ordersFile, { strict: true });
  assert.equal(r.ok, false);
  assert.ok(r.blockedBy.includes(id));
  assert.equal(M.toImportMapping(m, ordersFile, { strict: false }).mapping.unit_price, cur.object);
});

check('ledger: tamper detected, corrections append, nothing shared without authorisation', () => {
  const led = L.createLedger({ tenantId: T, decisionId: 'd1' });
  L.append(led, 'EVIDENCE', { a: 1 }, { id: 'sys', kind: 'system' });
  L.append(led, 'SELECTED', { option: 'NOTIFY' }, people.maker);
  L.correct(led, 1, { note: 'stock figure was a day old' }, people.checker);
  assert.equal(L.verify(led).ok, true);
  assert.equal(led.entries.length, 3);
  const copy = JSON.parse(JSON.stringify(led));
  copy.entries[0].payload.a = 2;
  assert.deepEqual(L.verify(copy), { ok: false, brokenAt: 1 });
  assert.deepEqual(L.shareable(led), []);
  assert.throws(() => L.read(led, { id: 'x', tenantId: 'other' }), /another tenant/);
  const pooled = L.createLedger({ tenantId: T, decisionId: 'd2', pooledLearningAuthorized: true });
  L.append(pooled, 'ALTERNATIVES', [{ key: 'NOTIFY', totalBase: 743.41, customer: 'Pioneer Builders' }], { id: 'sys' });
  assert.deepEqual(L.shareable(pooled), [{ type: 'ALTERNATIVES', shape: [{ key: 'NOTIFY', totalBase: 'number', customer: 'text' }] }]);
});

// A small business for the intervention and action checks.
const asOfDay = '2026-12-01';
const inputs = {
  stock: [{ productId: 'P', onHand: 5 }],
  bom: [],
  inbound: [{ purchaseLineId: 'PL', productId: 'P', quantity: 100, receivedQuantity: 0, expectedAt: '2026-12-15', supplier: 'S', poRef: 'PO-1', unitCost: 50 }],
  orderLines: [
    { orderId: 'SO-1', orderLineId: 'L1', customerName: 'A', productId: 'P', productName: 'Pump', quantity: 40, unitPrice: 100, neededBy: '2026-12-08' },
    { orderId: 'SO-2', orderLineId: 'L2', customerName: 'B', productId: 'P', productName: 'Pump', quantity: 30, unitPrice: 300, neededBy: '2026-12-10' },
    { orderId: 'SO-3', orderLineId: 'L3', customerName: 'C', productId: 'P', productName: 'Pump', quantity: 5, unitPrice: 100, neededBy: '2026-12-20' },
  ],
  products: [{ id: 'P', name: 'Pump' }],
};
const delayedLine = { purchaseLineId: 'PL', productId: 'P', originalExpectedAt: '2026-12-05', expectedAt: '2026-12-15' };

check('interventions: expedite recovers the at-risk lines; break-even is exact', () => {
  const c = compareInterventions({ asOfDay, inputs, delayedLine }, { expedite: { available: true, newDay: '2026-12-05', cost: 500 }, latePenaltyPctPerWeek: { low: 0, base: 2, high: 4 } });
  assert.deepEqual(c.atRisk.sort(), ['L1', 'L2']);
  const exp = c.options.find((o) => o.key === 'EXPEDITE');
  assert.equal(exp.money.lateLines, 0);
  const s = c.sensitivity.find((x) => x.assumption === 'expedite.cost');
  const others = c.options.filter((o) => o.key !== 'EXPEDITE').map((o) => o.money.totalBase);
  assert.equal(s.breakEven, Math.min(...others));
  const nothing = c.options.find((o) => o.key === 'DO_NOTHING');
  assert.equal(nothing.money.lateValue, 13000);
});

check('interventions: reallocation names the customers it moves the delay onto', () => {
  const tight = { ...inputs, stock: [{ productId: 'P', onHand: 30 }] };
  const c = compareInterventions({ asOfDay, inputs: tight, delayedLine }, {});
  const re = c.options.find((o) => o.key === 'REALLOCATE');
  // 30 on hand: the 300/unit line (SO-2) is served first and stays on time.
  assert.ok(!re.outcome.late.some((l) => l.orderId === 'SO-2'));
  assert.ok(re.outcome.late.some((l) => l.orderId === 'SO-1'));
});

check('prepared action: maker-checker, spend permission, stale withdrawal, outcome verified', () => {
  const c = compareInterventions({ asOfDay, inputs, delayedLine }, { expedite: { available: true, newDay: '2026-12-05', cost: 500 }, latePenaltyPctPerWeek: { low: 0, base: 2, high: 4 } });
  const act = A.prepare({ tenantId: T, comparison: c, optionKey: 'EXPEDITE', inputs, delayedLine, maker: people.maker });
  assert.deepEqual(act.policy.requires, ['decision.approve', 'spend.approve']);
  assert.throws(() => A.prepare({ tenantId: T, comparison: c, optionKey: 'EXPEDITE', inputs, delayedLine, maker: { id: 'v', tenantId: T, roles: ['viewer'] } }), /decision.prepare/);
  assert.throws(() => A.authorize({ ...act }, { ...people.maker, roles: ['owner'] }, { inputs, delayedLine }), /cannot also approve/);
  assert.throws(() => A.authorize({ ...act }, { id: 'fin', tenantId: T, roles: ['operations'] }, { inputs, delayedLine }), /needs decision.approve/);
  const moved = { ...inputs, inbound: [{ ...inputs.inbound[0], expectedAt: '2026-12-18' }] };
  const staleCopy = { ...act };
  assert.throws(() => A.authorize(staleCopy, people.checker, { inputs: moved, delayedLine }), /withdrawn/);
  assert.equal(staleCopy.status, 'WITHDRAWN_STALE');
  A.authorize(act, people.checker, { inputs, delayedLine });
  const ok = A.verifyOutcome(act, A.simulate(act, { asOfDay, inputs, delayedLine, actualEta: '2026-12-05' }));
  assert.equal(ok.verdict, 'MATCHED');
  // The supplier misses the expedited date by four days: the outcome diverges and says which lines.
  const miss = A.verifyOutcome(act, A.simulate(act, { asOfDay, inputs, delayedLine, actualEta: '2026-12-09' }));
  assert.equal(miss.verdict, 'DIVERGED');
  assert.deepEqual(miss.missed, ['L1']);
});

console.log(`semantics: ${passed} checks passed`);
