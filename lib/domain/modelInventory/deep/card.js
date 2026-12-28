'use strict';
// lib/domain/modelInventory/deep/card.js — an approved scorecard as a points
// table: read it from CSV or JSON, check that every value has one place, and
// add up the points for a loan. Pure functions, no database.

const { openCases, toNumber } = require('./caseFile');

const MAX_COLUMNS = 60, MAX_BINS = 100;
const n6 = (x) => Math.round(x * 1e6) / 1e6;
const show = (x) => String(n6(x));
const low = (v) => String(v).trim().toLowerCase();

/** A bin in plain words. */
function binText(b) {
  if (b.kind === 'missing') return 'blank';
  if (b.kind === 'else') return 'anything else';
  if (b.kind === 'in') return b.in.join(' or ');
  return b.from === null ? `below ${show(b.to)}` : b.to === null ? `${show(b.from)} or more` : `${show(b.from)} to below ${show(b.to)}`;
}

/** The place of a value, already trimmed, or null for blank. -1 when the table has no place for it. */
function placeOf(c, v) {
  if (v === null) return c.missing;
  const t = c.words.get(low(v));
  if (t !== undefined) return t;
  if (c.ranges.length) {
    const x = toNumber(v);
    if (x !== null) { for (const i of c.ranges) { const b = c.bins[i]; if ((b.from === null || x >= b.from) && (b.to === null || x < b.to)) return i; } } else return -1; // text in a number column is never "anything else"
  }
  return c.other;
}
function index(c) {
  c.words = new Map(); c.ranges = []; c.missing = -1; c.other = -1;
  c.bins.forEach((b, i) => { if (b.kind === 'missing') c.missing = i; else if (b.kind === 'else') c.other = i; else if (b.kind === 'range') c.ranges.push(i); else for (const w of b.in) c.words.set(low(w), i); });
  return c;
}

/** Decimals written in a number, so that 0.30 to 0.44 followed by 0.45 is seen as one unbroken scale. */
const unitOf = (xs) => 10 ** -Math.max(...xs.map((x) => (show(x).split('.')[1] || '').length));

/** Ranges in order, joined when a table writes both ends as included (300 to 619, then 620 to 679). */
function join(bins, column) {
  const r = bins.filter((b) => b.kind === 'range').sort((a, b) => (a.from ?? -Infinity) - (b.from ?? -Infinity));
  if (r.length < 1) return null;
  const unit = unitOf(r.flatMap((b) => [b.from, b.to]).filter((x) => x !== null));
  let closed = false;
  for (let i = 0; i < r.length; i++) {
    const b = r[i], next = r[i + 1];
    if (b.from !== null && b.to !== null && b.from > b.to) return `"${column}": a range runs from ${show(b.from)} to ${show(b.to)}.`;
    if (!next) break;
    if (b.to === null || next.from === null) return `"${column}": two ranges overlap, because one has no end.`;
    const gap = n6(next.from - b.to);
    if (gap < 0) return `"${column}": the ranges ending at ${show(b.to)} and starting at ${show(next.from)} overlap.`;
    if (gap > unit * 1.001) return `"${column}": values between ${show(b.to)} and ${show(next.from)} have no points.`;
    if (gap > 0) { closed = true; b.to = next.from; }
  }
  const last = r[r.length - 1];
  if (last.to !== null && (closed || last.from === last.to)) last.to = n6(last.to + unit);
  return r.some((b) => b.from !== null && b.to !== null && b.from >= b.to) ? `"${column}": a range holds no values.` : null;
}

const finite = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? toNumber(v.trim()) : null);

/** A scorecard as people wrote it → { value } ready to use, or { error }. The value can be stored as JSON and checked again. */
function checkCard(j) {
  const no = (error) => ({ error });
  if (!j || typeof j !== 'object' || Array.isArray(j)) return no('This is not a scorecard.');
  const base = j.base_points === undefined ? 0 : finite(j.base_points);
  if (base === null || !Number.isFinite(base)) return no('The base points must be a number.');
  const cutoff = j.cutoff === undefined || j.cutoff === null || j.cutoff === '' ? null : finite(j.cutoff);
  if (cutoff === null && !(j.cutoff === undefined || j.cutoff === null || j.cutoff === '')) return no('The cut-off must be a number.');
  if (typeof j.higher_is_safer !== 'boolean') return no('Say if a higher score means a safer customer.');
  if (!Array.isArray(j.characteristics) || !j.characteristics.length) return no('The scorecard has no characteristics.');
  if (j.characteristics.length > MAX_COLUMNS) return no(`The scorecard has more than ${MAX_COLUMNS} characteristics.`);
  const seen = new Set(), characteristics = [];
  for (const c of j.characteristics) {
    const column = String(c?.column ?? '').trim();
    if (!column || column.length > 100) return no('A characteristic has no column name, or a very long one.');
    if (seen.has(low(column))) return no(`"${column}" is in the scorecard twice.`);
    seen.add(low(column));
    if (!Array.isArray(c.bins) || !c.bins.length || c.bins.length > MAX_BINS) return no(`"${column}" needs 1 to ${MAX_BINS} rows of points.`);
    const bins = [];
    let from = null;
    for (const b of c.bins) {
      const points = finite(b?.points);
      if (points === null || !Number.isFinite(points)) return no(`"${column}": every row needs points, as a number.`);
      if (b.missing === true || b.kind === 'missing') bins.push({ kind: 'missing', points });
      else if (b.kind === 'else') bins.push({ kind: 'else', points });
      else if (b.in !== undefined) {
        if (!Array.isArray(b.in) || !b.in.length || b.in.some((w) => String(w).trim() === '' || String(w).length > 100)) return no(`"${column}": a list of values is empty or holds a blank.`);
        bins.push({ kind: 'in', in: b.in.map((w) => String(w).trim()), points });
      } else if (b.below !== undefined) {
        const to = finite(b.below);
        if (to === null || (from !== null && to <= from)) return no(`"${column}": the ranges must rise.`);
        bins.push({ kind: 'range', from, to, points }); from = to;
      } else if (b.kind === 'range' || b.from !== undefined || b.to !== undefined) {
        const f = b.from === null || b.from === undefined || b.from === '' ? null : finite(b.from), t = b.to === null || b.to === undefined || b.to === '' ? null : finite(b.to);
        if ((f === null && b.from) || (t === null && b.to)) return no(`"${column}": the ends of a range must be numbers.`);
        bins.push({ kind: 'range', from: f, to: t, points });
      } else bins.push(from === null ? { kind: 'else', points } : { kind: 'range', from, to: null, points });
    }
    const bad = join(bins, column);
    if (bad) return no(bad);
    for (const k of ['missing', 'else']) if (bins.filter((b) => b.kind === k).length > 1) return no(`"${column}" has two rows for ${k === 'missing' ? 'blank' : 'anything else'}.`);
    const words = bins.flatMap((b) => (b.kind === 'in' ? b.in.map(low) : []));
    if (new Set(words).size < words.length) return no(`"${column}": one value is in two rows.`);
    characteristics.push({ column, bins });
  }
  const scope = [];
  for (const s of Array.isArray(j.scope) ? j.scope : []) {
    const column = String(s?.column ?? '').trim(), text = String(s?.text ?? '').trim().slice(0, 200);
    const only = Array.isArray(s.only) ? s.only.map((x) => String(x).trim()).filter(Boolean) : null, min = s.min === undefined || s.min === null ? null : finite(s.min), max = s.max === undefined || s.max === null ? null : finite(s.max);
    if (!column || (!only?.length && min === null && max === null)) return no('Each limit on the use of the model needs a column, and the values or the amounts that are allowed.');
    scope.push({ column, ...(only?.length ? { only: only.slice(0, 100) } : {}), ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}), text: text || `${column}: ${only?.length ? only.join(', ') : [min !== null ? `from ${show(min)}` : '', max !== null ? `up to ${show(max)}` : ''].filter(Boolean).join(' ')}` });
  }
  if (scope.length > 20) return no('At most 20 limits on the use of the model.');
  return { value: { version: String(j.version ?? '').trim().slice(0, 60) || null, base_points: base, higher_is_safer: j.higher_is_safer, cutoff, characteristics, scope } };
}

const SPECIAL = { base: /^(base|base points|constant|intercept points|starting points)$/, cut: /^(cut ?-?off|cutoff score)$/, version: /^version$/, high: /^higher is safer$/ };
/** A points table as CSV (characteristic, from, to, values, points) or JSON. `more` adds what the file does not say. */
function readCard(buffer, more = {}) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  const given = Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  if (text.startsWith('{')) { let j; try { j = JSON.parse(text); } catch { return { error: 'The scorecard file is not valid JSON.' }; } return checkCard({ ...j, ...given }); }
  const f = openCases(buffer, { label: 'The points table' });
  if (f.error) return f;
  const pick = (...names) => f.col(names.find((n) => f.has(n)));
  const ch = pick('characteristic', 'variable', 'attribute', 'column'), from = pick('from', 'min'), to = pick('to', 'max'), vals = pick('values', 'value', 'category'), pts = pick('points', 'score', 'woe points');
  if (!ch || !pts || !(from || to || vals)) return { error: 'The points table needs the columns characteristic, from, to, values and points.' };
  const out = { characteristics: [], base_points: 0 }, by = new Map();
  let name = '';
  for (let i = 0; i < f.count; i++) {
    name = ch[i] || name; // merged cells in Excel leave the name only on the first row
    if (!name) return { error: `Row ${i + 1} of the points table has no characteristic.` };
    const k = low(name).replace(/_/g, ' ');
    if (SPECIAL.base.test(k)) { out.base_points = pts[i]; continue; }
    if (SPECIAL.cut.test(k)) { out.cutoff = pts[i]; continue; }
    if (SPECIAL.version.test(k)) { out.version = pts[i]; continue; }
    if (SPECIAL.high.test(k)) { out.higher_is_safer = /^(1|yes|y|true)$/i.test(pts[i]); continue; }
    if (!by.has(low(name))) { by.set(low(name), { column: name, bins: [] }); out.characteristics.push(by.get(low(name))); }
    const a = from ? from[i] : '', b = to ? to[i] : '', v = vals ? vals[i] : '', blank = /^(blank|missing|null|\(blank\))$/i, rest = /^(else|other values|anything else|all other)$/i, open = /^(-?inf(inity)?|low|high|-|)$/i;
    if (blank.test(v) || blank.test(a)) by.get(low(name)).bins.push({ kind: 'missing', points: pts[i] });
    else if (rest.test(v)) by.get(low(name)).bins.push({ kind: 'else', points: pts[i] });
    else if (v) by.get(low(name)).bins.push({ in: v.split('|').map((x) => x.trim()).filter(Boolean), points: pts[i] });
    else if (open.test(a) && open.test(b)) return { error: `Row ${i + 1} of the points table says neither a range nor values. Write "blank" or "anything else" if that is what it means.` };
    else by.get(low(name)).bins.push({ kind: 'range', from: open.test(a) ? null : a, to: open.test(b) ? null : b, points: pts[i] });
  }
  return checkCard({ ...out, ...given });
}
const cardTemplate = () => ['characteristic,from,to,values,points', 'version,,,,3.2', 'base points,,,,320', 'cut-off,,,,470', 'higher is safer,,,,yes', 'bureau_score,,,blank,28', 'bureau_score,,620,,0', 'bureau_score,620,680,,24', 'bureau_score,680,,,47', 'residence,,,blank,6', 'residence,,,Owned,26', 'residence,,,Family|Rented,10', 'residence,,,anything else,0', ''].join('\r\n');

/** The card with its look-up tables. */
const ready = (card) => ({ ...card, characteristics: card.characteristics.map((c) => index({ ...c })) });
const passes = (card, s) => (card.cutoff === null ? null : card.higher_is_safer ? s >= card.cutoff : s <= card.cutoff);

module.exports = { checkCard, readCard, cardTemplate, ready, placeOf, binText, passes, n6, show };
