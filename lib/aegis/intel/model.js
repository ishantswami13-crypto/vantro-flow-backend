'use strict';
// lib/aegis/intel/model.js — the normalized security finding (event) model.
//
// A finding records WHAT was observed, WHERE it came from and HOW sure we are,
// kept apart:
//
//   claim.kind   observed    a deterministic rule read it from source metadata
//                inferred    a deterministic rule derived it from observed facts
//                            (e.g. "this agent can reach a write operation")
//                hypothesis  anything a model suggested. A hypothesis can never
//                            be promoted to observed/inferred or confirmed by
//                            the model; only a rule run or a named analyst can.
//
// Deduplication: one open finding per dedupeKey (rule + tenant + asset).
// Re-observing the same evidence updates lastSeenAt; different evidence for
// the same key supersedes the old finding (kept for history).
//
// Invalidation after a scan of a source:
//   - the condition no longer holds for an asset the scan covered -> resolved
//     (with the scan as resolution evidence)
//   - a complete listing no longer contains the asset -> resolved
//     (asset_no_longer_present)
//   - the asset was not covered by the scan (source down, asset out of
//     scope) -> stale. A stale finding is not "fixed"; it is unverified.

const crypto = require('crypto');

const CLAIM_KINDS = Object.freeze(['observed', 'inferred', 'hypothesis']);
const SEVERITIES = Object.freeze(['low', 'medium', 'high', 'critical']);
const STATUSES = Object.freeze(['open', 'resolved', 'stale', 'superseded', 'dismissed']);

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Stable JSON (sorted keys) so fingerprints do not depend on key order. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

function evidenceFingerprint(evidence) {
  return sha(stable((evidence || []).map((e) => ({ ref: e.ref, field: e.field, value: e.value })))).slice(0, 32);
}

/**
 * Builds a finding. Throws on a malformed one: a finding without provenance
 * or with a model-made claim dressed as observed must not exist.
 */
function makeFinding({ tenantId, source, rule, category, asset, title, severity, claim, evidence, priority, recommendedAction, assumptions = [], now }) {
  if (!tenantId) throw new Error('finding: tenantId required');
  if (!source?.system) throw new Error('finding: source.system required (provenance)');
  if (!rule) throw new Error('finding: rule required');
  if (!SEVERITIES.includes(severity)) throw new Error(`finding: bad severity ${severity}`);
  if (!CLAIM_KINDS.includes(claim?.kind)) throw new Error('finding: claim.kind must be observed, inferred or hypothesis');
  if (claim.kind !== 'hypothesis' && claim.by !== 'rule') throw new Error('finding: only a deterministic rule can make an observed or inferred claim');
  if (!Array.isArray(evidence) || !evidence.length) throw new Error('finding: evidence required');
  for (const e of evidence) if (!e.ref || !e.system || !e.observedAt) throw new Error('finding: every evidence item needs ref, system and observedAt');
  const dedupeKey = `${rule}|${tenantId}|${asset.id}`;
  const fp = evidenceFingerprint(evidence);
  const at = (now || new Date()).toISOString();
  return {
    id: `fnd_${sha(`${dedupeKey}|${fp}`).slice(0, 20)}`,
    dedupeKey, tenantId, source, rule, category, asset, title, severity,
    claim, evidence, evidenceFingerprint: fp, priority, recommendedAction, assumptions,
    status: 'open', confirmed: false,
    approval: { status: 'not_requested' }, resolution: null,
    firstSeenAt: at, lastSeenAt: at,
  };
}

/**
 * An in-memory finding store for one tenant set. The POC keeps findings in
 * memory; the shape is what a table would hold (see docs ARCHITECTURE).
 */
class FindingStore {
  constructor() { this.byId = new Map(); this.openByKey = new Map(); this.history = []; }

  /** Adds a finding, deduplicating. Returns { finding, outcome: 'new'|'duplicate'|'superseded' }. */
  upsert(f, now = new Date()) {
    const cur = this.openByKey.get(f.dedupeKey);
    if (cur && cur.evidenceFingerprint === f.evidenceFingerprint) {
      cur.lastSeenAt = now.toISOString();
      return { finding: cur, outcome: 'duplicate' };
    }
    if (cur) {
      cur.status = 'superseded';
      cur.resolution = { kind: 'superseded', by: f.id, at: now.toISOString() };
      this.history.push({ at: now.toISOString(), event: 'superseded', id: cur.id, by: f.id });
    }
    this.byId.set(f.id, f);
    this.openByKey.set(f.dedupeKey, f);
    this.history.push({ at: now.toISOString(), event: 'opened', id: f.id });
    return { finding: f, outcome: cur ? 'superseded' : 'new' };
  }

  /**
   * After a scan: findings for `system` in `tenantId` whose key was not
   * produced again are resolved (asset covered) or stale (asset not covered).
   */
  reconcile({ tenantId, system, producedKeys, coveredAssetIds, scanId, complete = false, now = new Date() }) {
    const produced = new Set(producedKeys);
    const covered = new Set(coveredAssetIds);
    const changes = [];
    for (const f of this.openByKey.values()) {
      if (f.tenantId !== tenantId || f.source.system !== system || f.status !== 'open') continue;
      if (produced.has(f.dedupeKey)) continue;
      if (covered.has(f.asset.id)) {
        f.status = 'resolved';
        f.resolution = { kind: 'condition_cleared', scanId, at: now.toISOString(), evidence: `Scan ${scanId} covered ${f.asset.id} and the rule no longer fires.` };
      } else if (complete) {
        // A complete listing of the source no longer contains the asset
        // (e.g. the token was revoked): the condition cannot hold.
        f.status = 'resolved';
        f.resolution = { kind: 'asset_no_longer_present', scanId, at: now.toISOString(), evidence: `Scan ${scanId} listed every ${system} identity; ${f.asset.id} is no longer among them.` };
      } else {
        f.status = 'stale';
        f.resolution = { kind: 'not_rescanned', scanId, at: now.toISOString(), evidence: `Scan ${scanId} did not cover ${f.asset.id}; the finding is unverified, not fixed.` };
      }
      this.openByKey.delete(f.dedupeKey);
      changes.push({ id: f.id, status: f.status });
      this.history.push({ at: now.toISOString(), event: f.status, id: f.id });
    }
    return changes;
  }

  /**
   * A model's suggestion becomes a hypothesis attached to a tenant, never an
   * observed fact and never a confirmed incident.
   */
  addHypothesis({ tenantId, assetId, statement, suggestedBy, references = [] }, now = new Date()) {
    const f = {
      id: `hyp_${sha(`${tenantId}|${assetId}|${statement}`).slice(0, 20)}`,
      dedupeKey: `hypothesis|${tenantId}|${assetId}|${sha(statement).slice(0, 12)}`,
      tenantId, source: { system: 'model', ref: suggestedBy }, rule: 'model.hypothesis', category: 'hypothesis',
      asset: { id: assetId }, title: String(statement).slice(0, 300), severity: 'low',
      claim: { kind: 'hypothesis', by: 'model', statement: String(statement).slice(0, 1000) },
      evidence: references.map((r) => ({ ref: r, system: 'model-cited', observedAt: now.toISOString(), unverified: true })),
      priority: { score: 0, factors: [{ factor: 'unverified hypothesis', points: 0 }] },
      status: 'open', confirmed: false, approval: { status: 'not_requested' }, firstSeenAt: now.toISOString(), lastSeenAt: now.toISOString(),
    };
    this.byId.set(f.id, f);
    return f;
  }

  /** Only a named analyst (not a model, not an agent) can confirm. */
  confirm(id, { actor }) {
    const f = this.byId.get(id);
    if (!f) throw new Error('no such finding');
    if (!actor || actor.kind !== 'human') throw Object.assign(new Error('Only a named analyst can confirm a finding.'), { code: 'CONFIRM_REQUIRES_HUMAN' });
    if (f.claim.kind === 'hypothesis' && !actor.reviewedEvidence) throw Object.assign(new Error('A hypothesis needs reviewed evidence before it can be confirmed.'), { code: 'HYPOTHESIS_UNREVIEWED' });
    f.confirmed = true; f.confirmedBy = actor.id;
    return f;
  }

  open(tenantId) { return [...this.openByKey.values()].filter((f) => f.tenantId === tenantId); }
  get(id) { return this.byId.get(id) || null; }
}

module.exports = { makeFinding, FindingStore, evidenceFingerprint, stable, CLAIM_KINDS, SEVERITIES, STATUSES };
