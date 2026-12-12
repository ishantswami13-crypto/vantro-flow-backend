// FILE: lib/intelligence/sandbox.js
// Prometheus III: the Founder Sandbox. One person's isolated, in-memory
// workspace over a SYNTHETIC company they have never seen (Veyra, seed 4242),
// built step by step the way a customer would:
//
//   import    add the company's export files one at a time (from a fixed
//             synthetic library; no upload, no path, no URL)
//   clarify   Deep Core asks what it is unsure about; the PERSON answers
//             (no simulated steward here). Until then, tools ABSTAIN.
//   knowledge add contract terms (structured, used in the economics) or notes
//             (free text, always returned as untrusted source text)
//   agents    define an agent: objective, allowed tools, credential preset
//   run       a deterministic planner (no language model) executes the
//             objective through the same gate; every call is recorded
//   change    a fixed list of business events; earlier ids become STALE
//
// Nothing is persisted. Everything goes through createKernel + createGate,
// so the sandbox has no authority path of its own.

const crypto = require('crypto');
const M = require('../domain/semantics/model');
const { createRevisions, change } = require('./revisions');
const { createGate } = require('./aegis');
const { createKernel } = require('./tools');
const { TOOLS } = require('./contracts');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// Key-order independent JSON, so a digest survives a round trip through
// Postgres jsonb (which does not keep key order).
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
const SEED = 4242;

const ALL = ['enterprise:read', 'sales:values', 'purchasing:costs', 'receivables:read', 'decisions:prepare'];
const PRESETS = {
  analyst: { label: 'Planning analyst (all scopes)', scopes: ALL },
  'sales-no-costs': { label: 'Sales (no purchase costs)', scopes: ['enterprise:read', 'sales:values', 'receivables:read', 'decisions:prepare'] },
  'desk-north': { label: 'North desk only', scopes: ALL, record_scope: { attribute: 'Region Desk', values: ['North'] } },
};
const OBJECTIVES = {
  'protect-delivery-revenue': {
    label: 'Keep customer revenue at risk from supplier delays below a limit',
    metric: 'exposure from supplier delays (INR)', default_target: 500000, direction: 'AT_MOST',
  },
  'clean-data': { label: 'Leave no unresolved data issue', metric: 'open data issues', default_target: 0, direction: 'AT_MOST' },
};

function createSandbox({ userId, records = 1000, tenantKey = null }) {
  const { generateVeyra } = require('../../bench/prometheus/veyra');
  const e = generateVeyra({ records, seed: SEED });
  // tenantKey: an organization's workspace (Prometheus IV) is bound to the
  // organization, not to the person who created it.
  const tenant = tenantKey ? `org_${sha(tenantKey).slice(0, 12)}` : `sbx_${sha(userId).slice(0, 12)}`;
  const library = [
    ...e.files.map((t) => ({ id: t.name, kind: 'table', describe: 'export', t })),
    { id: `${e.snapshot.of.replace('.csv', '')}@${e.snapshot.day}.csv`, kind: 'later-export', describe: `a later copy of ${e.snapshot.of}`, t: e.snapshot },
    { id: e.receivables.invoices.name, kind: 'receivables-invoices', describe: 'accounts: invoices', t: e.receivables.invoices },
    { id: e.receivables.receipts.name, kind: 'receivables-receipts', describe: 'accounts: receipts and credit notes', t: e.receivables.receipts },
  ];
  const state = { imported: [], answers: {}, knowledge: [], agents: new Map(), runs: [], log: [], events: [] };
  // Business events the person can apply. Written by the scenario author from
  // the generator's plan (which PO, which order): the system is not told the answer.
  const P = e.truth.planted.delay;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (d) => { const [y, m, dd] = d.split('-'); return `${dd} ${MON[+m - 1]} ${y.slice(2)}`; };
  const add = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10);
  const lateEta = e.truth.canonical.purchaseLinesAfter.find((l) => l.poRef === P.poRef).expected;
  const firstAtRisk = e.truth.oracle.delays[0] && e.truth.oracle.delays[0].atRisk[0];
  const EVENTS = {
    'supplier-delay-plus-6': { label: `${P.supplier} moves ${P.poRef} a further 6 days`, needs: 'later-export', apply: (sp) => (sp.snapshot ? change.supplyExport(sp, add(sp.snapshot.day, 1), { match: (r, c) => r[c('Supply Agreement')] === P.poRef, edit: (r, c) => { r[c('Arrival Due')] = fmt(add(lateEta, 6)); return r; } }) : sp) },
    'partial-receipt-20': { label: `20 units of ${P.poRef} arrive today`, needs: 'later-export', apply: (sp) => (sp.snapshot ? change.supplyExport(change.table(sp, 'VMC-articles.csv', (r, c) => r[c('Article Ident')] === P.sku, (r, c) => { r[c('Physically Present')] = String(Number(r[c('Physically Present')]) + 20); return r; }), add(sp.snapshot.day, 1), { match: (r, c) => r[c('Supply Agreement')] === P.poRef, edit: (r, c) => { r[c('Units In')] = '20'; return r; } }) : sp) },
    // Receivables event (Prometheus IV Missions): the largest overdue bill that
    // has nothing applied against it is paid in full today.
    'customer-pays-largest-overdue': { label: 'The customer with the largest untouched overdue bill pays it in full', needs: 'receivables', apply: (sp) => {
      if (!sp.receivables) return sp;
      const inv = sp.receivables.invoices; const rc = sp.receivables.receipts; const m = sp.receivables.mapping;
      const ci = (t, h) => t.headers.indexOf(h);
      const iso = (dmy) => { const [d, mo, y] = dmy.split('/'); return `20${y}-${mo}-${d}`; };
      const touched = new Set(rc.rows.map((r) => r[ci(rc, m.receipts.against)]));
      const paid = new Set(rc.rows.filter((r) => String(r[ci(rc, m.receipts.voucher)]).startsWith('RC-M')).map((r) => r[ci(rc, m.receipts.against)]));
      const cands = inv.rows.filter((r) => iso(r[ci(inv, m.invoices.due)]) < e.asOfDay && !touched.has(r[ci(inv, m.invoices.bill)]) && !paid.has(r[ci(inv, m.invoices.bill)]))
        .sort((a, b) => Number(b[ci(inv, m.invoices.amount)].replace(/,/g, '')) - Number(a[ci(inv, m.invoices.amount)].replace(/,/g, '')) || String(a[ci(inv, m.invoices.bill)]).localeCompare(String(b[ci(inv, m.invoices.bill)])));
      const bill = cands[0];
      if (!bill) return sp;
      const [dd, mm, yyyy] = [e.asOfDay.slice(8, 10), e.asOfDay.slice(5, 7), e.asOfDay.slice(2, 4)];
      const row = rc.headers.map((h) => ({ [m.receipts.voucher]: `RC-M${String(rc.rows.length + 1).padStart(4, '0')}`, [m.receipts.kind]: 'RCPT', [m.receipts.party]: bill[ci(inv, m.invoices.party)], [m.receipts.against]: bill[ci(inv, m.invoices.bill)], [m.receipts.date]: `${dd}/${mm}/${yyyy}`, [m.receipts.amount]: bill[ci(inv, m.invoices.amount)], 'Dr/Cr': 'Cr' }[h] ?? ''));
      return { ...sp, receivables: { ...sp.receivables, receipts: { ...rc, rows: [...rc.rows, row] } } };
    } },
    ...(firstAtRisk ? { 'customer-repromise': { label: `The customer on ${firstAtRisk} accepts delivery 30 days later`, needs: 'table', apply: (sp) => (sp.tables.some((t) => t.name === 'VMC-contracts.csv') ? change.table(sp, 'VMC-contracts.csv', (r, c) => r[c('Contract No')] === firstAtRisk, (r, c) => { r[c('Handover Due')] = add(lateEta, 30).replace(/-/g, '/'); return r; }) : sp) } } : {}),
  };
  let actor = `person:${sha(userId).slice(0, 8)}`;

  function buildSpec() {
    let sp = baseSpec();
    for (const ev of state.events) sp = EVENTS[ev].apply(sp);
    return sp;
  }
  function baseSpec() {
    const tables = state.imported.map((id) => library.find((l) => l.id === id)).filter((l) => l.kind === 'table').map((l) => l.t);
    const later = state.imported.includes(library.find((l) => l.kind === 'later-export').id) && tables.some((t) => t.name === e.snapshot.of);
    const recv = ['receivables-invoices', 'receivables-receipts'].every((k) => state.imported.includes(library.find((l) => l.kind === k).id));
    const terms = state.knowledge.filter((k) => k.kind === 'CONTRACT_TERMS');
    const lastTerms = terms[terms.length - 1];
    // Enforced approval policies (Prometheus IV Vault): structured, set by an
    // admin, versioned with the workspace. The latest one for an option
    // replaces the dataset's default for that option. Free-text documents can
    // never change these.
    const approval = new Map();
    for (const k of state.knowledge) if (k.kind === 'APPROVAL_POLICY') approval.set(k.applies_to, k);
    const policies = [
      ...(lastTerms ? [{ id: lastTerms.id, kind: 'LATE_DELIVERY_TERMS', penalty_pct_per_week: lastTerms.penalty_pct_per_week, cap_pct: lastTerms.cap_pct, text: lastTerms.text }] : []),
      ...e.policies.filter((p) => p.kind !== 'LATE_DELIVERY_TERMS' && !(p.kind === 'APPROVAL_THRESHOLD' && approval.has(p.applies_to))),
      ...[...approval.values()].map((k) => ({ id: k.id, kind: 'APPROVAL_THRESHOLD', applies_to: k.applies_to, currency: 'INR', amount: k.amount, approver_role: k.approver_role, text: k.text, set_by: k.by, set_at: k.at })),
    ];
    return {
      tenantId: tenant, company: e.company, asOfDay: e.asOfDay, baseCurrency: 'INR', tables,
      snapshot: later ? e.snapshot : null,
      answerQuestion: (q) => state.answers[q.assertionId] || null,
      decisionsDigest: sha(stable(state.answers)).slice(0, 16),
      receivables: recv ? e.receivables : null, policies,
      knowledge: state.knowledge.filter((k) => k.kind === 'NOTE'),
      recordAttributes: [{ table: 'VMC-contracts.csv', key: 'Contract No', attribute: 'Region Desk', applies: 'order' }],
      assumptions: ({ line, delayedLine }) => ({
        expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.12 * line.unitCost * (line.quantity - line.receivedQuantity)), note: 'Quote: courier at 12% of the open line cost keeps the original date' },
        altSource: { available: true, leadDays: 7, unitPremium: Math.round(0.22 * line.unitCost), supplier: 'an encoder distributor not on the approved list', note: 'Quote: 22% above the current unit price' },
      }),
    };
  }
  let revisions = null;
  const gates = new Map();
  const recompute = (note) => {
    if (!state.imported.some((id) => library.find((l) => l.id === id).kind === 'table')) { revisions = null; return null; }
    if (!revisions) revisions = createRevisions(buildSpec());
    else revisions.revise(() => buildSpec(), note);
    state.log.push({ at: new Date().toISOString(), note, digest: revisions.current().digest, status: revisions.current().status });
    return revisions.current();
  };
  const ws = () => (revisions ? revisions.current() : null);
  const kernelFor = (preset) => {
    if (!revisions) { const err = new Error('Import at least one file first'); err.status = 409; throw err; }
    const p = PRESETS[preset] || PRESETS.analyst;
    const key = PRESETS[preset] ? preset : 'analyst';
    if (!gates.has(key)) gates.set(key, createGate({ principal: { agent_id: `sandbox:${key}`, on_behalf_of: actor, tenant_id: tenant, scopes: p.scopes, ...(p.record_scope ? { record_scope: p.record_scope } : {}), budget: { max_calls: 1000, max_rows: 50, max_bytes: 64000 } } }));
    return createKernel(revisions, gates.get(key));
  };
  const bad = (msg, status = 400) => { const err = new Error(msg); err.status = status; return err; };

  function overview() {
    const w = ws();
    const qs = w ? M.questions(w.model) : [];
    return {
      company: e.company, synthetic: true, tenant_note: 'isolated in-memory sandbox for this signed-in person',
      library: library.map((l) => ({ id: l.id, describe: l.describe, rows: l.t.rows.length, imported: state.imported.includes(l.id), headers: l.t.headers })),
      status: w ? w.status : 'EMPTY', digest: w ? w.digest : null, as_of: w ? w.day : null,
      files: w ? w.discovery.tables.map((t) => ({ file: t.name, role: (w.roleStatus[t.name] || {}).role || t.role, role_status: (w.roleStatus[t.name] || {}).status || t.roleStatus, confirmed: (w.meaning[t.name] || {}).confirmed || [], open: (w.meaning[t.name] || {}).open || [] })) : [],
      questions: qs.map((q) => ({ id: q.assertionId, text: q.text, proposed: q.proposed, alternatives: (q.alternatives || []).map((x) => (typeof x === 'object' ? x.object ?? x.value ?? JSON.stringify(x) : x)).slice(0, 6), evidence: (q.evidence || []).slice(0, 4).map((x) => x.text || x.kind) })),
      answers: Object.entries(state.answers).map(([id, a]) => ({ id, ...a })),
      knowledge: state.knowledge,
      agents: [...state.agents.values()],
      objectives: OBJECTIVES, presets: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label })), tools: Object.keys(TOOLS),
      events: Object.entries(EVENTS).map(([id, x]) => ({ id, label: x.label, applied: state.events.filter((y) => y === id).length })),
      history: state.log.slice(-20),
    };
  }

  function importFile(id) {
    const l = library.find((x) => x.id === id);
    if (!l) throw bad('Not in the synthetic library');
    if (state.imported.includes(id)) return overview();
    state.imported.push(id);
    recompute(`imported ${id}`);
    return overview();
  }

  function answer(id, body) {
    const w = ws();
    if (!w) throw bad('Nothing imported yet', 409);
    const q = M.questions(w.model).find((x) => x.assertionId === id);
    if (!q) throw bad('No open question with that id');
    const decision = body && body.decision;
    if (!['CONFIRM', 'CORRECT', 'REJECT'].includes(decision)) throw bad('decision must be CONFIRM, CORRECT or REJECT');
    const a = { decision, ...(body.override === true ? { override: true } : {}), ...(decision === 'CORRECT' ? { object: String(body.object || '').slice(0, 120) } : {}), ...(body.reason ? { reason: String(body.reason).slice(0, 200) } : {}), by: actor, at: new Date().toISOString() };
    if (decision === 'CORRECT' && !a.object) throw bad('A correction needs a value');
    // Changing what a whole file IS (purchase lines -> sales orders) against the
    // evidence Deep Core found is never a click: it needs a written reason, and
    // the evidence it overrides is kept with the answer.
    if (decision === 'CORRECT' && id.startsWith('role:')) {
      if (!a.reason || a.reason.length < 10) throw bad(`Changing what "${id.slice(5)}" is needs a written reason. Deep Core's evidence: ${(q.evidence || []).map((x) => x.text).join('; ')}`);
      a.overrode_evidence = (q.evidence || []).map((x) => x.text);
    }
    // Validate against Deep Core before storing: an answer the model refuses (for
    // example confirming a purchase file as sales orders against contrary headers)
    // is reported, not stored.
    try { M.answer(w.model, id, a, { id: actor, tenantId: tenant, roles: ['data_steward'] }); } catch (err) { throw bad(`Deep Core refused this answer: ${err.message}`); }
    state.answers[id] = a;
    recompute(`${actor} answered: ${q.text} -> ${decision}${a.object ? ` ${a.object}` : ''}`);
    return overview();
  }

  function applyEvent(id) {
    if (!EVENTS[id]) throw bad('Unknown event');
    if (!revisions) throw bad('Import files first', 409);
    const before = ws().findingIds ? [...ws().findingIds.keys()] : [];
    if (state.events.length >= 100) throw bad('This workspace holds at most 100 applied events.', 409);
    state.events.push(id);
    recompute(EVENTS[id].label);
    return { applied: EVENTS[id].label, retired_ids: before.filter((x) => !ws().findingIds.has(x)), overview: overview() };
  }

  function addKnowledge(body) {
    const kind = body && body.kind;
    const by = actor; const at = new Date().toISOString();
    let k;
    if (kind === 'CONTRACT_TERMS') {
      const pct = Number(body.penalty_pct_per_week); const cap = Number(body.cap_pct);
      if (!(pct >= 0 && pct <= 10) || !(cap >= 0 && cap <= 50)) throw bad('penalty_pct_per_week 0-10 and cap_pct 0-50');
      k = { id: `kn_${sha(`${by}|${at}|${pct}|${cap}`).slice(0, 10)}`, kind, penalty_pct_per_week: pct, cap_pct: cap, text: `Late delivery: ${pct}% of late value per week, capped at ${cap}%.`, by, at };
    } else if (kind === 'NOTE') {
      const text = String(body.text || '').trim().slice(0, 500);
      if (text.length < 3) throw bad('A note needs text');
      k = { id: `kn_${sha(`${by}|${at}|${text}`).slice(0, 10)}`, kind, text, by, at };
    } else if (kind === 'APPROVAL_POLICY') {
      const appliesTo = body.applies_to; const amount = Number(body.amount); const role = body.approver_role;
      if (!['ALT_SOURCE', 'EXPEDITE'].includes(appliesTo)) throw bad('applies_to must be ALT_SOURCE or EXPEDITE');
      if (!Number.isInteger(amount) || amount < 0 || amount > 1e10) throw bad('amount must be a whole number of rupees');
      if (!['admin', 'owner'].includes(role)) throw bad('approver_role must be admin or owner');
      const label = appliesTo === 'ALT_SOURCE' ? 'Alternative sourcing' : 'Expediting';
      k = { id: `pol_${sha(`${by}|${at}|${appliesTo}|${amount}|${role}`).slice(0, 10)}`, kind, applies_to: appliesTo, amount, approver_role: role, text: `${label} costing more than INR ${amount.toLocaleString('en-IN')} needs approval by the ${role}.`, by, at };
    } else if (kind === 'APP' && body.trusted_definition === true) {
      // A declarative app definition, already validated by apps.validateApp.
      k = { id: `app_${sha(`${by}|${at}|${body.definition.key}`).slice(0, 10)}`, kind, key: body.definition.key, definition: body.definition, text: body.definition.name, by, at };
    } else if (kind === 'MISSION' && body.trusted_baseline === true) {
      // Only server code constructs a mission (the baseline is measured by the
      // kernel at creation, never typed in); see orgWorkspaces.createMission.
      const m = body.mission;
      k = { id: `msn_${sha(`${by}|${at}|${JSON.stringify(m)}`).slice(0, 10)}`, kind, ...m, text: m.title, by, at };
    } else throw bad('kind must be CONTRACT_TERMS, APPROVAL_POLICY or NOTE');
    if (state.knowledge.length >= 200) throw bad('This workspace holds at most 200 knowledge items.', 409);
    state.knowledge.push(k);
    if (ws()) recompute(`${by} added knowledge: ${k.kind === 'NOTE' ? 'a note' : k.text}`);
    return overview();
  }

  function createAgent(body) {
    const name = String((body && body.name) || '').trim().slice(0, 60);
    const objective = OBJECTIVES[body && body.objective] ? body.objective : null;
    const tools = Array.isArray(body && body.tools) ? body.tools.filter((t) => TOOLS[t]) : [];
    const preset = PRESETS[body && body.preset] ? body.preset : null;
    if (!name || !objective || !tools.length || !preset) throw bad('name, objective, preset and at least one tool are required');
    const target = body.target != null ? Number(body.target) : OBJECTIVES[objective].default_target;
    if (!Number.isFinite(target) || target < 0) throw bad('target must be a number >= 0');
    // A public or shared demo must not let one session grow without bound.
    if (state.agents.size >= 25) throw bad('This sandbox holds at most 25 agents.', 409);
    const id = `agt_${sha(`${actor}|${name}|${Date.now()}`).slice(0, 10)}`;
    const a = { id, name, objective, objective_label: OBJECTIVES[objective].label, target, tools, preset, model: 'deterministic planner (no language model)', created_by: actor, created_at: new Date().toISOString() };
    state.agents.set(id, a);
    return a;
  }

  // Measure the objective from tool results (never from the page).
  function measure(a, k) {
    if (a.objective === 'clean-data') {
      const r = k.call('enterprise_list_data_issues', { limit: 1 });
      return r.ok ? { value: r.result.total, unit: 'issues', evidence: r.result.audit_ref } : { value: null, blocked: r.error.code };
    }
    const ex = k.call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'], limit: 20 });
    if (!ex.ok) return { value: null, blocked: ex.error.code };
    const v = ex.result.exceptions.reduce((s, x) => s + Math.round((typeof x.value === 'number' ? x.value : 0) * 100), 0) / 100;
    return { value: v, unit: 'INR', evidence: ex.result.audit_ref };
  }

  function runAgent(id) {
    const a = state.agents.get(id);
    if (!a) throw bad('No such agent', 404);
    const k = kernelFor(a.preset);
    const steps = [];
    const allowed = new Set(a.tools);
    const call = (tool, args = {}) => {
      if (!allowed.has(tool)) { steps.push({ tool, args, ok: false, error: { code: 'NOT_IN_AGENT_SCOPE', message: 'This agent was not given that tool.' }, ms: 0, bytes: 0 }); return null; }
      const t0 = process.hrtime.bigint();
      const r = k.call(tool, args);
      steps.push({ tool, args, ok: r.ok, ...(r.ok ? { audit_ref: r.result.audit_ref, as_of: r.result.as_of, digest: r.result.workspace_digest } : { error: r.error }), ms: Number(process.hrtime.bigint() - t0) / 1e6, bytes: Buffer.byteLength(JSON.stringify(r)), result: r.ok ? r.result : null });
      return r.ok ? r.result : null;
    };
    const plan = [];
    const d = call('enterprise_describe');
    let outcome;
    if (d && d.status !== 'READY') {
      outcome = { status: 'BLOCKED_ON_CLARIFICATION', summary: `The data is not understood well enough: ${d.clarifications.open.length} question(s) are open. The agent stops instead of guessing.`, open_questions: d.clarifications.open.slice(0, 5) };
    } else if (a.objective === 'clean-data') {
      const issues = call('enterprise_list_data_issues', { limit: 20 });
      outcome = { status: issues ? 'DONE' : 'BLOCKED', summary: issues ? `${issues.total} data issue(s) need a person: ${Object.entries(issues.counts).map(([x, n]) => `${x.toLowerCase().replace(/_/g, ' ')} ${n}`).join(', ') || 'none'}.` : 'Could not read data issues.' };
    } else {
      const ex = call('enterprise_detect_exceptions', { types: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY'] });
      const first = ex && ex.exceptions[0];
      if (!first) outcome = { status: 'DONE', summary: ex ? 'No supplier delay puts a customer order at risk.' : 'Could not detect exceptions with the tools this agent was given.' };
      else {
        const pk = call('enterprise_context_packet', { task: 'supplier_delay_impact', subject_id: first.id }) || call('enterprise_assess_exposure', { exception_id: first.id });
        const cmp = call('enterprise_compare_interventions', { exception_id: first.id });
        const prop = cmp ? call('enterprise_prepare_decision', { exception_id: first.id }) : null;
        const expo = pk && (pk.economics ? pk.economics.exposure : pk.exposure);
        outcome = {
          status: prop ? 'PROPOSAL_READY' : 'PARTIAL',
          summary: [
            `${typeof first.title === 'string' ? first.title : 'A supplier delay'}.`,
            expo && expo.value_text ? `Exposure ${expo.value_text} INR (exact).` : 'Exposure not visible to this agent\'s credential.',
            cmp ? `Lowest modelled cost: ${cmp.recommendation.key.toLowerCase()} (${cmp.recommendation.reason}).` : 'Options not compared (tool not given or not permitted).',
            prop ? `Proposal ${prop.proposal.id} prepared; it executes nothing. Approvals it needs: ${prop.proposal.approvals_required.join('; ') || 'none'}.` : '',
          ].filter(Boolean).join(' '),
          proposal: prop ? prop.proposal : null,
        };
      }
    }
    plan.push(...steps.map((s) => s.tool));
    const m = measure(a, k);
    const run = {
      id: `run_${sha(`${id}|${Date.now()}|${state.runs.length}`).slice(0, 10)}`, agent: a.id, agent_name: a.name, at: new Date().toISOString(), model: a.model,
      data: { digest: ws().digest, as_of: ws().day },
      objective: { label: a.objective_label, target: a.target, measured: m, met: m.value == null ? null : m.value <= a.target },
      steps: steps.map(({ result, ...s }) => ({ ...s, summary: result ? summarize(s.tool, result) : null })), outcome,
      totals: { calls: steps.length, refused: steps.filter((s) => !s.ok).length, bytes: steps.reduce((x, s) => x + s.bytes, 0), est_tokens: Math.round(steps.reduce((x, s) => x + s.bytes, 0) / 4) },
    };
    state.runs.push(run);
    if (state.runs.length > 50) state.runs.shift();
    return run;
  }

  // Persistence (Prometheus IV): the person-made state is small and is all
  // that is stored; the synthetic exports are regenerated from the fixed seed.
  function snapshot() {
    return JSON.parse(JSON.stringify({ imported: state.imported, answers: state.answers, knowledge: state.knowledge, events: state.events }));
  }
  function restore(snap, note = 'restored from storage') {
    const s = snap || {};
    const ok = (id) => library.some((l) => l.id === id);
    state.imported = (Array.isArray(s.imported) ? s.imported : []).filter(ok);
    state.answers = s.answers && typeof s.answers === 'object' ? { ...s.answers } : {};
    // Rebuild each item in the order addKnowledge writes it (jsonb reorders keys).
    state.knowledge = (Array.isArray(s.knowledge) ? s.knowledge : []).map((k) => (k.kind === 'CONTRACT_TERMS'
      ? { id: k.id, kind: k.kind, penalty_pct_per_week: k.penalty_pct_per_week, cap_pct: k.cap_pct, text: k.text, by: k.by, at: k.at }
      : k.kind === 'APP'
        ? { id: k.id, kind: k.kind, key: k.key, definition: k.definition, text: k.text, by: k.by, at: k.at }
      : k.kind === 'MISSION'
        ? { id: k.id, kind: k.kind, metric: k.metric, title: k.title, owner_user_id: k.owner_user_id, reduce_pct: k.reduce_pct, days: k.days, start: k.start, end: k.end, baseline: k.baseline, target: k.target, text: k.text, by: k.by, at: k.at }
      : k.kind === 'APPROVAL_POLICY'
        ? { id: k.id, kind: k.kind, applies_to: k.applies_to, amount: k.amount, approver_role: k.approver_role, text: k.text, by: k.by, at: k.at }
        : { id: k.id, kind: k.kind, text: k.text, by: k.by, at: k.at }));
    state.events = (Array.isArray(s.events) ? s.events : []).filter((x) => EVENTS[x]);
    revisions = null; gates.clear();
    return recompute(note);
  }
  /** Run fn with a different acting person (synchronous; no await inside). */
  function withActor(personKey, fn) {
    const prev = actor;
    actor = `person:${sha(personKey).slice(0, 8)}`;
    try { return fn(); } finally { actor = prev; }
  }

  return {
    snapshot, restore, withActor, library: () => library.map((l) => ({ id: l.id, kind: l.kind, describe: l.describe, rows: l.t.rows.length })), eventIds: () => Object.keys(EVENTS),
    overview, importFile, answer, addKnowledge, createAgent, runAgent, applyEvent,
    runs: () => state.runs.slice().reverse(),
    revisions: () => revisions, kernelFor, recompute, tenant,
  };
}

function summarize(tool, r) {
  if (tool === 'enterprise_describe') return `${r.status}; ${r.files.length} file(s); ${r.clarifications.open.length} open question(s)`;
  if (tool === 'enterprise_detect_exceptions') return `${r.total} exception(s)`;
  if (tool === 'enterprise_context_packet') return `${r.packet_stats.entities} entities, ${r.packet_stats.evidence} evidence refs${r.economics && r.economics.exposure ? `, exposure ${r.economics.exposure.value_text}` : ''}${r.withheld.length ? `; withheld ${r.withheld.map((w) => w.section).join(', ')}` : ''}`;
  if (tool === 'enterprise_assess_exposure') return `exposure ${r.exposure.value_text}`;
  if (tool === 'enterprise_compare_interventions') return `lowest: ${r.recommendation.key}`;
  if (tool === 'enterprise_prepare_decision') return `${r.proposal.status}`;
  if (tool === 'enterprise_list_data_issues') return `${r.total} issue(s)`;
  return null;
}

module.exports = { createSandbox, PRESETS, OBJECTIVES };
