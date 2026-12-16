// FILE: lib/domain/decisions/interventions.js
// Supplier delay: compare what the business could do, in money, with the
// assumptions named and their influence measured.
//
// Every option is evaluated by re-running the same fulfilment plan
// (commitments.planFulfilment) under that option, so "which orders end up
// late" is calculated, not estimated. Money then comes from three sources,
// kept apart in the output:
//   CALCULATED  late order value, days late, units short (from the plan)
//   ASSUMPTION  named inputs with a low/base/high range: the late-delivery
//               penalty per week, its cap, the cost of money, an expedite
//               quote, an alternative supplier's premium. Defaults are
//               placeholders to be replaced by the business's own terms.
//   UNKNOWN     effects nothing here can measure (goodwill of telling a
//               customer early). Named, never priced.
// No probabilities are produced. Sensitivity is exact: every cost is linear
// in each assumption, so the break-even value where the preferred option
// changes is solved, not sampled.

const { planFulfilment, daysBetween } = require('./commitments');

const DEFAULT_ASSUMPTIONS = {
  latePenaltyPctPerWeek: { low: 0, base: 0.5, high: 2, source: 'ASSUMPTION', note: 'liquidated damages or discount per week late, % of the late line value; replace with the contract terms' },
  penaltyCapPct: { base: 5, source: 'ASSUMPTION', note: 'maximum penalty, % of the late line value' },
  costOfMoneyPctPerYear: { low: 9, base: 12, high: 18, source: 'ASSUMPTION', note: 'working-capital cost of revenue collected later' },
  expedite: { available: false, newDay: null, cost: null, source: 'ASSUMPTION', note: 'a supplier quote: the earlier date they can deliver and what it costs' },
  altSource: { available: false, leadDays: null, unitPremium: null, supplier: null, source: 'ASSUMPTION', note: 'another supplier for the short units: lead time and premium per unit' },
};

const r2 = (n) => Math.round(n * 100) / 100;

function mergeAssumptions(a = {}) {
  const out = JSON.parse(JSON.stringify(DEFAULT_ASSUMPTIONS));
  for (const [k, v] of Object.entries(a)) out[k] = { ...(out[k] || {}), ...v, source: v.source || 'PROVIDED' };
  return out;
}

// Outcome of one plan for the order lines we care about.
function outcome(plan, focus) {
  const lines = plan.filter((l) => focus.has(l.orderLineId));
  const late = lines.filter((l) => l.status === 'LATE' || l.status === 'NOT_COVERED');
  return {
    late: late.map((l) => ({ orderId: l.orderId, orderLineId: l.orderLineId, customerName: l.customerName, value: r2((l.unitPrice || 0) * l.quantity), slipDays: l.status === 'LATE' ? l.slipDays : null, status: l.status })),
    onTime: lines.filter((l) => l.status === 'ON_TIME').map((l) => l.orderId),
  };
}

// Cost of an outcome under one set of assumption values. Uncovered lines
// are charged the capped penalty (their date is unknown).
function lateCost(o, rate, capPct, moneyPct) {
  let penalty = 0;
  let money = 0;
  for (const l of o.late) {
    const weeks = l.slipDays == null ? Infinity : l.slipDays / 7;
    penalty += l.value * Math.min(capPct, rate * weeks) / 100;
    money += l.slipDays == null ? 0 : l.value * (moneyPct / 100) * (l.slipDays / 365);
  }
  return { penalty: r2(penalty), costOfMoney: r2(money) };
}

/**
 * ctx: { asOfDay, inputs (plannerInputs), delayedLine: { purchaseLineId,
 *        productId, originalExpectedAt, expectedAt } }
 * Returns { options, recommendation, sensitivity, stress, assumptions }.
 */
function compareInterventions(ctx, assumptionsIn = {}) {
  const A = mergeAssumptions(assumptionsIn);
  const { asOfDay, inputs, delayedLine } = ctx;
  const base = { asOfDay, orderLines: inputs.orderLines, stock: inputs.stock, inbound: inputs.inbound, bom: inputs.bom, buildDays: inputs.buildDays || null, buildSlots: inputs.buildSlots || null };
  const relied = planFulfilment({ ...base, overrides: { [delayedLine.purchaseLineId]: delayedLine.originalExpectedAt } });
  const now = planFulfilment(base);
  // Focus: lines that were on time as relied on. Lines already late are
  // excluded from every option's cost alike.
  const focus = new Set(relied.filter((l) => l.status === 'ON_TIME').map((l) => l.orderLineId));
  const atRiskIds = new Set(now.filter((l) => focus.has(l.orderLineId) && l.status !== 'ON_TIME').map((l) => l.orderLineId));

  const options = [];
  const add = (o) => options.push(o);
  const nowOut = outcome(now, focus);
  add({ key: 'DO_NOTHING', label: 'Do nothing now', outcome: nowOut, directCost: 0, dependencies: [], risks: ['Customers learn of the delay on the promised day.'], unknowns: [] });
  add({ key: 'NOTIFY', label: 'Tell the affected customers now', outcome: nowOut, directCost: 0, dependencies: ['owner approval of the customer messages'], risks: ['Customer may cancel or source elsewhere.'], unknowns: ['Effect of early notice on goodwill and on penalties is not measured; some contracts waive penalties with notice.'] });

  if (A.expedite.available && A.expedite.newDay) {
    const plan = planFulfilment({ ...base, overrides: { [delayedLine.purchaseLineId]: A.expedite.newDay } });
    add({ key: 'EXPEDITE', label: `Pay the supplier to deliver by ${A.expedite.newDay}`, outcome: outcome(plan, focus), directCost: A.expedite.cost, costKnown: A.expedite.cost != null, dependencies: ['supplier confirms the date in writing', 'spend approval'], risks: ['The supplier misses the expedited date too.'], unknowns: [] });
  }

  // Re-prioritise: serve the at-risk lines in order of value per unit of
  // delayed item, ahead of other lines due later. Calculated, not assumed.
  {
    const val = new Map(now.map((l) => [l.orderLineId, (l.unitPrice || 0) * l.quantity]));
    const priority = (a, b) => {
      const pa = atRiskIds.has(a.orderLineId) ? 1 : 0;
      const pb = atRiskIds.has(b.orderLineId) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (pa && pb) return (val.get(b.orderLineId) || 0) - (val.get(a.orderLineId) || 0);
      return 0;
    };
    const plan = planFulfilment({ ...base, priority });
    const o = outcome(plan, focus);
    const moved = o.late.filter((l) => !atRiskIds.has(l.orderLineId));
    add({ key: 'REALLOCATE', label: 'Give available stock to the at-risk orders first', outcome: o, directCost: 0, moved: moved.map((l) => ({ orderId: l.orderId, customerName: l.customerName })), dependencies: ['owner approval', moved.length ? `telling ${moved.length} other order(s) that now slip` : null].filter(Boolean), risks: moved.length ? ['Moves the delay onto other customers.'] : [], unknowns: [] });
  }

  if (A.altSource.available && A.altSource.leadDays != null) {
    const line = inputs.inbound.find((l) => l.purchaseLineId === delayedLine.purchaseLineId);
    const remaining = line ? Number(line.quantity) - Number(line.receivedQuantity || 0) : 0;
    // Buy only what the at-risk lines draw from the delayed line.
    const needed = relied.filter((l) => atRiskIds.has(l.orderLineId)).reduce((s, l) => s + Number(l.fromPurchaseLines[delayedLine.purchaseLineId] || 0), 0);
    const qty = Math.min(remaining, Math.ceil(needed));
    const at = new Date(Date.parse(`${asOfDay}T00:00:00Z`) + A.altSource.leadDays * 86400000).toISOString().slice(0, 10);
    const inbound = [...inputs.inbound, { purchaseLineId: 'alt-source', productId: delayedLine.productId, quantity: qty, receivedQuantity: 0, expectedAt: at }];
    const plan = planFulfilment({ ...base, inbound });
    add({ key: 'ALT_SOURCE', label: `Buy ${qty} from ${A.altSource.supplier || 'another supplier'} for ${at}`, outcome: outcome(plan, focus), directCost: A.altSource.unitPremium == null ? null : r2(qty * A.altSource.unitPremium), costKnown: A.altSource.unitPremium != null, units: qty, dependencies: ['quote from the other supplier', 'spend approval', 'the delayed order is reduced or kept as stock'], risks: ['Quality and lead time of a new supplier are unproven.'], unknowns: [] });
  }

  const evalAt = (rate, moneyPct) => options.map((o) => {
    const c = lateCost(o.outcome, rate, A.penaltyCapPct.base, moneyPct);
    const direct = o.directCost == null ? null : o.directCost;
    return { key: o.key, ...c, direct, total: direct == null ? null : r2(c.penalty + c.costOfMoney + direct) };
  });
  const scenarios = {};
  for (const lvl of ['low', 'base', 'high']) scenarios[lvl] = evalAt(A.latePenaltyPctPerWeek[lvl], A.costOfMoneyPctPerYear[lvl] ?? A.costOfMoneyPctPerYear.base);
  for (const o of options) {
    const b = scenarios.base.find((x) => x.key === o.key);
    o.money = { lateValue: r2(o.outcome.late.reduce((s, l) => s + l.value, 0)), lateLines: o.outcome.late.length, penaltyBase: b.penalty, costOfMoneyBase: b.costOfMoney, directCost: o.directCost, totalBase: b.total,
      totalRange: { low: scenarios.low.find((x) => x.key === o.key).total, high: scenarios.high.find((x) => x.key === o.key).total } };
  }

  // Recommendation: lowest base total; ties go to the option with fewer
  // dependencies. NOTIFY ties DO_NOTHING on money, and is preferred because
  // its unmeasured effect is not negative for the business.
  const ranked = options.filter((o) => o.money.totalBase != null).sort((a, b) => a.money.totalBase - b.money.totalBase || (a.key === 'NOTIFY' ? -1 : b.key === 'NOTIFY' ? 1 : a.dependencies.length - b.dependencies.length));
  const best = ranked[0];
  const runnerUp = ranked.find((o) => o.key !== best.key && !(best.key === 'NOTIFY' && o.key === 'DO_NOTHING'));

  // Sensitivity: break-even values (exact, costs are linear).
  // The penalty flip is checked against every other priced option, not only
  // the runner-up at base: options that tie the best at base (REALLOCATE
  // that moves nothing, DO_NOTHING next to NOTIFY) never flip, and testing
  // only them hid a cheaper option at higher penalties (found on the Apex
  // Tally demo: ALT_SOURCE beats NOTIFY from about 5.4% per week).
  const sensitivity = [];
  if (runnerUp) {
    const pen = (o, r) => lateCost(o.outcome, r, A.penaltyCapPct.base, A.costOfMoneyPctPerYear.base);
    const totalAt = (o, r) => { const c = pen(o, r); return c.penalty + c.costOfMoney + (o.directCost || 0); };
    const rivals = ranked.filter((o) => o.key !== best.key && !(best.key === 'NOTIFY' && o.key === 'DO_NOTHING'));
    // Penalty rate: find where the best is first undercut, scanning the cap-
    // bounded piecewise-linear cost on a fine grid (exact to 0.01 %/week).
    // The scan runs outward from the base rate in both directions. (Found on
    // the Kestrel manufacturing demo: scanning up from 0 reported "NOTIFY
    // becomes cheaper than EXPEDITE at 0% or more" when EXPEDITE is cheapest
    // at the base rate and NOTIFY only below it. When the best option is
    // also best at 0%, the upward result is the same as before.)
    const undercut = (r) => {
      const tb = totalAt(best, r);
      return rivals.map((o) => ({ o, t: totalAt(o, r) })).filter((x) => x.t < tb - 0.005).sort((a, b) => a.t - b.t)[0] || null;
    };
    const baseRate = A.latePenaltyPctPerWeek.base;
    const steps = Math.round(baseRate * 100);
    let flip = null;
    let flipTo = null;
    for (let i = steps; i <= 1000 && flip == null; i++) { const u = undercut(i / 100); if (u) { flip = r2(i / 100); flipTo = u.o.key; } }
    sensitivity.push({ assumption: 'latePenaltyPctPerWeek', base: baseRate, flipsTo: flipTo, at: flip, statement: flip == null ? `${best.key} stays cheapest for any penalty from ${steps ? `${baseRate}` : '0'} to 10% per week.` : `${flipTo} becomes cheaper than ${best.key} at a penalty of ${flip}% per week or more.` });
    let below = null;
    let belowTo = null;
    for (let i = steps; i >= 0 && below == null; i--) { const u = undercut(i / 100); if (u) { below = r2(i / 100); belowTo = u.o.key; } }
    if (below != null) sensitivity.push({ assumption: 'latePenaltyPctPerWeek', direction: 'below', base: baseRate, flipsTo: belowTo, below, statement: `${belowTo} is cheaper than ${best.key} if the late-delivery penalty is ${below}% per week or less.` });
  }
  const exp = options.find((o) => o.key === 'EXPEDITE');
  if (exp) {
    const others = options.filter((o) => o.key !== 'EXPEDITE' && o.money.totalBase != null);
    const bestOther = others.sort((a, b) => a.money.totalBase - b.money.totalBase)[0];
    const lateOnly = exp.money.penaltyBase + exp.money.costOfMoneyBase;
    const breakEven = r2(bestOther.money.totalBase - lateOnly);
    sensitivity.push({ assumption: 'expedite.cost', base: A.expedite.cost, breakEven, statement: breakEven > 0 ? `Expediting is worth paying up to ${breakEven} (base assumptions); above that, ${bestOther.key} costs less.` : `Expediting cannot beat ${bestOther.key} at any price under base assumptions.` });
  }
  const alt = options.find((o) => o.key === 'ALT_SOURCE');
  if (alt && alt.units) {
    const others = options.filter((o) => o.key !== 'ALT_SOURCE' && o.money.totalBase != null);
    const bestOther = others.sort((a, b) => a.money.totalBase - b.money.totalBase)[0];
    const lateOnly = alt.money.penaltyBase + alt.money.costOfMoneyBase;
    const be = r2((bestOther.money.totalBase - lateOnly) / alt.units);
    sensitivity.push({ assumption: 'altSource.unitPremium', base: A.altSource.unitPremium, breakEven: be, statement: be > 0 ? `The other supplier is worth up to ${be} extra per unit.` : `The other supplier cannot beat ${bestOther.key} at any premium under base assumptions.` });
  }

  // Stress: the supplier slips a further 7 days. Expedite and alternative
  // sources are taken at their own dates (that is what they buy).
  const further = new Date(Date.parse(`${String(delayedLine.expectedAt).slice(0, 10)}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  const worse = planFulfilment({ ...base, overrides: { [delayedLine.purchaseLineId]: further } });
  const stress = { scenario: `supplier slips 7 more days, to ${further}`, doNothingLateLines: outcome(worse, focus).late.length, doNothingLateValue: r2(outcome(worse, focus).late.reduce((s, l) => s + l.value, 0)) };

  return {
    delayDays: daysBetween(String(delayedLine.originalExpectedAt).slice(0, 10), String(delayedLine.expectedAt).slice(0, 10)),
    atRisk: [...atRiskIds],
    options,
    recommendation: best ? { key: best.key, label: best.label, totalBase: best.money.totalBase, robust: sensitivity.every((s) => (s.at == null || s.at > A.latePenaltyPctPerWeek.high) && (s.below == null || s.below < A.latePenaltyPctPerWeek.low)), why: `Lowest expected cost under base assumptions (${best.money.totalBase}); see sensitivity for what would change it.` } : null,
    unpriced: options.filter((o) => o.money.totalBase == null).map((o) => ({ key: o.key, needs: o.key === 'EXPEDITE' ? 'an expedite quote' : 'a price from the other supplier' })),
    sensitivity,
    stress,
    assumptions: A,
  };
}

module.exports = { compareInterventions, DEFAULT_ASSUMPTIONS, lateCost };
