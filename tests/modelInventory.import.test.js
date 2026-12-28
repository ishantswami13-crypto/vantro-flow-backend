// FILE: tests/modelInventory.import.test.js
// A lender's own messy list: nothing is lost or read differently without a word.
//
// Run: DATABASE_URL=... JWT_SECRET=... node --test tests/modelInventory.import.test.js
// The HTTP part skips (never passes silently) without a database.

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { dbReady, createTenant, deleteTenant, startServer, tokenFor } = require('./helpers/decisionHarness');
const { getPool } = require('../lib/db/pg');
const { readWorkbook, listDate } = require('../lib/domain/modelInventory/importWorkbook');
const own = require('../lib/domain/modelInventory/ownList');
const { asCsv } = require('../lib/domain/modelInventory/importReceipt');
const { sameNames, alike } = require('../lib/domain/modelInventory/sameNames');
const C = require('../lib/domain/modelInventory/catalog');

const today = '2026-12-26';
const file = (sheets) => { const wb = XLSX.utils.book_new(); for (const [n, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), n); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const pick = (m, more = {}) => JSON.stringify({ sheet: m.sheet, row: m.row, map: m.map, ...more });
const HEAD = ['Sr No', 'Model ID', 'Model Name', 'Dept', 'Current Status', 'Risk Tier', 'Model Owner', 'Vendor Name', 'Go Live', 'Purpose', 'Next Review'];
const row = (i, over = {}) => { const r = { n: i, id: `A-${i}`, name: `Score ${i}`, dept: 'Retail', status: 'Active', tier: 'H', owner: 'Priya Sharma', vendor: '', live: '12-Mar-2025', use: 'Loans', next: 'soon', ...over }; return Object.values(r); };

test('a known ID and name heading still open the matching screen, with every heading guessed', async () => {
  const buf = file({ Models: [['REGISTER'], [], HEAD, row(1), row(2, { tier: 'Tier 2' }), row(3, { tier: 'Low' }), row(4, { tier: 'A+' })] });
  const { match: [m], fields, words } = await readWorkbook(buf, 'x.xlsx', { today });
  assert.deepEqual(m.map, { model_ref: 1, name: 2, business_area: 3, status: 4, claimed_tier: 5, owner: 6, vendor: 7, commissioned_on: 8, intended_use: 9 });
  assert.ok(fields.some((f) => f.key === 'claimed_tier') && !C.FIELDS.some((f) => f.key === 'claimed_tier'), 'offered for matching, but not a field of the record');
  assert.equal(words.claimed_tier['tier 1'], 'High');
  const r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m, { words: { claimed_tier: { 'a ': 'High', nonsense: 'Approved' } } }) });
  assert.deepEqual(r.models.map((x) => x.claimed), ['High', 'Medium', 'Low', 'High']);
  assert.ok(r.models.every((x) => !('claimed_tier' in x.values) && !x.approval), 'never an approval, never a field');
  assert.deepEqual(r.unread, ['Sr No', 'Next Review']);
  assert.ok(r.notes.includes('"A+" in Tier in your own list was read as High (1 row).'), r.notes.join('|'));
});

test('headings that lenders use are known', () => {
  for (const [h, key] of [['Dept', 'business_area'], ['Department', 'business_area'], ['Go live', 'commissioned_on'], ['Go-live date', 'commissioned_on'], ['Live from', 'commissioned_on'], ['Purpose', 'intended_use'], ['Current Status', 'status'], ['Risk rating', 'claimed_tier'], ['Risk grade', 'claimed_tier'], ['Criticality', 'claimed_tier'], ['LOB', 'business_area'], ['Business SPOC', 'owner'], ['Model Owner', 'owner'], ['Vendor Name', 'vendor'], ['Committee Remarks', 'past_findings']]) {
    assert.deepEqual(own.guess([h]), { [key]: 0 }, h);
  }
  // In Halvor's own workbook the same heading is a column that Halvor works out.
  const heads = [...C.FIELDS.map((f) => f.heading), 'Risk tier'];
  assert.ok(!('claimed_tier' in own.guess(heads)));
});

test('unknown words are asked once, in any script, and said when nobody answers', async () => {
  const buf = file({ Models: [HEAD, row(1, { status: 'बंद' }), row(2, { status: 'WIP' }), row(3, { status: 'wip' }), row(4, { status: 'Live - under review' })] });
  const { match: [m], words } = await readWorkbook(buf, 'x.xlsx', { today });
  const said = m.columns.find((c) => c.col === m.map.status).words;
  assert.deepEqual(said, [['बंद', 1], ['WIP', 2], ['Live - under review', 1]]);
  assert.ok(said.every(([w]) => !words.status[own.word(w)]));
  let r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m) });
  assert.deepEqual(r.unknown, [{ field: 'status', word: 'बंद', n: 1 }, { field: 'status', word: 'WIP', n: 2 }, { field: 'status', word: 'Live - under review', n: 1 }]);
  r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m, { words: { status: { 'बंद': 'Suspended', WIP: 'Proposed', 'live under review': 'Live' } } }) });
  assert.deepEqual(r.models.map((x) => x.values.status), ['Suspended', 'Proposed', 'Proposed', 'Live']);
  assert.deepEqual(r.unknown, []);
});

test('dates as people write them', async () => {
  for (const [typed, date, how] of [['12th March 2025', '2025-03-12'], ['1st of Apr, 2025', '2025-04-01'], ['March 12, 2025', '2025-03-12'], ['Mar-25', '2025-03-01', 'month'], ['March 2025', '2025-03-01', 'month'], ['03/2025', '2025-03-01', 'month'], ['45700', '2025-02-12', 'number'], ['TBD', null], ['13/2025', null], ['99999', null], ['Q1 FY25', null]]) {
    const d = listDate(typed, false);
    assert.deepEqual([d.date, d.how || undefined], [date, how], typed);
  }
  const buf = file({ M: [HEAD, row(1, { live: 'Mar-25' }), row(2, { live: '45700' }), row(3, { live: 'TBD' })] }), { match: [m] } = await readWorkbook(buf, 'x.xlsx', { today });
  const r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m) });
  assert.deepEqual(r.models.map((x) => x.values.commissioned_on), ['2025-03-01', '2025-02-12', undefined]);
  assert.match(r.models[0].warnings[0], /names no day, so it was read as 1 Mar 2025/);
  assert.ok(r.notes.some((n) => /"45700" was read as 12 Feb 2025/.test(n)));
  assert.match(r.models[2].warnings[0], /"TBD" is not a date/);
});

test('footers are left out and named, and a person can tick a row back in', async () => {
  const body = [1, 2, 3, 4, 5, 6, 7].map((i) => row(i)), foot = [[], ['Note: yellow rows are to be checked'], [null, null, 'Total models: 7'], [null, 'Prepared by', 'S. Iyer']];
  const buf = file({ M: [HEAD, ...body.slice(0, 4), [], ...body.slice(4), ...foot] }), { match: [m] } = await readWorkbook(buf, 'x.xlsx', { today });
  let r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m) });
  assert.equal(r.models.length, 7, 'a gap inside the list loses nothing');
  assert.deepEqual(r.skipped.map((s) => [s.line, s.name, !!s.may]), [[11, 'Note: yellow rows are to be checked', false], [12, 'Total models: 7', true], [13, 'S. Iyer', true]]);
  r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m), rows: [':13'] });
  assert.deepEqual(r.models.at(-1).model_ref, 'Prepared by');
  // One gap, then a full row: in doubt, so it is shown and not taken. Without a gap a full row is a model.
  const tail = await readWorkbook(Buffer.from('Model ID,Model name,Status\nA,One,Live\nB,Two,Live\nC,Three,Live\n\nApproved by,CRO,Live\n'), 'a.csv', { today });
  assert.deepEqual([tail.models.length, tail.skipped.map((s) => [s.line, s.may])], [3, [[6, true]]], 'and the row number counts empty lines');
  // Where every row has only an ID and a name, none is in doubt.
  assert.equal((await readWorkbook(Buffer.from('Model ID,Model name\nA,One\nB,Two\n'), 'a.csv', { today })).models.length, 2);
});

test('an extra column in the template does not lose the other sheets', async () => {
  const heads = [...C.FIELDS.map((f) => f.heading), 'Our own code'], g = C.GAPS[3];
  const buf = file({
    Inventory: [heads, C.FIELDS.map((f) => ({ model_ref: 'T-1', name: 'One' })[f.key] ?? null).concat('Z9')],
    'Risk score': [['Model ID', 'Model name', ...C.FACTORS.map((f) => f.name)], ['T-1', 'One', ...C.FACTORS.map(() => 2)]],
    'Gap checklist': [['Paragraph', 'What the guidance asks', 'Status'], [g.paragraph, g.ask, 'In progress']],
    Retail: [[...heads].reverse(), C.FIELDS.map((f) => ({ model_ref: 'T-2', name: 'Two' })[f.key] ?? null).concat(null).reverse()],
  });
  const { match } = await readWorkbook(buf, 'x.xlsx', { today }), m = match.find((x) => x.sheet === 'Inventory');
  const r = await readWorkbook(buf, 'x.xlsx', { today, columns: pick(m) });
  assert.deepEqual(r.models.map((x) => [x.model_ref, x.name, x.sheet]), [['T-1', 'One', 'Inventory'], ['T-2', 'Two', 'Retail']], 'the same headings in another order are found by name');
  assert.deepEqual([r.models[0].scoring.scores.length, r.gaps.length, r.unread], [11, 1, ['Our own code']]);
});

test('names of one person are found, and different people are not', () => {
  for (const [a, b] of [['Priya Sharma', 'Sharma, Priya'], ['Mr. Priya  Sharma', 'priya sharma'], ['P. Sharma', 'Priya Sharma'], ['वर्मा, राहुल', 'राहुल वर्मा']]) assert.ok(alike(a, b), `${a} / ${b}`);
  for (const [a, b] of [['A. Khan', 'A. Kumar'], ['Priya Sharma', 'Pooja Sharma'], ['Priya Sharma', 'Priya'], ['Risk team', 'Retail team'], ['A. K.', 'A. K. Rao']]) assert.ok(!alike(a, b), `${a} / ${b}`);
  const m = (id, owner, validator = null) => ({ id, owner, validator });
  assert.deepEqual(sameNames([m(1, 'Priya Sharma'), m(2, 'priya sharma'), m(3, 'Sharma, Priya'), m(4, 'A. Khan', 'Not public')]), [[{ name: 'Priya Sharma', models: 2 }, { name: 'Sharma, Priya', models: 1 }]]);
});

test('the receipt as CSV cannot run as a formula', () => {
  const text = asCsv({ added: [{ line: 2, model_ref: '=1+1', name: '@cmd, "x"' }], changed: [{ line: 3, model_ref: 'A', name: 'B', changes: { owner: ['+91', '-5'] } }], left_out: [], warnings: [], missing: [], unread: ['=HYPERLINK("x")'], read_as: [], notes: [] });
  assert.ok(text.includes(`'=1+1,"'@cmd, ""x"""`), text);
  assert.ok(text.includes(`Owner,'+91,'-5`));
  assert.ok(!/(^|,)"?[=+@-]/m.test(text), text);
});

const ready = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
test('over HTTP', { skip: ready ? false : 'needs DATABASE_URL and JWT_SECRET' }, async (t) => {
  assert.equal((await dbReady()).ok, true);
  const pool = getPool(), srv = await startServer({ FEATURE_MODEL_INVENTORY_ENABLED: 'true' }), people = [];
  for (const n of ['ima', 'imb', 'ime', 'imv']) people.push(await createTenant(pool, n));
  const [a, b, ed, vi] = people;
  const as = (u) => async (method, url, body) => {
    const form = body instanceof FormData, res = await fetch(`${srv.base}/api/model-inventory${url}`, { method, headers: { Authorization: `Bearer ${tokenFor(u)}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf, body: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(buf) : null };
  };
  const [A, B, E, VI] = people.map(as);
  const form = (buf, name, fields = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append('file', new Blob([buf]), name); return f; };
  /** Matches the columns as guessed, previews and saves. */
  const bring = async (who, buf, name, fields = {}) => {
    const first = await who('POST', '/import', form(buf, name));
    if (first.body.match) fields = { columns: pick(first.body.match[0]), ...fields };
    const p = await who('POST', '/import', form(buf, name, fields));
    assert.equal(p.status, 200, p.buf.toString());
    const done = await who('POST', '/import?apply=1', form(buf, name, { ...fields, fingerprint: p.body.fingerprint }));
    assert.equal(done.status, 200, done.buf.toString());
    return { preview: p.body, done: done.body };
  };
  const models = async () => Object.fromEntries((await A('GET', '')).body.models.map((m) => [m.model_ref, m]));
  try {
    await pool.query(`INSERT INTO mi_members (user_id, member_id, access) VALUES ($1, $2, 'Editor'), ($1, $3, 'Viewer')`, [a.id, ed.id, vi.id]);
    const v1 = file({ M: [HEAD, row(1), row(2, { owner: 'Sharma, Priya', tier: 'Tier 3' }), row(3, { status: 'WIP', next: '=1+1' }), [], [null, 'Prepared by', 'S. Iyer']] });
    let id;

    await t.test('the first import: claimed tiers, a receipt, and its CSV', async () => {
      const { preview, done } = await bring(A, v1, 'v1.xlsx');
      assert.deepEqual([preview.counts, preview.missing, preview.unread], [{ new: 3, update: 0, same: 0, skipped: 1 }, [], ['Sr No', 'Next Review']]);
      const m = await models();
      assert.deepEqual([m['A-1'].claimed_tier, m['A-1'].tier, m['A-1'].tier_approved, m['A-2'].claimed_tier], ['High', 'Not scored', false, 'Low']);
      assert.equal((await A('GET', `/models/${m['A-1'].id}`)).body.model.claimed_tier, 'High');
      id = done.import_id;
      const list = (await VI('GET', '/imports')).body.imports;
      assert.deepEqual([list.length, list[0].id, list[0].file_name, list[0].sha256.length, list[0].counts.new], [1, id, 'v1.xlsx', 64, 3]);
      const { detail } = (await VI('GET', `/imports/${id}`)).body.import;
      assert.deepEqual([detail.added.length, detail.left_out[0].name, detail.unread, detail.warnings[0].model_ref], [3, 'S. Iyer', ['Sr No', 'Next Review'], 'A-3']);
      const csv = await VI('GET', `/imports/${id}?file=csv`);
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      assert.match(csv.buf.toString(), /Row left out,,6,Prepared by,S\. Iyer/);
      assert.equal((await B('GET', `/imports/${id}`)).status, 404, 'another lender never sees it');
      assert.equal((await A('GET', '/imports/x')).status, 404);
      await assert.rejects(pool.query(`UPDATE mi_imports SET file_name = 'x' WHERE id = $1`, [id]), 'nobody rewrites a receipt');
    });

    await t.test('the same file again: what changed, and what is not in the file', async () => {
      const v2 = file({ M: [HEAD, row(1, { owner: 'Neha Gupta', tier: 'M' }), row(3, { status: 'WIP' }), row(4)] });
      const { preview, done } = await bring(A, v2, 'v2.xlsx');
      assert.deepEqual(preview.missing.map((m) => m.model_ref), ['A-2']);
      assert.deepEqual(preview.counts, { new: 1, update: 1, same: 1, skipped: 0 });
      assert.deepEqual(preview.rows[0].was, { owner: ['Priya Sharma', 'Neha Gupta'], claimed_tier: ['High', 'Medium'] });
      const { detail } = (await A('GET', `/imports/${done.import_id}`)).body.import;
      assert.deepEqual(detail.changed[0].changes, { owner: ['Priya Sharma', 'Neha Gupta'], claimed_tier: ['High', 'Medium'] });
      const m = await models();
      assert.deepEqual([m['A-1'].claimed_tier, m['A-2'].status], ['Medium', 'Live']);
      const past = (await A('GET', `/as-of?date=${(await A('GET', '')).body.today}`)).body.models.find((x) => x.model_ref === 'A-1');
      assert.equal(past.claimed_tier, 'Medium');
    });

    await t.test('an Editor may import, and nothing goes live or out of use that way', async () => {
      assert.equal((await VI('POST', '/import', form(v1, 'v1.xlsx'))).status, 403);
      const list = file({ M: [HEAD, row(1, { status: 'Retired', owner: 'Asha' }), row(3, { status: 'Live' }), row(9, { status: 'Live' })] });
      const { preview } = await bring(E, list, 'editor.xlsx');
      const m = await models();
      assert.deepEqual([m['A-1'].status, m['A-1'].owner], ['Live', 'Asha'], 'the refused cell stays out, the rest of the row comes in');
      assert.match(preview.rows[0].warnings.join(' '), /Status: "Decommissioned" was left out\. Only an Approver/);
      assert.deepEqual([m['A-3'].status, preview.rows[1].action], ['To confirm', 'same']);
      assert.match(preview.rows[1].warnings.join(' '), /Status: "Live" was left out/);
      assert.deepEqual([m['A-9'].status, m['A-9'].go_live.ask.to_status, preview.rows[2].waits], ['To confirm', 'Live', true]);
      assert.ok(preview.notes.some((n) => /waits for an Approver/.test(n)));
      // Tier approvals in a workbook are decisions, so they do not come in with an Editor.
      const s = C.FACTORS.map(() => 2), wb = file({
        Inventory: [['Model ID', 'Model name'], ['A-9', 'Score 9']],
        'Risk score': [['Model ID', 'Model name', ...C.FACTORS.map((f) => f.name), 'Tier the risk team approved', 'Approved by', 'Approved on'], ['A-9', 'Score 9', ...s, 'Low', 'Ravi', '2026-01-05']],
      });
      const r = await bring(E, wb, 'scores.xlsx');
      assert.ok(r.preview.notes.some((n) => /Only an Approver can bring them in/.test(n)));
      const now = (await models())['A-9'];
      assert.deepEqual([now.tier_approved, now.decision], [false, null]);
    });

    await t.test('one person under two names is joined on every model', async () => {
      const before = (await A('GET', '/reviews')).body.same_names;
      assert.deepEqual(before.map((g) => g.map((x) => x.name).sort()), [['Priya Sharma', 'Sharma, Priya']]);
      const body = { names: ['Sharma, Priya', 'Priya Sharma'], keep: 'Priya Sharma' };
      assert.equal((await VI('POST', '/people/merge', body)).status, 403);
      assert.equal((await E('POST', '/people/merge', { ...body, names: [] })).status, 400);
      assert.equal((await B('POST', '/people/merge', body)).status, 409, 'only in your own inventory');
      const r = await E('POST', '/people/merge', body);
      assert.deepEqual([r.status, r.body.models], [200, 1]);
      assert.deepEqual((await A('GET', '/reviews')).body.same_names, []);
      const m = (await models())['A-2'], d = (await A('GET', `/models/${m.id}`)).body;
      assert.equal(m.owner, 'Priya Sharma');
      assert.deepEqual([d.events[0].kind, d.events[0].detail.changes, d.events[0].account_email], ['changed', { owner: ['Sharma, Priya', 'Priya Sharma'] }, ed.email]);
      assert.equal((await E('POST', '/people/merge', body)).status, 409, 'nothing left to join');
      assert.deepEqual((await A('GET', '/trust')).body.problems, []);
    });

    await t.test('five thousand rows come in while a person waits', async () => {
      const rows = Array.from({ length: 5000 }, (_, i) => row(i + 1, { id: `BIG-${i + 1}` })), buf = file({ M: [HEAD, ...rows] });
      const at = Date.now(), { preview } = await bring(B, buf, 'big.xlsx'), s = (Date.now() - at) / 1000;
      assert.equal(preview.counts.new, 5000);
      t.diagnostic(`matching, preview and saving 5,000 rows: ${s.toFixed(1)} s`);
      assert.ok(s < 90, `${s} s`);
    });
  } finally { await srv.stop(); for (const p of people) await deleteTenant(pool, p.id); await pool.end().catch(() => {}); }
});
