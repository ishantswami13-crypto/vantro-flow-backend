// FILE: lib/domain/semantics/pipeline.js
// Project Deep Core proof of concept, end to end and pure:
//   1. import unfamiliar files          discover.js
//   2. understand and validate meaning  model.js (questions, answers by an
//                                       authorised person), materialize.js
//                                       (the importer's own validators)
//   3. discover the exception           discovery/exceptions.js
//   4. affected relationships           entity graph walk
//   5. explain the evidence             each finding's rows + uncertainty
//   6. compare interventions            decisions/interventions.js
//   7. prepare an authorised action     decisions/preparedAction.js
//                                       (maker-checker, stale withdrawal)
//   8. verify its simulated outcome     preparedAction.simulate/verifyOutcome
// and every step is written to a hash-chained decision ledger.
//
// The people are passed in as identities with roles; `answerQuestion` is the
// data steward (in the benchmark, a simulated one that answers from ground
// truth; in a pilot, a person). Nothing here sends, writes to a database or
// calls a model.

const { discover } = require('./discover');
const M = require('./model');
const { materialize, plannerInputs, buildGraph, snapshotEvents } = require('./materialize');
const { discoverExceptions } = require('../discovery/exceptions');
const { compareInterventions } = require('../decisions/interventions');
const A = require('../decisions/preparedAction');
const L = require('../decisions/decisionLedger');

function affectedRelationships(graph, finding, inputs) {
  if (finding.type !== 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY') return { paths: [] };
  const line = inputs.inbound.find((l) => l.purchaseLineId === finding.event.lineKey);
  const item = `item:${line.productId}`;
  const parents = graph.edges.filter((e) => e.type === 'BUILT_FROM' && e.to === item).map((e) => e.from);
  const paths = [];
  for (const l of finding.assessment.atRisk) {
    const olNode = `order_line:${l.orderLineId}`;
    const cust = graph.edges.find((e) => e.type === 'ORDERED' && e.to === olNode);
    const via = parents.includes(`item:${l.productId}`) ? `${l.productName} (built from the delayed item)` : l.productName;
    paths.push(`${line.supplier} -> ${line.poRef} -> ${via} -> ${l.orderId} -> ${cust ? graph.nodes.find((n) => n.id === cust.from).label : l.customerName}`);
  }
  return { delayedItem: item, assembliesUsingIt: parents, paths };
}

function manualEffort(inputs, before, finding) {
  // Row-level checks a person would make to reach the same answer by hand
  // with spreadsheets. An estimate of work, not of time (Inferred).
  const poCompare = before.length;
  const orderScan = inputs.orderLines.length;
  const bomLookups = inputs.bom.length;
  const allocation = inputs.orderLines.filter((o) => finding && finding.assessment && finding.assessment.lines.some((l) => l.productId === o.productId)).length * 2;
  return { rowChecks: poCompare + orderScan + bomLookups + allocation, breakdown: { compareTwoPoExports: poCompare, scanOpenOrders: orderScan, bomLookups, allocateTwice: allocation }, label: 'INFERRED estimate of manual row checks; not measured with a person' };
}

/**
 * opts: { tenantId, tables, snapshot: { of, day, headers, rows }, asOfDay,
 *         baseCurrency, people: { steward, maker, checker }, answerQuestion,
 *         assumptions, simulateActualEta(action, ctx) -> day }
 */
// A person correcting a column meaning types its heading as they see it:
// "Ordered" for a file headed "ORDERED", or with the spaces trimmed. When
// exactly one heading of that file matches ignoring case, spacing and a
// trailing colon or full stop, use the heading as written; otherwise the
// answer is passed on unchanged (and the import names the column as not in
// the file).
function columnAsWritten(ans, q, tables) {
  if (!ans || ans.decision !== 'CORRECT' || typeof ans.object !== 'string' || !q.assertionId.startsWith('field:')) return ans;
  const t = tables.find((x) => q.assertionId.startsWith(`field:${x.name}:`));
  if (!t || t.headers.includes(ans.object)) return ans;
  const norm = (h) => String(h).replace(/\s+/g, ' ').trim().replace(/\s*[:.]$/, '').toLowerCase();
  const hits = t.headers.filter((h) => norm(h) === norm(ans.object));
  return hits.length === 1 ? { ...ans, object: hits[0] } : ans;
}

function run(opts) {
  const t0 = process.hrtime.bigint();
  const ms = () => Number(process.hrtime.bigint() - t0) / 1e6;
  const trace = { steps: [], timingsMs: {} };
  const step = (n, title, data) => { trace.steps.push({ n, title, ...data }); trace.timingsMs[n] = Math.round(ms() * 10) / 10; };
  const { tenantId, tables, snapshot, asOfDay, baseCurrency = 'INR', people } = opts;
  const day = snapshot ? snapshot.day : asOfDay;

  // 1-2. Discover, ask, answer, validate.
  let d = discover(tables, { asOfDay });
  const model = M.createModel(d, { tenantId, sourceDay: asOfDay });
  const asked = M.questions(model);
  const answered = [];
  const refusedAnswers = [];
  const rederived = [];
  for (let round = 0; round < 4; round++) {
    const qs = M.questions(model);
    if (!qs.length) break;
    let progress = false;
    for (const q of qs) {
      const ans = columnAsWritten(opts.answerQuestion ? opts.answerQuestion(q, model) : null, q, tables);
      if (!ans) continue;
      try {
        M.answer(model, q.assertionId, ans, people.steward);
      } catch (e) {
        if (e.code !== 'CONTRADICTED') throw e;
        // The answer is refused, the question stays open, the strict import
        // blocks the file: abstain rather than act on a contradicted reading.
        refusedAnswers.push({ question: q.text, decision: ans.decision, refused: e.message });
        continue;
      }
      answered.push({ question: q.text, decision: ans.decision, object: ans.object === undefined ? q.proposed : ans.object });
      progress = true;
      // A file's role was corrected: the column meanings found for the old
      // reading do not apply. Discover them again for the role the person
      // gave (with every role a person has decided held fixed), so the next
      // round asks about the right fields instead of blocking the file.
      if (q.assertionId.startsWith('role:') && ans.decision === 'CORRECT') {
        const fixed = {};
        for (const a of M.current(model).values()) if (a.predicate === 'tableRole' && a.object && (a.status === 'CORRECTED' || a.status === 'CONFIRMED')) fixed[a.subject.table] = a.object;
        d = discover(tables, { asOfDay, roles: fixed });
        const entry = d.tables.find((t) => t.name === q.assertionId.slice(5));
        if (entry && entry.role) rederived.push({ table: entry.name, role: entry.role, assertions: M.rederiveFields(model, entry, people.steward).length });
      }
    }
    if (!progress) break;
  }
  const rec = materialize(model, tables, { strict: true, currency: baseCurrency, asOfDay });
  step(1, 'Import unfamiliar files', { files: tables.map((t) => ({ name: t.name, rows: t.rows.length, columns: t.headers.length })) });
  step(2, 'Understand and validate meaning', {
    tables: d.tables.map((t) => ({ name: t.name, role: t.role, roleStatus: t.roleStatus, accepted: Object.values(t.fields).filter((f) => f.status === 'ACCEPTED').length, needConfirmation: Object.values(t.fields).filter((f) => f.status !== 'ACCEPTED').length, unmapped: t.unmapped })),
    relationships: d.relationships.map((r) => `${r.from.table}.${r.from.header} -> ${r.to.table}.${r.to.header} (${r.matched}/${r.distinct})`),
    questionsAsked: asked.length,
    answered,
    refusedAnswers,
    ...(rederived.length ? { rederived } : {}),
    stillOpen: M.questions(model).map((q) => q.text),
    imported: { products: rec.products.length, components: rec.components.length, orders: rec.orders.length, purchase_lines: rec.purchase_lines.length },
    rejectedRows: rec.rejected,
    ...(rec.duplicates.length ? { duplicateRows: rec.duplicates } : {}),
    ...(rec.excluded.length ? { excludedFiles: rec.excluded } : {}),
    blocked: rec.blocked,
  });
  if (rec.blocked.length) return { ok: false, stoppedAt: 2, reason: 'meaning not confirmed for a table the workflow needs', trace, model, discovery: d };

  // Later export of the purchase lines, read with the same confirmed mapping.
  const inputs = plannerInputs(rec);
  let events = [];
  if (snapshot) {
    const later = materialize(model, tables.map((t) => (t.name === snapshot.of ? { name: t.name, headers: snapshot.headers, rows: snapshot.rows } : t)), { strict: true, currency: baseCurrency, asOfDay: snapshot.day });
    events = snapshotEvents(rec.purchase_lines, later.purchase_lines, { beforeDay: asOfDay, afterDay: snapshot.day, file: snapshot.of });
    // The current state is the later export.
    const now = plannerInputs({ ...rec, purchase_lines: later.purchase_lines });
    inputs.inbound = now.inbound;
  }
  // Build lead time per finished item, by SKU, as confirmed by a person
  // (opts.buildDays). Resolved to product ids; unknown SKUs are reported.
  const buildLead = { applied: [], unresolved: [] };
  if (opts.buildDays && Object.keys(opts.buildDays).length) {
    inputs.buildDays = {};
    for (const [sku, v] of Object.entries(opts.buildDays)) {
      const p = inputs.products.find((x) => String(x.sku).toLowerCase() === String(sku).toLowerCase());
      const days = typeof v === 'object' ? Number(v.days) : Number(v);
      if (p && Number.isFinite(days) && days >= 0) { inputs.buildDays[String(p.id)] = days; buildLead.applied.push({ sku, item: p.name, days, source: (typeof v === 'object' && v.source) || 'PROVIDED' }); } else buildLead.unresolved.push(sku);
    }
  }
  // Build slots per finished item (units built at the same time), by SKU.
  if (opts.buildSlots && Object.keys(opts.buildSlots).length) {
    inputs.buildSlots = {};
    buildLead.slots = [];
    for (const [sku, v] of Object.entries(opts.buildSlots)) {
      const p = inputs.products.find((x) => String(x.sku).toLowerCase() === String(sku).toLowerCase());
      const n = typeof v === 'object' ? Number(v.slots) : Number(v);
      if (p && Number.isInteger(n) && n >= 1) { inputs.buildSlots[String(p.id)] = n; buildLead.slots.push({ sku, item: p.name, slots: n, source: (typeof v === 'object' && v.source) || 'PROVIDED' }); } else buildLead.unresolved.push(sku);
    }
  }
  const graph = buildGraph(inputs);

  // 3-5. Discover, relate, explain.
  const findings = discoverExceptions(inputs, events, { asOfDay: day, baseCurrency });
  const top = findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY') || findings[0] || null;
  step(3, 'Discover a financially important exception', { ...(opts.buildDays || opts.buildSlots ? { buildLead } : {}), events: events.map((e) => ({ type: e.type, poRef: e.poRef, from: e.from, to: e.to })), findings: findings.map((f) => ({ rank: f.rank, type: f.type, title: f.title, amount: f.money.amount })), selected: top ? top.title : null });
  if (!top || top.type !== 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY') return { ok: !!top, stoppedAt: 3, reason: top ? 'no supplier-delay exception to act on' : 'no exception found', trace, findings, model, inputs };
  const rel = affectedRelationships(graph, top, inputs);
  step(4, 'Identify affected business relationships', { ...top.affected, paths: rel.paths, graph: { nodes: graph.nodes.length, edges: graph.edges.length } });
  step(5, 'Explain the evidence', { money: top.money, evidence: top.evidence, uncertainty: top.uncertainty, dependsOnModel: [...new Set([`role:${rec.sources.orders}`, `role:${rec.sources.purchase_lines}`])] });

  // 6. Compare.
  const line = inputs.inbound.find((l) => l.purchaseLineId === top.event.lineKey);
  const delayedLine = { purchaseLineId: line.purchaseLineId, productId: line.productId, originalExpectedAt: top.event.from, expectedAt: top.event.to };
  const assumptions = typeof opts.assumptions === 'function' ? opts.assumptions({ line, delayedLine, inputs }) : (opts.assumptions || {});
  const cmp = compareInterventions({ asOfDay: day, inputs, delayedLine }, assumptions);
  step(6, 'Compare possible interventions', {
    options: cmp.options.map((o) => ({ key: o.key, label: o.label, lateLines: o.money.lateLines, lateValue: o.money.lateValue, directCost: o.money.directCost, totalBase: o.money.totalBase, totalRange: o.money.totalRange, moved: o.moved, dependencies: o.dependencies, unknowns: o.unknowns })),
    recommendation: cmp.recommendation, sensitivity: cmp.sensitivity, stress: cmp.stress, unpriced: cmp.unpriced,
    assumptions: Object.fromEntries(Object.entries(cmp.assumptions).map(([k, v]) => [k, v])),
  });

  // Ledger: evidence, alternatives, assumptions, selection.
  const ledger = L.createLedger({ tenantId, decisionId: `dec_${L.digest({ e: top.event, t: tenantId }).slice(0, 12)}` });
  const sys = { id: 'starlane', kind: 'system', tenantId };
  L.append(ledger, 'EVIDENCE', { finding: top.title, money: top.money, evidence: top.evidence, uncertainty: top.uncertainty, modelDigest: L.digest([...M.current(model).values()].map((a) => [a.id, a.version, a.object, a.status])), factsFingerprint: A.factsFingerprint(inputs, delayedLine) }, sys);
  L.append(ledger, 'ALTERNATIVES', cmp.options.map((o) => ({ key: o.key, lateLines: o.money.lateLines, totalBase: o.money.totalBase })), sys);
  L.append(ledger, 'ASSUMPTIONS', cmp.assumptions, sys);

  // 7. Prepare, check stale protection, authorise.
  const action = A.prepare({ tenantId, comparison: cmp, optionKey: cmp.recommendation.key, inputs, delayedLine, maker: people.maker });
  L.append(ledger, 'SELECTED', { option: action.optionKey, objective: action.objective, steps: action.steps.map((s) => ({ type: s.type, to: s.to })) }, people.maker);
  const guards = [];
  try { A.authorize({ ...action, status: 'PENDING_APPROVAL' }, people.maker, { inputs, delayedLine }); guards.push({ check: 'maker cannot approve own action', result: 'NOT ENFORCED' }); } catch (e) { guards.push({ check: 'maker cannot approve own action', result: `refused (${e.code})` }); }
  const changed = { ...inputs, stock: inputs.stock.map((s) => (s.productId === delayedLine.productId ? { ...s, onHand: s.onHand + 1 } : s)) };
  try { A.authorize({ ...action, status: 'PENDING_APPROVAL' }, people.checker, { inputs: changed, delayedLine }); guards.push({ check: 'stale facts withdraw the action', result: 'NOT ENFORCED' }); } catch (e) { guards.push({ check: 'stale facts withdraw the action', result: `refused (${e.code})` }); }
  A.authorize(action, people.checker, { inputs, delayedLine });
  L.append(ledger, 'AUTHORIZED', { action: action.id, spend: action.spend, policy: action.policy }, people.checker);
  step(7, 'Prepare an authorised action', { action: { id: action.id, option: action.optionKey, status: action.status, spend: action.spend, objective: action.objective.statement, steps: action.steps, policy: action.policy, maker: action.maker.id, approvedBy: action.approvedBy.id }, guards });

  // 8. Simulate execution and verify.
  const actualEta = opts.simulateActualEta ? opts.simulateActualEta(action, { delayedLine, assumptions: cmp.assumptions }) : (action.optionKey === 'EXPEDITE' ? cmp.assumptions.expedite.newDay : delayedLine.expectedAt);
  const observed = A.simulate(action, { asOfDay: day, inputs, delayedLine, actualEta });
  L.append(ledger, 'EXECUTED', { mode: 'SIMULATED', actualEta, sent: 0 }, sys);
  const verdict = A.verifyOutcome(action, observed);
  L.append(ledger, 'OUTCOME', verdict, sys);
  step(8, 'Verify the simulated outcome', { actualEta, verdict, ledger: { entries: ledger.entries.map((e) => `${e.seq} ${e.type} by ${e.actor.id} ${e.hash.slice(0, 12)}`), verify: L.verify(ledger) } });

  trace.manualComparison = manualEffort(inputs, rec.purchase_lines, top);
  trace.totalMs = Math.round(ms() * 10) / 10;
  return { ok: true, trace, findings, comparison: cmp, action, verdict, ledger, model, discovery: d, inputs };
}

module.exports = { run };
