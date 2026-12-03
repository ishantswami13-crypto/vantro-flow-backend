// F13 collected-cash contract. Expected figures are worked out by hand in the
// comments, never by calling the code under test.
// Run: node lib/finance/collected.test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { collectedCash, collectedByRow, collectedText, collectionsForecast } = require('./collected');

let pass = 0; let fail = 0;
const check = (name, ok, detail) => { if (ok) { pass += 1; console.log(`  ✅ ${name}`); } else { fail += 1; console.log(`  ❌ ${name}`, detail === undefined ? '' : JSON.stringify(detail)); } };

const NOW = Date.UTC(2026, 11, 3, 12);
const D = (o) => new Date(NOW + o * 86_400_000).toISOString().slice(0, 10);

const ROWS = [
  // INR
  { id: 1, customer_name: 'Sharma Engineering Works', invoice_number: 'IN-1', invoice_amount: 150000, payment_status: 'Paid', payment_date: D(-3), currency: 'INR' },
  { id: 2, customer_name: 'Sharma Engineering Works', invoice_number: 'IN-1', invoice_amount: 150000, payment_status: 'Paid', payment_date: D(-3), currency: 'INR' }, // same payment imported twice
  { id: 3, customer_name: 'Iyer & Sons', invoice_number: 'IN-2', invoice_amount: 80000, payment_amount: 30000.5, payment_status: 'Partial', payment_date: D(-2), currency: 'INR' },
  { id: 4, customer_name: 'Iyer & Sons', invoice_number: 'IN-3', invoice_amount: 60000, payment_amount: 60000, payment_status: 'Cancelled', payment_date: D(-1), currency: 'INR' }, // void: not cash
  { id: 5, customer_name: 'Iyer & Sons', invoice_number: 'CR-1', invoice_amount: -15000, payment_status: 'Paid', payment_date: D(-1), currency: 'INR' }, // credit note: not cash
  { id: 6, customer_name: 'Gupta Traders', invoice_number: 'IN-4', invoice_amount: 50000, payment_amount: 45000, payment_status: 'Paid', payment_date: D(-4), currency: 'INR' }, // 5,000 discount
  { id: 7, customer_name: 'Gupta Traders', invoice_number: 'IN-5', invoice_amount: 35000, payment_amount: 35000, payment_status: 'Bezahlt', payment_date: D(-4), currency: 'INR' }, // unreviewed word
  { id: 8, customer_name: 'Old Payer', invoice_number: 'IN-6', invoice_amount: 99000, payment_status: 'Paid', payment_date: D(-200), currency: 'INR' }, // outside 90 days
  { id: 9, customer_name: 'Undated Ltd', invoice_number: 'IN-7', invoice_amount: 12000, payment_status: 'Paid', payment_date: '03/04/2026', currency: 'INR' }, // ambiguous date
  { id: 10, customer_name: 'No Currency Co', invoice_number: 'IN-8', invoice_amount: 1000, payment_status: 'Paid', payment_date: D(-5), currency: '' },
  // USD with a conflicting copy (collected 2,000 vs 1,500: keep 1,500)
  { id: 11, customer_name: 'Cascade Robotics Inc', invoice_number: 'US-1', invoice_amount: 2000, payment_amount: 2000, payment_status: 'Paid', payment_date: D(-6), currency: 'USD' },
  { id: 12, customer_name: 'Cascade Robotics Inc', invoice_number: 'US-1', invoice_amount: 2000, payment_amount: 1500, payment_status: 'Partial', payment_date: D(-6), currency: 'USD' },
  // JPY (0 decimals), KWD (3 decimals), CNY customers sharing a number
  { id: 13, customer_name: '株式会社トヨダ部品', invoice_number: 'T-1', invoice_amount: 4560000, payment_amount: 560000, payment_status: 'Partial', payment_date: D(-7), currency: 'JPY' },
  { id: 14, customer_name: 'شركة الخليج للتجارة', invoice_number: 'KW-1', invoice_amount: 1250.125, payment_status: 'Paid', payment_date: D(-8), currency: 'KWD' },
  { id: 15, customer_name: 'شركة الخليج للتجارة', invoice_number: 'KW-2', invoice_amount: 100.001, payment_status: 'Paid', payment_date: D(-8), currency: 'KWD' },
  { id: 16, customer_name: '上海精密机械', invoice_number: 'CN-100', invoice_amount: 7000, payment_status: 'Paid', payment_date: D(-1), currency: 'CNY' },
  { id: 17, customer_name: '深圳华强电子', invoice_number: 'CN-100', invoice_amount: 3000, payment_status: 'Paid', payment_date: D(-1), currency: 'CNY' }, // different customer, same number
  // open bill with no payment
  { id: 18, customer_name: 'Pending Pvt', invoice_number: 'IN-9', invoice_amount: 7000, payment_status: 'Pending', currency: 'INR' },
];

// ── All time ─────────────────────────────────────────────────────────────
const all = collectedCash(ROWS, { baseCurrency: 'INR' });
// INR: 150,000 (once) + 30,000.5 + 45,000 + 99,000 + 12,000 + 1,000 (assumed) = 337,000.5
check('INR all time 337,000.50', all.by_currency.INR?.collected === 337000.5, all.by_currency.INR);
check('currencies never added', all.currencies.join() === 'CNY,INR,JPY,KWD,USD' && !('total' in all), all.currencies);
check('USD conflict keeps the smaller cash (1,500)', all.by_currency.USD?.collected === 1500 && all.conflicts.length === 1, all.by_currency.USD);
check('JPY partial payment 560,000', all.by_currency.JPY?.collected === 560000);
check('KWD exact to the fils (1,350.126)', all.by_currency.KWD?.collected === 1350.126, all.by_currency.KWD);
check('two CNY customers with one number are two payments (10,000)', all.by_currency.CNY?.collected === 10000 && all.by_currency.CNY.payments === 2);
check('duplicate counted once and listed', all.duplicates.length === 1 && all.duplicates[0].invoice_number === 'IN-1');
check('unreviewed status left out and listed', all.unrecognized.length === 1 && all.unrecognized[0].status === 'Bezahlt');
check('missing currency disclosed', all.assumed_currency_rows === 1);
check('base figure is INR only', all.base_collected === 337000.5 && all.other_currencies.map((o) => o.currency).join() === 'CNY,JPY,KWD,USD');

// ── Last 7 days (D(-6)..D(0)) ────────────────────────────────────────────
const week = collectedCash(ROWS, { baseCurrency: 'INR', from: D(-6), to: D(0) });
// INR: 150,000 + 30,000.5 + 45,000 + 1,000 = 226,000.5 ; ambiguous date left out ; D(-200) out of window
check('INR last 7 days 226,000.50', week.by_currency.INR?.collected === 226000.5, week.by_currency.INR);
check('ambiguous payment date left out and listed', week.undated.length === 1 && week.undated[0].invoice_number === 'IN-7');
check('JPY D(-7) outside a 7-day window', !week.by_currency.JPY && !week.by_currency.KWD);
check('USD D(-6) inside', week.by_currency.USD?.collected === 1500);
check('text lists each currency', collectedText(week) === '₹2,26,001; CNY 10,000; USD 1,500', collectedText(week));
let threw = false;
try { collectedCash(ROWS, { from: '03/04/2026' }); } catch { threw = true; }
check('ambiguous window refused', threw);

// ── Forecast ─────────────────────────────────────────────────────────────
const f = collectionsForecast(ROWS, { baseCurrency: 'INR', days: 30, now: NOW });
const inr = f.per_currency.find((p) => p.currency === 'INR');
// 90-day INR cash = 226,000.5 + (JPY etc. separate); D(-200) excluded; ambiguous excluded => 226,000.5
check('forecast uses the last 90 days only', inr.collected_last_90_days === 226000.5, inr);
// avg daily = 226000.5/90 = 2511.116...; expected 30 days = 2511.117*0.8*30 = 60266.8 -> 60267
check('forecast expected INR over 30 days = 60,267', inr.expected === 60267, inr);
check('forecast is per currency', f.per_currency.length === 5 && f.notes.some((n) => /never added/.test(n)));

const empty = collectedCash([], {});
check('empty ledger: no currencies, zero base', empty.currencies.length === 0 && empty.base_collected === 0 && collectedText(empty) === '₹0');

// Per-row view (analytics facts): one bill imported twice contributes once;
// cancelled and credit rows contribute nothing.
const byRow = collectedByRow(ROWS);
check('per row: duplicate copy counted once (one of ids 1/2 holds 150,000)', [byRow.get('1'), byRow.get('2')].filter((v) => v === 150000).length === 1 && !(byRow.has('1') && byRow.has('2')), [byRow.get('1'), byRow.get('2')]);
check('per row: part-payment 30,000.5; cancelled and credit note absent', byRow.get('3') === 30000.5 && !byRow.has('4') && !byRow.has('5'), [byRow.get('3'), byRow.get('4'), byRow.get('5')]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
