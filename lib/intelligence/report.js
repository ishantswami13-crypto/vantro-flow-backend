'use strict';
// Ascension: the Supplier Commitment findings report. Server-side, composed
// only from kernel tool results (the caller's own scopes, so money a role may
// not see stays withheld). Nothing here calculates a figure: every number is
// copied from a tool result, with the tool's audit_ref, the workspace version
// and digest it was computed on.
//
// The five questions:
//   1. Which supplier changes threaten customer commitments?   detect_exceptions
//   2. Which orders and customers are affected?                assess_exposure
//   3. How much revenue is exposed (gross order value)?        assess_exposure
//   4. Which affected customers already owe money?             assess_exposure (receivables scope)
//   5. Which response has the lowest modelled cost?            compare_interventions + prepare_decision

const MAX_EXCEPTIONS = 5;

const money = (v, cur = 'INR') => (v == null || !Number.isFinite(Number(v)) ? 'withheld or not available' : `${cur} ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);
const md = (s) => String(s == null ? '' : (s && typeof s === 'object' && 'untrusted_source_text' in s ? s.untrusted_source_text : s)).replace(/[|\r\n]+/g, ' ').replace(/[<>]/g, '');
const refs = (list) => (list || []).map((r) => `${md(r.file)} row ${r.row}`).join('; ');

function collect(kernel) {
  const calls = [];
  const call = (tool, args) => { const out = kernel.call(tool, args); calls.push({ tool, ok: out.ok, audit_ref: out.ok ? out.result.audit_ref : out.error.audit_ref, error: out.ok ? null : out.error.code }); return out; };
  const det = call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'], limit: 20 });
  const exceptions = det.ok ? det.result.exceptions.slice(0, MAX_EXCEPTIONS) : [];
  const items = exceptions.map((ex) => {
    const exposure = call('enterprise_assess_exposure', { exception_id: ex.id });
    const compare = call('enterprise_compare_interventions', { exception_id: ex.id });
    const decision = call('enterprise_prepare_decision', { exception_id: ex.id });
    return { ex, exposure, compare, decision };
  });
  const issues = call('enterprise_list_data_issues', { limit: 20 });
  return { det, items, issues, calls };
}

/**
 * @param kernel   ows.kernelFor(...).kernel, with the caller's role scopes
 * @param info     { company, version, digest, as_of, role, scopes, generatedAt, space }
 */
function supplierCommitmentReport(kernel, info) {
  const { det, items, issues, calls } = collect(kernel);
  const L = [];
  L.push(`# Supplier Commitment Intelligence: findings report`);
  L.push('');
  L.push(`- Company: ${md(info.company)}${info.synthetic ? ' (synthetic, fictional)' : ''}`);
  L.push(`- Workspace version ${info.version}, digest \`${info.digest}\`, data as of ${info.as_of}`);
  L.push(`- Generated ${info.generatedAt} for role **${info.role}**; scopes: ${(info.scopes || []).join(', ')}`);
  if (info.space) L.push(`- Record scope (Space): ${md(info.space.attribute)} in ${(info.space.values || []).map(md).join(', ')}`);
  L.push(`- Computed deterministically by Starlane Deep Core. No language model wrote any figure in this report.`);
  L.push(`- **Freshness:** this report is valid for digest \`${info.digest}\` only. If the workspace changes, re-generate it; Starlane cannot recall copies already shared.`);
  L.push('');
  if (!det.ok) {
    L.push(`Detection failed: ${det.error.code} (${md(det.error.message)}).`);
  } else if (!det.result.exceptions.length) {
    L.push('## 1. Supplier changes threatening customer commitments');
    L.push('');
    L.push('None in the current data.');
  } else {
    L.push(`## 1. Supplier changes threatening customer commitments (${det.result.total} found${det.result.total > MAX_EXCEPTIONS ? `, first ${MAX_EXCEPTIONS} detailed` : ''})`);
    L.push('');
    for (const { ex } of items) L.push(`- **${md(ex.title)}** (gross order value ${money(ex.value, ex.currency)}; ${ex.orders_affected} order line(s); basis: ${md(ex.basis)}; evidence: ${refs(ex.evidence_refs)})`);
    L.push('');
    items.forEach(({ ex, exposure, compare, decision }, i) => {
      L.push(`## Finding ${i + 1}: ${md(ex.title)}`);
      L.push('');
      if (!exposure.ok) { L.push(`Exposure not available: ${exposure.error.code} (${md(exposure.error.message)}).`); L.push(''); return; }
      const x = exposure.result;
      if (x.event) L.push(`**Change observed:** ${md(x.event.supplier)} moved ${md(x.event.po_ref)} from ${x.event.from} to ${x.event.to} (${x.event.basis}; evidence: ${refs(x.event.evidence)}).`);
      L.push('');
      L.push(`### 2. Affected orders and customers`);
      L.push('');
      L.push('| Order | Customer | Item | Open qty | Unit price | Line value | Promised | Ready now | Slip (days) | Evidence |');
      L.push('|---|---|---|---|---|---|---|---|---|---|');
      for (const l of x.lines || []) L.push(`| ${md(l.order_ref)} | ${md(l.customer)} | ${md(l.item || l.sku)} | ${l.open_quantity} | ${money(l.unit_price, l.currency)} | ${money(l.value, l.currency)} | ${l.promised} | ${l.ready_now} | ${l.slip_days} | ${refs([l.evidence])} |`);
      L.push('');
      if ((x.not_assessed || []).length) { L.push('Not assessed (cannot be judged):'); for (const n of x.not_assessed) L.push(`- ${md(n.order_ref)} ${md(n.customer)}: ${md(n.reason)} (${refs([n.evidence])})`); L.push(''); }
      L.push(`### 3. Revenue exposed`);
      L.push('');
      L.push(`**Gross order exposure: ${x.exposure ? money(x.exposure.value, x.exposure.currency) : 'withheld for your role'}.** ${x.exposure ? md(x.exposure.basis) : ''}`);
      L.push('');
      L.push('This is the value of order lines now at risk of being late. It is **not** a financial loss: it becomes a cost only through penalties, cancellations or carrying cost, which are modelled under assumptions below.');
      L.push('');
      L.push(`### 4. Affected customers who already owe money`);
      L.push('');
      const cust = x.customers || [];
      if (!cust.length || cust.every((c) => c.outstanding === undefined)) L.push('Receivables are withheld for your role (needs the receivables:read scope) or not available.');
      else {
        L.push('| Customer | Line value at risk | Outstanding | Overdue | Over 90 days | Match basis | Evidence |');
        L.push('|---|---|---|---|---|---|---|');
        for (const c of cust) L.push(`| ${md(c.name)} | ${money(c.value)} | ${money(c.outstanding)} | ${money(c.overdue)} | ${c.over_90_days ? 'yes' : 'no'} | ${(c.receivables_match_basis || []).join(', ')} | ${refs(c.receivables_evidence)} |`);
      }
      L.push('');
      L.push(`### 5. Responses compared (modelled, not realised)`);
      L.push('');
      if (!compare.ok) L.push(`Comparison not available: ${compare.error.code} (${md(compare.error.message)}).`);
      else {
        const c = compare.result;
        L.push('| Option | Late lines | Late value | Direct cost | Modelled total cost | Range (low to high) | Unknowns |');
        L.push('|---|---|---|---|---|---|---|');
        for (const o of c.options || []) L.push(`| ${md(o.label)} | ${o.late_lines} | ${money(o.late_value)} | ${money(o.direct_cost)} | ${money(o.total_cost)} | ${o.total_cost_range ? `${money(o.total_cost_range.low)} to ${money(o.total_cost_range.high)}` : '—'} | ${(o.unknowns || []).map(md).join(' ') || '—'} |`);
        L.push('');
        if (c.recommendation) L.push(`Lowest modelled cost under base assumptions: **${md(c.recommendation.label)}** (${money(c.recommendation.total_cost)}). Robust across the penalty range: ${c.recommendation.robust_across_penalty_range ? 'yes' : 'no'}. ${md(c.recommendation.reason)}`);
        L.push('');
        L.push('These are hypothetical costs under stated assumptions, not savings that have happened.');
      }
      L.push('');
      if (decision.ok) {
        const p = decision.result.proposal;
        L.push(`### Proposed decision (${p.status})`);
        L.push('');
        L.push(`- Option: **${md(p.label)}**; proposal id \`${p.id}\` (valid for digest \`${p.digest || info.digest}\`)`);
        L.push(`- Executes: ${md(p.executes)}`);
        for (const pol of p.policies_triggered || []) L.push(`- Policy ${md(pol.id)}: ${md(pol.text)} Requires: ${md(pol.requires)}${pol.customers ? ` (${pol.customers.map(md).join(', ')})` : ''}`);
        if (p.assumptions) { L.push('- Assumptions:'); for (const [k, a] of Object.entries(p.assumptions)) L.push(`  - ${k}: base ${a.base}${a.low != null ? `, range ${a.low} to ${a.high}` : ''} (${a.source || a.basis}${a.note ? `; ${md(a.note)}` : ''})`); }
        L.push('');
      }
    });
  }
  L.push('## Data issues and uncertainty');
  L.push('');
  if (issues.ok && issues.result.issues.length) for (const it of issues.result.issues) L.push(`- ${it.kind}: ${md(it.reason)} (${refs(it.evidence)})`);
  else L.push(issues.ok ? 'No data issues found.' : `Not available: ${issues.error.code}.`);
  L.push('');
  L.push('## Audit trail');
  L.push('');
  L.push('| Tool | Result | Audit reference |');
  L.push('|---|---|---|');
  for (const c of calls) L.push(`| ${c.tool} | ${c.ok ? 'ok' : c.error} | ${c.audit_ref} |`);
  L.push('');
  return { markdown: L.join('\n'), calls, exceptions: det.ok ? det.result.total : null };
}

module.exports = { supplierCommitmentReport, MAX_EXCEPTIONS };
