'use strict';
// lib/identity/customer.js — the one way Starlane decides whether two records
// belong to the same customer. Every financial surface groups by this.
//
//   customerKey(name)      Unicode-safe name key: NFKC, lower-cased, every
//                          run of non-letter/mark/number characters becomes one
//                          space. Letters of every script survive, so
//                          "上海精密机械" and "深圳华强电子" stay different and
//                          "Müller" and "Mäller" stay different. Legal suffixes
//                          (Ltd, GmbH, Pvt) are NOT stripped: "Acme Ltd" and
//                          "Acme Inc" may be two companies.
//   customerIdentity(row)  "id:<customer_id>" when the row has a stable id,
//                          else "name:<customerKey>", else "row:<id>" for a
//                          row with no usable name (never grouped with others).
//
// Uncertain identity keeps customers apart: a name key is only used when no
// identifier exists, and an empty key never matches anything.

function customerKey(name) {
  return String(name == null ? '' : name)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 200);
}

function customerIdentity(row) {
  if (!row) return 'row:unknown';
  if (row.customer_id) return `id:${row.customer_id}`;
  const k = customerKey(row.customer_name);
  if (k) return `name:${k}`;
  return `row:${row.id || Math.random().toString(36).slice(2)}`;
}

/** True only when both names produce the same non-empty key. */
function sameCustomerName(a, b) {
  const ka = customerKey(a);
  return ka !== '' && ka === customerKey(b);
}

module.exports = { customerKey, customerIdentity, sameCustomerName };
