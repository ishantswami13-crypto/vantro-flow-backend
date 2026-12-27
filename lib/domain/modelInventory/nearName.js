'use strict';
// lib/domain/modelInventory/nearName.js — a list comes back a second time with
// a name spelled another way, or with new IDs, and every such row would become
// a second entry for the same model. Halvor says which entry a row looks like;
// a person says if it is the same one. Plain comparison of words. Pure functions.

const FILLER = new Set(['the', 'of', 'for', 'and', 'a', 'an', 'model', 'models', 'version', 'ver', 'new', 'final']);

/** The words that tell two names apart. Version numbers do not: "Scorecard v2" may be the next version of the same entry. */
function words(name) {
  const all = String(name ?? '').normalize('NFC').toLowerCase().replace(/\b(?:v|ver|version)[\s.]*\d+(?:[.\d]*)\b/gu, ' ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const kept = all.filter((w) => !FILLER.has(w));
  return kept.length ? kept : all;
}
// A number or a single letter is what sets "Bucket 1" apart from "Bucket 2", and so does the thing that is estimated.
const PARTS = new Set(['pd', 'lgd', 'ead', 'ecl', 'ccf']);
const marks = (w) => w.filter((x) => x.length === 1 || /\d/.test(x) || PARTS.has(x)).sort().join(' ');

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** How far two names look like one: { score, because } or null. */
function alike(one, other) {
  if (String(one).trim().toLowerCase() === String(other).trim().toLowerCase()) return { score: 4, because: 'It has the same name.' };
  const a = words(one), b = words(other);
  if (!a.length || !b.length || marks(a) !== marks(b)) return null;
  const x = a.join(''), y = b.join('');
  if (x === y || [...a].sort().join(' ') === [...b].sort().join(' ')) return { score: 3, because: 'The name has the same words.' };
  if (Math.min(x.length, y.length) >= 6 && Math.abs(x.length - y.length) <= 3 && distance(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) / 8))) return { score: 2, because: 'The name is spelled almost the same.' };
  const B = new Set(b), both = [...new Set(a)].filter((w) => B.has(w)), all = new Set([...a, ...b]).size, share = both.length / all;
  if (both.length < 2 || (share < 0.6 && both.length < Math.min(new Set(a).size, B.size))) return null;
  return { score: 1 + share, because: `The names share ${both.map((w) => `"${w}"`).join(', ')}.` };
}

/** The entries that a row may be, the likeliest first, three at most. */
function lookLike(row, entries) {
  const area = String(row.values?.business_area || '').trim().toLowerCase();
  return entries.map((e) => ({ e, hit: alike(row.name, e.name) })).filter((x) => x.hit)
    .sort((p, q) => q.hit.score - p.hit.score || Number(String(q.e.business_area || '').toLowerCase() === area) - Number(String(p.e.business_area || '').toLowerCase() === area) || p.e.model_ref.localeCompare(q.e.model_ref))
    .slice(0, 3).map(({ e, hit }) => ({ id: e.id, model_ref: e.model_ref, name: e.name, sure: hit.score >= 3, because: hit.because }));
}

module.exports = { alike, lookLike };
