// FILE: lib/privacy/identifiers.js
// Redaction of sensitive identifiers in data that is shown back, logged or
// written to reports: email addresses, GSTIN, PAN, Aadhaar, IFSC, Indian
// mobile numbers. Used where raw file contents would otherwise leave the
// importer (the import preview, rejection messages, evaluation reports).
//
// Two layers:
//   - sensitiveHeader(): columns whose every value is an identifier Starlane
//     does not need (Email, GSTIN, PAN, Address, Bank account...). The whole
//     cell is replaced.
//   - redactText(): pattern redaction for free text (memo, notes, any
//     unmapped column) where an identifier may sit inside a sentence.

const PATTERNS = [
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  // GSTIN: 2-digit state, PAN, entity digit, Z, checksum.
  ['GSTIN', /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/gi],
  ['PAN', /\b[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]\b/g],
  ['IFSC', /\b[A-Z]{4}0[A-Z0-9]{6}\b/g],
  // Aadhaar is written in groups of four; a bare 12-digit run is too often an invoice or system id.
  ['Aadhaar', /\b[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}\b/g],
  // Indian mobile, with or without +91 / 0 and a space or hyphen in the middle.
  ['phone', /(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}|(?<!\d)0?[6-9]\d{4}[\s-]?\d{5})(?!\d)/g],
];

const SENSITIVE_HEADER = /\b(e ?-?mail|gstin|gst ?(no|number|identification)|pan( no| number)?|aadhaa?r|address|bank|account (no|number)|a\/?c (no|number)|ifsc|upi|date of birth|dob)\b/i;

function sensitiveHeader(header) {
  return SENSITIVE_HEADER.test(String(header || '').toLowerCase().replace(/[_.()]+/g, ' '));
}

function redactText(value) {
  if (value == null) return value;
  let s = String(value);
  for (const [label, re] of PATTERNS) s = s.replace(re, `[${label} hidden]`);
  return s;
}

/** Keeps only the last 4 digits of a phone number. */
function maskPhone(value) {
  if (value == null || value === '') return value;
  const digits = String(value).replace(/\D/g, '');
  return digits.length <= 4 ? '••••' : `••••••${digits.slice(-4)}`;
}

/** Deep-redacts every string in a JSON-able value (for reports and logs). */
function redactDeep(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)]));
  return value;
}

module.exports = { redactText, redactDeep, maskPhone, sensitiveHeader };
