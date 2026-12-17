// FILE: lib/domain/semantics/tableClean.js
// Rows in an export that are not data: the header repeated at each printed
// page (Tally and many ERPs print-to-CSV that way) and total / subtotal rows
// ("Grand Total", 合計). Left in, they read as a PO numbered "PO" with a date
// of "ETA", or an order of 999 units, and can stop a column being recognised.
//
// Conservative on purpose: a repeated header must match the header cell for
// cell (at least 3 cells, 80% of the row's filled cells); a total row must
// have a total label as its only text, with every other filled cell a number.
// Anything else stays and goes through the normal row checks.
// Pure: no database, no network, no model.

const norm = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();
const TOTAL = /^(grand\s*|sub\s*-?\s*|page\s*|party\s*)?totals?\b[\s:.-]*$|^(合計|總計|总计|小計|小计|合计|累計|累计)[\s:：]*$/i;
const NUMBERISH = /^[-+(]?\s*(rs\.?|inr|₹|nt\$|\$|usd|twd)?\s*[\d,.\s]+\s*\)?\s*(dr|cr|nos|pcs|units?)?\.?$/i;

function isRepeatedHeader(headers, row) {
  const filled = row.map((v, i) => [norm(v), i]).filter(([v]) => v);
  if (filled.length < 3) return false;
  const same = filled.filter(([v, i]) => v === norm(headers[i])).length;
  return same >= 3 && same / filled.length >= 0.8;
}

function isTotalRow(row) {
  const filled = row.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
  if (!filled.length) return false;
  const text = filled.filter((v) => !NUMBERISH.test(v));
  return text.length === 1 && TOTAL.test(text[0]);
}

/** { headers, rows } -> { rows, dropped: [{ kind: 'REPEATED_HEADER'|'TOTAL', label, after }] } */
function dropNonDataRows({ headers, rows }) {
  const kept = [];
  const dropped = [];
  for (const r of rows) {
    const kind = isRepeatedHeader(headers, r) ? 'REPEATED_HEADER' : isTotalRow(r) ? 'TOTAL' : null;
    if (!kind) { kept.push(r); continue; }
    const prev = kept[kept.length - 1];
    dropped.push({ kind, label: kind === 'TOTAL' ? r.map((v) => String(v || '').trim()).find((v) => v && !NUMBERISH.test(v)) : null, after: prev ? String(prev.find((v) => String(v || '').trim()) || '').trim() : null });
  }
  return { rows: kept, dropped };
}

// A date column saved from a spreadsheet as "General" arrives as Excel day
// numbers (46353 = 27 Nov 2026). Converted only when the header names a date
// and nearly every value is a whole number in 2000..2050; anything else is
// left for the normal date checks.
const DATE_HEADER = /date|due|eta|etd|deliver|ship by|promise|expected|\bdt\b|日期|交期|到貨|到货|交貨|交货/i;
// "Amount Due", "Days Due": money or counts, never dates.
const NOT_DATE_HEADER = /amount|amt|value|balance|\bbal\b|total|\brs\b|\binr\b|price|rate|qty|quantity|days|金額|金额|數量|数量/i;
const SERIAL_MIN = 36526; // 2000-01-01
const SERIAL_MAX = 54789; // 2050-01-01
function serialToDay(n) { return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10); }
function excelSerialDates({ headers, rows }) {
  const converted = [];
  let out = rows;
  headers.forEach((h, c) => {
    if (!DATE_HEADER.test(String(h)) || NOT_DATE_HEADER.test(String(h))) return;
    const vals = rows.map((r) => String(r[c] == null ? '' : r[c]).trim()).filter(Boolean);
    if (vals.length < 2) return;
    const ok = vals.filter((v) => /^\d{5}$/.test(v) && Number(v) >= SERIAL_MIN && Number(v) <= SERIAL_MAX).length;
    if (ok / vals.length < 0.9) return;
    const sample = vals.find((v) => /^\d{5}$/.test(v));
    converted.push({ header: h, example: `${sample} = ${serialToDay(Number(sample))}` });
    out = out.map((r) => { const v = String(r[c] == null ? '' : r[c]).trim(); if (!/^\d{5}$/.test(v)) return r; const x = r.slice(); x[c] = serialToDay(Number(v)); return x; });
  });
  return { rows: out, converted };
}

// Prices written with their unit ("1,250.50/pcs", "₹480 per pc"): the unit
// is dropped so the number reads; only when most of a column is written so.
const PER_UNIT = /^\s*((?:rs\.?|inr|₹|nt\$|\$|usd|twd)?\s*[\d][\d,]*(?:\.\d+)?)\s*(?:\/|per\s+)\s*(pcs?|nos?|no\.|units?|ea|each|kgs?|kg|g|mtrs?|m|ltrs?|l|sets?|box(?:es)?|pairs?|rolls?|bags?|dozens?|ton(?:ne)?s?|sqft|件|個|个|台|組|组|套|只|支)\.?\s*$/i;
function perUnitNumbers({ headers, rows }) {
  const converted = [];
  let out = rows;
  headers.forEach((h, c) => {
    const vals = rows.map((r) => String(r[c] == null ? '' : r[c]).trim()).filter(Boolean);
    if (!vals.length) return;
    const hits = vals.filter((v) => PER_UNIT.test(v));
    if (hits.length / vals.length < 0.5) return;
    converted.push({ header: h, example: hits[0] });
    out = out.map((r) => { const m = String(r[c] == null ? '' : r[c]).match(PER_UNIT); if (!m) return r; const x = r.slice(); x[c] = m[1].trim(); return x; });
  });
  return { rows: out, converted };
}

// Tally and hand-kept sheets write zero as "Nil" in a number column. Left
// as text, the whole column stops looking numeric and goes unread (a stock
// column then plans every order as if nothing is on hand). Only a column
// whose other values are all numbers is touched.
const NIL = /^(nil|none|zero)$/i;
const NUMBER_CELL = /^\(?-?[\d,]*\.?\d+\)?(\s*[A-Za-z]{1,4}\.?)?$/;

function nilAsZero({ headers, rows }) {
  const converted = [];
  let out = rows;
  headers.forEach((h, c) => {
    const vals = rows.map((r) => String(r[c] == null ? '' : r[c]).trim()).filter((v) => v && v !== '-' && v !== '\u2014');
    const nils = vals.filter((v) => NIL.test(v));
    if (!nils.length || nils.length === vals.length) return;
    if (!vals.every((v) => NIL.test(v) || NUMBER_CELL.test(v))) return;
    converted.push({ header: h, example: nils[0], count: nils.length });
    out = out.map((r) => { if (!NIL.test(String(r[c] == null ? '' : r[c]).trim())) return r; const x = r.slice(); x[c] = '0'; return x; });
  });
  return { rows: out, converted };
}

module.exports = { dropNonDataRows, isRepeatedHeader, isTotalRow, excelSerialDates, perUnitNumbers, nilAsZero };
