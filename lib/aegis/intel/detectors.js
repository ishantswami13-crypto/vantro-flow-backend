'use strict';
// lib/aegis/intel/detectors.js — deterministic rules for the Agent and
// Credential Security Review. No model is involved in deciding a finding.
//
// Each rule reads inventory metadata only and emits findings with:
//   - the exact evidence fields it read (source ref, field, value),
//   - an observed or inferred claim,
//   - a transparent priority: a sum of named points, every one listed.
//
// The priority is an ordering aid, NOT a probability of compromise and not
// a "security score". Its assumptions are in DEFAULT_POLICY.assumptions and
// are returned with every finding.
//
// Rules that need data the source does not provide (e.g. per-permission
// usage on GitHub) do not guess: they report a coverage gap instead.

const { makeFinding } = require('./model');
const { LEVEL_RANK } = require('./inventory');

const DAY = 86400000;

const DEFAULT_POLICY = Object.freeze({
  // Rotation age limits by credential type, in days. Starlane's own
  // secret-rotation-policy.json uses 90 for critical and 180 for high.
  maxCredentialAgeDays: { github_fine_grained_pat: 90, connector_api_key: 180, connector_bearer: 180, connector_basic: 90, connector_oauth2_client_credentials: 180, connector_oauth2_authorization_code: 365, default: 180 },
  maxTokenLifetimeDays: 366,       // a token that never expires, or expires later than this, is long-lived
  dormantAfterDays: 90,            // active credential unused this long
  unusedWriteWindowDays: 30,       // write grant with no write call in this window
  points: {
    severity: { low: 10, medium: 25, high: 40, critical: 55 },
    criticality: { normal: 0, high: 15, critical: 25 },
    exposure_all_repositories: 10,
    exposure_reachable_by_agent: 10,
    evidence_inferred: -5,          // inferred is a step removed from the source
    mitigation_approval_gate: -10,  // writes reachable only through a human approval
    mitigation_expired: -20,        // the credential no longer works
  },
  assumptions: [
    'Severity reflects what the permission allows, not whether it was abused.',
    'Criticality comes from the tenant register; unregistered identities count as normal.',
    'Usage windows only see calls made through Starlane; use outside Starlane is invisible.',
    'Priority is an ordering aid. It is not a probability of compromise.',
  ],
});

function maxLevel(grants) {
  return grants.reduce((m, g) => (LEVEL_RANK[g.level] > LEVEL_RANK[m] ? g.level : m), 'none');
}

function priorityFor(policy, { severity, criticality = 'normal', exposure = [], inferred = false, mitigations = [] }) {
  const P = policy.points;
  const factors = [{ factor: `severity ${severity}`, points: P.severity[severity] }];
  if (P.criticality[criticality]) factors.push({ factor: `asset criticality ${criticality}`, points: P.criticality[criticality] });
  for (const e of exposure) factors.push({ factor: e, points: P[`exposure_${e.replace(/ /g, '_')}`] ?? 0 });
  if (inferred) factors.push({ factor: 'inferred, not directly observed', points: P.evidence_inferred });
  for (const m of mitigations) factors.push({ factor: `mitigation: ${m}`, points: P[`mitigation_${m.replace(/ /g, '_')}`] ?? 0 });
  return { score: Math.max(0, factors.reduce((s, f) => s + f.points, 0)), factors, method: 'sum of listed points' };
}

const ev = (idn, field, value) => ({ ref: idn.provenance.ref, system: idn.provenance.system, field, value, observedAt: idn.provenance.observedAt });
const asset = (idn) => ({ id: idn.id, kind: idn.kind, name: idn.name, owner: idn.owner || null, handle: idn.credential?.handle || null });

/**
 * Runs every rule over the inventory.
 * @returns {{ findings: object[], gaps: object[], rulesRun: string[] }}
 */
function detect(inventory, { policy = DEFAULT_POLICY, now = new Date() } = {}) {
  const findings = [];
  const gaps = [];
  const byId = new Map(inventory.map((i) => [i.id, i]));
  // Which agents can reach each connector, and whether only through approval.
  const reachers = new Map();
  for (const a of inventory.filter((i) => i.kind === 'agent' && i.status === 'active')) {
    const act = a.tools.find((t) => t.key === 'apps.act');
    for (const r of a.reach) {
      const list = reachers.get(r) || [];
      list.push({ agent: a, canWrite: !!act, writeNeedsApproval: act ? act.requires_approval !== false : true });
      reachers.set(r, list);
    }
  }
  const emit = (idn, spec) => {
    findings.push(makeFinding({
      tenantId: idn.tenantId, source: { system: idn.provenance.system, ref: idn.provenance.ref }, asset: asset(idn),
      claim: { kind: spec.inferred ? 'inferred' : 'observed', by: 'rule', statement: spec.statement },
      priority: priorityFor(policy, { severity: spec.severity, criticality: idn.criticality, exposure: spec.exposure || [], inferred: spec.inferred, mitigations: spec.mitigations || [] }),
      assumptions: policy.assumptions, now, ...spec,
    }));
  };

  for (const idn of inventory) {
    // Disabled, archived and expired identities cannot act; they are listed
    // in the inventory but raise no finding.
    if (['archived', 'disabled', 'expired'].includes(idn.status)) continue;
    const top = maxLevel(idn.grants);
    const c = idn.credential;
    const expiredMit = c?.expired ? ['expired'] : [];
    const agentReach = reachers.get(idn.id) || [];

    // R1 scope.exceeds_purpose — registered read-only, holds write/admin.
    if (idn.declaredPurpose === 'read_only' && LEVEL_RANK[top] >= LEVEL_RANK.write) {
      const extra = idn.grants.filter((g) => LEVEL_RANK[g.level] >= LEVEL_RANK.write);
      emit(idn, {
        rule: 'scope.exceeds_purpose', category: 'overprivileged', severity: top === 'admin' ? 'high' : 'medium',
        title: `${idn.name} is registered as read-only but can ${top === 'admin' ? 'administer' : 'write'}`,
        statement: `Registered purpose is read_only; ${extra.length} grant(s) are ${extra.map((g) => g.level).join('/')}.`,
        evidence: [ev(idn, 'declaredPurpose', 'read_only'), ...extra.map((g) => ev(idn, `grant ${g.resource}`, g.level))],
        exposure: idn.repositorySelection === 'all' ? ['all repositories'] : [], mitigations: expiredMit,
        recommendedAction: { kind: idn.kind === 'github_pat' ? 'revoke_and_reissue_narrower' : 'restrict_scopes', detail: `Reduce to read: ${extra.map((g) => g.resource).join(', ')}` },
      });
    }

    // R2 scope.admin_all_repositories — admin or write over every repository.
    if (idn.kind === 'github_pat' && idn.repositorySelection === 'all' && idn.grants.some((g) => g.level === 'admin' || (g.level === 'write' && /administration|members|organization_/.test(g.resource)))) {
      const g = idn.grants.filter((x) => x.level === 'admin' || (x.level === 'write' && /administration|members|organization_/.test(x.resource)));
      emit(idn, {
        rule: 'scope.admin_all_repositories', category: 'overprivileged', severity: 'high',
        title: `${idn.name} has administrative access across all repositories`,
        statement: `repository_selection is "all" with ${g.map((x) => `${x.resource.split(':').pop()}=${x.level}`).join(', ')}.`,
        evidence: [ev(idn, 'repository_selection', 'all'), ...g.map((x) => ev(idn, `grant ${x.resource}`, x.level))],
        exposure: ['all repositories'], mitigations: expiredMit,
        recommendedAction: { kind: 'revoke_and_reissue_narrower', detail: 'Reissue scoped to the repositories and permissions the job needs.' },
      });
    }

    // R3 scope.unused_write — needs per-identity write usage.
    if (LEVEL_RANK[top] >= LEVEL_RANK.write && idn.kind !== 'agent') {
      if (!idn.usage) {
        gaps.push({ identity: idn.id, rule: 'scope.unused_write', reason: `${idn.provenance.system} does not report per-permission usage; unused write access cannot be measured here.` });
      } else if (idn.usage.writeCalls === 0 && idn.usage.windowDays >= policy.unusedWriteWindowDays && idn.declaredPurpose !== 'read_only') {
        const mit = agentReach.length && agentReach.every((r) => !r.canWrite || r.writeNeedsApproval) ? ['approval gate'] : [];
        emit(idn, {
          rule: 'scope.unused_write', category: 'overprivileged', severity: 'medium',
          title: `${idn.name} can write but made no write call in ${idn.usage.windowDays} days`,
          statement: `0 write calls and ${idn.usage.readCalls} read calls through Starlane in ${idn.usage.windowDays} days.`,
          evidence: [ev(idn, `usage.writeCalls(${idn.usage.windowDays}d)`, 0), ev(idn, 'grant level', top)],
          mitigations: mit,
          recommendedAction: { kind: 'restrict_scopes', detail: 'Re-import as read-only, or remove write operations, unless a write is planned.' },
        });
      }
    }

    if (c) {
      const maxAge = policy.maxCredentialAgeDays[c.type] ?? policy.maxCredentialAgeDays.default;
      // R4 rotation.overdue
      if (!c.lastRotatedAt) {
        gaps.push({ identity: idn.id, rule: 'rotation.overdue', reason: 'No rotation or issue date is recorded; age is unknown.' });
      } else {
        const age = Math.floor((now - new Date(c.lastRotatedAt)) / DAY);
        if (age > maxAge && !c.expired) {
          emit(idn, {
            rule: 'rotation.overdue', category: 'credential_hygiene', severity: age > 2 * maxAge ? 'high' : 'medium',
            title: `${idn.name}: credential is ${age} days old (policy ${maxAge})`,
            statement: `Last rotated or issued ${c.lastRotatedAt.slice(0, 10)}, ${age} days before the review; policy for ${c.type} is ${maxAge} days.`,
            evidence: [ev(idn, 'credential.lastRotatedAt', c.lastRotatedAt.slice(0, 10)), ev(idn, 'policy.maxAgeDays', maxAge)],
            exposure: agentReach.length ? ['reachable by agent'] : [],
            recommendedAction: { kind: 'rotate_credential', detail: 'Rotate through the owner; Starlane keeps the old value until the new one is verified.' },
          });
        }
      }
      // R5 rotation.long_lived — no expiry or an expiry beyond the limit.
      if (!c.expired && (c.type === 'github_fine_grained_pat') && (!c.expiresAt || (new Date(c.expiresAt) - now) / DAY > policy.maxTokenLifetimeDays)) {
        emit(idn, {
          rule: 'rotation.long_lived', category: 'credential_hygiene', severity: 'medium',
          title: `${idn.name} ${c.expiresAt ? 'expires more than a year from now' : 'never expires'}`,
          statement: c.expiresAt ? `token_expires_at is ${c.expiresAt.slice(0, 10)}.` : 'token_expires_at is empty: the token does not expire.',
          evidence: [ev(idn, 'credential.expiresAt', c.expiresAt ? c.expiresAt.slice(0, 10) : null)],
          recommendedAction: { kind: 'revoke_and_reissue_narrower', detail: 'Reissue with an expiry within the rotation policy.' },
        });
      }
      // R6 identity.dormant
      if (!c.expired && idn.status === 'active') {
        const last = c.lastUsedAt ? Math.floor((now - new Date(c.lastUsedAt)) / DAY) : null;
        const issuedAge = c.createdAt ? Math.floor((now - new Date(c.createdAt)) / DAY) : null;
        if ((last != null && last > policy.dormantAfterDays) || (last == null && issuedAge != null && issuedAge > policy.dormantAfterDays)) {
          emit(idn, {
            rule: 'identity.dormant', category: 'credential_hygiene', severity: LEVEL_RANK[top] >= LEVEL_RANK.write ? 'medium' : 'low',
            title: `${idn.name} has not been used for ${last ?? `${issuedAge}+`} days but still works`,
            statement: last != null ? `Last used ${c.lastUsedAt.slice(0, 10)}.` : `Never used since ${c.createdAt.slice(0, 10)}.`,
            evidence: [ev(idn, 'credential.lastUsedAt', c.lastUsedAt ? c.lastUsedAt.slice(0, 10) : null), ev(idn, 'status', idn.status)],
            recommendedAction: { kind: idn.kind === 'github_pat' ? 'revoke_access' : 'disable_connection', detail: 'Revoke or disable; it can be re-enabled if someone still needs it.' },
          });
        }
      }
    }

    if (idn.kind === 'agent' && idn.status === 'active') {
      // R7 agent.shared_human_identity
      if (idn.runsAs && idn.runsAs.startsWith('human:')) {
        emit(idn, {
          rule: 'agent.shared_human_identity', category: 'agent_identity', severity: 'medium', inferred: true,
          title: `${idn.name} runs with the permissions of whoever starts it`,
          statement: 'The agent has no execution identity of its own; tool calls are authorized and audited as the person who started the run.',
          evidence: [ev(idn, 'runsAs', idn.runsAs)],
          recommendedAction: { kind: 'assign_agent_identity', detail: 'Give the agent its own principal with only its granted tools (design in ARCHITECTURE.md).' },
        });
      }
      // R8 agent.unscoped_connector_reach — tool grant reaches every connection
      // (no connections chosen). An agent limited to named connections is
      // scoped by design, however many it lists.
      if (idn.connectionScope !== 'granted' && idn.reach.length > 1) {
        const writes = idn.reach.map((r) => byId.get(r)).filter((x) => x && LEVEL_RANK[maxLevel(x.grants)] >= LEVEL_RANK.write);
        const act = idn.tools.find((t) => t.key === 'apps.act');
        emit(idn, {
          rule: 'agent.unscoped_connector_reach', category: 'permission_path', severity: act && writes.length ? 'high' : 'low', inferred: true,
          title: `${idn.name} can reach all ${idn.reach.length} connected apps${act && writes.length ? `, ${writes.length} with write operations` : ''}`,
          statement: `Tools ${idn.tools.filter((t) => t.key.startsWith('apps.')).map((t) => t.key).join(', ')} are not limited to named connections.`,
          evidence: [ev(idn, 'tools', idn.tools.map((t) => t.key).join(',')), ev(idn, 'definition.connections', 'not set')],
          mitigations: act && act.requires_approval !== false ? ['approval gate'] : [],
          recommendedAction: { kind: 'scope_agent_connections', detail: `Choose the connections it needs (it reaches ${idn.reach.length}); or turn on FEATURE_AGENT_CONNECTION_SCOPING_STRICT.` },
        });
      }
    }
  }
  return { findings, gaps, rulesRun: ['scope.exceeds_purpose', 'scope.admin_all_repositories', 'scope.unused_write', 'rotation.overdue', 'rotation.long_lived', 'identity.dormant', 'agent.shared_human_identity', 'agent.unscoped_connector_reach'] };
}

module.exports = { detect, DEFAULT_POLICY, priorityFor, maxLevel };
