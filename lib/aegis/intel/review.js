'use strict';
// lib/aegis/intel/review.js — Enterprise AI Agent and Credential Security
// Review, end to end:
//
//   1. inventory   GitHub PAT metadata through the broker (the reviewer
//                  identity holds a read-only tool on one opaque handle) +
//                  Starlane agents and connectors (metadata rows)
//   2. inspect     credential metadata only; the reviewer never sees a value
//   3. detect      deterministic rules (detectors.js)
//   4. findings    evidence-backed, deduplicated, stale-aware (model.js)
//   5. propose     remediation proposals with dry runs (remediation.js)
//   6/7. approve, execute and verify happen through remediation.js
//
// Coverage is reported with the result: what was scanned, when, and which
// checks could not run. An identity that was not scanned is "unknown", never
// "secure".

const { fromGithubPats } = require('./inventory');
const { detect, DEFAULT_POLICY } = require('./detectors');
const { FindingStore } = require('./model');
const remediation = require('./remediation');
const { deterministicSummary } = require('./contextCompiler');

let scanSeq = 0;

/**
 * @param {object} o
 * @param {object} o.broker              CredentialBroker
 * @param {string} o.tenantId
 * @param {string} o.reviewerIdentityId  broker identity with github.list_org_pats
 * @param {object} [o.github]            { handle, org, annotations }
 * @param {object[]} [o.starlane]        pre-built Starlane inventory (inventory.readStarlane)
 * @param {FindingStore} [o.store]
 */
async function runReview({ broker, tenantId, reviewerIdentityId, github = null, starlane = [], store = new FindingStore(), policy = DEFAULT_POLICY, now = new Date() }) {
  scanSeq += 1;
  const scanId = `scan_${now.toISOString().replace(/[^0-9]/g, '').slice(0, 14)}_${scanSeq}`;
  const sources = [];
  let inventory = [...starlane];
  if (starlane.length) sources.push({ system: 'starlane', status: 'scanned', identities: starlane.length, observedAt: now.toISOString() });
  if (github) {
    const r = await broker.invoke({ identityId: reviewerIdentityId, tenantId, tool: 'github.list_org_pats', args: { resource: github.handle } });
    if (r.ok) {
      const gh = fromGithubPats(tenantId, github.org, r.data, { annotations: github.annotations || {}, observedAt: now });
      inventory = inventory.concat(gh);
      sources.push({ system: 'github', status: 'scanned', identities: gh.length, observedAt: now.toISOString(), redactionsApplied: r.redactions });
    } else {
      sources.push({ system: 'github', status: 'failed', reason: r.code, message: r.message, observedAt: now.toISOString() });
    }
  }
  const { findings, gaps, rulesRun } = detect(inventory, { policy, now });
  const outcomes = { new: 0, duplicate: 0, superseded: 0 };
  for (const f of findings) outcomes[store.upsert(f, now).outcome] += 1;
  const invalidated = [];
  for (const s of sources) {
    const covered = s.status === 'scanned' ? inventory.filter((i) => i.provenance.system === s.system).map((i) => i.id) : [];
    invalidated.push(...store.reconcile({ tenantId, system: s.system, producedKeys: findings.filter((f) => f.source.system === s.system).map((f) => f.dedupeKey), coveredAssetIds: covered, scanId, complete: s.status === 'scanned', now }));
  }
  const open = store.open(tenantId).sort((a, b) => b.priority.score - a.priority.score);
  const coverage = {
    scanId, at: now.toISOString(), identities: inventory.length, sources,
    blindSpots: [
      ...sources.filter((s) => s.status !== 'scanned').map((s) => `${s.system}: not scanned (${s.reason}); its identities are unknown, not secure.`),
      ...[...new Set(gaps.map((g) => g.reason))],
      'Credentials outside the connected systems (laptops, CI variables, other clouds) are not inventoried.',
    ],
  };
  return { scanId, inventory, findings: open, gaps, rulesRun, outcomes, invalidated, coverage, summary: deterministicSummary(open, gaps, coverage), store };
}

/** Proposals for every open finding, with dry runs. */
function proposeAll(findings, opts) {
  return findings.map((f) => remediation.propose(f, opts));
}

module.exports = { runReview, proposeAll };
