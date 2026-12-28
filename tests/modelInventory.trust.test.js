'use strict';
// tests/modelInventory.trust.test.js — what a customer test found: a report must
// not claim what the record cannot show, a reported validation stays as it was,
// a printed name carries its sign-in, and an import drops nothing in silence.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.trust.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const C = require('../lib/domain/modelInventory/catalog');
const L = require('../lib/domain/modelInventory/logic');
const V = require('../lib/domain/modelInventory/validate');
const LC = require('../lib/domain/modelInventory/lifecycle');
const { evidence, trackedGaps } = require('../lib/domain/modelInventory/evidence');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');

const today = '2026-12-26';
const model = (over, life = {}) => {
  const m = { id: over.model_ref, name: over.model_ref, kind: 'Model', kind_reason: 'It scores people', status: 'Live', model_type: 'Statistical', validator: 'V. Rao', owner: 'A. Shah', fallback: 'By hand', ...over }, l = { ...LC.empty(), ...life };
  return { ...m, life: l, ...L.computeModel(m, { life: l, today }) };
};
const look = (models, gapRows = []) => {
  const summary = L.summarise(models), gaps = trackedGaps(gapRows, models, summary, today);
  return { gaps, totals: L.gapTotals(gaps, today), summary, shown: evidence({ gaps, models, summary, today }) };
};
const state = (r, key) => r.shown.rows.find((x) => x.key === key).state;

test('with nothing live, nothing about live models is shown', () => {
  const r = look([model({ model_ref: 'A', status: 'Proposed' })]);
  for (const k of ['independent', 'validate', 'fallbacks']) assert.equal(state(r, k), 'Open', k);
});

test('a typed date is not a validation, and a date to come is no date', () => {
  const typed = look([model({ model_ref: 'A', last_validated_on: '2026-06-01' })]);
  assert.equal(state(typed, 'validate'), 'Open');
  assert.match(typed.shown.rows.find((x) => x.key === 'validate').lines.join(' '), /only a date was typed in/);
  const done = model({ model_ref: 'A', last_validated_on: '2026-06-01' }, { validations: [{ id: 'v', finished_on: '2026-06-01', independent: true, outcome: 'Fit for use', reported_on: '2026-06-20' }] });
  for (const k of ['validate', 'independent']) {
    assert.equal(state(look([done]), k), 'Written', 'typed in, with no file behind it');
    assert.equal(state(look([{ ...done, proofs: [{ about: 'validation', ref_id: 'v' }] }]), k), 'Shown');
  }

  const ahead = model({ model_ref: 'A', last_validated_on: '2062-06-01' });
  assert.ok(ahead.attention.includes('Validation date is in the future'));
  assert.equal(ahead.next_validation_on, null);
  assert.equal(state(look([ahead]), 'validate'), 'Open');
  assert.equal(L.summarise([ahead]).limits[0].count, 1);
});

test('a model that was never validated counts against the limit', () => {
  const s = L.summarise([model({ model_ref: 'A' }), model({ model_ref: 'B', last_validated_on: '2026-12-01' })]);
  assert.equal(s.limits.find((l) => l.key === 'overdueValidation').count, 1);
});

test('the tracker and the evidence report give one count', () => {
  const r = look([model({ model_ref: 'A' })], [
    { gap_key: 'validate', status: 'Done', evidence: 'In the shared folder' }, // the record says otherwise
    { gap_key: 'policy', status: 'Done' },                                    // no evidence
    { gap_key: 'explain', status: 'Done', evidence: 'Note of 3 May' },
    { gap_key: 'self_changing', status: 'Not applicable', missing: 'We have none' },
  ]);
  const c = r.shown.counts;
  assert.deepEqual([r.totals.shown, r.totals.written, r.totals.open, r.totals.notApplicable], [c.shown, c.written, c.open, c.na]);
  assert.equal(r.totals.done + r.totals.open + r.totals.notApplicable, r.totals.total);
  assert.equal(r.totals.clashes, 1);
  assert.equal(r.gaps.find((g) => g.key === 'validate').check, 'Points still open');
  assert.equal(r.gaps.find((g) => g.key === 'policy').state, 'Open');
  assert.equal(r.gaps.find((g) => g.key === 'explain').state, 'Written');
});

test('dates that cannot be true are named', () => {
  const p = (m) => V.dateProblems(m, today).map((x) => x.field);
  assert.deepEqual(p({ status: 'Live', last_validated_on: '2062-01-01' }), ['last_validated_on']);
  assert.deepEqual(p({ status: 'Proposed', commissioned_on: '2027-03-01' }), []);
  assert.deepEqual(p({ status: 'Live', commissioned_on: '2027-03-01' }), ['commissioned_on']);
  assert.deepEqual(p({ status: 'Decommissioned', commissioned_on: '2025-03-01', decommissioned_on: '2024-03-01' }), ['decommissioned_on']);
});

const file = (sheets) => { const wb = XLSX.utils.book_new(); for (const [n, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), n); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const HEAD = ['Model ID', 'Model name', 'Status', 'Last validated'];

test('import: every sheet with models is read, and any other list is named', async () => {
  const r = await readWorkbook(file({
    Retail: [HEAD, ['R1', 'Retail score', 'Active', '12-03-24']],
    Collections: [HEAD, ['C1', 'Call order', 'Live', '1-Mar-26'], ['C2', 'Skip tracing', 'Retired', null], ['R1', 'Again', 'Live', null]],
    Vendors: [['Company', 'Contact'], ['Example Bureau', 'help desk'], ['Other', 'x']],
  }), 'list.xlsx', { today });
  assert.deepEqual(r.models.map((m) => [m.model_ref, m.sheet, m.values.status, m.values.last_validated_on]), [['R1', 'Retail', 'Live', '2024-03-12'], ['C1', 'Collections', 'Live', '2026-03-01'], ['C2', 'Collections', 'Decommissioned', undefined]]);
  assert.deepEqual(r.skipped.map((s) => [s.sheet, s.reason]), [['Collections', 'ID used twice in this file']]);
  assert.ok(r.notes.some((n) => n === '2 sheets were read: Retail, Collections.'));
  assert.ok(r.notes.some((n) => /"Vendors" was not read. It has 2 rows/.test(n)), r.notes.join('|'));
});

test('import: matched columns are used on every sheet with the same headings', async () => {
  const head = ['Code', 'Scorecard', 'Stage'], buf = file({ North: [head, ['1', 'One', 'Live']], South: [head, ['2', 'Two', 'Live']] });
  const m = (await readWorkbook(buf, 'a.xlsx', { today })).match;
  assert.ok(m);
  const r = await readWorkbook(buf, 'a.xlsx', { today, columns: JSON.stringify({ sheet: m[0].sheet, row: m[0].row, map: m[0].map }) });
  assert.equal(r.models.length, 2);
});

test('import: a date to come is left out with a warning, and a Windows CSV keeps its letters', async () => {
  const r = await readWorkbook(Buffer.from('Model ID,Model name,Status,Last validated\nA1,Pr\xeat score,Live,2062-05-01\n', 'latin1'), 'a.csv', { today });
  assert.equal(r.models[0].name, 'Prêt score');
  assert.equal(r.models[0].values.last_validated_on, undefined);
  assert.match(r.models[0].warnings.join(' '), /in the future.*2062-05-01 was left out/);
});

test('over HTTP', async (t) => {
  const ready = await dbReady();
  if (!ready.ok) { t.skip(ready.reason); return; }
  const pool = getPool(), a = await createTenant(pool, 'mi-trust'), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' });
  const A = async (method, url, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(a)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body && (form ? body : JSON.stringify(body)) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(buf); } catch { /* a file */ }
    return { status: r.status, body: json };
  };
  try {
    let r = await A('POST', '/models', { model_ref: 'T1', name: 'Trust', status: 'Live', kind: 'Model', last_validated_on: '2062-01-01' });
    assert.deepEqual([r.status, r.body.field], [400, 'last_validated_on']);
    r = await A('POST', '/models', { model_ref: 'T1', name: 'Trust', status: 'Live', kind: 'Model', owner: 'First' });
    const id = r.body.model.id;
    assert.equal((await A('PATCH', `/models/${id}`, { last_validated_on: '2062-01-01' })).status, 400);

    await t.test('a field that a colleague changed is not overwritten unseen', async () => {
      assert.equal((await A('PATCH', `/models/${id}`, { owner: 'Second', was: { owner: 'First' } })).status, 200);
      r = await A('PATCH', `/models/${id}`, { owner: 'Third', was: { owner: 'First' } });
      assert.deepEqual([r.status, r.body.code, r.body.now.owner], [409, 'EDITED_MEANWHILE', 'Second']);
      assert.equal((await A('PATCH', `/models/${id}`, { owner: 'Third', was: r.body.now })).status, 200);
    });

    await t.test('a stored date to come does not block other changes', async () => {
      await pool.query(`UPDATE mi_models SET last_validated_on = '2062-01-01' WHERE id = $1`, [id]);
      r = await A('PATCH', `/models/${id}`, { owner: 'Fourth' });
      assert.equal(r.status, 200);
      assert.ok(r.body.model.attention.includes('Validation date is in the future'));
      assert.equal((await A('PATCH', `/models/${id}`, { last_validated_on: '' })).status, 200);
    });

    await t.test('a reported validation keeps its text, and names carry the sign-in', async () => {
      r = await A('POST', `/models/${id}/validations`, { reason: 'Periodic', finished_on: '2026-01-05', validator: 'V. Rao', outcome: 'Fit for use', summary: 'Works.', independent: true });
      const vid = r.body.model.life.validations[0].id, put = (section, body) => A('PUT', `/validations/${vid}/sections`, { section, body, written_by: 'V. Rao' });
      const [one, two] = (await A('GET', `/validations/${vid}`)).body.sections.map((s) => s.key);
      assert.equal((await put(one, 'First text')).status, 200);
      assert.equal((await put(one, 'Better text')).status, 200);
      r = await A('POST', `/validations/${vid}/reported`, { reported_on: '2026-01-20', reported_to: 'Risk committee' });
      assert.equal(r.body.model.life.validations[0].reported_account, a.email);
      r = await put(one, 'Rewritten');
      assert.deepEqual([r.status, r.body.code], [409, 'REPORTED']);
      r = await put(two, 'Added later');
      assert.equal(r.status, 200);
      const s = r.body.sections;
      assert.deepEqual([s[0].written.body, s[0].written.late, s[0].locked, s[1].written.late], ['Better text', null, true, 'added']);
      // A record that was rewritten before this rule existed says so.
      await pool.query(`INSERT INTO mi_report_sections (user_id, validation_id, section, body, written_by) VALUES ($1, $2, $3, 'Old rewrite', 'X')`, [a.id, vid, one]);
      assert.equal((await A('GET', `/validations/${vid}`)).body.sections[0].written.late, 'changed');
    });

    await t.test('an import never takes back what was marked done', async () => {
      await A('PATCH', '/gaps/policy', { status: 'Done', evidence: 'Minutes' });
      const g = C.GAPS.find((x) => x.key === 'policy'), buf = file({ Inventory: [['Model ID', 'Model name'], ['T1', 'Trust']], 'Gap checklist': [['Paragraph', 'What the guidance asks', 'Status', 'Owner', 'Due date', 'What is missing today', 'Where the evidence is'], [g.paragraph, g.ask, 'In progress', 'New owner']] });
      const up = (print) => { const f = new FormData(); f.append('file', new Blob([buf]), 'x.xlsx'); if (print) f.append('fingerprint', print); return f; };
      const p = await A('POST', '/import', up());
      assert.ok(p.body.notes.some((n) => /stays done/.test(n)), JSON.stringify(p.body));
      assert.equal((await A('POST', '/import?apply=1', up(p.body.fingerprint))).status, 200);
      const now = (await A('GET', '/gaps')).body.gaps.find((x) => x.key === 'policy');
      assert.deepEqual([now.status, now.owner, now.evidence], ['Done', 'New owner', 'Minutes']);
      const written = async (ago) => XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(await (await fetch(`${srv.base}/api/model-inventory/as-of?date=${L.todayIST(new Date(Date.now() - ago * 864e5))}&file=xlsx`, { headers: { Authorization: `Bearer ${tokenFor(a)}` } })).arrayBuffer())).Sheets['What was written per point'], { header: 1 }).slice(1).filter((x) => x[2] !== 'Nothing written' && x[2] !== 'Not started' || x[3] || x[6]);
      assert.ok((await written(0)).length > 0); assert.deepEqual(await written(2), [], 'nothing that came from a file later is shown on an earlier day');
    });
  } finally { await srv.stop(); await deleteTenant(pool, a.id); await pool.end().catch(() => {}); }
});
