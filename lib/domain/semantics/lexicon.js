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

const HAN = /\p{Script=Han}/u;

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
  products: ['item master', 'product master', 'products', 'items', 'stock summary', 'inventory', 'catalog', 'catalogue', '品號資料', '料件', '物料', '庫存', '库存'],
  components: ['bom', 'bill of materials', 'recipe', 'kit', 'assembly components', '產品結構', '产品结构', '物料清單', '物料清单', '材料表'],
  orders: ['sales order', 'sales orders', 'order book', 'open orders', 'customer orders', 'so register', 'sales', '銷售', '销售', '受訂', '客戶訂單', '客户订单'],
  purchase_lines: ['purchase order', 'purchase orders', 'po register', 'open po', 'procurement', 'inbound', 'purchases', '採購', '采购', '進貨', '进货'],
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
    // CJK headers carry no spaces; a CJK term of 2+ characters inside the
    // header is a partial match (未交數量(PCS) contains 未交數量).
    const partial = HAN.test(t) ? t.length >= 2 && h.includes(t) : t.length >= 4 && (h.startsWith(`${t} `) || h.endsWith(` ${t}`) || h.includes(` ${t} `));
    if (partial) {
      if (!best || t.length > best.term.length) best = { strength: 1, term: t };
    }
  }
  return best || { strength: 0, term: null };
}

function tableHint(kind, text) {
  const h = ` ${norm(text)} `;
  return (TABLE_HINTS[kind] || []).find((t) => (HAN.test(t) ? h.includes(norm(t)) : h.includes(` ${norm(t)} `))) || null;
}

module.exports = { lexicon, allTerms, nameMatch, tableHint, norm, TABLE_HINTS };
