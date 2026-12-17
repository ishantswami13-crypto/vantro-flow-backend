// FILE: lib/domain/semantics/model.js
// The tenant's Living Enterprise Model, the part that says what its data
// means. Pure and in memory; the Postgres mapping is in
// docs/deep-core/LIVING_ENTERPRISE_MODEL.md.
//
// Every statement is an assertion with:
//   - a status: ACCEPTED (evidence agreed), NEEDS_CONFIRMATION, UNRESOLVED,
//     CONFIRMED / CORRECTED / REJECTED (a person decided), SUPERSEDED
//   - the evidence for it and the rival readings it beat
//   - bitemporal stamps: recordedAt (when Starlane learned it) and
//     validFrom / validTo (when it is true of the business)
//   - the identity that made it (discovery, or a named person)
// Nothing is overwritten. A correction closes the old version and appends a
// new one, so asOf(model, t) answers "what did we believe at t".
//
// Access is permission-aware and tenant-scoped. Only identities with
// model.correct may confirm or correct. Identities without finance.read see
// money evidence redacted. A model never crosses tenants: every call checks
// actor.tenantId, and nothing here pools assertions between tenants.

const PERMISSIONS = {
  owner: ['model.read', 'model.correct', 'finance.read', 'decision.prepare', 'decision.approve', 'spend.approve'],
  finance: ['model.read', 'finance.read', 'decision.approve', 'spend.approve'],
  data_steward: ['model.read', 'model.correct'],
  operations: ['model.read', 'decision.prepare'],
  viewer: ['model.read'],
};
const { FINANCIAL } = require('./discover');
const MONEY_FIELDS = new Set(['unit_price', 'unit_cost']);
const PERSON_DECIDED = new Set(['CONFIRMED', 'CORRECTED', 'REJECTED']);
const USABLE = new Set(['ACCEPTED', 'CONFIRMED', 'CORRECTED']);

class ModelError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function can(actor, permission) {
  if (!actor || !Array.isArray(actor.roles)) return false;
  return actor.roles.some((r) => (PERMISSIONS[r] || []).includes(permission));
}

function assertTenant(model, actor) {
  if (!actor || actor.tenantId !== model.tenantId) throw new ModelError('FORBIDDEN', 'This model belongs to another tenant.');
}

function nowIso(clock) { return (clock ? clock() : new Date()).toISOString(); }

/**
 * Build a model from a discovery result.
 * opts: { tenantId, sourceDay (the export's business date), clock }
 */
function createModel(discovery, { tenantId, sourceDay = null, clock = null } = {}) {
  if (!tenantId) throw new ModelError('BAD_INPUT', 'tenantId is required');
  const at = nowIso(clock);
  const model = { tenantId, createdAt: at, clock, log: [] };
  const system = { id: 'discovery', kind: 'system' };
  const push = (a) => model.log.push({ version: 1, recordedAt: at, validFrom: sourceDay, validTo: null, actor: system, ...a });
  for (const t of discovery.tables) {
    push({ id: `role:${t.name}`, predicate: 'tableRole', subject: { table: t.name }, object: t.role, status: t.roleStatus, evidence: t.roleEvidence, alternatives: (t.roleAlternatives || []).map((x) => x.role) });
    for (const f of Object.values(t.fields)) {
      push({ id: `field:${t.name}:${f.field}`, predicate: 'columnMeaning', subject: { table: t.name, field: f.field }, object: f.header, status: f.status, evidence: f.evidence, alternatives: f.alternatives.map((x) => x.header), required: !!f.required });
    }
    for (const [header, d] of Object.entries(t.dateOrders || {})) {
      const status = d.verdict === 'PROVEN' || d.verdict === 'NOT_NEEDED' ? 'ACCEPTED' : 'NEEDS_CONFIRMATION';
      push({ id: `dateOrder:${t.name}:${header}`, predicate: 'dateOrder', subject: { table: t.name, header }, object: d.order, status, evidence: [{ kind: 'VALUE', text: d.reason, weight: status === 'ACCEPTED' ? 2 : 0 }], alternatives: ['DMY', 'MDY'].filter((x) => x !== d.order) });
    }
  }
  for (const r of discovery.relationships) {
    push({ id: `ref:${r.from.table}:${r.from.header}`, predicate: 'references', subject: r.from, object: r.to, status: r.status, evidence: r.evidence, alternatives: [] });
  }
  return model;
}

/** Latest version of every assertion (as of now, or as recorded by `atIso`). */
function current(model, { atIso = null } = {}) {
  const out = new Map();
  for (const a of model.log) {
    if (atIso && a.recordedAt > atIso) continue;
    const prev = out.get(a.id);
    if (!prev || a.version > prev.version) out.set(a.id, a);
  }
  return out;
}

function history(model, id) { return model.log.filter((a) => a.id === id).sort((a, b) => a.version - b.version); }

/** Open questions a person must answer before the model is used strictly. */
function questions(model) {
  const qs = [];
  for (const a of current(model).values()) {
    if (a.status !== 'NEEDS_CONFIRMATION' && a.status !== 'UNRESOLVED') continue;
    if (a.predicate === 'columnMeaning' && a.status === 'UNRESOLVED' && !a.required) continue;
    let text;
    if (a.predicate === 'tableRole') {
      const alt = (a.alternatives || [])[0];
      text = a.object ? `Is "${a.subject.table}" a list of ${label(a.object)}?`
        : alt ? `What kind of list is "${a.subject.table}"? It reads most like ${label(alt)}, but those are already read from another file and one file of each kind is read: copy its rows into that file, or leave this file out.`
          : `What kind of list is "${a.subject.table}"? It does not read as items, a bill of materials, customer orders or purchase orders.`;
    }
    else if (a.predicate === 'columnMeaning') text = a.object ? `In "${a.subject.table}", is "${a.object}" the ${a.subject.field.replace(/_/g, ' ')}?` : `In "${a.subject.table}", which column is the ${a.subject.field.replace(/_/g, ' ')}?`;
    else if (a.predicate === 'dateOrder') text = `Are dates in "${a.subject.header}" (${a.subject.table}) written ${a.object === 'MDY' ? 'month/day' : 'day/month'}?`;
    else text = `Does "${a.subject.header}" in "${a.subject.table}" refer to "${a.object.header}" in "${a.object.table}"?`;
    qs.push({ assertionId: a.id, text, proposed: a.object, alternatives: a.alternatives, evidence: a.evidence });
  }
  return qs;
}

function label(role) {
  return ({ products: 'items (item master)', components: 'components per assembled item (bill of materials)', orders: 'open customer order lines', purchase_lines: 'open purchase order lines' })[role] || String(role);
}

/**
 * A person confirms, corrects or rejects an assertion.
 * answer: { decision: 'CONFIRM' | 'CORRECT' | 'REJECT', object?, reason? }
 */
function answer(model, assertionId, ans, actor) {
  assertTenant(model, actor);
  if (!can(actor, 'model.correct')) throw new ModelError('FORBIDDEN', 'Only an owner or data steward can confirm or correct what the data means.');
  const cur = current(model).get(assertionId);
  if (!cur) throw new ModelError('NOT_FOUND', `No assertion ${assertionId}`);
  const decision = ans && ans.decision;
  if (!['CONFIRM', 'CORRECT', 'REJECT'].includes(decision)) throw new ModelError('BAD_INPUT', 'decision must be CONFIRM, CORRECT or REJECT');
  if (decision === 'CORRECT' && (ans.object === undefined || ans.object === cur.object)) throw new ModelError('BAD_INPUT', 'A correction must name a different value');
  // A click-through cannot settle contradictory evidence. Confirming a table
  // role that a header contradicts ("SO No" on a file read as purchase
  // orders) needs an explicit override with a reason; otherwise the person
  // corrects it to the other role or the question stays open.
  const conflict = (cur.evidence || []).filter((e) => e.kind === 'CONFLICT');
  if (decision === 'CONFIRM' && conflict.length && !(ans.override === true && ans.reason)) {
    throw new ModelError('CONTRADICTED', `Cannot confirm without an override and a reason: ${conflict.map((e) => e.text).join('; ')}`);
  }
  const at = nowIso(model.clock);
  const status = decision === 'CONFIRM' ? 'CONFIRMED' : decision === 'CORRECT' ? 'CORRECTED' : 'REJECTED';
  const object = decision === 'CORRECT' ? ans.object : cur.object;
  const person = { id: actor.id, kind: 'person', roles: actor.roles.slice() };
  const next = { ...cur, version: cur.version + 1, recordedAt: at, actor: person, status, object, reason: ans.reason || null,
    evidence: [...cur.evidence, { kind: 'PERSON', text: `${status.toLowerCase()} by ${actor.id}${ans.reason ? `: ${ans.reason}` : ''}`, weight: 0 }], supersedes: cur.version };
  model.log.push(next);
  // A column means one thing: a correction that gives column H to field F
  // supersedes whatever else in that table claimed H.
  if (cur.predicate === 'columnMeaning' && object && status !== 'REJECTED') {
    for (const other of current(model).values()) {
      if (other.id === cur.id || other.predicate !== 'columnMeaning' || other.subject.table !== cur.subject.table || other.object !== object) continue;
      // A person who said "not this column" left it free: no conflict.
      if (other.status === 'REJECTED') continue;
      if (PERSON_DECIDED.has(other.status)) throw Object.assign(new ModelError('CONFLICT', `"${object}" was already confirmed as the ${other.subject.field.replace(/_/g, ' ')} by ${other.actor.id}; correct that first`), { column: object, table: cur.subject.table, fields: [other.subject.field, cur.subject.field] });
      model.log.push({ ...other, version: other.version + 1, recordedAt: at, actor: person, status: 'SUPERSEDED', object: null, evidence: [...other.evidence, { kind: 'PERSON', text: `"${object}" was assigned to the ${cur.subject.field.replace(/_/g, ' ')} by ${actor.id}`, weight: 0 }], supersedes: other.version });
    }
  }
  return next;
}

/**
 * After a person changes what a file is, the column meanings discovered for
 * the old reading no longer apply (a PO file has no "order number" field).
 * Replace them with the meanings discovery finds for the new role.
 * `tableEntry` is that table from discover(..., { roles }). Every earlier
 * column and date assertion for the table is superseded, including ones a
 * person confirmed under the old reading; nothing is deleted.
 */
function rederiveFields(model, tableEntry, actor) {
  assertTenant(model, actor);
  if (!can(actor, 'model.correct')) throw new ModelError('FORBIDDEN', 'Only an owner or data steward can confirm or correct what the data means.');
  const table = tableEntry.name;
  const role = current(model).get(`role:${table}`);
  if (!role || role.object !== tableEntry.role) throw new ModelError('BAD_INPUT', `"${table}" is not currently read as ${tableEntry.role}`);
  const at = nowIso(model.clock);
  const system = { id: 'discovery', kind: 'system' };
  const why = { kind: 'PERSON', text: `re-derived after ${actor.id} said this file is ${String(tableEntry.role).replace(/_/g, ' ')}`, weight: 0 };
  const cur = current(model);
  const fresh = new Map();
  for (const f of Object.values(tableEntry.fields || {})) {
    fresh.set(`field:${table}:${f.field}`, { predicate: 'columnMeaning', subject: { table, field: f.field }, object: f.header, status: f.status, evidence: [...f.evidence, why], alternatives: f.alternatives.map((x) => x.header), required: !!f.required });
  }
  for (const [header, d] of Object.entries(tableEntry.dateOrders || {})) {
    const status = d.verdict === 'PROVEN' || d.verdict === 'NOT_NEEDED' ? 'ACCEPTED' : 'NEEDS_CONFIRMATION';
    fresh.set(`dateOrder:${table}:${header}`, { predicate: 'dateOrder', subject: { table, header }, object: d.order, status, evidence: [{ kind: 'VALUE', text: d.reason, weight: status === 'ACCEPTED' ? 2 : 0 }, why], alternatives: ['DMY', 'MDY'].filter((x) => x !== d.order) });
  }
  const changed = [];
  for (const a of cur.values()) {
    if (!((a.predicate === 'columnMeaning' || a.predicate === 'dateOrder') && a.subject.table === table)) continue;
    if (fresh.has(a.id)) continue;
    if (a.status === 'SUPERSEDED') continue;
    model.log.push({ ...a, version: a.version + 1, recordedAt: at, actor: system, status: 'SUPERSEDED', object: null, evidence: [...a.evidence, why], supersedes: a.version });
    changed.push(a.id);
  }
  for (const [id, a] of fresh) {
    const prev = cur.get(id);
    model.log.push({ id, version: prev ? prev.version + 1 : 1, recordedAt: at, validFrom: prev ? prev.validFrom : null, validTo: null, actor: system, ...a, ...(prev ? { supersedes: prev.version } : {}) });
    changed.push(id);
  }
  return changed;
}

/** Read the model as `actor` may see it. */
function view(model, actor) {
  assertTenant(model, actor);
  if (!can(actor, 'model.read')) throw new ModelError('FORBIDDEN', 'No permission to read the model.');
  const finance = can(actor, 'finance.read');
  return [...current(model).values()].map((a) => {
    if (finance || !(a.predicate === 'columnMeaning' && MONEY_FIELDS.has(a.subject.field))) return a;
    return { ...a, evidence: a.evidence.map((e) => ({ kind: e.kind, text: '[redacted: needs finance.read]', weight: e.weight })) };
  });
}

/**
 * The importer mapping for one table, from usable assertions only.
 * strict: refuse while anything the mapping uses still needs a person.
 * Returns { ok, kind, mapping, dateOrders, provisional, blockedBy }.
 */
function toImportMapping(model, table, { strict = true } = {}) {
  const cur = current(model);
  const role = cur.get(`role:${table}`);
  const blockedBy = [];
  const provisional = [];
  const consider = (a) => {
    if (!a) return false;
    if (USABLE.has(a.status)) return true;
    if (a.status === 'NEEDS_CONFIRMATION') { (strict ? blockedBy : provisional).push(a.id); return !strict; }
    return false;
  };
  if (!role || !consider(role) || !role.object) return { ok: false, kind: role ? role.object : null, mapping: {}, dateOrders: {}, provisional, blockedBy: role ? [role.id] : [`role:${table}`] };
  const mapping = {};
  const dateOrders = {};
  const skipped = [];
  for (const a of cur.values()) {
    if (a.predicate !== 'columnMeaning' || a.subject.table !== table) continue;
    if (a.status === 'UNRESOLVED' && a.required) { blockedBy.push(a.id); continue; }
    if (!a.object) continue;
    // An unconfirmed optional field that cannot move money or dates is left
    // out rather than blocking; one that can (price, quantity, date,
    // currency) blocks.
    if (strict && a.status === 'NEEDS_CONFIRMATION' && !a.required && !FINANCIAL.has(a.subject.field)) { skipped.push(a.id); continue; }
    if (consider(a)) mapping[a.subject.field] = a.object;
  }
  for (const a of cur.values()) {
    if (a.predicate !== 'dateOrder' || a.subject.table !== table) continue;
    if (!Object.values(mapping).includes(a.subject.header)) continue;
    if (consider(a)) dateOrders[a.subject.header] = a.object;
  }
  return { ok: blockedBy.length === 0, kind: role.object, mapping, dateOrders, provisional, blockedBy, skipped };
}

module.exports = { createModel, current, history, questions, answer, rederiveFields, view, toImportMapping, can, PERMISSIONS, ModelError, USABLE };
