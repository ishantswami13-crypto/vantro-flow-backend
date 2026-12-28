'use strict';
// lib/domain/modelInventory/dataFeed.js — the data that goes into a score. A
// feed can break or shift while the score still looks the same, so the lender
// can name some input columns, and each is held against the reference: how many
// values are missing, and how far they moved (paragraph 49(6) names data drift).
// Only shares are kept, never a value of one customer. Pure functions.

const { psiByLuck, zFor } = require('./chance');

const MAX_FEEDS = 10, MAX_WORDS = 30, BINS = 10, FLOOR = 0.0001;
// How many points more may be missing. Halvor's own limits, the same as for missing scores.
const MORE_BLANK = { watch: 0.05, over: 0.2 };
const pc = (x) => `${(x * 100).toFixed(1)}%`;
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const EMPTY = new Set(['', 'na', 'n/a', '#n/a', 'null', 'none', 'nan', 'nil', '-', '--']);

const groupOf = (x, edges) => { let i = 0; while (i < edges.length && x > edges[i]) i++; return i; };
const share = (counts, n) => counts.map((c) => (n ? r4(c / n) : 0));

/** Text of one column → numbers and words with what is missing taken out. */
function clean(raw, codes, toNumber) {
  const there = raw.filter((v) => !EMPTY.has(v.toLowerCase())), nums = there.map(toNumber), known = nums.filter((n) => n !== null).length;
  if (there.length && known / there.length >= 0.95) { const v = nums.filter((n) => n !== null && !codes.includes(n)); return { kind: 'number', values: v, blank: raw.length - v.length }; }
  return { kind: 'text', values: there.map((v) => v.toLowerCase().replace(/\s+/g, ' ')), blank: raw.length - there.length };
}

/** What the reference keeps of its inputs: [{ name, kind, rows, blank, edges | words, spread }] or { error }. `columns` is [{ name, raw }]. */
function profile(columns, { codes = [], toNumber }) {
  const out = [];
  for (const { name, raw } of columns) {
    const c = clean(raw, codes, toNumber), n = c.values.length, one = { name, kind: c.kind, rows: raw.length, blank: c.blank };
    if (!n) return { error: `The input column "${name.slice(0, 60)}" is empty in this file. Leave it out.` };
    if (c.kind === 'number') {
      const s = [...c.values].sort((a, b) => a - b), edges = [], top = s[n - 1];
      for (let i = 1; i < BINS; i++) { const v = s[Math.min(n - 1, Math.ceil((i * n) / BINS) - 1)]; if (v !== edges[edges.length - 1] && v < top) edges.push(v); }
      const counts = new Array(edges.length + 1).fill(0);
      for (const v of c.values) counts[groupOf(v, edges)]++;
      out.push({ ...one, edges, spread: share(counts, n) });
    } else {
      const by = new Map();
      for (const v of c.values) by.set(v, (by.get(v) || 0) + 1);
      // A column with many different words can hold names, and says nothing about drift.
      if (by.size > MAX_WORDS || [...by.keys()].some((w) => w.length > 40)) return { error: `The input column "${name.slice(0, 60)}" has more than ${MAX_WORDS} different words, or long ones. Choose columns with numbers or a short list, such as income or type of job.` };
      const words = [...by].sort((a, b) => b[1] - a[1]).slice(0, BINS).map(([w]) => w), rest = n - words.reduce((t, w) => t + by.get(w), 0);
      out.push({ ...one, words, spread: share([...words.map((w) => by.get(w)), rest], n) });
    }
  }
  return { value: out };
}

/**
 * New rows against that: [{ name, rows, blank, psi, state, why }]. An input that moves
 * is a warning and not proof that the score got worse, so a shift gives "Watch" at most. A feed that stops coming in is a failure.
 */
function against(kept, columns, { codes = [], toNumber, limits }) {
  const looks = Math.max(1, kept.length * 2), z = zFor(0.025 / looks);
  return kept.map((k) => {
    const col = columns.find((c) => c.name.toLowerCase() === k.name.toLowerCase());
    if (!col) return { name: k.name, state: null, gone: true, why: `The input "${k.name}" is in the reference and not in this file, so it was not looked at.` };
    let c = clean(col.raw, codes, toNumber);
    if (k.kind === 'number' && c.kind === 'text') { const v = c.values.map(toNumber).filter((n) => n !== null && !codes.includes(n)); c = { kind: 'number', values: v, blank: col.raw.length - v.length }; }
    const n = c.values.length, all = col.raw.length, none = c.blank / all, was = k.blank / k.rows, why = [];
    let state = 'Within', psi = null;
    if (none - was >= MORE_BLANK.watch && none - was > z * Math.sqrt((none * (1 - none)) / all + (was * (1 - was)) / k.rows)) { state = none - was >= MORE_BLANK.over ? 'Over' : 'Watch'; why.push(`The input "${k.name}" is missing in ${pc(none)} of the rows, against ${pc(was)} in the reference. Check the feed. Halvor watches from ${MORE_BLANK.watch * 100} points more, limit ${MORE_BLANK.over * 100}.`); }
    if (n) {
      const counts = new Array(k.spread.length).fill(0);
      if (k.kind === 'number') for (const v of c.values) counts[groupOf(v, k.edges)]++;
      else { const at = new Map(k.words.map((w, i) => [w, i])); for (const v of c.kind === 'number' ? col.raw.map((x) => x.toLowerCase()).filter((x) => !EMPTY.has(x)) : c.values) counts[at.get(v) ?? k.words.length]++; }
      const now = share(counts, n);
      psi = r4(k.spread.reduce((t, e, i) => { const a = Math.max(now[i], FLOOR, 0.5 / n), x = Math.max(e, FLOOR, 0.5 / Math.max(1, k.rows - k.blank)); return t + (a - x) * Math.log(a / x); }, 0));
      if (psi >= limits.psiWatch && psi > psiByLuck(n, k.rows - k.blank, k.spread.length, 0.01 / looks)) { if (state === 'Within') state = 'Watch'; why.push(`The input "${k.name}" ${psi >= limits.psiOver ? 'has moved a lot' : 'has started to move'} from the reference: PSI ${psi.toFixed(2)}, watch from ${limits.psiWatch}. The customers changed, or the way it is filled in did.`); }
    }
    return { name: k.name, rows: all, blank: r4(none), was: r4(was), psi, state, why: why.join(' ') || null };
  });
}

module.exports = { profile, against, MAX_FEEDS, MAX_WORDS };
