// FILE: tests/modelInventory.round9.test.js
// What the ninth round of testers, one expert for each field, ran into: scores
// that went missing without an alarm, bad loans that doubled behind a steady
// Gini, a stage 1 figure from a PD of three years, lists with Excel errors and
// American dates, and audit points that those who had to fix them could close.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.round9.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const L = require('../lib/domain/modelInventory/logic');
const P = require('../lib/domain/modelInventory/performance');
const { gate } = require('../lib/domain/modelInventory/deep/provisions');
const { GAPS, GAPS_BEFORE } = require('../lib/domain/modelInventory/catalog');
const { readWorkbook } = require('../lib/domain/modelInventory/importWorkbook');
const { parseCSV } = require('../lib/domain/ingestion/fileParser');
const { planFor } = require('../lib/domain/modelInventory/validationPlan');
const { modelDocument } = require('../lib/domain/modelInventory/modelDocument');
const { documentText } = require('../lib/domain/modelInventory/documentText');
const LC = require('../lib/domain/modelInventory/lifecycle');

const today = L.todayIST(), day = (n) => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const book = (sheets, hide = []) => { const wb = XLSX.utils.book_new(); for (const [n, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), n); wb.Workbook = { Sheets: wb.SheetNames.map((name) => ({ name, Hidden: hide.includes(name) ? 1 : 0 })) }; return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };

/** n scores spread the same way each time, `badIn` of every 1,000 bad with the low scores first, and `blank` rows without a score. */
const sample = (n, badIn, blank = 0) => {
  const scores = [], bad = [];
  for (let i = 0; i < n; i++) { const s = 300 + ((i * 7919) % 600); scores.push(s); bad.push(((i * 104729) % 1000) / 1000 < (badIn / 1000) * (2 - (s - 300) / 300)); }
  return { scores, bad, blank };
};

test('customers without a score and more bad loans raise an alarm of their own', () => {
  const ref = P.runCheck(sample(6000, 60, 60), { higherIsSafer: true }).result, run = (s) => P.runCheck(s, { higherIsSafer: true, reference: ref });
  const same = run(sample(6000, 60, 60));
  assert.deepEqual([same.state, same.result.reasons], ['Within', []]);
  const some = run(sample(6000, 60, 700)), many = run(sample(6000, 60, 3000));
  assert.equal(some.state, 'Watch'); assert.match(some.result.reasons[0], /More customers have no score: 10\.4% of the rows, against 1\.0% in the reference/);
  assert.equal(many.state, 'Over');
  const more = run(sample(6000, 90, 60)), twice = run(sample(6000, 150, 60));
  assert.equal(more.state, 'Watch'); assert.match(more.result.reasons.join(' '), /More of them turned out bad/);
  assert.equal(twice.state, 'Over'); assert.ok(Math.abs(twice.result.giniChange) < 0.1, 'the Gini alone would not have said it');
  // The same rise in a small sample can be luck.
  assert.doesNotMatch(run(sample(150, 80, 2)).result.reasons.join(' '), /went bad:/);
  assert.deepEqual(P.looser({ psiWatch: 0.1, psiOver: 0.4, giniDrop: 0.05 }), ['the PSI limit from 0.25 to 0.4']);
});

test('no stage 1 figure from a PD that covers more or less than a year', () => {
  const rows = [{ grade: 'A', loans: 100, exposure: 1 }], yes = { same_definition: true, same_window: true, same_loans: true, stage_one: true };
  assert.match(gate({ window_months: 36, pd_months: 36, unit: 'Rs crore', confirmed: yes }, rows).missing.join(' '), /The PD covers 36 months\. Stage 1/);
  assert.deepEqual(gate({ window_months: 12, pd_months: 12, unit: 'Rs crore', confirmed: yes }, rows).missing, []);
});

test('a list with the marks of real life', async () => {
  const H = ['Model ID', 'Model name', 'Owner', 'Date commissioned'];
  const errors = book({ Models: [H, ['A1', 'One', 'Asha', '2024-01-05'], ['A2', 'Two', 'x', '2024-01-06']] });
  const wb = XLSX.read(errors); wb.Sheets.Models.C3 = { t: 'e', v: 0x2a, w: '#N/A' };
  const e = await readWorkbook(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'a.xlsx');
  assert.equal(e.models[1].values.owner, undefined); assert.match(e.models[1].warnings.join(' '), /Excel error #N\/A, left out/);

  const us = await readWorkbook(book({ Models: [H, ['A1', 'One', 'Asha', '12/25/2023'], ['A2', 'Two', 'Asha', '03/04/2024']] }), 'a.xlsx');
  assert.deepEqual(us.models.map((m) => m.values.commissioned_on), ['2023-12-25', '2024-03-04']); assert.match(us.notes.join(' '), /written month first, such as 12\/25\/2023/);
  const both = await readWorkbook(book({ Models: [H, ['A1', 'One', 'Asha', '12/25/2023'], ['A2', 'Two', 'Asha', '03/04/2024'], ['A3', 'Three', 'Asha', '25/12/2023']] }), 'a.xlsx');
  assert.deepEqual(both.models.map((m) => m.values.commissioned_on || null), ['2023-12-25', null, '2023-12-25']);
  const ours = await readWorkbook(book({ Models: [H, ['A1', 'One', 'Asha', '03/04/2024']] }), 'a.xlsx');
  assert.equal(ours.models[0].values.commissioned_on, '2024-04-03', 'day first, as people write here');

  const hidden = await readWorkbook(book({ Models: [H, ['A1', 'One', 'Asha', '2024-01-05']], 'Old 2022': [H, ['Z9', 'Gone', 'Asha', '2020-01-05']] }, ['Old 2022']), 'a.xlsx');
  assert.deepEqual(hidden.models.map((m) => m.model_ref), ['A1']); assert.match(hidden.notes.join(' '), /The hidden sheet "Old 2022" was not read/);

  const semi = await readWorkbook(Buffer.from('Model ID;Model name;Owner\nA1;One;Asha\nA2;Two, new;Ravi\n'), 'a.csv');
  assert.deepEqual(semi.models.map((m) => m.name), ['One', 'Two, new']);
  assert.match((await readWorkbook(Buffer.from('Model ID,Model name\nA1,"One\nA2,Two\nA3,Three\n'), 'a.csv')).error, /Line 2 has a quotation mark/);
  assert.deepEqual(parseCSV('a,b\n1,6" pipe\n2,"x ""y"""\n'), { headers: ['a', 'b'], rows: [['1', '6" pipe'], ['2', 'x "y"']], openQuote: null });
});

test('the tracker names every paragraph from 8 on, and lists filled in before still fit', async () => {
  const has = new Set();
  for (const g of GAPS) for (const part of g.paragraph.replace(/\([^)]*\)/g, '').split(/,|and/)) { const [a, b] = part.split('to').map((x) => parseInt(x, 10)); if (a) for (let i = a; i <= (b || a); i++) has.add(i); }
  assert.deepEqual(Array.from({ length: 52 }, (_, i) => i + 8).filter((n) => !has.has(n)), []);
  for (const [key, ask] of Object.entries(GAPS_BEFORE)) {
    const r = await readWorkbook(book({ Inventory: [['Model ID', 'Model name'], ['A1', 'One']], 'Gap checklist': [['Paragraph', 'What the guidance asks', 'Status'], ['x', ask, 'In progress']] }), 'a.xlsx');
    assert.deepEqual(r.gaps.map((g) => g.gap_key), [key]);
  }
});

test('the calculation of provisions has steps and questions of its own', async () => {
  const m = { id: 'e', name: 'ECL engine', model_ref: 'E-1', kind: 'Model', status: 'Live', tier: 'High', model_type: 'Statistical', life: LC.empty() }, steps = JSON.stringify(planFor(m));
  for (const re of [/30 days past due/, /whole life of the loan/, /which scenarios/, /by hand\. Each needs a reason/, /loss given default/]) assert.match(steps, re);
  assert.doesNotMatch(JSON.stringify(planFor({ ...m, name: 'Stress test' })), /30 days past due/);
  const doc = await documentText(modelDocument({ organisation: 'X', today, model: m }).buf, 'a.docx');
  assert.match(JSON.stringify(doc), /What moves a loan to stage 2/);
});

test('over HTTP', { timeout: 180000 }, async (t) => {
  if (!(await dbReady())) { t.skip('no database'); return; }
  const pool = getPool(), owner = await createTenant(pool), ed = await createTenant(pool), app = await createTenant(pool);
  const srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true', HALVOR_ONE_PC: '', HALVOR_BACKUPS: require('fs').mkdtempSync(`${require('os').tmpdir()}/hvb-`) });
  const as = (u) => async (method, url, body, file) => {
    const headers = { Authorization: `Bearer ${tokenFor(u)}` };
    let sent = body && JSON.stringify(body);
    if (file) { sent = new FormData(); for (const [k, v] of Object.entries(body)) sent.append(k, String(v)); sent.append('file', new Blob([file]), 'scores.csv'); } else headers['Content-Type'] = 'application/json';
    const res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers, body: sent }), buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [O, E, A] = [owner, ed, app].map(as);
  const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r; };
  try {
    for (const [u, access] of [[ed, 'Editor'], [app, 'Approver']]) await pool.query(`INSERT INTO mi_members (member_id, user_id, access) VALUES ($1, $2, $3)`, [u.id, owner.id, access]);
    const id = ok(await O('POST', '/models', { model_ref: 'R9', name: 'Loan score', status: 'Live', kind: 'Model', kind_reason: 'It is estimated from data.', owner: 'Asha Rao', developer: 'Dev Shah', commissioned_on: day(-700), last_validated_on: day(-300) })).body.model.id;

    await t.test('only an Approver loosens the limits of a check', async () => {
      const csv = Buffer.from(`score,bad\n${sample(1200, 80).scores.map((x, i) => `${x},${i % 11 === 0 ? 1 : 0}`).join('\n')}`);
      const b = { label: 'Build', data_to: day(-200), run_by: 'Ravi', score: 'score', outcome: 'bad', reference: 'true', higher_is_safer: 'true', sure: 'true', psiWatch: 0.3, psiOver: 0.6, giniDrop: 0.1 };
      const no = await E('POST', `/models/${id}/checks`, b, csv);
      assert.deepEqual([no.status, no.body.code], [403, 'NEEDS_ACCESS']); assert.match(no.body.error, /the PSI to watch from from 0\.1 to 0\.3|the PSI limit from 0\.25 to 0\.6/);
      ok(await E('POST', `/models/${id}/checks`, { ...b, psiWatch: 0.05, psiOver: 0.2 }, csv));
      assert.equal((await E('POST', `/models/${id}/checks`, { ...b, psiWatch: 0.1, psiOver: 0.25 }, csv)).status, 403, 'against the limits in use, not the starting ones');
      ok(await A('POST', `/models/${id}/checks`, b, csv));
    });

    await t.test('an audit point is closed only when audit agrees', async () => {
      const f = ok(await E('POST', `/models/${id}/findings`, { title: 'No sign-off for the cut-off', severity: 'Medium', source: 'Audit', raised_on: day(-20), raised_by: 'Meera Iyer' })).body.model.life.findings[0];
      const shut = (more) => A('PATCH', `/findings/${f.id}`, { status: 'Fixed', closed_by: 'Ravi Menon', closing_note: 'The sign-off is on file now.', ...more });
      assert.deepEqual([(await shut({})).status, (await shut({})).body.field], [400, 'agreed_by']);
      assert.match((await shut({ agreed_by: 'ravi menon' })).body.error, /must be two people/);
      assert.match((await shut({ agreed_by: 'Asha Rao' })).body.error, /owns or builds the model/);
      const now = ok(await shut({ agreed_by: 'Meera Iyer' })).body.model.life.findings.find((x) => x.id === f.id);
      assert.match(now.closing_note, /Agreed for internal audit by Meera Iyer\.$/);
    });

    await t.test('without the two-person rule, an Editor does not move the next validation alone', async () => {
      const v = { reason: 'Periodic', finished_on: day(-1), validator: 'Outside Expert', independent: true, outcome: 'Fit for use', summary: 'Every part was looked at.' };
      const two = (await O('GET', '/team')).body.two_people;
      const r = await E('POST', `/models/${id}/validations`, v);
      if (two) assert.ok(r.status < 300 || r.body.code === 'NOT_INDEPENDENT', JSON.stringify(r.body));
      else { assert.deepEqual([r.status, r.body.code], [403, 'NEEDS_ACCESS']); ok(await A('POST', `/models/${id}/validations`, v)); }
    });

    await t.test('the Excel file of a day holds going live, switch-off tests and real dates', async () => {
      ok(await E('POST', `/models/${id}/switch-tests`, { tested_on: day(-3), how: 'Turned off on the test system', stopped: true, nothing_calls: true, fallback_worked: true, minutes_to_stop: 12, tested_by: 'Ravi', result: 'Pass' }));
      const r = ok(await O('GET', `/as-of?date=${today}&file=xlsx`)), wb = XLSX.read(r.buf, { cellNF: true });
      assert.ok(wb.SheetNames.includes('Going live'));
      const tests = XLSX.utils.sheet_to_json(wb.Sheets['Switch-off tests']);
      assert.deepEqual([tests.length, tests[0]['Did it stop?'], tests[0]['Minutes to stop']], [1, 'Yes', 12]);
      const c = wb.Sheets['Switch-off tests'].C2; assert.equal(c.t, 'n'); assert.equal(XLSX.SSF.format('yyyy-mm-dd', c.v), day(-3));
      assert.ok(wb.Sheets.Inventory['!autofilter']);
    });

    await t.test('who has a sign-in code is for Admins, and a demo starts no backup', async () => {
      assert.ok((await O('GET', '/team')).body.members.every((m) => 'code_on' in m));
      assert.ok((await E('GET', '/team')).body.members.every((m) => !('code_on' in m)));
      ok(await E('POST', '/demo', {}));
      assert.equal((await E('POST', '/backups', {})).body.code, 'DEMO');
      ok(await E('DELETE', '/demo'));
      assert.equal((await E('POST', '/backups', {})).status, 403);
      assert.equal((await O('POST', '/backups', {})).status, 202);
    });
  } finally { await srv.stop(); for (const u of [owner, ed, app]) await deleteTenant(pool, u.id); }
});
