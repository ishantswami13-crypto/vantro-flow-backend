'use strict';
// Builds the isolated review environment used by the tests and the
// benchmark: two mock GitHub organizations (one per tenant), a broker with
// the review identities, and the Starlane part of the inventory.

const F = require('./brightwater');
const mock = require('../../../lib/aegis/intel/sandbox/githubOrgMock');
const { CredentialBroker } = require('../../../lib/aegis/intel/broker');
const { TOOLS } = require('../../../lib/aegis/intel/githubTools');
const { handleFor, fromStarlaneConnection, fromStarlaneAgent } = require('../../../lib/aegis/intel/inventory');
const remediation = require('../../../lib/aegis/intel/remediation');

async function build({ hostile = {}, now = F.NOW } = {}) {
  const s = F.secrets();
  const gh = await mock.start({ org: F.ORG, installationToken: s.githubInstallationToken, tokens: F.GITHUB_PATS, hostile });
  const other = await mock.start({ org: 'harbor-synth', installationToken: s.otherTenantToken, tokens: [F.GITHUB_PATS[0]] });
  const approvals = new Map();
  const ghHandle = handleFor(F.TENANT, 'github-installation', F.ORG);
  const otherHandle = handleFor(F.OTHER_TENANT, 'github-installation', 'harbor-synth');
  const identities = new Map([
    // The review agent: reads PAT metadata, nothing else.
    ['agent:aegis-reviewer', { id: 'agent:aegis-reviewer', tenantId: F.TENANT, kind: 'agent', status: 'active', allowedTools: ['github.list_org_pats'], resourceScope: [ghHandle] }],
    // The remediation executor: may revoke, only with an approval.
    ['agent:aegis-executor', { id: 'agent:aegis-executor', tenantId: F.TENANT, kind: 'agent', status: 'active', allowedTools: ['github.list_org_pats', 'github.revoke_pat_access'], resourceScope: [ghHandle] }],
    ['agent:revoked', { id: 'agent:revoked', tenantId: F.TENANT, kind: 'agent', status: 'revoked', allowedTools: ['github.list_org_pats'], resourceScope: [ghHandle] }],
    ['agent:harbor-reviewer', { id: 'agent:harbor-reviewer', tenantId: F.OTHER_TENANT, kind: 'agent', status: 'active', allowedTools: ['github.list_org_pats'], resourceScope: [otherHandle] }],
  ]);
  const broker = new CredentialBroker({ identities, tools: TOOLS, verifyApproval: remediation.approvalVerifier(approvals), now: () => now });
  broker.register(ghHandle, { tenantId: F.TENANT, secret: s.githubInstallationToken, allowedHosts: [gh.host], scope: { org: F.ORG, baseUrl: gh.baseUrl }, type: 'github_app_installation' });
  broker.register(otherHandle, { tenantId: F.OTHER_TENANT, secret: s.otherTenantToken, allowedHosts: [other.host], scope: { org: 'harbor-synth', baseUrl: other.baseUrl }, type: 'github_app_installation' });
  // Same tenant, but no review identity has it in scope.
  const unscopedHandle = handleFor(F.TENANT, 'github-installation', 'brightwater-prod-only');
  broker.register(unscopedHandle, { tenantId: F.TENANT, secret: s.githubInstallationToken, allowedHosts: [gh.host], scope: { org: F.ORG, baseUrl: gh.baseUrl }, type: 'github_app_installation' });
  const active = F.CONNECTIONS.filter((c) => c.row.status === 'active').map((c) => c.row.id);
  const starlane = [
    ...F.CONNECTIONS.map((c) => fromStarlaneConnection(F.TENANT, c.row, { usage: c.usage, observedAt: now })),
    ...F.AGENTS.map((x) => fromStarlaneAgent(F.TENANT, x.row, x.definition, { activeConnectionIds: active, observedAt: now })),
  ];
  return {
    F, s, gh, other, broker, approvals, ghHandle, otherHandle, unscopedHandle, starlane,
    github: { handle: ghHandle, org: F.ORG, annotations: F.ANNOTATIONS },
    close: async () => { await gh.close(); await other.close(); },
  };
}

module.exports = { build };
