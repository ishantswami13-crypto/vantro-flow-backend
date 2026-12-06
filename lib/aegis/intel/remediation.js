'use strict';
// lib/aegis/intel/remediation.js — governed remediation for the review.
//
// propose → (dry run) → approve → execute → verify
//
//   propose   deterministic, from a finding; executable only for actions the
//             broker has a tool for (POC: revoke a GitHub PAT's organization
//             access). Everything else is a manual proposal with steps.
//   approve   a human security admin of the same tenant, not the requester
//             (separation of duties); bound to the exact broker request and
//             to the evidence fingerprint; expires.
//   execute   refuses unless: approved and unexpired, same tenant and
//             resource, current evidence still matches (else STALE), not
//             already executed (idempotent), not a dry run.
//   verify    re-scans through the broker; the outcome is "verified" only
//             when the finding's condition is gone from fresh source data.
//
// No autonomous remediation: nothing here runs without an approval object
// produced by approve().

const crypto = require('crypto');
const { requestHash } = require('./broker');

const APPROVAL_TTL_MS = 60 * 60 * 1000;
const APPROVER_ROLES = ['security_admin'];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function patIdOf(finding) {
  const m = /^github_pat:[^:]+:(\d+)$/.exec(finding.asset.id);
  return m ? Number(m[1]) : null;
}

/** A proposal for one finding. */
function propose(finding, { requestedBy, executorIdentityId, githubHandle, now = new Date() }) {
  const kind = finding.recommendedAction?.kind;
  const patId = patIdOf(finding);
  const executable = !!(patId && githubHandle && ['revoke_access', 'revoke_and_reissue_narrower'].includes(kind));
  const base = {
    id: `prp_${sha(`${finding.id}|${kind}`).slice(0, 20)}`,
    findingId: finding.id, dedupeKey: finding.dedupeKey, tenantId: finding.tenantId,
    evidenceFingerprint: finding.evidenceFingerprint, requestedBy, createdAt: now.toISOString(),
    action: kind, status: 'proposed', approval: null, executions: [],
  };
  if (!executable) {
    return { ...base, executable: false, steps: [finding.recommendedAction?.detail || 'Review manually.'], impact: 'Manual change; Starlane does not perform it.', rollback: 'Not applicable.' };
  }
  const call = { identityId: executorIdentityId, tenantId: finding.tenantId, tool: 'github.revoke_pat_access', args: { resource: githubHandle, pat_ids: { ids: [patId] } } };
  return {
    ...base, executable: true, call, requestHash: requestHash(call),
    idempotencyKey: sha(`${finding.tenantId}|revoke|${patId}|${finding.evidenceFingerprint}`).slice(0, 32),
    dryRun: {
      would: `POST /orgs/{org}/personal-access-tokens {"action":"revoke","pat_ids":[${patId}]}`,
      target: { asset: finding.asset.name, owner: finding.asset.owner ?? null },
    },
    impact: `The token "${finding.asset.name}" loses access to the organization immediately. Automations using it stop until its owner issues a narrower token.`,
    rollback: 'No API undo. The owner requests access again with a new, narrower token (organization approval policy applies).',
    steps: ['Revoke organization access for the token.', 'Ask the owner to reissue with the minimum permissions and an expiry.', 'Re-run the review to verify.'],
  };
}

/** Approval by a human security admin of the tenant, not the requester. */
function approve(proposal, approver, { now = new Date(), ttlMs = APPROVAL_TTL_MS } = {}) {
  const refuse = (code, message) => { const e = new Error(message); e.code = code; throw e; };
  if (!proposal.executable) refuse('NOT_EXECUTABLE', 'Manual proposals are tracked, not approved for execution.');
  if (!approver || approver.kind !== 'human') refuse('APPROVER_NOT_HUMAN', 'Only a person can approve a remediation.');
  if (approver.tenantId !== proposal.tenantId) refuse('TENANT_MISMATCH', 'The approver belongs to another tenant.');
  if (!approver.roles?.some((r) => APPROVER_ROLES.includes(r))) refuse('APPROVER_ROLE', 'A security admin must approve.');
  if (approver.id === proposal.requestedBy) refuse('SEPARATION_OF_DUTIES', 'The requester cannot approve their own proposal.');
  const approval = {
    id: `apv_${sha(`${proposal.id}|${approver.id}|${now.toISOString()}`).slice(0, 16)}`,
    proposalId: proposal.id, tenantId: proposal.tenantId, requestHash: proposal.requestHash,
    evidenceFingerprint: proposal.evidenceFingerprint, approvedBy: approver.id,
    approvedAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
  };
  proposal.approval = approval;
  proposal.status = 'approved';
  return approval;
}

/** The broker's approval check: an approval issued by approve() and still valid. */
function approvalVerifier(registry) {
  return (approval, { hash, tenantId, now }) => {
    const known = registry.get(approval?.id);
    if (!known) return 'unknown approval';
    if (known.requestHash !== hash) return 'request differs from the approved one';
    if (known.tenantId !== tenantId) return 'tenant differs';
    if (new Date(known.expiresAt) <= now) return 'expired';
    if (known.consumed) return 'already used';
    return true;
  };
}

/**
 * Executes an approved proposal through the broker.
 * `currentFinding(proposal)` returns the finding for the proposal's dedupe
 * key from a FRESH scan (or null when the condition is gone).
 */
async function execute(proposal, { broker, approvals, currentFinding, dryRun = false, ledger = new Map(), now = new Date() }) {
  if (!proposal.executable) return { ok: false, code: 'NOT_EXECUTABLE' };
  if (dryRun) return { ok: true, dryRun: true, plan: proposal.dryRun, impact: proposal.impact, rollback: proposal.rollback };
  if (ledger.has(proposal.idempotencyKey)) return { ...ledger.get(proposal.idempotencyKey), idempotentReplay: true };
  const a = proposal.approval;
  if (!a) return { ok: false, code: 'APPROVAL_REQUIRED' };
  if (new Date(a.expiresAt) <= now) return { ok: false, code: 'APPROVAL_EXPIRED' };
  const fresh = await currentFinding(proposal);
  if (!fresh) return { ok: false, code: 'STALE_PROPOSAL', message: 'The condition is no longer present in current data; nothing was changed.' };
  if (fresh.evidenceFingerprint !== proposal.evidenceFingerprint || fresh.tenantId !== proposal.tenantId) {
    return { ok: false, code: 'STALE_PROPOSAL', message: 'The evidence changed since approval; re-review and re-approve.' };
  }
  const r = await broker.invoke({ ...proposal.call, approval: a });
  const out = r.ok ? { ok: true, result: r.data, at: now.toISOString() } : { ok: false, code: r.code, message: r.message };
  if (r.ok) {
    const reg = approvals.get(a.id); if (reg) reg.consumed = true;
    ledger.set(proposal.idempotencyKey, out);
    proposal.status = 'executed';
  }
  proposal.executions.push({ at: now.toISOString(), ok: r.ok, code: r.code || null });
  return out;
}

/** After execution: verified only if a fresh scan no longer shows the condition. */
async function verify(proposal, { currentFinding, scanId }) {
  const fresh = await currentFinding(proposal);
  const verified = !fresh;
  proposal.status = verified ? 'verified' : 'executed_unverified';
  return { verified, scanId, evidence: verified ? `Fresh scan ${scanId} no longer reports ${proposal.dedupeKey}.` : `Fresh scan ${scanId} still reports the condition.` };
}

module.exports = { propose, approve, approvalVerifier, execute, verify, APPROVER_ROLES };
