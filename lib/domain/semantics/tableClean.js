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

module.exports = { dropNonDataRows, isRepeatedHeader, isTotalRow };
