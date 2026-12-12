#!/usr/bin/env node
// Freezes the drift benchmark: for the DEV and HELD-OUT companies, generate
// import 1 (prior) and every scenario's next import (business moved on + one change) and write a content hash, the label and the
// truth to MANIFEST.json. Run once before any validation code exists;
// `--verify` refuses if anything changed since.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generateVeyra } = require('../veyra');
const PARTIAL_MODE = process.argv.includes('--partial'); // Ascension: localized/partial changes (partial.js)
const { SCENARIOS: FROZEN, truthOf, businessMovedOn } = require('./scenarios');
const SCENARIOS = PARTIAL_MODE ? require('./partial').PARTIAL : FROZEN;
const SETS = PARTIAL_MODE ? { 'partial-heldout': { records: 1200, seed: 5151 } } : { dev: { records: 1000, seed: 777 }, heldout: { records: 1500, seed: 4242 } };
const sha = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
function build() {
  const out = { frozen_at: new Date().toISOString(), note: 'Labels and truth written from the scenario definitions in scenarios.js, before any validation code.', sets: {} };
  for (const [k, s] of Object.entries(SETS)) {
    const prior = generateVeyra(s);
    const base = businessMovedOn(prior, s.seed + 1);
    const t0 = truthOf(base);
    out.sets[k] = { ...s, prior_hash: sha([prior.files, prior.snapshot, prior.receivables, prior.policies]), next_hash: sha([base.files, base.snapshot, base.receivables, base.policies]), scenarios: SCENARIOS.map((sc) => { const e = sc.apply(base); return { id: sc.id, title: sc.title, label: sc.label, affects: sc.affects, material: sc.material !== false, hash: sha([e.files, e.snapshot, e.receivables.invoices, e.receivables.receipts, e.policies]), truth: { ...t0, late_penalty_pct_per_week: truthOf(e).late_penalty_pct_per_week } }; }) };
  }
  return out;
}
const file = path.join(__dirname, PARTIAL_MODE ? 'MANIFEST-PARTIAL.json' : 'MANIFEST.json');
const now = build();
if (process.argv.includes('--verify')) {
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = [];
  for (const k of Object.keys(old.sets)) old.sets[k].scenarios.forEach((s, i) => { const n = now.sets[k].scenarios[i]; if (!n || n.hash !== s.hash || n.label !== s.label || JSON.stringify(n.truth) !== JSON.stringify(s.truth)) bad.push(`${k}/${s.id}`); });
  if (bad.length) { console.error(`FROZEN SET CHANGED: ${bad.join(', ')}`); process.exit(1); }
  console.log(`frozen drift set verified: ${Object.values(old.sets).map((s) => s.scenarios.length).join(' + ')} scenarios`);
} else { fs.writeFileSync(file, JSON.stringify(now, null, 1)); console.log(`wrote ${file}`); }
