// FILE: lib/domain/semantics/lexicon.js
// The vocabulary semantic discovery is allowed to know in advance.
//
// It is the importer's own column aliases (operationalImport.FIELDS), which
// already ship in production, plus a short list of generic additions. It is
// deliberately small and fixed: discovery must work from the *structure* of
// the data when a business uses words that are not here. The benchmark's
// held-out vocabulary is checked against this list (bench/deep-core), so a
// held-out term can never be "learned" by adding it here without the leakage
// check failing.
//
// Tenant-specific vocabulary is not added here. A header a person confirms
// becomes an assertion in that tenant's model (model.js) and is reused for
// that tenant only.

const { FIELDS } = require('../operations/operationalImport');

// Generic additions. Each one is a common English or Indian-trade term for
// the field, not a term taken from any benchmark file.
const EXTRA = {
  orders: {
    customer_name: ['customer account', 'ship to', 'ship to party'],
    promised_date: ['promised on', 'delivery by'],
  },
  purchase_lines: {
    supplier_name: ['seller', 'manufacturer'],
    expected_date: ['expected arrival', 'eta date'],
    received_quantity: ['inward qty', 'qty inwarded'],
  },
  products: {
    on_hand: ['balance stock', 'stock balance'],
  },
  components: {},
};

// Words that, in a file name or header, point at one kind of table.
const TABLE_HINTS = {
  products: ['item master', 'product master', 'products', 'items', 'stock summary', 'inventory', 'catalog', 'catalogue'],
  components: ['bom', 'bill of materials', 'recipe', 'kit', 'assembly components'],
  orders: ['sales order', 'sales orders', 'order book', 'open orders', 'customer orders', 'so register', 'sales'],
  purchase_lines: ['purchase order', 'purchase orders', 'po register', 'open po', 'procurement', 'inbound', 'purchases'],
};

function norm(s) {
  return String(s || '').toLowerCase().replace(/['’`]s\b/g, '').replace(/['’`]/g, '')
    .replace(/[_./\\()[\]:#-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

let cached = null;
function lexicon() {
  if (cached) return cached;
  const out = {};
  for (const [kind, defs] of Object.entries(FIELDS)) {
    out[kind] = {};
    for (const [field, def] of Object.entries(defs)) {
      out[kind][field] = [...new Set([...def.aliases, ...((EXTRA[kind] || {})[field] || [])].map(norm))];
    }
  }
  cached = out;
  return out;
}

/** Every normalised term the lexicon contains, for leakage checks. */
function allTerms() {
  const s = new Set();
  for (const k of Object.values(lexicon())) for (const list of Object.values(k)) for (const t of list) s.add(t);
  for (const list of Object.values(TABLE_HINTS)) for (const t of list) s.add(norm(t));
  return s;
}

/**
 * Name evidence for `header` as `field` of table kind `kind`.
 * 2 = the normalised header is a known term; 1 = it contains a known term of
 * 4+ characters as a whole word; 0 = no name evidence.
 */
function nameMatch(kind, field, header) {
  const h = norm(header);
  const terms = (lexicon()[kind] || {})[field] || [];
  if (terms.includes(h)) return { strength: 2, term: h };
  let best = null;
  for (const t of terms) {
    if (t.length >= 4 && (h.startsWith(`${t} `) || h.endsWith(` ${t}`) || h.includes(` ${t} `))) {
      if (!best || t.length > best.term.length) best = { strength: 1, term: t };
    }
  }
  return best || { strength: 0, term: null };
}

function tableHint(kind, text) {
  const h = ` ${norm(text)} `;
  return (TABLE_HINTS[kind] || []).find((t) => h.includes(` ${norm(t)} `)) || null;
}

module.exports = { lexicon, allTerms, nameMatch, tableHint, norm, TABLE_HINTS };
