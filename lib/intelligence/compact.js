'use strict';
// Titan Phase 8: compact typed results. A LOSSLESS re-encoding of a tool
// result for agents that pay per token of context:
//   - `computed_by` (a constant, stated in the server instructions) is dropped;
//   - money objects drop the numeric `value` when `value_text` carries it exactly;
//   - null fields and empty arrays are dropped;
//   - arrays of 3+ objects with identical keys become {_cols, _rows};
//   - any string of 40+ characters that occurs more than once is stored once in
//     `_s` and referenced as "§<n>".
// expand(compact(x)) reproduces x exactly (except computed_by). Tested on every
// archived benchmark result. Opt-in only; the default output is unchanged.
const REF = /^§(\d+)$/;

function compact(obj) {
  const counts = new Map();
  const walk = (v) => { if (typeof v === 'string') { if (v.length >= 40) counts.set(v, (counts.get(v) || 0) + 1); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(obj);
  const table = [...counts].filter(([, n]) => n > 1).map(([s]) => s);
  const idx = new Map(table.map((s, i) => [s, i]));
  const enc = (v, key) => {
    if (typeof v === 'string') return idx.has(v) ? `§${idx.get(v)}` : (REF.test(v) ? `\\${v}` : v);
    if (Array.isArray(v)) {
      const items = v.map((x) => enc(x));
      // Arrays of 3+ objects with the same keys become a table: keys once, then rows.
      if (items.length >= 3 && items.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
        const cols = Object.keys(items[0]);
        if (cols.length > 1 && items.every((x) => { const k = Object.keys(x); return k.length === cols.length && k.every((y, i) => y === cols[i]); })) return { _cols: cols, _rows: items.map((x) => cols.map((c) => x[c])) };
      }
      return items;
    }
    if (v && typeof v === 'object') {
      const out = {};
      const moneyLike = typeof v.value_text === 'string' && typeof v.value === 'number' && Number(v.value_text) === v.value;
      for (const [k, x] of Object.entries(v)) {
        if (k === 'computed_by' && key === 'result') continue;
        if (x === null) { out[`${k}?`] = 0; continue; }
        if (Array.isArray(x) && x.length === 0) { out[`${k}[]`] = 0; continue; }
        if (moneyLike && k === 'value') continue;
        out[k] = enc(x, k);
      }
      if (moneyLike) out['value='] = 0;
      return out;
    }
    return v;
  };
  const body = enc(obj, null);
  return table.length ? { _s: table, ...body } : body;
}

function expand(c) {
  const table = c && c._s ? c._s : [];
  const dec = (v) => {
    if (typeof v === 'string') { const m = REF.exec(v); if (m) return table[Number(m[1])]; return v.startsWith('\\§') ? v.slice(1) : v; }
    if (Array.isArray(v)) return v.map(dec);
    if (v && typeof v === 'object') {
      if (Array.isArray(v._cols) && Array.isArray(v._rows) && Object.keys(v).length === 2) return v._rows.map((r) => dec(Object.fromEntries(v._cols.map((c, i) => [c, r[i]]))));
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === '_s') continue;
        if (k === 'value=') { out.value = Number(v.value_text); continue; }
        if (k.endsWith('?') && x === 0) { out[k.slice(0, -1)] = null; continue; }
        if (k.endsWith('[]') && x === 0) { out[k.slice(0, -2)] = []; continue; }
        out[k] = dec(x);
      }
      return out;
    }
    return v;
  };
  return dec(c);
}

module.exports = { compact, expand };
