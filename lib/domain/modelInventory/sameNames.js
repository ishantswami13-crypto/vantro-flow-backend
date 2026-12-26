'use strict';
// lib/domain/modelInventory/sameNames.js — names on the models that look like
// one person typed in several ways. It only suggests: a person says whether they
// are the same. Pure functions.

const { nameKey } = require('./work');
const { FIELD_KINDS } = require('./people');

const PARTS = Object.keys(FIELD_KINDS);
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'ca', 'prof']);
const words = (name) => nameKey(name).normalize('NFC').split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w && !TITLES.has(w)).sort();

/** The same words in any order, or one name with initials for some of the words of the other. */
function alike(a, b) {
  if (!a.length || a.length !== b.length) return false;
  if (a.every((w, i) => w === b[i])) return true;
  if (a.length < 2) return false;
  const left = [...b];
  const rest = a.filter((w) => { const i = left.indexOf(w); if (i >= 0) left.splice(i, 1); return i < 0; });
  // At least one whole word must be shared, so that "A. Khan" is never taken for "A. Kumar".
  return rest.length < a.length && a.some((w) => w.length > 2 && b.includes(w))
    && rest.every((w) => { const i = left.findIndex((x) => x[0] === w[0] && (x.length === 1 || w.length === 1)); if (i >= 0) left.splice(i, 1); return i >= 0; });
}

/** Groups of names that may be one person, each with its number of models, the most used first. */
function sameNames(models) {
  const by = new Map();
  for (const m of models) {
    for (const k of PARTS) {
      const key = nameKey(m[k]);
      if (!key) continue;
      if (!by.has(key)) by.set(key, { name: m[k].trim(), words: words(m[k]), models: new Set() });
      by.get(key).models.add(m.id);
    }
  }
  const list = [...by.values()].sort((a, b) => b.models.size - a.models.size || b.name.length - a.name.length || a.name.localeCompare(b.name)), used = new Set(), out = [];
  for (const x of list) {
    if (used.has(x)) continue;
    const group = [x, ...list.filter((y) => y !== x && !used.has(y) && alike(x.words, y.words))];
    if (group.length < 2) continue;
    group.forEach((y) => used.add(y));
    out.push(group.map((y) => ({ name: y.name, models: y.models.size })));
  }
  return out;
}

module.exports = { sameNames, alike: (a, b) => alike(words(a), words(b)), PARTS };
