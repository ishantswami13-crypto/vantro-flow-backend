'use strict';
// FILE: lib/intelligence/continuity.js
// Project Titan, Phase 2: semantic continuity between two imports of the SAME
// organization. Decides, per semantic assertion, whether what was understood
// last time can be carried forward, or must go back to a person.
//
// Principle (the directive's critical constraint): a matching header, type or
// value distribution is NOT evidence that a column still means the same thing.
// The only positive evidence used here is RECORD CONTINUITY: records that
// exist in both imports (same item, contract, PO or bill) still carry the
// same values in the column, apart from the share of change a business
// normally shows between exports. Distribution profiles are recorded and
// reported, but never on their own allow reuse.
//
// Assertion states (no confidence percentages, nothing here is calibrated on
// real data):
//   CONFIRMED        a person decided it before, and continuity is established
//   INFERRED         discovery inferred it (no person), continuity established or not applicable
//   UNCERTAIN        too few continuing records to establish continuity
//   CONFLICTING      evidence in the new import contradicts the earlier meaning
//   STALE            the column or file it was about is gone
//   REQUIRES_REVIEW  a drift signal on the column; a person must reconfirm
// CONFIRMED and INFERRED are carried forward. UNCERTAIN is carried forward
// only for inferred assertions (as a fresh import would); a person-confirmed
// assertion in UNCERTAIN goes back to the person. The rest go back to a person
// through model.requireReview, which makes strict materialization block what
// depends on them until someone answers (invalidation of the affected
// calculations, by construction).
//
// THRESHOLDS: MASS_CHANGE (half of the continuing records changed) and
// UNIFORM_FACTOR were set on the DEV drift set and the synthetic generator's
// normal month-to-month change (about 15-30% of records). Real businesses
// differ; these must be calibrated on a client's own successive exports before
// any reuse is enabled for client data. Reuse is OFF in every product path.

const crypto = require('crypto');
const M = require('../domain/semantics/model');

const MIN_CONTINUING = 5;
const MASS_CHANGE = 0.5;
const UNIFORM_FACTOR = { share: 0.8, tolerance: 0.02 };
// Ascension: a change confined to SOME records (GST added on a quarter of the
// price lines, reserved stock for a few items, prices of a few customers in
// another currency). Among the continuing records that changed, find the
// largest group explained by ONE multiplicative factor, allowing for rounding
// to whole units (|new - old x f| <= max(1, 0.5% of old x f)). Flag it when the
// group is at least MIN_CONTINUING records, at least LOCALIZED.share of the
// changed records, and the factor is not within LOCALIZED.near_one of 1 (normal
// small corrections). Ordinary month-to-month movement (stock up or down by a
// few units, one unit shipped) does not share one factor. Set on Titan's
// post-hoc probes (dev set) only; scored on the frozen partial set afterwards.
const LOCALIZED = { share: 0.4, near_one: 0.02, min_base: 10 };
const CATEGORICAL_MAX = 12;
const IDENTITY_FIELDS = new Set(['customer_name', 'supplier_name', 'product_name', 'sku', 'finished_sku', 'component_sku']);
const KEY_FIELD = { products: ['sku'], orders: ['order_ref'], purchase_lines: ['po_ref'], components: ['finished_sku', 'component_sku'] };

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const num = (s) => { const n = Number(String(s).replace(/,/g, '').trim()); return Number.isFinite(n) && String(s).trim() !== '' ? n : null; };

function profileColumn(rows, i) {
  const vals = rows.map((r) => r[i]);
  const nums = vals.map(num).filter((x) => x != null).sort((a, b) => a - b);
  const distinct = new Set(vals);
  const q = (p) => (nums.length ? nums[Math.min(nums.length - 1, Math.floor(p * nums.length))] : null);
  const slash = vals.filter((v) => /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(String(v)));
  return {
    numeric_share: vals.length ? nums.length / vals.length : 0,
    p10: q(0.1), p50: q(0.5), p90: q(0.9),
    distinct: distinct.size,
    values: distinct.size <= CATEGORICAL_MAX ? [...distinct].sort() : null,
    date_parts: slash.length ? { first_max: Math.max(...slash.map((v) => Number(String(v).split(/[/.-]/)[0]))), second_max: Math.max(...slash.map((v) => Number(String(v).split(/[/.-]/)[1]))) } : null,
  };
}

function tableProfile(t, keyHeaders) {
  const idx = (h) => t.headers.indexOf(h);
  const keyIdx = (keyHeaders || []).map(idx);
  const byKey = new Map();
  if (keyIdx.length && keyIdx.every((i) => i >= 0)) for (const r of t.rows) byKey.set(keyIdx.map((i) => r[i]).join('|'), r);
  return {
    source: t.name, schema: sha(JSON.stringify(t.headers)), headers: t.headers.slice(), rows: t.rows.length,
    columns: Object.fromEntries(t.headers.map((h, i) => [h, profileColumn(t.rows, i)])), keyHeaders: keyHeaders || [], byKey,
  };
}

/** Snapshot of one import: bindings (what each column was taken to mean), profiles, mapping, policies. */
function profileImport(e, { workspace }) {
  const cur = M.current(workspace.model);
  const bindings = [];
  const roleOf = new Map();
  for (const a of cur.values()) if (a.predicate === 'tableRole' && M.USABLE.has(a.status)) roleOf.set(a.subject.table, a.object);
  for (const a of cur.values()) {
    if (a.predicate === 'columnMeaning' && a.object && M.USABLE.has(a.status)) bindings.push({ id: a.id, table: a.subject.table, field: a.subject.field, header: a.object, person: a.status !== 'ACCEPTED' });
    if (a.predicate === 'dateOrder' && M.USABLE.has(a.status)) bindings.push({ id: a.id, table: a.subject.table, field: 'date_order', header: a.subject.header, order: a.object, person: a.status !== 'ACCEPTED' });
  }
  const keyHeadersOf = (table) => (KEY_FIELD[roleOf.get(table)] || []).map((f) => (bindings.find((b) => b.table === table && b.field === f) || {}).header).filter(Boolean);
  const tables = {};
  for (const t of e.files) tables[t.name] = tableProfile(t, keyHeadersOf(t.name));
  const recv = e.receivables ? {
    mapping: JSON.parse(JSON.stringify(e.receivables.mapping)),
    invoices: tableProfile(e.receivables.invoices, [e.receivables.mapping.invoices.bill]),
    receipts: tableProfile(e.receivables.receipts, [e.receivables.mapping.receipts.voucher]),
  } : null;
  return { at: e.asOfDay, bindings, roleOf: Object.fromEntries(roleOf), tables, recv, policies: JSON.parse(JSON.stringify(e.policies || [])) };
}

/** Compare one column across continuing records. */
function columnContinuity(prevT, nextT, header) {
  const pi = prevT.headers.indexOf(header); const ni = nextT.headers.indexOf(header);
  if (pi < 0 || ni < 0) return null;
  let n = 0; let changed = 0; const ratios = []; const examples = []; const pairs = [];
  for (const [k, pr] of prevT.byKey) {
    const nr = nextT.byKey.get(k);
    if (!nr) continue;
    n++;
    if (String(pr[pi]) !== String(nr[ni])) {
      changed++;
      if (examples.length < 3) examples.push({ key: k, was: pr[pi], now: nr[ni] });
      const a = num(pr[pi]); const b = num(nr[ni]);
      if (a && b) ratios.push(b / a);
      if (a != null && b != null && a > 0 && Math.abs(b - a) >= 0.005) pairs.push([a, b]);
    }
  }
  let localized = null;
  if (pairs.length >= MIN_CONTINUING) {
    for (const [a0, b0] of pairs) {
      if (a0 < LOCALIZED.min_base || !b0) continue;
      const f = b0 / a0;
      if (Math.abs(f - 1) <= LOCALIZED.near_one) continue;
      let k = 0;
      for (const [x, y] of pairs) { const exp = x * f; if (Math.abs(y - exp) <= Math.max(1, 0.005 * Math.abs(exp))) k++; }
      if (!localized || k > localized.records) localized = { records: k, factor: Math.round(f * 10000) / 10000 };
    }
  }
  let factor = null;
  if (ratios.length) {
    const s = ratios.slice().sort((x, y) => x - y); const med = s[Math.floor(s.length / 2)];
    const near = ratios.filter((r) => Math.abs(r - med) <= UNIFORM_FACTOR.tolerance * med).length / ratios.length;
    factor = { median: Math.round(med * 10000) / 10000, share_near_median: Math.round(near * 100) / 100 };
  }
  return { continuing: n, changed, share: n ? changed / n : 0, factor, localized, examples };
}

function signalsFor(b, prev, next, nextProfileCol, prevProfileCol) {
  const out = [];
  const c = columnContinuity(prev, next, b.header);
  if (!c) return { reasons: out, continuity: null };
  if (c.continuing < MIN_CONTINUING) return { reasons: out, continuity: c, uncertain: true };
  const identity = IDENTITY_FIELDS.has(b.field);
  if (identity && c.changed > 0) out.push({ code: 'CONTINUING_RECORD_RENAMED', text: `${c.changed} continuing record(s) now name a different ${b.field.replace(/_/g, ' ')} in "${b.header}" (e.g. ${c.examples[0].key}: "${c.examples[0].was}" -> "${c.examples[0].now}")` });
  if (!identity && b.field !== 'date_order' && c.share >= MASS_CHANGE) out.push({ code: 'MASS_CHANGE', text: `${Math.round(c.share * 100)}% of ${c.continuing} continuing records changed "${b.header}"` });
  if (!identity && c.factor && c.changed >= MIN_CONTINUING && c.share >= MASS_CHANGE && c.factor.share_near_median >= UNIFORM_FACTOR.share && Math.abs(c.factor.median - 1) > 0.01) out.push({ code: 'COMMON_FACTOR', text: `continuing records in "${b.header}" changed by a common factor x${c.factor.median}` });
  if (!identity && b.field !== 'date_order' && c.localized && c.localized.records >= MIN_CONTINUING && c.localized.records >= LOCALIZED.share * c.changed && !out.some((r) => r.code === 'COMMON_FACTOR')) out.push({ code: 'LOCALIZED_FACTOR', text: `${c.localized.records} of ${c.continuing} continuing records changed "${b.header}" by the same factor x${c.localized.factor} (a change confined to some records; e.g. ${c.examples[0].key}: "${c.examples[0].was}" -> "${c.examples[0].now}")` });
  if (b.field === 'date_order' && c.changed > 0) out.push({ code: 'CONTINUING_DATE_CHANGED', text: `${c.changed} continuing record(s) changed "${b.header}"` });
  if (prevProfileCol && nextProfileCol && prevProfileCol.values && nextProfileCol.values) {
    const added = nextProfileCol.values.filter((v) => !prevProfileCol.values.includes(v));
    if (added.length) out.push({ code: 'NEW_CATEGORY_VALUES', text: `"${b.header}" now contains ${added.slice(0, 3).map((v) => `"${v}"`).join(', ')} (never seen before)` });
  }
  return { reasons: out, continuity: c };
}

/**
 * Review the next import against the previous understanding.
 * memory: { profile: profileImport(previous), answers: Map(id -> {decision,...}) }
 */
function review(memory, e) {
  const prev = memory.profile;
  const nextTables = {};
  for (const t of e.files) nextTables[t.name] = tableProfile(t, (prev.tables[t.name] || {}).keyHeaders || []);
  const assertions = [];
  const signals = [];
  for (const b of prev.bindings) {
    const pT = prev.tables[b.table]; const nT = nextTables[b.table];
    const person = b.person || (memory.answers && memory.answers.has(b.id));
    if (!nT) { assertions.push({ id: b.id, state: 'STALE', reasons: [`file "${b.table}" is not in this import`] }); continue; }
    if (!nT.headers.includes(b.header)) {
      // The column is gone. Discovery re-reads the file from scratch; a meaning a
      // PERSON confirmed is not carried to a new column on similarity alone.
      assertions.push({ id: b.id, state: person ? 'STALE' : 'INFERRED', reasons: [`column "${b.header}" is not in this import${person ? '; a person confirmed its meaning before, so the new mapping must be reconfirmed' : '; discovery re-infers it as for a new file'}`], carry: !person });
      continue;
    }
    const s = signalsFor(b, pT, nT, nT.columns[b.header], pT.columns[b.header]);
    // A currency column with new codes puts the money columns of that table under review too.
    if (b.field === 'unit_price' || b.field === 'unit_cost') {
      const ccy = prev.bindings.find((x) => x.table === b.table && x.field === 'currency');
      if (ccy && pT.columns[ccy.header] && nT.columns[ccy.header] && pT.columns[ccy.header].values && nT.columns[ccy.header].values) {
        const added = nT.columns[ccy.header].values.filter((v) => !pT.columns[ccy.header].values.includes(v));
        if (added.length) s.reasons.push({ code: 'NEW_CURRENCY', text: `currency column "${ccy.header}" now contains ${added.join(', ')}` });
      }
    }
    if (b.field === 'on_hand' || b.field === 'quantity' || b.field === 'outstanding_quantity') {
      const unit = prev.bindings.find((x) => x.table === b.table && x.field === 'unit');
      if (unit && pT.columns[unit.header] && nT.columns[unit.header] && pT.columns[unit.header].values && nT.columns[unit.header].values && nT.columns[unit.header].values.some((v) => !pT.columns[unit.header].values.includes(v))) s.reasons.push({ code: 'NEW_UNIT', text: `unit column "${unit.header}" changed to ${nT.columns[unit.header].values.join(', ')}` });
    }
    let state;
    if (s.reasons.length) state = s.reasons.some((r) => r.code === 'CONTINUING_RECORD_RENAMED') && !['customer_name', 'supplier_name'].includes(b.field) ? 'CONFLICTING' : 'REQUIRES_REVIEW';
    else if (s.uncertain) state = person ? 'UNCERTAIN' : 'INFERRED';
    else state = person ? 'CONFIRMED' : 'INFERRED';
    assertions.push({ id: b.id, state, reasons: s.reasons.map((r) => r.text), basis: s.continuity ? { continuing_records: s.continuity.continuing, changed: s.continuity.changed } : null, profile: { before: pT.columns[b.header] && { p50: pT.columns[b.header].p50, distinct: pT.columns[b.header].distinct }, after: nT.columns[b.header] && { p50: nT.columns[b.header].p50, distinct: nT.columns[b.header].distinct } } });
    for (const r of s.reasons) signals.push({ assertion: b.id, ...r });
  }

  // Receivables mapping (declared by a person): continuity over continuing bills.
  let receivables = { state: 'NOT_PRESENT', reasons: [] };
  if (prev.recv && e.receivables) {
    const m = prev.recv.mapping; const reasons = [];
    const nInv = tableProfile(e.receivables.invoices, [m.invoices.bill]);
    if (nInv.schema !== prev.recv.invoices.schema) reasons.push(`invoice export columns changed (${prev.recv.invoices.headers.join(', ')} -> ${nInv.headers.join(', ')})`);
    for (const [field, kind] of [[m.invoices.party, 'party'], [m.invoices.amount, 'amount'], [m.invoices.date, 'date'], [m.invoices.due, 'date']]) {
      const c = columnContinuity(prev.recv.invoices, nInv, field);
      if (!c) { reasons.push(`"${field}" is missing`); continue; }
      if (c.continuing < MIN_CONTINUING) { reasons.push(`only ${c.continuing} continuing bills: continuity cannot be established`); continue; }
      if (c.changed > 0) reasons.push(`${c.changed} of ${c.continuing} continuing bills changed "${field}" (${kind}; e.g. ${c.examples[0].key}: "${c.examples[0].was}" -> "${c.examples[0].now}")`);
    }
    const dp = nInv.columns[m.invoices.due] && nInv.columns[m.invoices.due].date_parts;
    if (dp && m.invoices.dateOrder === 'DMY' && dp.second_max > 12) reasons.push(`"${m.invoices.due}" has a month part above 12 under the confirmed day/month order`);
    receivables = { state: reasons.length ? 'REQUIRES_REVIEW' : 'CONFIRMED', reasons };
  } else if (prev.recv && !e.receivables) receivables = { state: 'STALE', reasons: ['the receivables export is not in this import'] };

  // Policies (people's business rules): any difference goes back to a person.
  const pById = new Map(prev.policies.map((p) => [p.id, JSON.stringify(p)]));
  const nById = new Map((e.policies || []).map((p) => [p.id, JSON.stringify(p)]));
  const changed = [...new Set([...pById.keys(), ...nById.keys()])].filter((id) => pById.get(id) !== nById.get(id)).sort();
  const policies = { state: changed.length ? 'REQUIRES_REVIEW' : 'CONFIRMED', changed };

  // Entities: a new supplier name that normalizes to an existing one.
  const entities = [];
  const supplierBinding = prev.bindings.find((x) => x.field === 'supplier_name');
  if (supplierBinding && nextTables[supplierBinding.table]) {
    const norm = (s) => String(s).toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|inc|co)\b\.?/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const t = nextTables[supplierBinding.table]; const i = t.headers.indexOf(supplierBinding.header);
    const groups = new Map();
    if (i >= 0) for (const k of t.byKey.keys()) { const v = t.byKey.get(k)[i]; const g = norm(v); if (!groups.has(g)) groups.set(g, new Set()); groups.get(g).add(v); }
    for (const [, names] of groups) if (names.size > 1) entities.push({ state: 'CONFLICTING', kind: 'possible duplicate supplier', names: [...names] });
  }
  return { assertions, receivables, policies, entities, signals, thresholds: { MIN_CONTINUING, MASS_CHANGE, UNIFORM_FACTOR, LOCALIZED }, note: 'Distribution profiles are reported but never establish continuity on their own.' };
}

/** The ids that must go back to a person (for compileWorkspace spec.requireReview). */
function reviewList(r) {
  return r.assertions.filter((a) => ['REQUIRES_REVIEW', 'CONFLICTING', 'STALE', 'UNCERTAIN'].includes(a.state) && a.carry !== true).map((a) => ({ id: a.id, reason: a.reasons.join('; ') || a.state }));
}

module.exports = { profileImport, review, reviewList, columnContinuity, THRESHOLDS: { MIN_CONTINUING, MASS_CHANGE, UNIFORM_FACTOR, LOCALIZED } };
