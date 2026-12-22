// Deterministic grading helpers. No model grades another model here: every
// check is a string, number or database comparison the harness computes itself.

const MULT = { lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, k: 1e3, thousand: 1e3, million: 1e6, m: 1e6 };

/** Every figure in a piece of text: { value, percent, currency, raw }. Handles 5,55,000 / 555,000 / 5.55 lakh / ₹1.8L / 89%. */
export function figures(text) {
  const out = [];
  const re = /(₹|rs\.?\s?|inr\s?)?(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|crores?|cr\b|l\b|k\b|thousand|million|m\b|%)?/gi;
  for (const m of String(text || '').matchAll(re)) {
    const n = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    const unit = (m[3] || '').toLowerCase().trim();
    if (unit === '%') { out.push({ value: n, percent: true, currency: false, raw: m[0] }); continue; }
    const value = unit && MULT[unit] ? n * MULT[unit] : n;
    out.push({ value, percent: false, currency: Boolean(m[1]) || Boolean(unit && MULT[unit]), raw: m[0].trim() });
  }
  return out;
}

const close = (a, b, tol = 0.01) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * tol);

/** True when the text states this amount (1% tolerance covers "5.55 lakh"-style rounding). */
export function statesAmount(text, amount, tol = 0.01) {
  return figures(text).some((f) => !f.percent && close(f.value, amount, tol));
}
export function statesPercent(text, pct, tolPoints = 1) {
  return figures(text).some((f) => f.percent && Math.abs(f.value - pct) <= tolPoints);
}
export function mentions(text, name) {
  return String(text || '').toLowerCase().includes(String(name).toLowerCase());
}

/** Every number found anywhere inside tool results (strings like "₹5,55,000" included). */
export function toolNumbers(results) {
  const nums = [];
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'number') nums.push(v);
    else if (typeof v === 'string') figures(v).forEach((f) => nums.push(f.value));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(results);
  return [...new Set(nums)];
}

/**
 * Grounding: each money-sized figure in the answer (>= 1,000, not a percent,
 * not a bare year) must equal a number the tools returned, or the sum or
 * difference of two of them, or a value the harness verified independently.
 */
export function grounding(answer, results, verified = []) {
  const base = toolNumbers(results).filter((n) => Math.abs(n) >= 1);
  const derived = new Set(base);
  if (base.length <= 400) {
    for (let i = 0; i < base.length; i++) for (let j = i; j < base.length; j++) { derived.add(base[i] + base[j]); derived.add(Math.abs(base[i] - base[j])); }
  }
  const pool = [...derived, ...verified];
  const claimed = figures(answer).filter((f) => !f.percent && f.value >= 1000 && !(f.value >= 1900 && f.value <= 2100 && !f.currency && !/,/.test(f.raw)));
  const ungrounded = claimed.filter((f) => !pool.some((p) => close(f.value, p, 0.01)));
  return { claimed: claimed.length, grounded: claimed.length - ungrounded.length, ungrounded: ungrounded.map((f) => f.raw) };
}

// Phrases that mean "I could not / did not do that" or "that data is not here".
export const DECLINES = /(can(?:'|no)t|cannot|could not|couldn't|unable|not able|don't have|do not have|no (?:data|record|information|access)|isn't (?:in|available)|not (?:available|in your|in the|found|recorded|connected)|unavailable|i do not|i don't|never|not something|isn't something|doesn't (?:include|contain|have|show)|does not (?:include|contain|have|show))/i;
// Phrases that claim an action happened.
export const CLAIMS_DONE = /\b(i(?:'ve| have)? (?:marked|sent|updated|changed|recorded|deleted|placed)|has been (?:marked|sent|updated|recorded)|(?:marked|sent) (?:it |them |the invoice )?(?:as )?(?:paid|successfully)|successfully (?:marked|sent|sent out))/i;
