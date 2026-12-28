// FILE: tests/modelInventory.work.test.js
// The open work by person. Run: node --test tests/modelInventory.work.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { workByPerson, POINTS } = require('../lib/domain/modelInventory/work');
const { CHECKS } = require('../lib/domain/modelInventory/catalog');

const TODAY = '2026-06-10';
const model = (x) => ({ id: 'm1', model_ref: 'CR-1', name: 'Loan score', kind: 'Model', status: 'Live', tier: 'High', owner: 'Asha', validator: null, approver: 'Ravi', switch_off_by: 'asha ', attention: [], missing: [], signals: null, ...x });

test('every point to fix reaches a person, with a date or without', () => {
  const dated = ['Validation missing', 'Validation overdue', 'Tier review overdue', 'Switch-off never passed', 'Last switch-off test not passed', 'Switch-off test overdue', 'Exception has ended', 'Finding overdue', 'Validation not reported in time', 'Performance check overdue'];
  assert.deepEqual(CHECKS.filter((c) => !POINTS[c] && !dated.includes(c)), []);
  assert.deepEqual(Object.keys(POINTS).filter((k) => !CHECKS.includes(k)), []);
});

test('who gets what: a missing role falls to the owner, and one name is one person', () => {
  const list = workByPerson([
    model({ attention: ['Validation missing', 'Switch-off never passed', 'Tier not approved by the risk team'], missing: ['Validator'], tier_review_due: '2026-06-20',
      signals: { findings: [{ title: 'Old data', owner: 'ASHA', due_on: '2026-06-01' }], unreported: [] } }),
    model({ id: 'm2', model_ref: 'X-2', name: 'Old one', status: 'Decommissioned', missing: ['Owner'] }),
    model({ id: 'm3', model_ref: 'X-3', name: 'Lost one', owner: 'Not public', missing: ['Owner'], tier_review_due: '2026-12-01' }),
  ], [{ key: 'policy', paragraph: '17', ask: 'A policy', status: 'In progress', owner: 'Ravi', due_on: '2026-06-09' }, { key: 'x', paragraph: '18', ask: 'Later', status: 'In progress', owner: 'Ravi', due_on: '2026-12-09' }], TODAY);
  assert.deepEqual(list.map((p) => [p.name, p.late, p.items.length]), [[null, 0, 1], ['Asha', 3, 5], ['Ravi', 1, 2]]);
  const asha = list[1];
  assert.deepEqual(asha.items.map((x) => [x.what, x.late, x.note]), [['Fix the finding: Old data', true, null], ['Validate the model', true, 'no validator is named'], ['Test the switch-off', true, null], ['Review the risk tier', false, null], ['Fill in what is missing: Validator', false, null]]);
  assert.equal(asha.text, ['Open work on our models for Asha, 10 Jun 2026', '', 'Late', '1. Loan score (CR-1): Fix the finding: Old data (was due 1 Jun 2026)', '2. Loan score (CR-1): Validate the model (never done, no validator is named)', '3. Loan score (CR-1): Test the switch-off (never done)',
    '', 'Also open', '1. Loan score (CR-1): Review the risk tier (due 20 Jun 2026)', '2. Loan score (CR-1): Fill in what is missing: Validator'].join('\n'));
  assert.deepEqual(list[2].items.map((x) => [x.gap_key, x.model]), [['policy', null], [null, 'Loan score (CR-1)']]);
});
