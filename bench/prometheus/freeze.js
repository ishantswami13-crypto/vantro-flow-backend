#!/usr/bin/env node
// Freeze the Prometheus II held-out evaluation set BEFORE final testing.
//
// Writes the Veyra export files exactly as a customer would hand them over,
// plus the independent ground truth in a separate file, and a manifest of
// sha256 hashes. The held-out seed (1777) is never compiled by any
// development script; the final evaluation (bench/prometheus/experiment.js)
// verifies these hashes before it scores anything, and refuses to run if a
// single byte changed.
//
//   node bench/prometheus/freeze.js            write + hash (1k and 10k files; 100k hash only)
//   node bench/prometheus/freeze.js --verify   recompute and compare

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generateVeyra } = require('./veyra');

const OUT = path.join(__dirname, 'frozen');
const SEED = 1777;
const SIZES = [{ n: 1000, files: true }, { n: 10000, files: true }, { n: 100000, files: false }];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const csv = (t) => [t.headers, ...t.rows].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';

function build(n) {
  const e = generateVeyra({ records: n, seed: SEED });
  const files = {};
  for (const t of e.files) files[t.name] = csv(t);
  files[`${e.snapshot.of.replace('.csv', '')}@${e.snapshot.day}.csv`] = csv(e.snapshot);
  files[e.receivables.invoices.name] = csv(e.receivables.invoices);
  files[e.receivables.receipts.name] = csv(e.receivables.receipts);
  const truth = JSON.stringify({ company: e.company, asOfDay: e.asOfDay, snapshotDay: e.snapshotDay, records: e.records, oracle: e.truth.oracle, planted: e.truth.planted, receivables: e.truth.receivables, customerAliases: e.truth.customerAliases, deskOf: e.truth.deskOf }, null, 1);
  return { e, files, truth };
}

const verify = process.argv.includes('--verify');
const manifestPath = path.join(OUT, 'MANIFEST.json');
const manifest = verify ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { purpose: 'Prometheus II held-out evaluation set (Veyra Motion Controls, fictional). Frozen before final testing.', generator: 'bench/prometheus/veyra.js', seed: SEED, frozen_at: new Date().toISOString(), sets: {} };
let bad = 0;
for (const { n, files: write } of SIZES) {
  const { e, files, truth } = build(n);
  const key = `veyra-heldout-${n / 1000}k`;
  const hashes = Object.fromEntries(Object.entries(files).map(([f, c]) => [f, sha(c)]));
  const entry = { records: e.records, files: hashes, truth_sha256: sha(truth), stored: write ? `bench/prometheus/frozen/${key}/` : 'regenerate with seed (too large to commit); hashes must match' };
  if (verify) {
    const want = manifest.sets[key];
    const same = JSON.stringify(want.files) === JSON.stringify(hashes) && want.truth_sha256 === entry.truth_sha256;
    if (write) for (const [f, h] of Object.entries(want.files)) if (sha(fs.readFileSync(path.join(OUT, key, f), 'utf8')) !== h) { console.log(`  stored file changed: ${key}/${f}`); bad++; }
    console.log(`${same ? 'ok  ' : 'DIFF'} ${key} (${e.records} records)`);
    if (!same) bad++;
    continue;
  }
  if (write) {
    fs.mkdirSync(path.join(OUT, key), { recursive: true });
    for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(OUT, key, f), c);
    fs.writeFileSync(path.join(OUT, `${key}.truth.json`), truth);
  }
  manifest.sets[key] = entry;
  console.log(`frozen ${key}: ${e.records} records, ${Object.keys(files).length} files`);
}
if (!verify) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n');
process.exit(bad ? 1 : 0);
