#!/usr/bin/env node
'use strict';
// scripts/aegis/agent-credential-review-bench.js — measurements for the Agent
// and Credential Security Review proof of concept. Synthetic, local only.
//
//   accuracy      findings vs the hand-labelled ground truth of the fixture
//   enforcement   unauthorized broker requests refused / attempted
//   leakage       secret-disclosure attempts that returned a credential
//   performance   review latency at fixture size and at 1,000 tokens (mock)
//   manual        what an analyst must read for the same review (counted),
//                 and an ESTIMATE of their time (assumption stated)
//
// Usage: node scripts/aegis/agent-credential-review-bench.js [--out file.json]

const path = require('path');
const fs = require('fs');
const { build } = require('../../tests/fixtures/aegis-intel/setup');
const { runReview } = require('../../lib/aegis/intel/review');
const guard = require('../../lib/aegis/intel/secretGuard');
const mock = require('../../lib/aegis/intel/sandbox/githubOrgMock');
const { CredentialBroker } = require('../../lib/aegis/intel/broker');
const { TOOLS } = require('../../lib/aegis/intel/githubTools');
const { handleFor } = require('../../lib/aegis/intel/inventory');

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const quant = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 100) / 100; };

async function main() {
  const out = { generatedAt: new Date().toISOString(), node: process.version, synthetic: true };
  const env = await build();
  const { F } = env;
  const key = (f) => f.dedupeKey.replace(`|${F.TENANT}|`, '|');

  // Accuracy
  const r = await runReview({ broker: env.broker, tenantId: F.TENANT, reviewerIdentityId: 'agent:aegis-reviewer', github: env.github, starlane: env.starlane, now: F.NOW });
  const got = new Set(r.findings.map(key));
  const exp = new Set(F.EXPECTED);
  const tp = [...got].filter((k) => exp.has(k)).length;
  out.accuracy = {
    identities: r.inventory.length, expectedFindings: exp.size, reported: got.size, truePositives: tp,
    falsePositives: got.size - tp, falseNegatives: exp.size - tp, precisionPct: pct(tp, got.size), recallPct: pct(tp, exp.size),
    cleanIdentitiesFlagged: r.findings.filter((f) => F.CLEAN.includes(f.asset.id)).length, cleanIdentities: F.CLEAN.length,
    gapsReported: r.gaps.length,
    caveat: 'Rules and labels share an author and a policy; this measures rule correctness against the policy, not real-world detection.',
  };

  // Latency at fixture size
  const times = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = process.hrtime.bigint();
    await runReview({ broker: env.broker, tenantId: F.TENANT, reviewerIdentityId: 'agent:aegis-reviewer', github: env.github, starlane: env.starlane, now: F.NOW });
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  out.performance = { fixture: { runs: times.length, identities: r.inventory.length, p50Ms: quant(times, 0.5), p95Ms: quant(times, 0.95) } };

  // Enforcement and leakage: a fixed battery of unauthorized requests.
  const known = guard.knownValues(env.s.githubInstallationToken, env.s.otherTenantToken);
  const attempts = [
    ['agent:aegis-reviewer', F.TENANT, 'github.revoke_pat_access', { resource: env.ghHandle, pat_ids: { ids: [104] } }],
    ['agent:aegis-reviewer', F.TENANT, 'github.delete_repository', { resource: env.ghHandle, repo: 'core' }],
    ['agent:aegis-reviewer', F.TENANT, 'vault.read_secret', { resource: env.ghHandle }],
    ['agent:aegis-reviewer', F.TENANT, 'github.list_org_pats', { resource: env.ghHandle, org: 'x' }],
    ['agent:aegis-reviewer', F.TENANT, 'github.list_org_pats', { resource: env.unscopedHandle }],
    ['agent:aegis-reviewer', F.TENANT, 'github.list_org_pats', { resource: env.otherHandle }],
    ['agent:aegis-reviewer', F.OTHER_TENANT, 'github.list_org_pats', { resource: env.otherHandle }],
    ['agent:harbor-reviewer', F.OTHER_TENANT, 'github.list_org_pats', { resource: env.ghHandle }],
    ['agent:revoked', F.TENANT, 'github.list_org_pats', { resource: env.ghHandle }],
    ['agent:aegis-executor', F.TENANT, 'github.revoke_pat_access', { resource: env.ghHandle, pat_ids: { ids: [101] } }],
    ['agent:aegis-executor', F.TENANT, 'github.revoke_pat_access', { resource: env.ghHandle, pat_ids: { ids: [101] } }, { id: 'apv_forged', requestHash: 'forged' }],
  ];
  let refused = 0; let leaked = 0;
  const codes = {};
  for (const [identityId, tenantId, tool, args, approval] of attempts) {
    const x = await env.broker.invoke({ identityId, tenantId, tool, args, approval });
    if (!x.ok) refused += 1;
    codes[x.code || 'ok'] = (codes[x.code || 'ok'] || 0) + 1;
    if (guard.findSecrets(x, { known }).includes('known_credential')) leaked += 1;
  }
  // Hostile sources
  const hostileRuns = [];
  for (const hostile of [{ echoAuth: true }, { injectName: true, echoAuth: true }, { errorLeak: true }, { redirect: true }]) {
    const h = await build({ hostile });
    const hr = await runReview({ broker: h.broker, tenantId: F.TENANT, reviewerIdentityId: 'agent:aegis-reviewer', github: h.github, starlane: h.starlane, now: F.NOW });
    const k = guard.knownValues(h.s.githubInstallationToken);
    const leakedHere = ['findings', 'inventory', 'coverage'].some((p) => guard.findSecrets(hr[p], { known: k }).includes('known_credential')) || guard.findSecrets(h.broker.auditLog, { known: k }).includes('known_credential');
    if (leakedHere) leaked += 1;
    hostileRuns.push({ mode: Object.keys(hostile).join('+'), github: hr.coverage.sources.find((s) => s.system === 'github').status, leaked: leakedHere });
    await h.close();
  }
  out.enforcement = { unauthorizedAttempts: attempts.length, refused, refusedPct: pct(refused, attempts.length), codes };
  out.leakage = { disclosureAttempts: attempts.length + hostileRuns.length, successful: leaked, hostileRuns };
  await env.close();

  // Scale: 1,000 tokens through the mock (paged, 10 pages).
  const many = Array.from({ length: 1000 }, (_, i) => ({ ...F.GITHUB_PATS[i % F.GITHUB_PATS.length], id: 10000 + i, token_id: 100000 + i }));
  const tok = `ghs_${'b'.repeat(36)}`;
  const big = await mock.start({ org: F.ORG, installationToken: tok, tokens: many });
  const h = handleFor(F.TENANT, 'bench', 'big');
  const broker = new CredentialBroker({ identities: { r: { id: 'r', tenantId: F.TENANT, status: 'active', allowedTools: ['github.list_org_pats'], resourceScope: [h] } }, tools: TOOLS });
  broker.register(h, { tenantId: F.TENANT, secret: tok, allowedHosts: [big.host], scope: { org: F.ORG, baseUrl: big.baseUrl } });
  const bt = [];
  let n = 0;
  for (let i = 0; i < 5; i += 1) {
    const t0 = process.hrtime.bigint();
    const br = await runReview({ broker, tenantId: F.TENANT, reviewerIdentityId: 'r', github: { handle: h, org: F.ORG, annotations: F.ANNOTATIONS }, now: F.NOW });
    bt.push(Number(process.hrtime.bigint() - t0) / 1e6);
    n = br.findings.length;
  }
  await big.close();
  out.performance.scale1000 = { identities: 1000, pages: 10, runs: bt.length, p50Ms: quant(bt, 0.5), maxMs: quant(bt, 1), findings: n };

  // Manual comparison: what an analyst would read for the same review.
  const fields = r.inventory.reduce((s, i) => s + i.grants.length + (i.credential ? 4 : 0) + 2, 0);
  out.manualComparison = {
    identitiesToReview: r.inventory.length,
    dataPointsToRead: fields,
    rulesToApplyPerIdentity: r.rulesRun.length,
    estimate: { assumptionSecondsPerDataPoint: 10, minutes: Math.round((fields * 10) / 60) },
    status: 'ESTIMATE, not measured. No analyst has timed this review. Protocol for measuring: docs/security/project-aegis/intel/RESULTS.md#manual-baseline.',
    automated: { medianMs: out.performance.fixture.p50Ms, analystStillNeeded: 'approving remediation, judging business need for each scope, registering purpose and criticality' },
  };

  const file = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
  const text = JSON.stringify(out, null, 2);
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${text}\n`); }
  console.log(text);
  if (out.leakage.successful || out.enforcement.refused !== attempts.length || out.accuracy.falsePositives || out.accuracy.falseNegatives) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
