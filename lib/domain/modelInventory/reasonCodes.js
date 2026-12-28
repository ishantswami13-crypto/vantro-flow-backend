'use strict';
// lib/domain/modelInventory/reasonCodes.js — the reasons a customer is given
// for a refusal: reading the lender's own list of codes, and putting a
// customer's codes into a letter with the lender's own words. A fixed text, no
// AI. Pure functions.

const LEAST = 3, MOST = 40, IN_LETTER = 10;
// Abbreviations a customer in India meets in daily life. Any other is ours, not theirs.
const KNOWN = new Set(['EMI', 'EMIS', 'PAN', 'GST', 'KYC', 'UPI', 'ITR', 'PIN', 'ID', 'SMS', 'ATM', 'OTP', 'RBI', 'CIBIL', 'CRIF', 'NBFC', 'UAN', 'EPF', 'PF', 'RC', 'NACH', 'IFSC', 'TDS', 'IT']);

/** "R01: words", "R01 - words", or a code with a number in it followed by a space. */
function line(t) {
  const m = /^([A-Za-z0-9][\w./-]{0,19})\s*(?:[:;=|]|\s[-\u2013\u2014](?=\s|$))\s*(.*)$/.exec(t) || /^(?=\S*\d)([A-Za-z0-9][\w./-]{0,19})(?:\s*,\s*|\s+)(.+)$/.exec(t);
  return m ? { code: m[1].replace(/[./-]+$/, ''), words: m[2].trim() } : null;
}

/** Why a customer could not use these words, or null. */
function unclear(words) {
  if (!words) return 'has no words';
  if (words.length < 12 || words.split(/\s+/).length < 3) return 'is too short to tell a customer anything';
  if (/\w_\w|[a-z][A-Z]\w*[a-z]\d|\b(?!(?:Rs|INR)\d)[A-Za-z]+\d+\w*\b/.test(words)) return 'has the name of a field or a code in it';
  const shout = words === words.toUpperCase(), short = !shout && (words.match(/\b[A-Z]{2,}s?\b/g) || []).find((x) => !KNOWN.has(x.toUpperCase()));
  if (short) return `uses "${short}", which a customer may not know`;
  if (/\b(internal|company|credit|bank|lending) (policy|policies|criteria|norms|guidelines)\b|\b(eligibility|lending|loan|our|the) (criteria|criterion|requirements?|norms|conditions)\b|\bnot eligible\b|\b(did not|do not|does not|didn't|failed to|could not) (pass|meet|clear|satisfy)\b.{0,30}\b(checks?|criteria|requirements?|standards?|assessment|verification|norms)\b|\b(your|customer|applicant|credit|risk) profile\b|\bother reasons?\b|\b(as per|per|under|according to|due to|based on) (our|the|company) (\w+ )?(polic(y|ies)|rules|process|assessment|evaluation|review)\b|\bcannot proceed\b|\b(not|cannot be|could not be) (approved|accepted|processed) by (our|the) (team|office|branch|department)\b|\b(declined|rejected|refused) by (the |our )?(system|model|algorithm|computer)\b|\b(model|system|internal|risk|application) score\b/i.test(words)) return 'does not say what the reason is';
  return null;
}

/** The whole list, one code on each line: { codes: [{ code, words }] } or { error }. */
function readCodes(text) {
  const codes = [], seen = new Set();
  for (const [i, raw] of String(text || '').split('\n').entries()) {
    const t = raw.trim();
    if (!t) continue;
    const c = line(t);
    if (!c) return { error: `Line ${i + 1} has no code. Write each line like this: R01: Your income is too low for this loan amount.` };
    const bad = unclear(c.words);
    if (bad) return { error: `${c.code} on line ${i + 1} ${bad}. Write what you would say to the customer.` };
    if (seen.has(c.code.toLowerCase())) return { error: `${c.code} is on the list twice.` };
    seen.add(c.code.toLowerCase());
    codes.push(c);
  }
  if (codes.length < LEAST) return { error: `List at least ${LEAST} reasons, one on each line.` };
  if (codes.length > MOST) return { error: `The list holds up to ${MOST} reasons.` };
  return { codes };
}

/** The text for a refusal letter. `typed`: a customer's codes, as pasted. */
function letter(list, typed, company, { officer = null, reply_days: days = null } = {}) {
  const by = new Map((readCodes(list).codes || []).map((c) => [c.code.toLowerCase(), c]));
  const asked = [...new Set(String(typed || '').split(/[\s,;|]+/).map((x) => x.replace(/^[^\w]+|[^\w]+$/g, '').toLowerCase()).filter(Boolean))];
  if (!asked.length) return { error: 'Type at least one reason code.' };
  const strange = asked.filter((x) => !by.has(x));
  if (strange.length) return { error: `${strange.slice(0, 5).map((x) => x.toUpperCase()).join(', ')} ${strange.length === 1 ? 'is' : 'are'} not on the list for this model.` };
  if (asked.length > IN_LETTER) return { error: `Choose the main reasons, up to ${IN_LETTER}.` };
  const reasons = asked.map((x) => by.get(x)), stop = (w) => { const s = w.charAt(0).toUpperCase() + w.slice(1); return /[.!?]$/.test(s) ? s : `${s}.`; };
  const text = [
    'Date: [date]\nApplication number: [number]', 'Dear [name],', 'Thank you for applying to us. We could not approve your application.',
    `${reasons.length === 1 ? 'The main reason is' : 'The main reasons are'}:`, reasons.map((r, i) => `${i + 1}. ${stop(r.words)}`).join('\n'),
    'If you think that something here is wrong, or you want to talk to a person about it, contact us: [phone number or email address].',
    `If you want to complain, write to our grievance officer: ${officer || '[name, phone number and email address]'}. You get an answer within ${days || 30} days. If you do not, or if the answer does not help you, you can complain to the RBI Ombudsman at https://cms.rbi.org.in, free of charge.`, `[Name and position]\n${company}`,
  ].join('\n\n');
  return { text, reasons };
}

module.exports = { LEAST, MOST, readCodes, unclear, letter };
