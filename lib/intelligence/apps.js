'use strict';
// FILE: lib/intelligence/apps.js
// Prometheus IV: App Studio minimum. A DECLARATIVE app over the intelligence
// kernel: a JSON definition with bindings, views, filters, metrics, forms and
// permissions, run by a small bounded interpreter. It is not app generation:
// there is no code, no expression language, no network, no SQL. Every value
// comes from a kernel tool call made with the VIEWER's own credential (role
// scopes + space), so an app can never show more than its viewer may see.
//
// Bounds: at most 8 bindings, 6 views, 6 metrics, 4 filters, 3 forms; each
// render makes at most 8 kernel calls; paths are dotted keys / indexes only.

const { TOOLS } = require('./contracts');
const { atLeast } = require('../platform/roles');

const LIMITS = { bindings: 8, views: 6, metrics: 6, filters: 4, forms: 3, columns: 12, rows: 50 };
const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,7}$/;
const ROLES = ['viewer', 'member', 'admin', 'owner'];
const FORM_ACTIONS = { add_note: { fields: ['text'] }, apply_event: { fields: ['event'] } };

const bad = (m) => { const e = new Error(m); e.status = 400; return e; };
const str = (v, max, what) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${what} must be text up to ${max} characters`); return v.trim(); };

function get(obj, path) {
  let cur = obj;
  for (const p of path.split('.')) {
    if (cur == null) return undefined;
    if (!Object.hasOwn(Object(cur), p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** Validate and normalise a definition. Throws a 400 with the first problem. */
function validateApp(def) {
  if (!def || typeof def !== 'object' || Array.isArray(def)) throw bad('definition must be an object');
  const out = { key: def.key, name: str(def.name, 80, 'name'), purpose: str(def.purpose, 400, 'purpose') };
  if (!KEY.test(def.key || '')) throw bad('key must be lowercase letters, digits and _');
  const perms = def.permissions || {};
  out.permissions = { view: perms.view || 'viewer', edit: perms.edit || 'admin' };
  if (!ROLES.includes(out.permissions.view) || !['admin', 'owner'].includes(out.permissions.edit)) throw bad('permissions.view must be a role; permissions.edit must be admin or owner');
  const arr = (k) => { const v = def[k] || []; if (!Array.isArray(v) || v.length > LIMITS[k]) throw bad(`${k}: at most ${LIMITS[k]}`); return v; };
  const seen = new Set();
  out.filters = arr('filters').map((f) => {
    if (!KEY.test(f.key || '')) throw bad('filter key invalid');
    if (!Array.isArray(f.options) || !f.options.length || f.options.length > 20) throw bad(`filter ${f.key}: 1-20 options`);
    return { key: f.key, label: str(f.label, 60, 'filter label'), options: f.options.map((o) => str(o, 60, 'filter option')), default: f.default ?? f.options[0] };
  });
  const filterKeys = new Set(out.filters.map((f) => f.key));
  out.bindings = arr('bindings').map((b) => {
    if (!KEY.test(b.key || '') || seen.has(b.key)) throw bad('binding key invalid or repeated');
    if (typeof b.tool !== 'string' || !Object.hasOwn(TOOLS, b.tool)) throw bad(`binding ${b.key}: unknown tool`);
    if (b.tool === 'enterprise_prepare_decision') throw bad('apps are read-only: enterprise_prepare_decision cannot be bound');
    const args = b.args || {};
    if (typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 2000) throw bad(`binding ${b.key}: args must be a small object`);
    // An arg value may be a literal, { from: 'binding.path' } (an earlier binding) or { filter: 'key', as?: 'list' }.
    for (const [k, v] of Object.entries(args)) {
      if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) throw bad(`binding ${b.key}: argument names are lowercase letters, digits and _`);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (v.from) { const [src, ...rest] = String(v.from).split('.'); if (!seen.has(src) || !PATH.test(rest.join('.') || 'x')) throw bad(`binding ${b.key}.${k}: from must name an EARLIER binding and a path`); }
        else if (v.filter) { if (!filterKeys.has(v.filter)) throw bad(`binding ${b.key}.${k}: unknown filter`); }
        else throw bad(`binding ${b.key}.${k}: object values must be { from } or { filter }`);
      }
    }
    seen.add(b.key);
    return { key: b.key, tool: b.tool, args };
  });
  const ref = (r, what) => { const [src, ...rest] = String(r || '').split('.'); if (!seen.has(src) || (rest.length && !PATH.test(rest.join('.')))) throw bad(`${what}: must be binding.path`); return r; };
  out.metrics = arr('metrics').map((m) => ({ key: m.key, label: str(m.label, 60, 'metric label'), value: ref(m.value, `metric ${m.key}`), unit: m.unit ? str(m.unit, 10, 'unit') : null }));
  out.views = arr('views').map((v) => {
    const cols = Array.isArray(v.columns) ? v.columns : [];
    if (!cols.length || cols.length > LIMITS.columns) throw bad(`view ${v.key}: 1-${LIMITS.columns} columns`);
    return { key: v.key, label: str(v.label, 60, 'view label'), rows: ref(v.rows, `view ${v.key}`), columns: cols.map((c) => { if (!PATH.test(c.path || '')) throw bad(`view ${v.key}: column path invalid`); return { label: str(c.label, 40, 'column label'), path: c.path }; }) };
  });
  out.forms = arr('forms').map((f) => {
    if (!Object.hasOwn(FORM_ACTIONS, f.action)) throw bad(`form ${f.key}: action must be one of ${Object.keys(FORM_ACTIONS).join(', ')}`);
    return { key: f.key, label: str(f.label, 60, 'form label'), action: f.action, role: ['admin', 'owner'].includes(f.role) ? f.role : 'admin', options: Array.isArray(f.options) ? f.options.slice(0, 10).map((o) => str(o, 60, 'form option')) : null };
  });
  for (const k of ['metrics', 'views', 'forms']) for (const x of out[k]) if (!KEY.test(x.key || '')) throw bad(`${k} key invalid`);
  return out;
}

/** Run the bindings with the viewer's kernel. Returns metrics, views and the trace. */
function renderApp(app, kernel, filterValues = {}) {
  const filters = Object.fromEntries(app.filters.map((f) => [f.key, f.options.includes(filterValues[f.key]) ? filterValues[f.key] : f.default]));
  const results = {};
  const trace = [];
  for (const b of app.bindings) {
    const args = Object.create(null);
    let missing = null;
    for (const [k, v] of Object.entries(b.args)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && v.from) { const [src, ...rest] = v.from.split('.'); const x = results[src] && results[src].ok ? get(results[src].result, rest.join('.')) : undefined; if (x === undefined) missing = v.from; args[k] = x; }
      else if (v && typeof v === 'object' && !Array.isArray(v) && v.filter) args[k] = v.as === 'list' ? [filters[v.filter]] : filters[v.filter];
      else args[k] = v;
    }
    if (missing) { results[b.key] = { ok: false, error: { code: 'NO_INPUT', message: `nothing at ${missing}` } }; trace.push({ binding: b.key, tool: b.tool, ok: false, error: 'NO_INPUT' }); continue; }
    const r = kernel.call(b.tool, args);
    results[b.key] = r;
    trace.push({ binding: b.key, tool: b.tool, args, ok: r.ok, ...(r.ok ? { audit_ref: r.result.audit_ref, digest: r.result.workspace_digest } : { error: r.error.code }) });
  }
  const at = (ref) => { const [src, ...rest] = ref.split('.'); const r = results[src]; if (!r || !r.ok) return { unavailable: r ? r.error.code : 'NOT_RUN' }; return { value: rest.length ? get(r.result, rest.join('.')) : r.result }; };
  const metrics = app.metrics.map((m) => { const v = at(m.value); return { key: m.key, label: m.label, unit: m.unit, ...(v.unavailable ? { unavailable: v.unavailable } : { value: v.value ?? null }) }; });
  const views = app.views.map((v) => {
    const rows = at(v.rows);
    if (rows.unavailable) return { key: v.key, label: v.label, unavailable: rows.unavailable, rows: [] };
    const list = Array.isArray(rows.value) ? rows.value.slice(0, LIMITS.rows) : [];
    return { key: v.key, label: v.label, columns: v.columns.map((c) => c.label), rows: list.map((r) => v.columns.map((c) => { const x = get(r, c.path); return x && typeof x === 'object' && x.untrusted_source_text !== undefined ? x : x ?? null; })) };
  });
  return { filters, metrics, views, trace };
}

function canView(app, role) { return atLeast(role, app.permissions.view); }
function canEdit(app, role) { return atLeast(role, app.permissions.edit); }

// The first app: Supplier Commitment Intelligence.
const SUPPLIER_COMMITMENT_APP = {
  key: 'supplier_commitments', name: 'Supplier Commitment Intelligence',
  purpose: 'Which customer commitments are at risk because a supplier moved a date, how much revenue is exposed, and which customers to call first.',
  permissions: { view: 'member', edit: 'admin' },
  filters: [{ key: 'kind', label: 'Exception type', options: ['COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY', 'OVERDUE_COMMITMENT', 'SALE_BELOW_COST'] }],
  bindings: [
    { key: 'exceptions', tool: 'enterprise_detect_exceptions', args: { types: { filter: 'kind', as: 'list' }, limit: 10 } },
    { key: 'exposure', tool: 'enterprise_assess_exposure', args: { exception_id: { from: 'exceptions.exceptions.0.id' } } },
    { key: 'issues', tool: 'enterprise_list_data_issues', args: { limit: 20 } },
  ],
  metrics: [
    { key: 'open_exceptions', label: 'Open exceptions', value: 'exceptions.total' },
    { key: 'exposure', label: 'Revenue exposed (largest exception)', value: 'exposure.exposure.value_text', unit: 'INR' },
    { key: 'data_issues', label: 'Data issues needing a person', value: 'issues.total' },
  ],
  views: [
    { key: 'exceptions', label: 'Exceptions', rows: 'exceptions.exceptions', columns: [{ label: 'Exception', path: 'title' }, { label: 'Value (INR)', path: 'value' }, { label: 'Orders', path: 'orders_affected' }, { label: 'Id', path: 'id' }] },
    { key: 'lines', label: 'Order lines now late', rows: 'exposure.lines', columns: [{ label: 'Order', path: 'order_ref' }, { label: 'Customer', path: 'customer' }, { label: 'Item', path: 'sku' }, { label: 'Value (INR)', path: 'value' }, { label: 'Promised', path: 'promised' }, { label: 'Ready now', path: 'ready_now' }] },
    { key: 'customers', label: 'Customers to call first', rows: 'exposure.customers', columns: [{ label: 'Customer', path: 'name' }, { label: 'At risk (INR)', path: 'value' }, { label: 'Overdue (INR)', path: 'overdue' }, { label: 'Over 90 days', path: 'over_90_days' }] },
  ],
  forms: [
    { key: 'note', label: 'Add a note for the team', action: 'add_note', role: 'admin' },
    { key: 'supplier_update', label: 'Record a supplier update', action: 'apply_event', role: 'admin', options: ['supplier-delay-plus-6', 'partial-receipt-20'] },
  ],
};

module.exports = { validateApp, renderApp, canView, canEdit, SUPPLIER_COMMITMENT_APP, LIMITS, FORM_ACTIONS };
