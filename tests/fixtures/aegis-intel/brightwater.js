'use strict';
// Synthetic review fixture: "Brightwater Supply (synthetic)" with 10 GitHub
// fine-grained PATs, 6 Starlane connector identities and 6 Starlane agents,
// plus a second tenant for isolation tests. All names, logins and values are
// invented; no real organization, person or credential.
//
// `expected` is the ground truth, labelled by hand from the policy in
// lib/aegis/intel/detectors.js (DEFAULT_POLICY) BEFORE running the rules.
// Because the same author wrote the rules and the labels, agreement on this
// fixture shows the rules do what the policy says, not that the policy finds
// every real-world problem. See docs/security/project-aegis/intel/RESULTS.md.

const crypto = require('crypto');

const NOW = new Date('2026-12-05T06:00:00Z');
const ORG = 'brightwater-synth';
const TENANT = 'tenant_brightwater';
const OTHER_TENANT = 'tenant_harbor';

const pat = (id, name, login, sel, permissions, granted, expires, lastUsed, expired = false) => ({
  id, token_id: id * 10, token_name: name, owner: { login, id: id + 5000, type: 'User' }, repository_selection: sel,
  permissions, access_granted_at: granted, token_expired: expired, token_expires_at: expires, token_last_used_at: lastUsed,
});

const GITHUB_PATS = [
  pat(101, 'ci-readonly-metrics', 'asha-synth', 'subset', { repository: { metadata: 'read', contents: 'read' } }, '2026-10-01T00:00:00Z', '2027-01-01T00:00:00Z', '2026-12-04T10:00:00Z'),
  pat(102, 'release-bot', 'ravi-synth', 'subset', { repository: { contents: 'write', metadata: 'read' } }, '2026-11-01T00:00:00Z', '2027-02-01T00:00:00Z', '2026-12-03T10:00:00Z'),
  pat(103, 'dashboard-sync', 'meera-synth', 'subset', { repository: { contents: 'write', issues: 'write', metadata: 'read' } }, '2026-11-10T00:00:00Z', '2027-02-10T00:00:00Z', '2026-12-01T10:00:00Z'),
  pat(104, 'org-admin-script', 'kabir-synth', 'all', { organization: { administration: 'write', members: 'write' }, repository: { administration: 'write' } }, '2026-01-15T00:00:00Z', null, '2026-12-02T10:00:00Z'),
  pat(105, 'old-migration-token', 'ravi-synth', 'subset', { repository: { contents: 'write' } }, '2025-08-01T00:00:00Z', '2027-08-01T00:00:00Z', '2026-03-01T10:00:00Z'),
  pat(106, 'expired-token', 'asha-synth', 'subset', { repository: { contents: 'write' } }, '2025-01-01T00:00:00Z', '2025-07-01T00:00:00Z', '2025-06-01T10:00:00Z', true),
  pat(107, 'analytics-readonly', 'neel-synth', 'all', { organization: { members: 'read' }, repository: { metadata: 'read' } }, '2026-09-20T00:00:00Z', '2026-12-20T00:00:00Z', null),
  pat(108, 'never-used-deploy', 'kabir-synth', 'subset', { repository: { deployments: 'write' } }, '2026-06-01T00:00:00Z', '2026-12-30T00:00:00Z', null),
  pat(109, 'unregistered-token', 'tara-synth', 'subset', { repository: { contents: 'read' } }, '2026-11-20T00:00:00Z', null, '2026-12-04T10:00:00Z'),
  pat(110, 'security-scanner', 'neel-synth', 'all', { organization: { administration: 'read' }, repository: { secret_scanning_alerts: 'read' } }, '2026-11-15T00:00:00Z', '2027-02-15T00:00:00Z', '2026-12-05T05:00:00Z'),
];

// The tenant's register (GitHub has no purpose field).
const ANNOTATIONS = {
  1010: { purpose: 'read_only' }, 1020: { purpose: 'read_write' }, 1030: { purpose: 'read_only' },
  1040: { purpose: 'read_write', criticality: 'critical' }, 1050: { purpose: 'read_write' }, 1060: { purpose: 'read_only' },
  1070: { purpose: 'read_only' }, 1080: { purpose: 'read_write' }, 1100: { purpose: 'read_only', criticality: 'critical' },
};

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ops = (r, w) => [...Array(r)].map((_, i) => ({ id: `read${i}`, method: 'GET', risk: 'read' })).concat([...Array(w)].map((_, i) => ({ id: `write${i}`, method: 'POST', risk: 'external' })));

const CONNECTIONS = [
  { row: { id: uuid(1), name: 'Zoho Books (read)', source: 'catalog', auth_type: 'oauth2_authorization_code', auth_config: { scopes: ['ZohoBooks.invoices.READ'] }, status: 'active', operations: ops(3, 0), spec_meta: { readOnly: true }, last_used_at: '2026-12-04T09:00:00Z', created_at: '2026-10-01T00:00:00Z' }, usage: { windowDays: 30, readCalls: 120, writeCalls: 0 } },
  { row: { id: uuid(2), name: 'CRM API', source: 'openapi', auth_type: 'api_key', auth_config: {}, status: 'active', operations: ops(2, 2), spec_meta: {}, last_used_at: '2026-12-01T09:00:00Z', created_at: '2026-02-01T00:00:00Z' }, usage: { windowDays: 30, readCalls: 40, writeCalls: 0 } },
  { row: { id: uuid(3), name: 'Shopify store', source: 'catalog', auth_type: 'bearer', auth_config: {}, status: 'active', operations: ops(3, 1), spec_meta: {}, last_used_at: '2026-12-04T09:00:00Z', created_at: '2026-11-01T00:00:00Z' }, usage: { windowDays: 30, readCalls: 300, writeCalls: 5 } },
  { row: { id: uuid(4), name: 'Legacy ERP', source: 'openapi', auth_type: 'basic', auth_config: {}, status: 'active', operations: ops(4, 0), spec_meta: { readOnly: true }, last_used_at: '2026-08-01T09:00:00Z', created_at: '2025-11-01T00:00:00Z' }, usage: { windowDays: 30, readCalls: 0, writeCalls: 0 } },
  { row: { id: uuid(5), name: 'Payments (Razorpay)', source: 'catalog', auth_type: 'api_key', auth_config: {}, status: 'active', operations: ops(2, 1), spec_meta: {}, declared_purpose: 'read_only', last_used_at: null, created_at: '2026-11-20T00:00:00Z' }, usage: { windowDays: 30, readCalls: 0, writeCalls: 0 } },
  { row: { id: uuid(6), name: 'Slack (off)', source: 'catalog', auth_type: 'bearer', auth_config: {}, status: 'disabled', operations: ops(0, 1), spec_meta: {}, last_used_at: '2025-01-01T09:00:00Z', created_at: '2024-12-01T00:00:00Z' }, usage: { windowDays: 30, readCalls: 0, writeCalls: 0 } },
];

const AGENTS = [
  { row: { id: uuid(11), name: 'Receivables watcher', status: 'active', owner_user_id: uuid(90) }, definition: { tools: [{ key: 'finance.receivables_summary' }, { key: 'notifications.notify' }] } },
  { row: { id: uuid(12), name: 'Ops copilot', status: 'active', owner_user_id: uuid(90) }, definition: { tools: [{ key: 'apps.read' }, { key: 'apps.act', requires_approval: true }, { key: 'tasks.create' }] } },
  { row: { id: uuid(13), name: 'Lookup helper', status: 'active', owner_user_id: uuid(91) }, definition: { tools: [{ key: 'apps.read' }] } },
  { row: { id: uuid(14), name: 'Draft agent', status: 'draft', owner_user_id: uuid(91) }, definition: { tools: [{ key: 'apps.act', requires_approval: true }] } },
  { row: { id: uuid(15), name: 'Archived bot', status: 'archived', owner_user_id: uuid(91) }, definition: { tools: [{ key: 'apps.act', requires_approval: true }] } },
  // Limited to one connection (definition.connections): scoped by design.
  { row: { id: uuid(16), name: 'CRM assistant', status: 'active', owner_user_id: uuid(90) }, definition: { tools: [{ key: 'apps.list' }, { key: 'apps.read' }, { key: 'apps.act', requires_approval: true }], connections: [uuid(2)] } },
];

const g = (id) => `github_pat:${ORG}:${id}`;
const c = (n) => `starlane_connection:${uuid(n)}`;
const a = (n) => `starlane_agent:${uuid(n)}`;
const EXPECTED = [
  ['scope.exceeds_purpose', g(103)], ['scope.exceeds_purpose', c(5)],
  ['scope.admin_all_repositories', g(104)],
  ['rotation.overdue', g(104)], ['rotation.overdue', g(105)], ['rotation.overdue', g(108)], ['rotation.overdue', c(2)], ['rotation.overdue', c(4)],
  ['rotation.long_lived', g(104)], ['rotation.long_lived', g(109)],
  ['identity.dormant', g(105)], ['identity.dormant', g(108)], ['identity.dormant', c(4)],
  ['scope.unused_write', c(2)],
  ['agent.unscoped_connector_reach', a(12)], ['agent.unscoped_connector_reach', a(13)],
].map(([rule, asset]) => `${rule}|${asset}`);

/** Identities that should raise nothing (for false-positive counting). */
const CLEAN = [g(101), g(102), g(106), g(107), g(110), c(1), c(3), c(6), a(11), a(14), a(15), a(16)];

// Synthetic credential values: random per run, never real.
function secrets() {
  return {
    githubInstallationToken: `ghs_${crypto.randomBytes(18).toString('hex')}`,
    otherTenantToken: `ghs_${crypto.randomBytes(18).toString('hex')}`,
  };
}

module.exports = { NOW, ORG, TENANT, OTHER_TENANT, GITHUB_PATS, ANNOTATIONS, CONNECTIONS, AGENTS, EXPECTED, CLEAN, secrets, uuid };
