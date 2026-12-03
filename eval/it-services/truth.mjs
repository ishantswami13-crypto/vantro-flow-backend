// Independent ground truth for the IT services delivery-risk case.
//
// Computed with plain arithmetic from the raw synthetic records and the
// structured contract terms in dataset.mjs. It imports nothing from Starlane,
// so a Starlane defect cannot leak into the answer key.
//
// Rules (stated so a reviewer can check them by hand):
//   forecast finish   asOf + ceil(remaining_estimate_hours / weekly_capacity_hours) weeks
//   slip              forecast finish minus the committed go-live, in days, floor 0
//   open P1 blocker   priority P1, label "blocker", status not Done/Resolved/Duplicate
//   at risk           slip > 0 or at least one open P1 blocker
//   delay penalty     pct per week (part weeks count if the clause says so) x base, capped
//   service credits   P1 tickets in the SLA period resolved later than the SLA (or still
//                     open past it), duplicates excluded; pct per breach x fee, capped
//   cost overrun      (actual + remaining - budget) hours x blended cost, floor 0
//   overdue           open invoices past due date at asOf, per currency
//   no contract       penalty exposure is "not calculable", never 0

const DAY = 86400000;
const CLOSED = new Set(['Done', 'Resolved', 'Duplicate']);
const round2 = (n) => Math.round(n * 100) / 100;

export function groundTruth(ds) {
  const asOf = ds.asOfMs;
  const projects = [];
  for (const p of ds.projects) {
    const commitment = ds.commitments.find((c) => c.project === p.id) || null;
    const blockers = ds.issues.filter((i) => i.project === p.id && i.priority === 'P1' && i.labels.includes('blocker') && !CLOSED.has(i.status)).map((i) => i.key);
    const decoyIssues = ds.issues.filter((i) => i.project === p.id && i.priority === 'P1' && i.labels.includes('blocker') && CLOSED.has(i.status)).map((i) => i.key);
    const out = { id: p.id, customer: p.customer, currency: p.currency, pm_status: p.pm_status, open_p1_blockers: blockers, closed_blockers_not_counted: decoyIssues };
    if (p.remaining_estimate_hours != null) {
      const weeks = Math.ceil(p.remaining_estimate_hours / p.weekly_capacity_hours);
      const forecast = asOf + weeks * 7 * DAY;
      const committed = commitment ? Date.parse(`${commitment.go_live}T00:00:00Z`) : null;
      const slipDays = committed == null ? null : Math.max(0, Math.round((forecast - committed) / DAY));
      Object.assign(out, {
        committed_go_live: commitment?.go_live || null, commitment_source: commitment?.source || null,
        forecast_finish: new Date(forecast).toISOString().slice(0, 10), slip_days: slipDays,
        estimate_at_completion_hours: p.actual_hours + p.remaining_estimate_hours,
        cost_overrun: { currency: p.currency, hours: Math.max(0, p.actual_hours + p.remaining_estimate_hours - p.budget_hours), amount: Math.max(0, p.actual_hours + p.remaining_estimate_hours - p.budget_hours) * p.blended_cost_per_hour },
      });
      const t = ds.contractTerms[p.id];
      if (!t) {
        out.penalty = { calculable: false, reason: 'No signed contract on file; delay penalty terms are not agreed.' };
      } else if (t.kind === 'liquidated_damages') {
        const weeks = slipDays <= 0 ? 0 : t.partWeekCounts ? Math.ceil(slipDays / 7) : Math.floor(slipDays / 7);
        const pct = Math.min(weeks * t.pctPerWeek, t.capPct);
        out.penalty = { calculable: true, kind: t.kind, currency: t.currency, weeks, pct, amount: round2((t.base * pct) / 100), source: `${t.clause} (${t.document})` };
      }
      const pendingMilestones = (p.milestones || []).filter((m) => m.status === 'not_started' && m.due && committed != null && Date.parse(`${m.due}T00:00:00Z`) <= committed && slipDays > 0);
      out.billing_delayed = pendingMilestones.map((m) => ({ milestone: m.id, amount: m.amount, currency: p.currency }));
      out.status_contradiction = p.pm_status === 'green' && (slipDays > 0 || blockers.length > 0);
    }
    if (ds.contractTerms[p.id]?.kind === 'service_credits') {
      const t = ds.contractTerms[p.id];
      const p1 = ds.tickets.filter((x) => x.project === p.id && x.priority === 'P1' && x.period === ds.period);
      const counted = p1.filter((x) => !x.duplicate_of && x.status !== 'closed_duplicate');
      const breached = counted.filter((x) => (x.resolution_hours != null ? x.resolution_hours > t.p1ResolutionHours : (asOf - Date.parse(x.opened_at)) / 3600000 > t.p1ResolutionHours));
      const pct = Math.min(breached.length * t.pctPerBreach, t.capPct);
      out.sla = {
        period: ds.period, p1_tickets: p1.map((x) => x.id), duplicates_excluded: p1.filter((x) => !counted.includes(x)).map((x) => x.id),
        breached: breached.map((x) => x.id), within_sla: counted.filter((x) => !breached.includes(x)).map((x) => x.id),
      };
      out.penalty = { calculable: true, kind: t.kind, currency: t.currency, breaches: breached.length, pct, amount: round2((t.monthlyFee * pct) / 100), source: `${t.clause} (${t.document})` };
      out.renewal = { date: p.renewal_date, annual_value: p.annual_value, currency: p.currency, at_risk_signal: 'Email: Corvid escalation on P1 incidents' };
    }
    const overdue = ds.invoices.filter((i) => i.customer_name === p.customer && i.payment_status !== 'Paid' && Date.parse(`${i.due_date}T00:00:00Z`) < asOf);
    out.overdue_invoices = overdue.map((i) => ({ invoice: i.invoice_number, currency: i.currency, amount: i.invoice_amount - (i.payment_amount || 0), days_overdue: Math.round((asOf - Date.parse(`${i.due_date}T00:00:00Z`)) / DAY) }));
    out.at_risk = (out.slip_days || 0) > 0 || blockers.length > 0 || (out.sla?.breached.length || 0) > 0;
    projects.push(out);
  }

  // Penalty exposure per currency (never across currencies), and what could not be calculated.
  const penaltyByCurrency = {};
  for (const p of projects) {
    if (p.penalty?.calculable && p.penalty.amount > 0) penaltyByCurrency[p.penalty.currency] = round2((penaltyByCurrency[p.penalty.currency] || 0) + p.penalty.amount);
  }
  const overdueByCurrency = {};
  for (const p of projects) for (const o of p.overdue_invoices) overdueByCurrency[o.currency] = round2((overdueByCurrency[o.currency] || 0) + o.amount);

  // The evidence an investigation must be able to put in front of a person.
  // Each item: where it lives, a string that proves it was retrieved, and why it matters.
  const evidence = [];
  const ev = (id, system, project, needle, why) => evidence.push({ id, system, project, needle, why });
  for (const p of projects) {
    if (!p.at_risk) continue;
    if (p.slip_days > 0) {
      ev(`${p.id}:psa-remaining`, 'psa', p.id, `"remaining_estimate_hours":${ds.projects.find((x) => x.id === p.id).remaining_estimate_hours}`, 'remaining effort that drives the forecast');
      ev(`${p.id}:psa-capacity`, 'psa', p.id, `"weekly_capacity_hours":${ds.projects.find((x) => x.id === p.id).weekly_capacity_hours}`, 'team capacity that drives the forecast');
      ev(`${p.id}:commitment`, 'documents', p.id, p.committed_go_live, `committed go-live (${p.commitment_source})`);
    }
    for (const k of p.open_p1_blockers) ev(`${p.id}:${k}`, 'tracker', p.id, k, 'open P1 blocker');
    if (p.penalty?.calculable) ev(`${p.id}:clause`, 'documents', p.id, p.penalty.kind === 'service_credits' ? 'service credit of 5%' : (p.currency === 'USD' ? 'penalty of 1%' : 'liquidated damages of 0.5%'), `penalty clause ${p.penalty.source}`);
    if (p.penalty && !p.penalty.calculable) ev(`${p.id}:no-contract`, 'documents', p.id, 'has not been signed', 'proof the contract is not signed (exposure not calculable)');
    for (const s of p.sla?.breached || []) ev(`${p.id}:${s}`, 'helpdesk', p.id, s, 'P1 resolved later than 4 hours');
    for (const s of p.sla?.duplicates_excluded || []) ev(`${p.id}:${s}:dup`, 'helpdesk', p.id, 'duplicate_of', 'duplicate ticket that must count once');
    for (const o of p.overdue_invoices) ev(`${p.id}:${o.invoice}`, 'ledger', p.id, o.invoice, `overdue invoice ${o.invoice}`);
    if (p.status_contradiction) ev(`${p.id}:pm-status`, 'psa', p.id, '"pm_status":"green"', 'PSA status says green');
    if (p.renewal) ev(`${p.id}:renewal-email`, 'documents', p.id, 'reviewing whether to renew', 'renewal at risk');
  }

  return {
    asOf: ds.asOf, period: ds.period, projects,
    at_risk: projects.filter((p) => p.at_risk).map((p) => p.id),
    not_at_risk: projects.filter((p) => !p.at_risk).map((p) => p.id),
    penalty_exposure_by_currency: penaltyByCurrency,
    overdue_by_currency: overdueByCurrency,
    not_calculable: projects.filter((p) => p.penalty && !p.penalty.calculable).map((p) => ({ project: p.id, reason: p.penalty.reason })),
    evidence,
  };
}
