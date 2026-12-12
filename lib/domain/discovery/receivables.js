// FILE: lib/domain/discovery/receivables.js
// Bill-wise receivables from the rows the Tally bridge produces
// (tally-connector/tally-sync.mjs: Opening Bill, Sales, Receipt, Credit Note),
// and the one cross-system finding the Tally demo needs: a customer whose
// order is put at risk by an operations event also owes money that is
// overdue. Pure: no database, no network, no model.
//
// Settlement follows Tally's bill-wise convention as the bridge reports it:
// a Sales voucher's "new" bill raises a bill under its own name, a Receipt or
// Credit Note's "against" allocation reduces the named bill. Receipts with no
// bill named (on account) are reported, never guessed onto a bill.
// The production import (lib/services/tallyImport.service.js) does the same
// against the database; this is the in-memory equivalent for a demo or a
// dry run and is checked against hand-worked figures in its tests.

const r2 = (n) => Math.round(n * 100) / 100;
const dayMs = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs);

function billwise(rows, { asOfDay }) {
  const bills = new Map();
  const onAccount = [];
  const evidence = (r) => ({ source: 'Tally', voucherType: r.type, voucherNo: r.voucherNo, date: r.date, amount: r.amount });
  for (const r of rows) {
    if (r.type === 'Opening Bill' || r.type === 'Sales') {
      const name = (r.bills || []).find((b) => b.type === 'new')?.name || r.voucherNo;
      bills.set(`${r.party}|${name}`, { party: r.party, bill: name, date: r.date, dueDate: r.dueDate, raised: r.amount, settled: 0, settlements: [], evidence: [evidence(r)] });
    }
  }
  for (const r of rows) {
    if (r.type !== 'Receipt' && r.type !== 'Credit Note') continue;
    const against = (r.bills || []).filter((b) => b.type === 'against');
    if (!against.length) { onAccount.push(evidence(r)); continue; }
    for (const a of against) {
      const b = bills.get(`${r.party}|${a.name}`);
      if (!b) { onAccount.push({ ...evidence(r), note: `names bill ${a.name}, which is not in the export` }); continue; }
      b.settled = r2(b.settled + a.amount);
      b.settlements.push({ voucherNo: r.voucherNo, date: r.date, amount: a.amount });
      b.evidence.push(evidence(r));
    }
  }
  const open = [];
  for (const b of bills.values()) {
    const outstanding = r2(b.raised - b.settled);
    if (outstanding <= 0) continue;
    const daysOverdue = b.dueDate ? daysBetween(b.dueDate, asOfDay) : null;
    open.push({ ...b, outstanding, daysOverdue, overdue: daysOverdue != null && daysOverdue > 0 });
  }
  open.sort((a, b) => (b.daysOverdue ?? -1e9) - (a.daysOverdue ?? -1e9));
  const byCustomer = new Map();
  for (const b of open) {
    const c = byCustomer.get(b.party) || { party: b.party, outstanding: 0, overdue: 0, oldestDaysOverdue: null, bills: [] };
    c.outstanding = r2(c.outstanding + b.outstanding);
    if (b.overdue) c.overdue = r2(c.overdue + b.outstanding);
    if (b.overdue && (c.oldestDaysOverdue == null || b.daysOverdue > c.oldestDaysOverdue)) c.oldestDaysOverdue = b.daysOverdue;
    c.bills.push(b.bill);
    byCustomer.set(b.party, c);
  }
  const customers = [...byCustomer.values()].sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding);
  const sum = (xs) => r2(xs.reduce((s, x) => s + x, 0));
  return {
    asOfDay,
    totals: {
      bills: open.length,
      customers: customers.length,
      outstanding: sum(open.map((b) => b.outstanding)),
      overdue: sum(open.filter((b) => b.overdue).map((b) => b.outstanding)),
      over90: sum(open.filter((b) => b.daysOverdue > 90).map((b) => b.outstanding)),
    },
    bills: open,
    customers,
    onAccount,
  };
}

/**
 * Join an operations finding (customers whose orders are now late) with the
 * receivables position. Everything is a calculation from the two sources;
 * the carrying cost uses a named cost-of-money assumption, nothing else.
 */
function creditExposureAtRisk(recv, finding, { costOfMoneyPctPerYear = 12 } = {}) {
  if (!finding || !finding.assessment) return [];
  const out = [];
  const lines = finding.assessment.atRisk || [];
  for (const party of [...new Set(lines.map((l) => l.customerName))]) {
    const c = recv.customers.find((x) => x.party.toLowerCase() === String(party).toLowerCase());
    if (!c) continue;
    const orderValue = r2(lines.filter((l) => l.customerName === party).reduce((s, l) => s + (l.value || 0), 0));
    const oldest = recv.bills.filter((b) => b.party === c.party && b.overdue).sort((a, b) => b.daysOverdue - a.daysOverdue)[0] || null;
    out.push({
      customer: c.party,
      orders: lines.filter((l) => l.customerName === party).map((l) => l.orderId),
      orderValueAtRisk: orderValue,
      outstanding: c.outstanding,
      overdue: c.overdue,
      oldestOverdueBill: oldest ? { bill: oldest.bill, outstanding: oldest.outstanding, daysOverdue: oldest.daysOverdue, evidence: oldest.evidence } : null,
      exposureIfDispatched: r2(c.outstanding + orderValue),
      carryingCostPerDay: r2(c.overdue * (costOfMoneyPctPerYear / 100) / 365),
      basis: `overdue x ${costOfMoneyPctPerYear}% a year / 365 (ASSUMPTION: cost of money; replace with the business's borrowing rate)`,
    });
  }
  return out.sort((a, b) => b.overdue - a.overdue);
}

module.exports = { billwise, creditExposureAtRisk, daysBetween };
