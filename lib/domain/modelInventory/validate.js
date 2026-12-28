'use strict';
// lib/domain/modelInventory/validate.js — turns what a person typed (or a
// workbook held) into clean values, or a sentence saying what is wrong.

const { FIELDS, FACTORS, DEFAULT_SETTINGS, TIERS } = require('./catalog');

function isoDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  const y = Number(v.slice(0, 4));
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && y >= 1970 && y <= 2100 ? v : null;
}

const tidy = (v, long) => (long ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ') : v.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ')).trim();

/** How many letters and digits: a full stop or a row of dashes says nothing. */
const letters = (v) => (String(v || '').match(/[\p{L}\p{N}]/gu) || []).length;
/** One key held down, such as "aaaa", is not a word. */
/** One key held down, or two or three in turn, such as "okokokok". */
const oneKey = (v) => { const n = letters(v), kinds = new Set(String(v).toLowerCase().match(/[\p{L}\p{N}]/gu)).size; return n > 2 && !/\d/.test(v) && (kinds === 1 || (n > 7 && kinds < 4)); };

// Words that say there is none. A numbered clause anywhere in the text is one, whatever stands before it: "Not in the main agreement; clause 4 of the addendum".
const NO_CLAUSE = new RegExp(`^(?!.*(\\b(cl|clause|sec|section|schedule|annex(ure)?|appendix|article|para(graph)?)s?\\.? *(no\\.? *)?(\\d|[a-z]\\b)|\\b\\d+\\.\\d))(${[
  'no', 'none( (in|of|given|agreed|offered|there|so far|yet)\\b.*)?', 'nil', 'nothing( (in|about|on|given|agreed|there|yet)\\b.*)?', 'n\\.?/?a\\.?', 'absent', 'missing', 'silent', 'unknown', 'tb[acd]', 'pending',
  '((there|it) (is|are) |we have |it has )?(none|nothing|no)( (such|specific|separate|explicit|written|audit|exit|continuity|documentation|contract\\w*))* (clause|provision|mention|right|term|commitment|obligation|agreement)s?\\b.*', 'there (is|are) (none|nothing)\\b.*',
  '(it is |is |are )?not (?!(later|more|less|fewer|earlier|before|only) )\\w.*', '(it is |is |are )?(excluded|left out|refused|declined|rejected)\\b.*',
  '(the )?(contract |vendor |it )?(is )?silent (on|about)\\b.*', '(the )?(vendor |supplier |provider |company )?(has |have |was |is |were )?(refused|declined|rejected|disagreed|would not agree|will not agree|does not agree|did not agree|not agreed)\\b.*',
  "(the )?contract (is silent|does not|doesn't|has no)\\b.*", 'to be (added|agreed|negotiated|confirmed|decided)\\b.*',
].join('|')})[.!]*$`, 'i');

const MONTH = '(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*';
/** Dates and lengths of time: numbers that point to no place in a contract. */
const TIMES = new RegExp([`\\b\\d{1,2}(st|nd|rd|th)?( of)?[ -]${MONTH}\\b[ ,-]*(\\d{4}|\\d{2}\\b)?`, `\\b${MONTH} \\d{1,2}(st|nd|rd|th)?\\b( *,? *\\d{4})?`, `\\b${MONTH} \\d{4}\\b`, '\\b\\d{4}-\\d{2}-\\d{2}\\b', '\\b\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}\\b', '\\b\\d{1,2}\\.\\d{1,2}\\.(\\d{4}|2\\d)\\b', '\\b\\d{1,2}[.:]\\d{2} ?([ap]\\.?m\\b\\.?|hrs?\\b|hours\\b|o.clock)', '\\b(rs\\.?|inr) ?\\d[\\d.,]*', '\\b\\d[\\d.,]* ?(lakhs?|lacs?|crores?|cr|rupees|thousand|million)\\b',
  '\\b\\d+(\\.\\d+)? ?(%|((working|business|calendar|clear) )?(percent|hours?|days?|weeks?|months?|years?|times?|visits?|emails?|calls?|letters?|reminders?)\\b)', '\\b(in|since|of|from|until|by) (19|20)\\d\\d\\b'].join('|'), 'gi');
/** It points to a place in the contract: a clause by its number, or a schedule by its name. "Asked on 3 April" is a day and no place. */
const givesPlace = (v) => {
  const t = String(v).replace(TIMES, ' ').trim();
  // A number behind the word clause is a clause, also when it could be a date.
  return /\b(cl|clause|sec|section|art|article|para|paragraph|point|item|page)s?\b\.? *(no\.? *|number )?(\d|[ivxlc]+\b|[a-z]\b)/i.test(v) || /\b(schedule|annex(ure)?|appendix|addendum|exhibit)\b/i.test(t)
    || /\d+\.\d+/.test(t) || /^\W*(no\.? *)?\d+[a-z]?(\([a-z0-9]+\))*\s*([,;:.)&/-]|(of|and|to|in)\b|$)/i.test(t);
};
/** A clause that covers something: it is not a way to say that there is none, and it can be looked up. */
const isClause = (t) => !!t && !NO_CLAUSE.test(t) && givesPlace(t);

/**
 * One text value: { value } or { error }. Empty becomes null. `explain`: a person
 * has to say something here, so one letter is not enough. A value with no letter
 * or digit at all, such as a dash, is read as empty: it must never count as filled in. `clause`: a number, or words.
 */
function text(v, label, max, { required = false, long = false, explain = false, clause = false } = {}) {
  if (v === undefined || v === null || v === '') return required ? { error: `${label} is needed.` } : { value: null };
  if (typeof v !== 'string' && typeof v !== 'number') return { error: `${label} must be text.` };
  const t = tidy(String(v), long);
  // "None" in the box for a clause says that there is no clause.
  if (clause && NO_CLAUSE.test(t)) return { value: null };
  if (!letters(t) && (required || !t || !(explain || clause))) return required ? { error: `${label} is needed.` } : { value: null };
  if (t.length > max) return { error: `${label} can be up to ${max} characters.` };
  if ((explain && (letters(t) < 3 || oneKey(t))) || (clause && !givesPlace(t))) return { error: `${label}: ${clause ? 'give the number of the clause, such as Clause 14.2, or leave it empty if there is none' : 'write a few words'}.` };
  return { value: t };
}

/**
 * A Model ID that is new or being changed. It is printed in reports, file names
 * and links, so it holds letters, digits, spaces and - _ . / only. An older ID
 * with other signs is still read and shown as it is.
 */
function modelRef(v, { required = true } = {}) {
  const t = text(v, 'Model ID', 60, { required });
  if (t.error || t.value === null) return t;
  return /^[\p{L}\p{M}\p{N} _./-]+$/u.test(t.value) && /[\p{L}\p{N}]/u.test(t.value) ? t : { error: 'Model ID can hold letters, digits, spaces and - _ . / only.' };
}

function field(f, v) {
  if (f.type === 'choice') {
    if (v === undefined || v === null || v === '') return f.required ? { error: `${f.label} is needed.` } : { value: null };
    const hit = f.options.find((o) => o.toLowerCase() === String(v).trim().toLowerCase());
    return hit ? { value: hit } : { error: `${f.label}: "${String(v).slice(0, 60)}" is not on the list.` };
  }
  if (f.type === 'date') {
    if (v === undefined || v === null || v === '') return { value: null };
    const d = isoDate(v);
    return d ? { value: d } : { error: `${f.label} must be a date.` };
  }
  return text(v, f.label, f.max, { required: f.required, long: f.type === 'long' });
}

/** The model fields in `body`. Partial: only the ones that were sent. */
function modelFields(body, { partial }) {
  const value = {};
  for (const f of FIELDS) {
    if (partial && body[f.key] === undefined) continue;
    const input = !partial && f.key === 'status' && !body.status ? 'To confirm' : body[f.key];
    const r = !partial && f.key === 'model_ref' ? modelRef(input) : field(f, input);
    if (r.error) return { error: r.error, field: f.key };
    value[f.key] = r.value;
  }
  return { value };
}

function scoreList(v) {
  if (!Array.isArray(v) || v.length !== FACTORS.length) return null;
  return v.every((s) => s === 1 || s === 2 || s === 3) ? v : null;
}

const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Numbers that were added after lenders had saved their settings. `check` is in months for each tier, the others are limits. */
const LATER = ['outside', 'incidents', 'check'];

/** Settings: a full object, checked piece by piece. */
function settings(b) {
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const bad = (error) => ({ error });
  if (!b || typeof b !== 'object') return bad('Send the settings.');
  for (const t of TIERS) {
    for (const k of ['validate', 'switchOff', 'check']) {
      const v = b.months?.[t]?.[k];
      if (LATER.includes(k) && v === undefined) continue;
      if (!Number.isInteger(v) || !num(v, 1, 120)) return bad(`Months for ${t} must be a whole number from 1 to 120.`);
      s.months[t][k] = v;
    }
  }
  for (const g of Object.keys(s.weights)) {
    if (!num(b.weights?.[g], 0, 1)) return bad(`The weight for ${g} must be between 0% and 100%.`);
    s.weights[g] = b.weights[g];
  }
  if (Math.abs(s.weights.Materiality + s.weights.Complexity + s.weights.Other - 1) > 1e-4) return bad('The three weights must add up to 100%.');
  for (const t of ['High', 'Medium']) {
    if (!num(b.cutoffs?.[t], 0, 100)) return bad(`${t} must start at a score from 0 to 100.`);
    s.cutoffs[t] = b.cutoffs[t];
  }
  if (s.cutoffs.High <= s.cutoffs.Medium) return bad('High must start at a higher score than Medium.');
  for (const k of Object.keys(s.alwaysHigh)) {
    if (typeof b.alwaysHigh?.[k] !== 'boolean') return bad('Choose Yes or No for each "always High" rule.');
    s.alwaysHigh[k] = b.alwaysHigh[k];
  }
  for (const k of Object.keys(s.limits)) {
    // Two limits came later, so what was saved before them keeps the starting value.
    if (LATER.includes(k) && b.limits?.[k] === undefined) continue;
    if (!num(b.limits?.[k], 0, 1)) return bad('Each limit must be between 0% and 100%.');
    s.limits[k] = b.limits[k];
  }
  // What a point means in this company, such as an amount in rupees. Optional, and only words.
  if (b.meanings && typeof b.meanings === 'object') {
    const out = {};
    for (const { name } of FACTORS) { const t = text(b.meanings[name], `What "${name}" means here`, 400, { long: true }); if (t.error) return bad(t.error); if (t.value) out[name] = t.value; }
    if (Object.keys(out).length) s.meanings = out;
  }
  return { value: s };
}

/**
 * Dates that cannot be true, for a whole model: { field, error } for each.
 * `today` comes from the caller, so a test or a past date can set it.
 */
function dateProblems(m, today) {
  const out = [];
  for (const f of FIELDS) if (f.past && m[f.key] && m[f.key] > today) out.push({ field: f.key, error: `${f.label} is in the future. Check the year.` });
  if (/^Live/.test(m.status || '') && m.commissioned_on && m.commissioned_on > today) out.push({ field: 'commissioned_on', error: 'The model is live, so its date commissioned cannot be in the future.' });
  if (m.decommissioned_on && m.commissioned_on && m.decommissioned_on < m.commissioned_on) out.push({ field: 'decommissioned_on', error: 'It cannot be decommissioned before it was commissioned.' });
  return out;
}

const FIRST = '2015-01-01', YEARS_BEFORE = 3;
/** Why a validation or test cannot have this date, or null: work on this model starts at most three years before it was commissioned. */
function tooOld(on, label, commissioned) {
  if (on < FIRST) return `${label} is before 2015. Check the year.`;
  if (commissioned && on < `${Number(commissioned.slice(0, 4)) - YEARS_BEFORE}${commissioned.slice(4)}`) return `${label} is more than ${YEARS_BEFORE} years before the model was commissioned, on ${commissioned.split('-').reverse().join('/')}. Check the year, or correct the date commissioned.`;
  return null;
}

/** Settings as they were saved, with `unset`: the limits that nobody here has seen yet, so no report calls them the lender's own. */
function stored(b) {
  const r = settings(b), unset = LATER.filter((k) => (k === 'check' ? !TIERS.every((t) => b?.months?.[t]?.check !== undefined) : b?.limits?.[k] === undefined));
  return r.value && unset.length ? { value: { ...r.value, unset } } : r;
}
/** What is saved: only what the lender has seen. */
function toStore({ unset = [], ...s }) { return { ...s, months: unset.includes('check') ? Object.fromEntries(Object.entries(s.months).map(([t, { check: _new, ...m }]) => [t, m])) : s.months, limits: Object.fromEntries(Object.entries(s.limits).filter(([k]) => !unset.includes(k))) }; }

module.exports = { isClause, stored, toStore, LATER, NO_CLAUSE, letters, tooOld, dateProblems, isoDate, text, modelRef, field, modelFields, scoreList, settings };
