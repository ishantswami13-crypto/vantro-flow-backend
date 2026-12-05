// FILE: lib/domain/decisions/decisionLedger.js
// Enterprise decision memory: an append-only, hash-chained record of one
// decision, from the evidence available at the time to the observed outcome
// and any later correction.
//
// Entry types, in the order they normally occur:
//   EVIDENCE     the facts and their sources as they stood (with a digest of
//                the model assertions the facts depend on)
//   ALTERNATIVES the options compared, with their calculated outcomes
//   ASSUMPTIONS  every named assumption and its source
//   SELECTED     the option chosen and by whom (the maker)
//   AUTHORIZED   approval by a second identity with the right permission
//   WITHDRAWN    the prepared action went stale before it ran
//   EXECUTED     what was actually done (here: simulated)
//   OUTCOME      what was observed afterwards and the verdict against the
//                prediction
//   CORRECTION   a later fix to any earlier entry; the original stays
// Each entry carries the tenant id, the previous entry's hash and its own
// hash (SHA-256 over a canonical JSON form), so any edit to history is
// detectable by verify(). Reading requires the same tenant.
//
// Production mapping: entries become rows of decision_events (store.js
// appendEvent) with the hash fields in the payload; see
// docs/deep-core/DECISION_MEMORY.md. Nothing here writes to a database.
//
// Cross-customer learning: entries are tenant-scoped. `shareable` is false
// unless the tenant has explicitly authorised pooled learning, and even then
// only the entry types in SHAREABLE_TYPES, with names and amounts removed.

const crypto = require('crypto');

const TYPES = ['EVIDENCE', 'ALTERNATIVES', 'ASSUMPTIONS', 'SELECTED', 'AUTHORIZED', 'WITHDRAWN', 'EXECUTED', 'OUTCOME', 'CORRECTION'];
const SHAREABLE_TYPES = new Set(['ALTERNATIVES', 'OUTCOME']);

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function digest(v) { return sha256(canonical(v)); }

class LedgerError extends Error { constructor(code, message) { super(message); this.code = code; } }

function createLedger({ tenantId, decisionId, pooledLearningAuthorized = false, clock = null }) {
  if (!tenantId || !decisionId) throw new LedgerError('BAD_INPUT', 'tenantId and decisionId are required');
  return { tenantId, decisionId, pooledLearningAuthorized: !!pooledLearningAuthorized, entries: [], clock };
}

function append(ledger, type, payload, actor) {
  if (!TYPES.includes(type)) throw new LedgerError('BAD_INPUT', `unknown entry type ${type}`);
  if (!actor || !actor.id) throw new LedgerError('BAD_INPUT', 'every entry names who made it');
  if (actor.tenantId && actor.tenantId !== ledger.tenantId) throw new LedgerError('FORBIDDEN', 'actor belongs to another tenant');
  const prev = ledger.entries[ledger.entries.length - 1];
  const body = {
    tenantId: ledger.tenantId,
    decisionId: ledger.decisionId,
    seq: ledger.entries.length + 1,
    type,
    at: (ledger.clock ? ledger.clock() : new Date()).toISOString(),
    actor: { id: actor.id, kind: actor.kind || 'person', roles: actor.roles || [] },
    payload,
    prevHash: prev ? prev.hash : null,
  };
  const entry = { ...body, hash: digest(body) };
  ledger.entries.push(entry);
  return entry;
}

/** Correct an earlier entry without editing it. */
function correct(ledger, seq, fix, actor) {
  const target = ledger.entries.find((e) => e.seq === seq);
  if (!target) throw new LedgerError('NOT_FOUND', `no entry ${seq}`);
  return append(ledger, 'CORRECTION', { corrects: seq, correctsHash: target.hash, ...fix }, actor);
}

/** Recompute every hash; returns { ok, brokenAt }. */
function verify(ledger) {
  let prev = null;
  for (const e of ledger.entries) {
    const { hash, ...body } = e;
    if (body.prevHash !== prev || digest(body) !== hash || body.tenantId !== ledger.tenantId) return { ok: false, brokenAt: e.seq };
    prev = hash;
  }
  return { ok: true, brokenAt: null, head: prev };
}

function read(ledger, actor) {
  if (!actor || actor.tenantId !== ledger.tenantId) throw new LedgerError('FORBIDDEN', 'This decision belongs to another tenant.');
  return ledger.entries.slice();
}

/** What, if anything, may leave the tenant for pooled learning. */
function shareable(ledger) {
  if (!ledger.pooledLearningAuthorized) return [];
  return ledger.entries.filter((e) => SHAREABLE_TYPES.has(e.type)).map((e) => ({ type: e.type, shape: shapeOnly(e.payload) }));
}
function shapeOnly(v) {
  if (Array.isArray(v)) return v.map(shapeOnly);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shapeOnly(x)]));
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return /^[A-Z_]+$/.test(v) ? v : 'text';
  return v;
}

module.exports = { createLedger, append, correct, verify, read, shareable, digest, canonical, TYPES, LedgerError };
