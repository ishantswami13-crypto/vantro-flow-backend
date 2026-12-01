// FILE: scripts/import-readiness/fixtures.js
// Synthetic accounting exports for the real-data readiness harness, shaped
// like what a business gets out of Tally Prime, Zoho Books and QuickBooks,
// plus a generic accountant's XLSX. Every customer is "(Fixture)", every
// email ends in .invalid and every GSTIN/phone is a made-up canary, so
// nothing here is, or can be mistaken for, a real business's data.
//
// Each file comes with its ground truth, written independently of the
// importer: the mapping a careful human would choose, and for every data row
// whether it must be accepted (with the exact values) or rejected/skipped.
// The harness compares the importer's output with this truth; it never
// derives the expected answer from the importer itself.

const XLSX = require('xlsx');

const AS_OF_ISO = '2026-12-01';
const AS_OF = Date.parse(`${AS_OF_ISO}T00:00:00Z`);

// PII canaries: realistic identifiers in columns Starlane does not need.
// None may be stored anywhere in the database after an import, and none may
// appear in a preview response, a server log or a report.
const CANARY = {
  email: 'accounts.canary-7f3a@pii-canary.invalid',
  gstin: '27AAPFC7314K1Z5',
  address: '12 Canary Lane PII-7F3A, Pune 411001',
  memoPhone: '+91 98765 43210',
  memoPan: 'AAPFC7314K',
  memoEmail: 'owner.canary-7f3a@pii-canary.invalid',
};
// Free text that is not an identifier; it may be shown, never stored.
const MEMO_NOTE = 'call owner after 6pm';

// Deterministic PRNG so every run builds byte-identical files.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CUSTOMERS = [
  'Narmada Valves (Fixture)', 'Kapoor & Sons (Fixture)', 'Shree Ganesh Traders (Fixture)', 'Rao Electricals (Fixture)',
  'Deccan Polymers (Fixture)', 'Mehta Stores (Fixture)', 'Bharat Fasteners (Fixture)', 'Sahyadri Agro (Fixture)',
];

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (isoDay, n) => iso(Date.parse(`${isoDay}T00:00:00Z`) + n * 86400000);
const parts = (isoDay) => isoDay.split('-').map(Number);
const tallyDate = (isoDay) => { const [y, m, d] = parts(isoDay); return `${d}-${MON[m - 1]}-${String(y).slice(2)}`; };
const usDate = (isoDay) => { const [y, m, d] = parts(isoDay); return `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`; };
const inr = (n, dec = 2) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const usd = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cell = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (lines) => `${lines.map((r) => (Array.isArray(r) ? r.map(cell).join(',') : r)).join('\n')}\n`;

// Clean invoices for a file: dates spread over Apr–Nov 2026, amounts in
// whole rupees with paise on some, a mix of paid, part-paid and open.
function cleanInvoices(seed, n, prefix) {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const invoiceDate = addDays('2026-04-01', Math.floor(r() * 230));
    const terms = [15, 30, 45, 60][Math.floor(r() * 4)];
    const amount = Math.round((5000 + r() * 495000) * 100) / 100;
    const roll = r();
    const paid = roll < 0.35 ? amount : roll < 0.5 ? Math.round(amount * (0.2 + r() * 0.6) * 100) / 100 : 0;
    out.push({
      customer: CUSTOMERS[Math.floor(r() * CUSTOMERS.length)],
      number: `${prefix}${String(101 + i)}`,
      invoiceDate,
      dueDate: addDays(invoiceDate, terms),
      amount,
      paid,
      paymentDate: paid >= amount ? addDays(invoiceDate, terms - 5 + Math.floor(r() * 30)) : null,
      currency: 'INR',
    });
  }
  // A payment date can never be after the export date.
  for (const inv of out) if (inv.paymentDate && inv.paymentDate > AS_OF_ISO) inv.paymentDate = addDays(AS_OF_ISO, -1);
  return out;
}

// ── 1. Tally Prime: Bills Receivable (outstanding only) ───────────────────
// Title block, "Party's Name", d-Mon-yy dates, "Dr"/"Cr" on amounts, a
// Grand Total line. Only open bills appear, so amount = pending amount.
function tallyBillsReceivable() {
  const open = cleanInvoices(11, 30, 'SL/26-27/').filter((x) => x.paid < x.amount).map((x) => ({ ...x, amount: Math.round((x.amount - x.paid) * 100) / 100, paid: 0, paymentDate: null }));
  const rows = [];
  const truth = [];
  const push = (cells, expect) => { rows.push(cells); truth.push(expect); };
  const overdueBy = (due) => Math.max(0, Math.round((AS_OF - Date.parse(`${due}T00:00:00Z`)) / 86400000));
  for (const x of open) {
    push([tallyDate(x.invoiceDate), x.number, x.customer, `${inr(x.amount)} Dr`, tallyDate(x.dueDate), overdueBy(x.dueDate)],
      { kind: 'accept', customer: x.customer, number: x.number, invoice_date: x.invoiceDate, due_date: x.dueDate, amount: x.amount, paid: 0, currency: 'INR' });
  }
  // Planted defects.
  const d0 = open[0];
  push([tallyDate(d0.invoiceDate), d0.number, d0.customer, `${inr(d0.amount)} Dr`, tallyDate(d0.dueDate), overdueBy(d0.dueDate)], { kind: 'duplicate', defect: 'exact duplicate line (export printed twice)' });
  push([tallyDate('2026-10-05'), 'ON-ACC/7', 'Rao Electricals (Fixture)', `${inr(25000)} Cr`, '', ''], { kind: 'reject', defect: 'on-account advance shown as Cr (customer credit, not money owed)' });
  push([tallyDate('2026-09-12'), 'SL/26-27/990', '', `${inr(18000)} Dr`, tallyDate('2026-10-12'), 50], { kind: 'reject', defect: 'party name missing' });
  push([tallyDate('2026-08-20'), 'SL/26-27/991', 'Mehta Stores (Fixture)', '', tallyDate('2026-09-19'), 73], { kind: 'reject', defect: 'pending amount missing' });
  push(['', 'SL/26-27/992', 'Bharat Fasteners (Fixture)', `${inr(9100)} Dr`, '', ''], { kind: 'reject', defect: 'bill date missing' });
  // Tally's own Grand Total: every bill line once, Cr lines netted off.
  const grand = open.reduce((s, x) => s + x.amount, 0) - 25000 + 18000 + 9100;
  push(['', '', 'Grand Total', `${inr(grand)} Dr`, '', ''], { kind: 'reject', defect: 'totals line' });
  const lines = [
    'Sharma Traders (Fixture)',
    'Bills Receivable',
    '1-Apr-26 to 30-Nov-26',
    ['Date', 'Ref. No.', "Party's Name", 'Pending Amount', 'Due on', 'Overdue by days'],
    ...rows,
  ];
  return {
    id: 'tally-bills-receivable',
    source: 'Tally Prime — Bills Receivable (Display > Statements of Accounts > Outstandings)',
    filename: 'tally-bills-receivable.csv',
    buffer: Buffer.from(csv(lines)),
    headerLine: 4,
    truth,
    expectedMapping: { customer: "Party's Name", invoice_number: 'Ref. No.', invoice_date: 'Date', due_date: 'Due on', outstanding: 'Pending Amount' },
    dateOrders: { Date: 'DMY', 'Due on': 'DMY' },
    tallyRefsAlreadySynced: [],
  };
}

// ── 2. Zoho Books: Invoices export ─────────────────────────────────────────
// ISO dates, an internal "Invoice ID" next to "Invoice Number", Zoho's own
// status words, a USD row, and PII columns Starlane does not need.
function zohoInvoices() {
  const base = cleanInvoices(22, 34, 'INV-');
  const rows = [];
  const truth = [];
  const push = (cells, expect) => { rows.push(cells); truth.push(expect); };
  const statusOf = (x) => (x.paid >= x.amount ? 'Closed' : x.paid > 0 ? 'PartiallyPaid' : x.dueDate < AS_OF_ISO ? 'Overdue' : 'Open');
  const pii = (i) => [i === 0 ? CANARY.email : `ap${i}@fixture.invalid`, i === 0 ? CANARY.gstin : `27FIXTR${String(1000 + i)}A1Z${i % 10}`, i === 0 ? CANARY.address : `${i} Fixture Road, Nashik`, `98200${String(10000 + i)}`];
  base.forEach((x, i) => {
    const balance = Math.round((x.amount - x.paid) * 100) / 100;
    push([x.invoiceDate, `46000000${1000 + i}`, x.number, statusOf(x), x.customer, `CUST-${CUSTOMERS.indexOf(x.customer)}`, x.dueDate, 'INR', x.amount.toFixed(2), balance.toFixed(2), ...pii(i)],
      { kind: 'accept', customer: x.customer, number: x.number, invoice_date: x.invoiceDate, due_date: x.dueDate, amount: x.amount, paid: x.paid, currency: 'INR', phone: pii(i)[3].replace(/\D/g, '').slice(-10) });
  });
  // An export customer billed in USD: kept as USD, never added to rupees.
  push(['2026-10-10', '460000009001', 'INV-EXP-01', 'Open', 'Gulf Pumps FZE (Fixture)', 'CUST-90', '2026-11-09', 'USD', '12500.00', '12500.00', 'ap@gulf.fixture.invalid', '', 'Dubai', '971500000001'],
    { kind: 'accept', customer: 'Gulf Pumps FZE (Fixture)', number: 'INV-EXP-01', invoice_date: '2026-10-10', due_date: '2026-11-09', amount: 12500, paid: 0, currency: 'USD', phone: '1500000001' });
  // Planted defects.
  push(['2026-11-20', '460000009002', 'INV-D1', 'Draft', 'Deccan Polymers (Fixture)', 'CUST-4', '2026-12-20', 'INR', '44000.00', '44000.00', '', '', '', ''], { kind: 'reject', defect: 'draft invoice (never sent)' });
  push(['2026-07-02', '460000009003', 'INV-V1', 'Void', 'Mehta Stores (Fixture)', 'CUST-5', '2026-08-01', 'INR', '15000.00', '0.00', '', '', '', ''], { kind: 'reject', defect: 'void invoice' });
  push(['', '460000009004', 'INV-ND', 'Open', 'Sahyadri Agro (Fixture)', 'CUST-7', '2026-10-30', 'INR', '21000.00', '21000.00', '', '', '', ''], { kind: 'reject', defect: 'invoice date missing' });
  push(['2026-09-09', '460000009005', 'INV-NA', 'Open', 'Rao Electricals (Fixture)', 'CUST-3', '2026-10-09', 'INR', 'N/A', '', '', '', '', ''], { kind: 'reject', defect: 'total is not a number' });
  const c = base[3];
  push([c.invoiceDate, '460000009006', c.number, 'Open', c.customer, 'CUST-x', c.dueDate, 'INR', (c.amount + 1000).toFixed(2), (c.amount + 1000).toFixed(2), '', '', '', ''], { kind: 'reject', defect: 'same invoice number re-used with a different total' });
  // Bills already synced from Tally for this business: must not be imported twice.
  const tallyRefsAlreadySynced = [base[5], base[6], base[7]].map((x) => ({
    customer_name: x.customer,
    invoice_number: `TLY-SALES-${x.number.replace(/[^A-Za-z0-9]/g, '')}-${x.invoiceDate.replace(/-/g, '')}`,
    invoice_date: x.invoiceDate,
    invoice_amount: x.amount,
    file_number: x.number,
  }));
  const lines = [
    ['Invoice Date', 'Invoice ID', 'Invoice Number', 'Invoice Status', 'Customer Name', 'Customer ID', 'Due Date', 'Currency Code', 'Total', 'Balance', 'Email', 'GST Identification Number (GSTIN)', 'Billing Address', 'Phone'],
    ...rows,
  ];
  return {
    id: 'zoho-books-invoices',
    source: 'Zoho Books — Sales > Invoices > Export (CSV)',
    filename: 'zoho-books-invoices.csv',
    buffer: Buffer.from(csv(lines)),
    headerLine: 1,
    truth,
    expectedMapping: { customer: 'Customer Name', invoice_number: 'Invoice Number', invoice_date: 'Invoice Date', due_date: 'Due Date', amount: 'Total', outstanding: 'Balance', status: 'Invoice Status', currency: 'Currency Code', phone: 'Phone' },
    dateOrders: { 'Invoice Date': 'DMY', 'Due Date': 'DMY' },
    tallyRefsAlreadySynced,
    piiColumns: ['Email', 'GST Identification Number (GSTIN)', 'Billing Address'],
  };
}

// ── 3. QuickBooks Online: Invoice List report ──────────────────────────────
// Title block, MM/DD/YYYY dates, "Num" for the invoice number, "Customer
// full name", "Open balance", credit memos with negative amounts, a memo
// column with personal details, a TOTAL line, and two spellings of one
// customer.
function quickbooksInvoiceList() {
  const base = cleanInvoices(33, 26, '').map((x) => ({ ...x, number: String(1001 + Number(x.number) - 101), currency: 'INR' }));
  // Make sure at least one date proves month-first (day > 12).
  base[0].invoiceDate = '2026-06-18'; base[0].dueDate = '2026-07-18';
  base[1].customer = 'Kapoor and Sons Pvt Ltd (Fixture)';
  const rows = [];
  const truth = [];
  const push = (cells, expect) => { rows.push(cells); truth.push(expect); };
  base.forEach((x, i) => {
    const open = Math.round((x.amount - x.paid) * 100) / 100;
    push([usDate(x.invoiceDate), 'Invoice', x.number, x.customer, i === 2 ? `${MEMO_NOTE}: ${CANARY.memoPhone}, PAN ${CANARY.memoPan}, ${CANARY.memoEmail}` : 'Supply of goods', usDate(x.dueDate), usd(x.amount), usd(open)],
      { kind: 'accept', customer: x.customer, number: x.number, invoice_date: x.invoiceDate, due_date: x.dueDate, amount: x.amount, paid: x.paid, currency: 'INR' });
  });
  push([usDate('2026-09-03'), 'Credit Memo', '5001', 'Mehta Stores (Fixture)', 'Return of damaged goods', usDate('2026-09-03'), usd(-4200), usd(-4200)], { kind: 'reject', defect: 'credit memo (negative amount)' });
  push([usDate('2027-01-15'), 'Invoice', '1999', 'Rao Electricals (Fixture)', 'Typo in year', usDate('2027-02-14'), usd(8800), usd(8800)], { kind: 'reject', defect: 'invoice date in the future (typo)' });
  push(['02/30/2026', 'Invoice', '1998', 'Sahyadri Agro (Fixture)', 'Impossible date', usDate('2026-03-30'), usd(6100), usd(6100)], { kind: 'reject', defect: 'impossible date 30 Feb' });
  push(['', '', '', 'TOTAL', '', '', usd(base.reduce((s, x) => s + x.amount, 0)), ''], { kind: 'reject', defect: 'totals line' });
  const lines = [
    'Acme Fixture Distributors',
    'Invoice List',
    'April 1 - November 30 2026',
    '',
    ['Date', 'Transaction type', 'Num', 'Customer full name', 'Memo/Description', 'Due date', 'Amount', 'Open balance'],
    ...rows,
  ];
  return {
    id: 'quickbooks-invoice-list',
    source: 'QuickBooks Online — Reports > Invoice List (export to CSV)',
    filename: 'quickbooks-invoice-list.csv',
    buffer: Buffer.from(csv(lines)),
    headerLine: 5,
    truth,
    expectedMapping: { customer: 'Customer full name', invoice_number: 'Num', invoice_date: 'Date', due_date: 'Due date', amount: 'Amount', outstanding: 'Open balance' },
    dateOrders: { Date: 'MDY', 'Due date': 'MDY' },
    tallyRefsAlreadySynced: [],
    piiColumns: ['Memo/Description'],
  };
}

// ── 4. Accountant's XLSX ledger, plus a newer export a month later ─────────
function accountantXlsx(version = 1) {
  const base = cleanInvoices(44, 24, 'AC-');
  // In the newer export three open invoices have since been paid in full.
  const paidLater = new Set();
  if (version === 2) {
    let k = 0;
    for (const x of base) {
      if (x.paid === 0 && k < 3) { x.paid = x.amount; x.paymentDate = '2026-11-28'; paidLater.add(x.number); k++; }
    }
  }
  const header = ['Party Name', 'Bill No', 'Bill Date', 'Due Date', 'Bill Amount', 'Amount Received', 'Payment Date', 'Status'];
  const truth = [];
  const aoa = [['Receivables ledger — Fixture Engineering Works'], ['Prepared by accountant'], header];
  for (const x of base) {
    const d = (s) => (s ? new Date(`${s}T00:00:00Z`) : '');
    aoa.push([x.customer, x.number, d(x.invoiceDate), d(x.dueDate), x.amount, x.paid || '', d(x.paymentDate), x.paid >= x.amount ? 'Paid' : x.paid > 0 ? 'Partially paid' : 'Unpaid']);
    truth.push({ kind: 'accept', customer: x.customer, number: x.number, invoice_date: x.invoiceDate, due_date: x.dueDate, amount: x.amount, paid: x.paid, payment_date: x.paymentDate, currency: 'INR' });
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Outstanding');
  return {
    id: `accountant-ledger-v${version}`,
    source: `Accountant spreadsheet (.xlsx with real date cells), ${version === 1 ? 'October' : 'November'} export`,
    filename: `accountant-ledger-v${version}.xlsx`,
    buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }),
    headerLine: 3,
    truth,
    expectedMapping: { customer: 'Party Name', invoice_number: 'Bill No', invoice_date: 'Bill Date', due_date: 'Due Date', amount: 'Bill Amount', paid_amount: 'Amount Received', payment_date: 'Payment Date', status: 'Status' },
    dateOrders: { 'Bill Date': 'DMY', 'Due Date': 'DMY', 'Payment Date': 'DMY' },
    tallyRefsAlreadySynced: [],
    paidLater: [...paidLater],
  };
}

function allFixtures() {
  return [tallyBillsReceivable(), zohoInvoices(), quickbooksInvoiceList(), accountantXlsx(1)];
}

module.exports = { AS_OF, AS_OF_ISO, CANARY, allFixtures, tallyBillsReceivable, zohoInvoices, quickbooksInvoiceList, accountantXlsx };
