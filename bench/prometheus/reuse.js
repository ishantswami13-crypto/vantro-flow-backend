#!/usr/bin/env node
// FILE: bench/prometheus/reuse.js
// Operation Nexus, item 6: can an organization's CONFIRMED understanding be
// reused safely on its next imports, and does that cut human interventions?
//
// Organization memory = the answers people gave, stored PER TENANT, each bound
// to the exact reading it confirmed: { assertionId, proposed, decision, object }.
// On a later import an answer is reused ONLY if the same assertion is asked
// with the same proposed reading; anything new or different goes back to a
// person (the simulated steward, counted as one intervention per answer).
//
// Sequence (synthetic, Veyra generator; people = bench/deep-core/steward.js):
//   import 1  first onboarding                                (all answers by people)
//   import 2  next month's exports, same layout, new rows     (reuse expected)
//   import 3  a column renamed in the contracts export        (only that column re-asked)
//   import 4  the date convention flips to MM/DD              (must NOT reuse the old DMY answer)
//   other     a different company (Orvane) with Veyra memory  (tenant boundary: nothing reused)
// For each import the reused run must produce exactly the same workspace
// result (status, findings, exposure) as a run where people answer everything.
//
//   node bench/prometheus/reuse.js     -> bench/prometheus/results/reuse-study.json
const fs = require('fs');
const path = require('path');
const { generateVeyra } = require('./veyra');
const { truthSteward } = require('../deep-core/steward');
const { compileWorkspace } = require('../../lib/intelligence/workspace');
const { specFor } = require('../../lib/intelligence/datasets');

const memory = new Map(); // tenantId -> Map(assertionId -> { proposed, decision, object })
const remember = (tenant) => { if (!memory.has(tenant)) memory.set(tenant, new Map()); return memory.get(tenant); };

function specOf(e, tenantId, answerQuestion) {
  return { tenantId, company: e.company, asOfDay: e.asOfDay, baseCurrency: 'INR', tables: e.files, snapshot: e.snapshot, answerQuestion, receivables: e.receivables, policies: e.policies,
    assumptions: ({ line, delayedLine }) => ({ expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.12 * line.unitCost * (line.quantity - line.receivedQuantity)) }, altSource: { available: true, leadDays: 7, unitPremium: Math.round(0.22 * line.unitCost) } }) };
}
function outcome(ws) {
  const f = [...ws.findingIds.values()];
  return { status: ws.status, findings: f.length, types: f.map((x) => x.type).sort().join(','), exposure_paise: f.map((x) => String(x._exactPaise ?? '')).join(','), titles: f.map((x) => x.title).sort() };
}
function run(label, e, tenantId, steward, { reuse }) {
  const mem = remember(tenantId);
  let people = 0; let reused = 0; const reasked = [];
  const answer = (q) => {
    const m = reuse ? mem.get(q.assertionId) : null;
    if (m && m.proposed === (q.proposed ?? null)) { reused++; return m.decision === 'CONFIRM' ? { decision: 'CONFIRM' } : { decision: m.decision, ...(m.object !== undefined ? { object: m.object } : {}) }; }
    if (m) reasked.push({ id: q.assertionId, was: m.proposed, now: q.proposed ?? null });
    const a = steward(q);
    if (a) { people++; mem.set(q.assertionId, { proposed: q.proposed ?? null, decision: a.decision, ...(a.object !== undefined ? { object: a.object } : {}) }); }
    return a;
  };
  const t0 = Date.now();
  const ws = compileWorkspace(specOf(e, tenantId, answer));
  return { label, tenant: tenantId, people_answers: people, reused_answers: reused, reasked, ms: Date.now() - t0, outcome: outcome(ws) };
}
function baseline(e, tenantId, steward) {
  let people = 0;
  const ws = compileWorkspace(specOf(e, `${tenantId}_fresh`, (q) => { const a = steward(q); if (a) people++; return a; }));
  return { people_answers: people, outcome: outcome(ws) };
}
const same = (a, b) => a.status === b.status && a.findings === b.findings && a.types === b.types && a.exposure_paise === b.exposure_paise;

// Imports of one enterprise (tenant_veyra).
const m1 = generateVeyra({ records: 1000, seed: 777 });
const m2 = generateVeyra({ records: 1200, seed: 778, asOfDay: '2027-01-09' });
// Import 3: a column renamed in the contracts export (people's ground truth renamed too).
function renamed(e, file, from, to) {
  const files = e.files.map((t) => (t.name === file ? { ...t, headers: t.headers.map((h) => (h === from ? to : h)) } : t));
  const cols = { ...e.truth.columns, [file]: Object.fromEntries(Object.entries(e.truth.columns[file]).map(([h, f]) => [h === from ? to : h, f])) };
  return { ...e, files, truth: { ...e.truth, columns: cols } };
}
const m3src = generateVeyra({ records: 1200, seed: 779, asOfDay: '2027-02-09' });
const contracts = m3src.files.find((t) => /contracts/i.test(t.name));
// The renamed column is one people were asked about in import 1 (customer name).
const promisedHeader = Object.entries(m3src.truth.columns[contracts.name]).find(([, f]) => f === 'customer_name')[0];
const m3 = renamed(m3src, contracts.name, promisedHeader, 'Client Name');
// Import 4: the same files but the date convention flipped (DD/MM -> MM/DD) in slash dates.
function flipDates(e) {
  const flip = (c) => (/^\d{2}\/\d{2}\/\d{2,4}$/.test(c) ? `${c.slice(3, 5)}/${c.slice(0, 2)}${c.slice(5)}` : c);
  const files = e.files.map((t) => ({ ...t, rows: t.rows.map((r) => r.map(flip)) }));
  return { ...e, files, truth: { ...e.truth, dateOrder: e.truth.dateOrder === 'DMY' ? 'MDY' : e.truth.dateOrder } };
}
const m4 = flipDates(generateVeyra({ records: 1200, seed: 780, asOfDay: '2027-03-09' }));
// Import 5: the MEANING of a confirmed column changes while its header stays
// the same (the exporter starts putting RESERVED quantity under "Physically
// Present"). People would reject it as on-hand stock; an exact-match memory
// cannot see the change. This is the known limit of reuse, measured here.
const m5src = generateVeyra({ records: 1200, seed: 781, asOfDay: '2027-04-09' });
const m5 = { ...m5src, truth: { ...m5src.truth, columns: { ...m5src.truth.columns, 'VMC-articles.csv': { ...m5src.truth.columns['VMC-articles.csv'], 'Physically Present': 'reserved_quantity' } } } };

const steps = [];
for (const [label, e] of [['import 1: first onboarding', m1], ['import 2: next month, same layout', m2], [`import 3: "${promisedHeader}" renamed to "Client Name"`, m3], ['import 4: slash dates flip to month-first', m4], ['import 5: "Physically Present" now means reserved stock (same header)', m5]]) {
  const r = run(label, e, 'tenant_veyra', truthSteward(e), { reuse: true });
  const b = baseline(e, 'tenant_veyra', truthSteward(e));
  steps.push({ ...r, all_by_people: b.people_answers, identical_to_all_by_people: same(r.outcome, b.outcome), baseline_outcome: b.outcome });
}
// A different company: its own tenant memory is empty; Veyra's is never consulted.
const o = specFor('orvane:1000', 'tenant_orvane');
const oe = require('../../lib/intelligence/datasets').fromGenerator(1000, 20261210, 'tenant_orvane').enterprise;
const or = run('other company (Orvane), separate tenant', oe, 'tenant_orvane', truthSteward(oe), { reuse: true });
// Counterfactual (NOT done in the product): if Veyra's memory WERE consulted for Orvane, how many answers would match?
const vm = memory.get('tenant_veyra'); let wouldMatch = 0; let asked = 0;
compileWorkspace({ ...o, tenantId: 'tenant_probe', answerQuestion: (q) => { asked++; const m = vm.get(q.assertionId); if (m && m.proposed === (q.proposed ?? null)) wouldMatch++; return null; } });
const out = {
  study: 'nexus-reuse', generated: new Date().toISOString(), synthetic: true,
  method: 'Answers stored per tenant, bound to (assertionId, proposed reading). Reused only on an exact match; otherwise asked again. Every reused run is compared with a run where people answer everything.',
  steps, other_company: { ...or, veyra_memory_consulted: false, counterfactual_if_shared: { questions: asked, would_match: wouldMatch } },
  memory_sizes: Object.fromEntries([...memory].map(([k, v]) => [k, v.size])),
};
const file = path.join(__dirname, 'results', 'reuse-study.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1));
for (const s of steps) console.log(`${s.label}: people ${s.people_answers} (all-by-people ${s.all_by_people}), reused ${s.reused_answers}, re-asked ${s.reasked.length}${s.reasked.length ? ` [${s.reasked.map((x) => x.id).join('; ')}]` : ''}, identical ${s.identical_to_all_by_people}, ${s.outcome.status}/${s.outcome.findings} findings`);
console.log(`Orvane: people ${or.people_answers}, reused ${or.reused_answers}; counterfactual shared-memory matches ${wouldMatch}/${asked}`);
