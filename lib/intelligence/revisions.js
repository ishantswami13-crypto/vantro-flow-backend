// FILE: lib/intelligence/revisions.js
// Project Prometheus II: organisational change. A workspace is recompiled
// from the new exports whenever the business changes (a new supply export, a
// corrected invoice file, a person's entity link). Every exception id from an
// earlier revision is retired: asking about it returns STALE with what
// changed, never the old answer. Pure: nothing persisted, nothing sent.

const { compileWorkspace } = require('./workspace');

function createRevisions(spec, { clock = () => new Date() } = {}) {
  let current = { spec, ws: compileWorkspace(spec) };
  const history = [{ revision: 1, digest: current.ws.digest, note: 'initial exports', at: clock().toISOString() }];
  const retired = new Map();
  const vh = [{ version: 1, digest: current.ws.digest, ids: [...current.ws.findingIds.keys()], retired_by: null }];
  function revise(change, note) {
    if (typeof change !== 'function' || !note) throw new Error('revise(change(spec) -> spec, note)');
    const before = current.ws;
    const nextSpec = change(current.spec);
    const ws = compileWorkspace(nextSpec);
    for (const id of before.findingIds.keys()) if (!ws.findingIds.has(id)) retired.set(id, { digest: before.digest, note });
    current = { spec: nextSpec, ws };
    vh[vh.length - 1].retired_by = note;
    vh.push({ version: vh.length + 1, digest: ws.digest, ids: [...ws.findingIds.keys()], retired_by: null });
    history.push({ revision: history.length + 1, digest: ws.digest, note, at: clock().toISOString(), unchanged: ws.digest === before.digest });
    return ws;
  }
  return { current: () => current.ws, spec: () => current.spec, retired: (id) => retired.get(id) || null, revise, history: () => history.slice(), versionHistory: () => vh.slice() };
}

// Helpers that produce a changed spec the way a new export would (copy, never mutate).
const copyTable = (t) => ({ ...t, headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) });
function editRows(table, match, edit) {
  const t = copyTable(table);
  const col = (h) => { const i = t.headers.indexOf(h); if (i < 0) throw new Error(`no column ${h}`); return i; };
  let n = 0;
  t.rows = t.rows.map((r) => (match(r, col) ? (n++, edit(r.slice(), col)) : r));
  if (!n) throw new Error('change matched no row');
  return t;
}
const change = {
  supplyExport(spec, day, edit) { return { ...spec, snapshot: { ...editRows(spec.snapshot, edit.match, edit.edit), of: spec.snapshot.of, day } }; },
  table(spec, name, match, edit) { return { ...spec, tables: spec.tables.map((t) => (t.name === name ? editRows(t, match, edit) : t)) }; },
  receivables(spec, which, rows) { return { ...spec, receivables: { ...spec.receivables, [which]: { ...spec.receivables[which], rows } } }; },
  link(spec, party, customer, decidedBy) { return { ...spec, entityLinks: [...(spec.entityLinks || []), { party, customer, decided_by: decidedBy }] }; },
};

module.exports = { createRevisions, change };
