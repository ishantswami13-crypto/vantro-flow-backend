// FILE: lib/domain/discovery/promiseChanges.js
// "Since your last check": what moved between two promise checks. The owner
// runs the check on each day's exports; this compares today's board with the
// last one kept and lists the promises that got worse or better, lines that
// are new or no longer open, and purchase orders whose expected date moved.
//
// Lines are matched by order number + item (+ occurrence for repeats), and
// purchase lines by PO number + item, never by internal hashes, so two
// exports of the same book match even when rows are reordered.
// Pure: no database, no network, no model.

const { daysBetween } = require('../decisions/commitments');

const RANK = { BROKEN: 0, NOT_COVERED: 0, TIGHT: 1, SAFE: 2 };
const day = (d) => (d ? String(d).slice(0, 10) : null);

function keyed(rows, base) {
  const seen = new Map();
  return rows.map((r) => {
    const k = base(r);
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    return { ...r, key: n === 1 ? k : `${k}#${n}` };
  });
}

// What is kept between runs: the board lines and the open purchase lines.
function promiseSnapshot(board, inputs) {
  const items = new Map((inputs.products || []).map((p) => [String(p.id), p.sku || p.name || String(p.id)]));
  return {
    asOfDay: board.asOfDay,
    tightDays: board.tightDays,
    lines: keyed(board.lines.map((l) => ({ orderId: l.orderId, customerName: l.customerName, item: l.productName, quantity: l.quantity, value: l.value, currency: l.currency, neededBy: l.neededBy, readyAt: l.readyAt, slackDays: l.slackDays, state: l.state })), (l) => `${l.orderId}|${l.item}`),
    purchases: keyed((inputs.inbound || []).filter((p) => p.poRef).map((p) => ({ poRef: p.poRef, supplier: p.supplier || null, item: items.get(String(p.productId)) || String(p.productId), openQty: Number(p.quantity) - Number(p.receivedQuantity || 0), expectedAt: day(p.expectedAt) })), (p) => `${p.poRef}|${p.item}`),
  };
}

function comparePromiseSnapshots(prev, cur) {
  const before = new Map(prev.lines.map((l) => [l.key, l]));
  const now = new Map(cur.lines.map((l) => [l.key, l]));
  const worse = [];
  const better = [];
  for (const l of cur.lines) {
    const p = before.get(l.key);
    if (!p || !(p.state in RANK) || !(l.state in RANK)) continue;
    const d = RANK[l.state] - RANK[p.state];
    const row = { orderId: l.orderId, customerName: l.customerName, item: l.item, value: l.value, currency: l.currency, neededBy: l.neededBy, from: p.state, to: l.state, slackFrom: p.slackDays, slackTo: l.slackDays, readyFrom: p.readyAt, readyTo: l.readyAt };
    if (d < 0) worse.push(row);
    else if (d > 0) better.push(row);
  }
  const newLines = cur.lines.filter((l) => !before.has(l.key));
  const closedLines = prev.lines.filter((l) => !now.has(l.key));
  const pb = new Map(prev.purchases.map((p) => [p.key, p]));
  const pn = new Set(cur.purchases.map((p) => p.key));
  const poMoves = [];
  const poQtyChanges = [];
  for (const p of cur.purchases) {
    const o = pb.get(p.key);
    if (o && o.expectedAt && p.expectedAt && o.expectedAt !== p.expectedAt) poMoves.push({ poRef: p.poRef, supplier: p.supplier, item: p.item, from: o.expectedAt, to: p.expectedAt, days: daysBetween(o.expectedAt, p.expectedAt) });
    if (o && Number.isFinite(o.openQty) && Number.isFinite(p.openQty) && o.openQty !== p.openQty) poQtyChanges.push({ poRef: p.poRef, supplier: p.supplier, item: p.item, from: o.openQty, to: p.openQty });
  }
  poMoves.sort((a, b) => b.days - a.days);
  const byWorst = (a, b) => RANK[a.to] - RANK[b.to] || (a.slackTo ?? 1e9) - (b.slackTo ?? 1e9);
  return {
    since: prev.asOfDay,
    asOfDay: cur.asOfDay,
    worse: worse.sort(byWorst),
    better: better.sort(byWorst),
    newLines,
    closedLines,
    poMoves,
    poQtyChanges,
    newPurchases: cur.purchases.filter((p) => !pb.has(p.key)),
    closedPurchases: prev.purchases.filter((p) => !pn.has(p.key)),
  };
}

module.exports = { promiseSnapshot, comparePromiseSnapshots };
