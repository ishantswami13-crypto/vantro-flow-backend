// Spreadsheet import from other bookkeeping software: preview writes nothing,
// exports are recognised and mapped automatically, the same file is never
// imported twice, unmappable files are refused with reasons, and each
// company only ever sees its own imported invoices.
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const { check, done } = makeChecker();
const PORT = 3931;

const ZOHO = `Invoice Date,Invoice#,Customer Name,Status,Due Date,Total,Balance
10/08/2026,INV-0001,Mehta Hardware,Overdue,09/09/2026,"1,28,500.00","1,28,500.00"
15/09/2026,INV-0002,Kapoor & Co,Paid,15/10/2026,64000,0
,,Total,,,,"1,92,500.00"`;
const TALLY = `Gupta Traders Pvt Ltd
Bills Receivable

Date,Ref. No.,Party's Name,Pending Amount,Due on
12-Aug-2026,S/101,Sharma Traders,"25,000.00 Dr",11-Sep-2026`;

async function main() {
  const pool = openPool();
  const users = [];
  let server;
  try {
    const a = await seedUser(pool, 'import-a'); users.push(a.id);
    const b = await seedUser(pool, 'import-b'); users.push(b.id);
    const c = await seedUser(pool, 'import-c'); users.push(c.id);
    server = await startServer(PORT, { DECISIONS_AFTER_INGEST_DEBOUNCE_MS: '300' });
    const up = (path, token, name, text, fields = {}) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      fd.append('file', new Blob([text], { type: 'text/csv' }), name);
      return fetch(`${server.base}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
    };
    const count = async (id) => (await pool.query('SELECT COUNT(*)::int AS n FROM invoices WHERE user_id = $1', [id])).rows[0].n;

    console.log('— preview');
    const pv = await (await up('/api/import/preview', a.token, 'zoho.csv', ZOHO)).json();
    check('preview recognises a Zoho Books export', pv.source === 'Zoho Books', pv);
    check('preview maps customer and balance without help', pv.columns.customer_name === 'Customer Name' && pv.columns.balance === 'Balance');
    check('preview says why the totals row is skipped', pv.rows === 2 && pv.skippedReasons.some((s) => s.reason === 'a totals row'), pv);
    check('preview writes nothing', (await count(a.id)) === 0);

    console.log('— import');
    const im = await (await up('/api/import/excel', a.token, 'zoho.csv', ZOHO)).json();
    check('import adds the two invoices', im.imported === 2 && (await count(a.id)) === 2, im);
    const { rows } = await pool.query(`SELECT customer_name, invoice_amount::float AS amt, payment_status, due_date::text, invoice_number FROM invoices WHERE user_id = $1 ORDER BY invoice_number`, [a.id]);
    check('amount owed, status, due date and number stored', rows[0].amt === 128500 && rows[0].payment_status === 'Pending' && rows[0].due_date === '2026-09-09' && rows[0].invoice_number === 'INV-0001' && rows[1].payment_status === 'Paid', rows);
    const again = await (await up('/api/import/excel', a.token, 'zoho-copy.csv', ZOHO)).json();
    check('the same file is never imported twice', again.duplicate === true && (await count(a.id)) === 2, again);
    const { rows: batches } = await pool.query(`SELECT status, mapping_profile, rows_accepted FROM file_import_batches WHERE user_id = $1`, [a.id]);
    let runs = [];
    for (let i = 0; i < 40 && !runs.length; i++) {
      await new Promise((r) => setTimeout(r, 250));
      ({ rows: runs } = await pool.query(`SELECT input_json->>'correlationId' AS cid FROM agent_runs WHERE user_id = $1 AND input_json->>'correlationId' LIKE 'file_import:%'`, [a.id]));
    }
    check('an import looks for decisions in the new data without anyone opening Decisions', runs.length >= 1, runs);
    let raised = [];
    for (let i = 0; i < 40 && !raised.length; i++) {
      await new Promise((r) => setTimeout(r, 250));
      ({ rows: raised } = await pool.query(`SELECT kind FROM watch_events WHERE user_id = $1 AND kind = 'invoice_overdue'`, [a.id]));
    }
    check('an import raises its overdue bills on Watch without anyone opening the Bridge', raised.length >= 1, raised);
    check('the import is recorded as a completed batch (feeds Sources health)', batches.length === 1 && batches[0].status === 'COMPLETED' && batches[0].mapping_profile === 'zoho_books' && batches[0].rows_accepted === 2, batches);

    const edited = ZOHO.replace('INV-0002,Kapoor & Co,Paid', 'INV-0002,Kapoor & Co ,Paid') + '\n20/09/2026,INV-0003,Rao Stores,Overdue,20/10/2026,5000,5000';
    const re = await (await up('/api/import/excel', a.token, 'zoho-edited.csv', edited)).json();
    check('an edited export adds only the new bill; bills already in Starlane are not added twice', re.imported === 1 && re.alreadyInStarlane === 2 && (await count(a.id)) === 3, re);
    await pool.query(`INSERT INTO invoices (user_id, invoice_number, customer_name, invoice_amount, payment_status, invoice_date, due_date) VALUES ($1, 'TLY-SALES-S101-20260812', 'Sharma Traders', 25000, 'Pending', '2026-08-12', '2026-09-11')`, [a.id]);

    const t = await (await up('/api/import/excel', a.token, 'tally.csv', TALLY)).json();
    check('a Tally report with title rows is read, and a bill Tally already synced is not added again', t.imported === 0 && t.alreadyInStarlane === 1 && t.source === 'TallyPrime', t);
    const NODATE = `Customer Name,Invoice#,Balance\nNo Date Traders,ND-1,9000`;
    const nd = await (await up('/api/import/excel', a.token, 'nodate.csv', NODATE)).json();
    const ndRow = (await pool.query(`SELECT invoice_date FROM invoices WHERE user_id = $1 AND invoice_number = 'ND-1'`, [a.id])).rows[0];
    check('a missing invoice date stays unknown, never today', nd.imported === 1 && ndRow && ndRow.invoice_date === null, { nd, ndRow });

    console.log('— status words are reviewed, never guessed');
    const DE = `Customer,Invoice No,Amount,Status,Currency\nWeber GmbH,RE-1,1000.50,Offen,EUR\nWeber GmbH,RE-2,2000,Bezahlt,EUR\nWeber GmbH,RE-3,3000,Storniert,EUR`;
    const pv2 = await (await up('/api/import/preview', a.token, 'de.csv', DE)).json();
    const sv = Object.fromEntries((pv2.statuses || []).map((x) => [x.status, x]));
    check('preview lists unknown status words with a suggestion and holds their rows back', pv2.needsReview === 3 && pv2.rows === 0 && sv.Storniert?.suggestion === 'void' && sv.Offen?.needs_review === true, pv2);
    const im2 = await (await up('/api/import/excel', a.token, 'de.csv', DE, { status_mapping: JSON.stringify({ Offen: 'open', Bezahlt: 'paid', Storniert: 'void', Mystery: 'banana' }) })).json();
    const de = (await pool.query(`SELECT invoice_number, payment_status, currency, invoice_amount::float AS amt FROM invoices WHERE user_id = $1 AND invoice_number LIKE 'RE-%' ORDER BY invoice_number`, [a.id])).rows;
    check('confirmed meanings applied: open and paid imported in EUR, void left out', im2.imported === 2 && de.length === 2 && de[0].payment_status === 'Pending' && de[0].currency === 'EUR' && de[0].amt === 1000.5 && de[1].payment_status === 'Paid', { im2, de });


    console.log('— refusals and isolation');
    const bad = await up('/api/import/excel', a.token, 'items.csv', 'Item,Qty,Rate\nBolts,10,5');
    const badBody = await bad.json();
    check('a file without customer and amount is refused, with its headers shown', bad.status === 400 && Array.isArray(badBody.headers), badBody);
    const sameForB = await (await up('/api/import/excel', b.token, 'zoho.csv', ZOHO)).json();
    check('another company can import the same file for itself', sameForB.imported === 2 && (await count(b.id)) === 2);
    check('…without touching the first company', (await count(a.id)) === 7); // 5 earlier + RE-1 and RE-2
    const noAuth = await fetch(`${server.base}/api/import/preview`, { method: 'POST' });
    check('import requires sign-in', noAuth.status === 401);

    console.log('— another language, decimal commas, credit notes, owner-confirmed columns');
    const DATEV = `Kunde;Rechnungsnummer;Rechnungsdatum;Fälligkeitsdatum;Betrag;Offener Betrag;Währung
Müller Antriebstechnik GmbH;RE-1001;01.08.2026;31.08.2026;"18.450,50";"18.450,50";EUR
Müller Antriebstechnik GmbH;GS-17;05.09.2026;;"-1.450,50";"-1.450,50";EUR`;
    const pv3 = await (await up('/api/import/preview', c.token, 'datev.csv', DATEV)).json();
    check('preview names the language of each localized column', pv3.columnsRead?.balance?.header === 'Offener Betrag' && pv3.columnsRead.balance.verdict === 'localized' && pv3.columnsRead.balance.language === 'German', pv3.columnsRead);
    check('preview states the number convention and the credit note', pv3.numberFormat?.decimal === ',' && pv3.rows === 1 && pv3.credits === 1 && pv3.creditRows[0].credit === 1450.5, pv3);
    check('preview wrote nothing', (await count(c.id)) === 0);
    const im3 = await (await up('/api/import/excel', c.token, 'datev.csv', DATEV)).json();
    const rowsC = (await pool.query(`SELECT * FROM invoices WHERE user_id = $1`, [c.id])).rows;
    const credit = rowsC.find((r) => r.invoice_number === 'GS-17');
    check('import: one invoice and one credit note', im3.imported === 1 && im3.creditsImported === 1 && /1 credit note/.test(im3.message) && rowsC.length === 2, im3);
    check('the credit note is stored negative and settled, never "Pending"', Number(credit?.invoice_amount) === -1450.5 && credit.payment_status === 'Paid', credit);
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const pos = req('../lib/finance/receivables').receivablesPosition(rowsC);
    const cash = req('../lib/finance/collected').collectedCash(rowsC, { baseCurrency: 'EUR' });
    check('receivables contract: EUR 18,450.50 overdue, 1,450.50 credit, net 17,000', pos.totals.EUR?.overdue === 18450.5 && pos.totals.EUR.unallocated_credits === 1450.5 && pos.totals.EUR.net_outstanding === 17000, pos.totals.EUR);
    check('collected-cash contract: the credit note is not cash', cash.currencies.length === 0, cash.by_currency);
    const ODD = `Firma,Summe offen,Notiz\nWeber GmbH,1500,call Monday`;
    const odd = await up('/api/import/excel', c.token, 'odd.csv', ODD);
    const oddBody = await odd.json();
    check('unknown headers are refused and listed for the owner', odd.status === 400 && oddBody.unmappedHeaders?.includes('Firma'), oddBody);
    const fixed = await (await up('/api/import/excel', c.token, 'odd.csv', ODD, { column_mapping: JSON.stringify({ customer_name: 'Firma', balance: 'Summe offen', bogus: 'Notiz' }) })).json();
    check('the owner confirms the columns and the same file imports', fixed.imported === 1 && fixed.columnsRead?.customer_name?.verdict === 'confirmed', fixed);
  } finally {
    if (server) server.stop();
    await pool.query('DELETE FROM file_import_batches WHERE user_id = ANY($1)', [users]).catch(() => {});
    await pool.query('DELETE FROM agent_runs WHERE user_id = ANY($1)', [users]).catch(() => {});
    await deleteUsers(pool, users);
    await pool.end();
  }
}

main().then(done).catch((e) => { console.error('Test run crashed:', e); process.exitCode = 1; });
