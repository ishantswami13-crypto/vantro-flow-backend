// FILE: bench/prometheus/strong-sql.js
// Prometheus IV: a STRONGER conventional baseline. Instead of the analyst
// heuristic ("lines promised between the old and new arrival date"), this
// is what a competent engineer writes from the stated fulfilment rule:
// SQL to pull stock, bill of materials, open sales lines and open supply
// from the raw tables, then a plain allocation in code:
//   - open lines served earliest promised date first (undated last, ties by
//     order reference), all-or-nothing per line;
//   - finished stock first, the remainder built from components (BOM
//     exploded recursively); each unit of need takes the earliest lot;
//   - lots = on-hand stock (available today) + open supply (agreed - received)
//     at its expected date.
// Run before and after the supply change; at risk = on time before, late after.
// Written WITHOUT Deep Core, against the notes a business would give. It is
// developed on the development seed only; the held-out set is run once.

const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const ddMonYY = (s) => { const [d, m, y] = String(s).trim().split(' '); return d && MON[m] ? `20${y}-${MON[m]}-${d.padStart(2, '0')}` : null; };
const slash = (s) => { const t = String(s).trim(); return /^\d{4}\/\d{2}\/\d{2}$/.test(t) ? t.replace(/\//g, '-') : null; };
const num = (s) => Number(String(s).replace(/,/g, '')) || 0;

function plan({ asOf, stock, bom, lines, supply }) {
  const lots = new Map();
  const add = (sku, qty, day) => { if (qty <= 0) return; if (!lots.has(sku)) lots.set(sku, []); lots.get(sku).push({ qty, day }); };
  for (const [sku, q] of stock) add(sku, q, asOf);
  for (const s of supply) add(s.sku, s.open, s.expected || '9999-12-31');
  for (const l of lots.values()) l.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const kids = new Map();
  for (const b of bom) { if (!kids.has(b.parent)) kids.set(b.parent, []); kids.get(b.parent).push(b); }
  const leaves = (sku, mult = 1, seen = new Set()) => {
    const k = kids.get(sku); if (!k) return new Map([[sku, mult]]);
    if (seen.has(sku)) throw new Error(`BOM cycle at ${sku}`);
    const out = new Map(); const s2 = new Set(seen).add(sku);
    for (const b of k) for (const [leaf, q] of leaves(b.child, mult * b.per, s2)) out.set(leaf, (out.get(leaf) || 0) + q);
    return out;
  };
  // Draw qty of sku from a copy of the lots; return the day the last unit is available, or null.
  const draw = (pool, sku, qty) => {
    let need = qty; let day = null;
    for (const lot of pool.get(sku) || []) { if (need <= 0) break; const t = Math.min(lot.qty, need); if (t > 0) { lot.qty -= t; need -= t; day = !day || lot.day > day ? lot.day : day; } }
    return need > 0 ? null : day;
  };
  // Trial copy of only the lots this line can touch (its own SKU and its BOM leaves).
  const clone = (skus) => new Map(skus.filter((k) => lots.has(k)).map((k) => [k, lots.get(k).map((x) => ({ ...x }))]));
  const order = lines.slice().sort((a, b) => {
    if (a.promised && b.promised && a.promised !== b.promised) return a.promised < b.promised ? -1 : 1;
    if (a.promised && !b.promised) return -1; if (!a.promised && b.promised) return 1;
    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });
  const ready = new Map();
  for (const l of order) {
    const touch = [l.sku, ...(kids.has(l.sku) ? leaves(l.sku).keys() : [])];
    const trial = clone(touch);
    let day = null; let ok = true;
    const own = (trial.get(l.sku) || []).filter((x) => x.day === asOf);
    const fromStock = Math.min(own.reduce((s, x) => s + x.qty, 0), l.qty);
    if (fromStock > 0) { day = draw(new Map([[l.sku, own]]), l.sku, fromStock); }
    const rest = l.qty - fromStock;
    if (rest > 0) {
      if (kids.has(l.sku)) { for (const [leaf, per] of leaves(l.sku)) { const d = draw(trial, leaf, rest * per); if (!d) { ok = false; break; } day = !day || d > day ? d : day; } }
      else { const d = draw(trial, l.sku, rest); if (!d) ok = false; else day = !day || d > day ? d : day; }
    }
    if (ok) { for (const [k, v] of trial) lots.set(k, v); ready.set(l.ref, day); } else ready.set(l.ref, null);
  }
  return ready;
}

/** Answer tasks 1, 2, 6, 7 lines with the planner. sys = systemA(...) from experiment.js. */
function atRiskLines(sys, beforeTable, afterTable, asOf) {
  const q = []; const run = (sql) => { const r = sys.exec('run_sql', { sql }); q.push({ sql, chars: JSON.stringify(r).length, ok: r.ok }); if (!r.ok) throw new Error(r.error); return r.rows; };
  const all = (sql) => { const r = sys.db.prepare(sql).all(); q.push({ sql, chars: JSON.stringify(r).length, ok: true, note: 'bulk extract, not returned to an agent' }); return r; };
  const stock = new Map();
  for (const r of all('SELECT "Article Ident" sku, "Physically Present" q FROM vmc_articles')) if (!stock.has(r.sku)) stock.set(r.sku, num(r.q));
  const bom = all('SELECT "Parent Article" parent, "Child Article" child, "Pieces Per Parent" per FROM vmc_structure').map((r) => ({ parent: r.parent, child: r.child, per: num(r.per) || 1 }));
  const lines = all('SELECT "Contract No" ref, "Account Holder" cust, "Article Ident" sku, "Units Remaining" qty, "Contract Tariff" price, "Ccy" ccy, "Handover Due" promised FROM vmc_contracts')
    .map((r) => ({ ref: r.ref, cust: r.cust, sku: r.sku, qty: num(r.qty), price: num(r.price), ccy: r.ccy, promised: slash(r.promised) })).filter((l) => l.qty > 0);
  const sup = (t) => all(`SELECT "Supply Agreement" po, "Provider Org" sup, "Article Ident" sku, "Units Agreed" a, "Units In" i, "Arrival Due" due FROM "${t}"`).map((r) => ({ po: r.po, sup: r.sup, sku: r.sku, open: num(r.a) - num(r.i), expected: ddMonYY(r.due) }));
  const before = sup(beforeTable); const after = sup(afterTable);
  const moved = after.find((a) => { const b = before.find((x) => x.po === a.po); return b && b.expected !== a.expected; });
  const was = moved ? before.find((x) => x.po === moved.po).expected : null;
  const r0 = plan({ asOf, stock, bom, lines, supply: before });
  const r1 = plan({ asOf, stock, bom, lines, supply: after });
  const late = (r, l) => !r.get(l.ref) || (l.promised && r.get(l.ref) > l.promised);
  const risk = lines.filter((l) => l.promised && !late(r0, l) && late(r1, l));
  run(`SELECT COUNT(*) n FROM vmc_contracts`); // one visible query so call counts are comparable
  return { lines: risk, moved: moved ? { po: moved.po, sku: moved.sku, sup: moved.sup, was, now: moved.expected } : null, calls: q };
}

module.exports = { plan, atRiskLines, ddMonYY };
