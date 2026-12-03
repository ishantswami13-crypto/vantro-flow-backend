'use strict';
// lib/finance/statusVocabulary.js — what a payment-status word means.
//
// STATUS is the reviewed English vocabulary every surface understands. A word
// outside it is never guessed at by a calculation (receivables.js leaves the
// row out of totals and lists it). Words in other languages reach the
// vocabulary only through an import mapping a person confirmed:
// LOCALIZED_SUGGESTIONS are proposals the import preview shows next to each
// unknown word, never applied on their own.

const STATUS = Object.freeze({
  open: new Set(['', 'pending', 'open', 'unpaid', 'not paid', 'due', 'overdue', 'outstanding', 'partial', 'partially paid', 'part paid', 'part-paid', 'sent', 'issued', 'awaiting payment', 'disputed']),
  paid: new Set(['paid', 'fully paid', 'settled', 'cleared', 'closed', 'received']),
  void: new Set(['cancelled', 'canceled', 'void', 'voided', 'written off', 'write off', 'written_off', 'reversed', 'deleted']),
});

// Proposals only. Each needs a person's confirmation in the import preview.
const LOCALIZED_SUGGESTIONS = Object.freeze({
  // German
  offen: 'open', unbezahlt: 'open', 'teilbezahlt': 'open', 'überfällig': 'open', bezahlt: 'paid', beglichen: 'paid', storniert: 'void', annulliert: 'void',
  // French
  'impayé': 'open', 'impayée': 'open', 'en attente': 'open', 'payé': 'paid', 'payée': 'paid', 'annulé': 'void', 'annulée': 'void',
  // Spanish / Portuguese
  pendiente: 'open', 'pagado': 'paid', 'pagada': 'paid', 'anulado': 'void', 'anulada': 'void', cancelado: 'void', cancelada: 'void', pago: 'paid', pendente: 'open',
  // Japanese
  '未払い': 'open', '未入金': 'open', '支払済': 'paid', '入金済': 'paid', '支払済み': 'paid', '入金済み': 'paid', '取消': 'void', '取消し': 'void', 'キャンセル': 'void',
  // Chinese
  '未付款': 'open', '未收款': 'open', '已付款': 'paid', '已收款': 'paid', '已取消': 'void', '作废': 'void', '已作废': 'void',
  // Arabic
  'غير مدفوعة': 'open', 'مستحقة': 'open', 'مدفوعة': 'paid', 'ملغاة': 'void', 'ملغى': 'void',
  // Hindi
  'बकाया': 'open', 'भुगतान हो गया': 'paid', 'रद्द': 'void',
});

const norm = (s) => String(s == null ? '' : s).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * 'open' | 'paid' | 'void', or null when the word is not understood.
 * `approved` is a confirmed mapping { word: 'open'|'paid'|'void' }.
 */
function canonicalStatus(raw, approved = null) {
  const w = norm(raw);
  for (const k of ['open', 'paid', 'void']) if (STATUS[k].has(w)) return k;
  if (approved) {
    for (const [word, target] of Object.entries(approved)) if (norm(word) === w && ['open', 'paid', 'void'].includes(target)) return target;
  }
  return null;
}

/** Distinct status words in a file with what Starlane proposes for each. */
function reviewStatuses(values, approved = null) {
  const seen = new Map();
  for (const v of values) {
    const w = norm(v);
    if (!seen.has(w)) seen.set(w, { word: String(v ?? '').trim(), rows: 0 });
    seen.get(w).rows += 1;
  }
  return [...seen.entries()].map(([w, e]) => {
    const known = canonicalStatus(w, approved);
    return { status: e.word, rows: e.rows, means: known, needs_review: known === null, suggestion: known === null ? (LOCALIZED_SUGGESTIONS[w] || null) : null };
  });
}

module.exports = { STATUS, LOCALIZED_SUGGESTIONS, canonicalStatus, reviewStatuses, normStatus: norm };
