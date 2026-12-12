// FILE: lib/intelligence/datasets.js
// Project Prometheus, Stage I: build a workspace spec from SYNTHETIC data
// only. Two sources:
//   orvane:<records>[:<seed>]   the Prometheus generator (bench/prometheus)
//   orvane-unconfirmed:<records>  same, but no person has answered any question
//   orvane-b:<records>          a second, unrelated fictional tenant
//   veyra:<records>[:<seed>]   Prometheus II evaluation company (bench/prometheus/veyra.js)
//   dir:<name>                  a Deep Core dataset directory with a
//                               manifest.json (meridian, kestrel-cells,
//                               apex-tally), read exactly as the demos do
// There is deliberately no way to point this at a database, a URL or an
// arbitrary path: <name> must be a directory under bench/deep-core/datasets.

const fs = require('fs');
const path = require('path');
const { readLedgerFile } = require('../domain/decisions/ledgerImport');

const DATASETS = path.join(__dirname, '../../bench/deep-core/datasets');

function fromDir(name, tenantId) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('dataset name must be a bench dataset directory name');
  const dir = path.join(DATASETS, name);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const read = (f) => { const r = readLedgerFile(fs.readFileSync(path.join(dir, f)), path.basename(f)); return { headers: r.headers, rows: r.rows }; };
  const tables = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f)).sort().map((f) => ({ name: f, ...read(f) }));
  const later = read(man.snapshot.file);
  return {
    tenantId, company: man.name, asOfDay: man.asOfDay, baseCurrency: man.baseCurrency || 'INR', tables,
    snapshot: { of: man.snapshot.of, day: man.snapshot.day, headers: later.headers, rows: later.rows },
    answerQuestion: (q) => (man.answers || {})[q.assertionId] || null,
    assumptions: man.assumptions || {}, buildDays: man.buildDays || null, policies: [],
    stewardLabel: 'answers from manifest.json (what the business would say)',
  };
}

function fromGenerator(records, seed, tenantId, opts = {}) {
  const { generate } = require('../../bench/prometheus/enterprise');
  const { truthSteward } = require('../../bench/deep-core/steward');
  const e = generate({ records, seed, ...opts });
  return {
    spec: {
      tenantId, company: e.company, asOfDay: e.asOfDay, baseCurrency: 'INR', tables: e.files, snapshot: e.snapshot,
      answerQuestion: truthSteward(e), receivables: e.receivables, policies: e.policies,
      assumptions: ({ line, delayedLine }) => ({
        expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.08 * line.unitCost * (line.quantity - line.receivedQuantity)), note: 'ILLUSTRATIVE quote: air freight at 8% of the line cost keeps the original date' },
        altSource: { available: true, leadDays: 5, unitPremium: Math.round(0.15 * line.unitCost), supplier: 'a foundry not on the approved list', note: 'ILLUSTRATIVE: 15% above the current casting price' },
      }),
      stewardLabel: 'SIMULATED steward answering from the generator ground truth',
    },
    enterprise: e,
  };
}

function fromVeyra(records, seed, tenantId) {
  const { generateVeyra } = require('../../bench/prometheus/veyra');
  const { truthSteward } = require('../../bench/deep-core/steward');
  const e = generateVeyra({ records, seed });
  return {
    spec: {
      tenantId, company: e.company, asOfDay: e.asOfDay, baseCurrency: 'INR', tables: e.files, snapshot: e.snapshot,
      answerQuestion: truthSteward(e), receivables: e.receivables, policies: e.policies,
      // Declared by a person: which desk owns each sales line (record-level authorisation).
      recordAttributes: [{ table: 'VMC-contracts.csv', key: 'Contract No', attribute: 'Region Desk', applies: 'order' }],
      assumptions: ({ line, delayedLine }) => ({
        expedite: { available: true, newDay: delayedLine.originalExpectedAt, cost: Math.round(0.12 * line.unitCost * (line.quantity - line.receivedQuantity)), note: 'ILLUSTRATIVE quote: courier from the supplier at 12% of the line cost keeps the original date' },
        altSource: { available: true, leadDays: 7, unitPremium: Math.round(0.22 * line.unitCost), supplier: 'an encoder distributor not on the approved list', note: 'ILLUSTRATIVE: 22% above the current encoder price' },
      }),
      stewardLabel: 'SIMULATED steward answering from the generator ground truth',
    },
    enterprise: e,
  };
}

/** "orvane:1000", "orvane:10000:7", "dir:kestrel-cells" */
function specFor(source, tenantId) {
  const [kind, a, b] = String(source).split(':');
  if (kind === 'orvane') return fromGenerator(Number(a) || 1000, Number(b) || 20261210, tenantId).spec;
  if (kind === 'orvane-b') return fromGenerator(Number(a) || 1000, Number(b) || 99, tenantId, { company: 'Halvorsen Pumps Pvt Ltd (fictional, tenant B)', customers: ['Tundra Water Works', 'Brahmaputra Irrigation', 'Vaigai Municipal Supply', 'Chambal Fertilisers Plant', 'Sabarmati Dairy Co-op', 'Teesta Hydro Services', 'Kosi Flood Control', 'Pennar Chemicals', 'Mandovi Shipyard', 'Luni Salt Works'], suppliers: ['Ironvale Foundry', 'Northstar Bearings', 'Copperline Motors', 'Seashell Seals', 'Granite Gearworks', 'Bluepeak Sensors', 'Riverbend Fasteners', 'Oakridge Steel'] }).spec;
  if (kind === 'orvane-unconfirmed') return { ...fromGenerator(Number(a) || 1000, Number(b) || 20261210, tenantId).spec, answerQuestion: () => null, stewardLabel: 'NO steward: nothing confirmed' };
  if (kind === 'veyra') return fromVeyra(Number(a) || 1000, Number(b) || 777, tenantId).spec;
  if (kind === 'dir') return fromDir(a, tenantId);
  throw new Error('unknown dataset source');
}

module.exports = { specFor, fromGenerator, fromDir, fromVeyra };
