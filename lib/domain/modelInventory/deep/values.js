'use strict';
// lib/domain/modelInventory/deep/values.js — a model that gives a value, not a
// score: what a house is worth, how pure the gold is, what a person earns, or
// what stands on a scanned page. Each value is held against the one that a
// person or a later sale showed to be true, group by group.
//
// RBI guidance, paragraphs 29, 36 and 43. It gives no number, so every limit is
// the lender's own, with starting values from Halvor. Pure functions, no database.

const { openCases, firstRepeat, toNumber, toDate, blankCodes, blankWith } = require('./caseFile');
const { atMost, upTo, needed } = require('./answers');

const MIN = 30, FEW = 20, MAX_GROUPS = 40;
// near: how far off still counts as right. far: how many may be further off. lean: how far the average may lie to one side.
// wrong: how many may differ or be unread when the two must be the same.
const LIMIT = { near: 0.1, far: 0.2, lean: 0.05, wrong: 0.02 };
const int = (x) => Math.round(x).toLocaleString('en-IN');
const pct = (x) => `${(Math.round(x * 1000) / 10).toFixed(1).replace(/\.0$/, '')}%`;
const signed = (x) => (Math.abs(x) < 0.0005 ? 'neither above nor below' : `${pct(Math.abs(x))} too ${x > 0 ? 'high' : 'low'}`);
/** The middle value of a list. */
const middle = (list) => { const s = [...list].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

const open = (files) => openCases(files.live, { label: 'The file', minRows: MIN });

function look(files) {
  const f = open(files);
  if (f.error) return f;
  const h = f.headings, find = (re, not = []) => h.find((x) => re.test(x) && !/(date|_on$|day|month|time)/i.test(x) && !not.includes(x)) || null;
  const real = find(/(true|actual|correct|checked|sale|sold|auction|assay|valuer|by.?hand|verified)/i);
  const read = find(/(model|estimate|predicted|read|output|system|automated|avm|given|ocr)/i, [real]);
  const id = h.find((x) => ![real, read].includes(x) && /(case|loan|id|no|number|statement|property|packet)$/i.test(x) && !firstRepeat(f.col(x))) || null;
  const group = find(/(field|bank|city|branch|product|type|group|region|format|language|segment|purity)/i, [real, read, id]);
  const numbers = (c) => { const v = f.col(c).filter(Boolean); return v.length > 0 && v.every((x) => toNumber(x) !== null); };
  return {
    headings: h, rows: f.count, skipped: f.skipped, guess: { id, read, real, group, how: read && real && numbers(read) && numbers(real) ? 'near' : 'same' },
    blanks: Object.fromEntries([read, real].filter(Boolean).map((c) => [c, blankCodes(f.col(c))]).filter(([, v]) => v.length)),
  };
}

const share = (v, usual, what, top = 0.5) => {
  if (v === undefined || v === null || v === '') return { value: usual };
  const x = Number(v) / 100;
  return x > 0 && x <= top ? { value: x } : { error: `${what} must be above 0 and at most ${top * 100} percent.` };
};
/** Whose limit it is. */
const own = (v) => (v === undefined || v === null || v === '' ? "No limit was given, so Halvor's starting limit was used. It" : 'The limit you set');
/** Two entries that say the same thing: "1,25,000" and "125000.00", or "31-03-2026" and "2026-03-31". */
function same(a, b) {
  const x = toNumber(a), y = toNumber(b);
  if (x !== null && y !== null) return Math.abs(x - y) < 1e-9 * Math.max(1, Math.abs(y));
  const d = toDate(a), e = toDate(b);
  if (d && e) return d === e;
  const tidy = (v) => v.toLowerCase().replace(/\s+/g, ' ').trim();
  return tidy(a) === tidy(b);
}
/** Whether k or more in n is more than luck when the true share is only `limit`, when `tries` groups are looked at. */
const beyond = (k, n, limit, tries = 1) => k > 0 && 1 - upTo(k - 1, n, limit) < 0.05 / tries;
const leanOf = (offs) => { const n = offs.length, mean = offs.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(offs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1)); return { mean, by: 1.96 * sd / Math.sqrt(n) }; };

function run(files, o = {}) {
  const f = open(files);
  if (f.error) return f;
  for (const [k, what] of [['read', 'the value that the model gave'], ['real', 'the true value']]) if (!o[k] || !f.has(o[k])) return { error: `Choose the column that holds ${what}.` };
  const used = [o.id, o.read, o.real, o.group, o.part].filter(Boolean).map((x) => String(x).toLowerCase());
  if (new Set(used).size !== used.length) return { error: 'Choose a different column for each.' };
  if (!['near', 'same'].includes(o.how)) return { error: 'Say if the two values must be the same, or only close.' };
  const near = o.how === 'near';
  const tol = share(o.near, LIMIT.near, 'How far off still counts as right'), far = share(near ? o.far : o.wrong, near ? LIMIT.far : LIMIT.wrong, near ? 'The share that may be further off' : 'The share that may be wrong'), lean = share(o.lean, LIMIT.lean, 'How far the average may lie to one side');
  const wrongLimit = [tol, far, ...(near ? [lean] : [])].find((x) => x.error);
  if (wrongLimit) return { error: wrongLimit.error };
  const ids = o.id && f.has(o.id) ? f.col(o.id) : null, part = o.part && f.has(o.part) ? f.col(o.part) : null, group = o.group && f.has(o.group) ? f.col(o.group) : null;
  // A page has many fields, so one case number may stand on many rows, but not twice for the same group.
  if (ids) { const seen = new Set(); for (let i = 0; i < f.count; i++) { if (!ids[i]) continue; const k = `${ids[i]}\u0000${group ? group[i].toLowerCase() : ''}\u0000${part ? part[i].toLowerCase() : ''}`; if (seen.has(k)) return { error: `Row ${i + 1}: this case number is in the file twice${group ? ' for the same group' : ''}. Send each case once, or choose the column that says which part of the case each row is.` }; seen.add(k); } }
  const reads = f.col(o.read), reals = f.col(o.real), clean = [o.read, o.real].map((c) => blankWith(o.blanks?.[c]));
  const all = { n: 0, off: 0, none: 0, high: 0, low: 0, offs: [] }, groups = new Map();
  let noTruth = 0;
  for (let i = 0; i < f.count; i++) {
    const truth = clean[1](reals[i]), got = clean[0](reads[i]);
    if (truth === null) { noTruth++; continue; }
    let off = false, by = null;
    if (got !== null && near) {
      const t = toNumber(truth), g = toNumber(got);
      if (t === null || g === null) return { error: `Row ${i + 1}: ${t === null ? 'the true value' : 'the value of the model'} is not a number. If the two must be the same, choose that instead.` };
      if (t <= 0 && !o.signed) return { error: `Row ${i + 1}: the true value must be above 0.` };
      // Money that went out is below 0, and too high is then closer to 0. Against 0 there is no share: it is right or it is not.
      by = t === 0 ? null : (g - t) / Math.abs(t); off = t === 0 ? g !== 0 : Math.abs(by) > tol.value + 1e-9;
    } else if (got !== null) off = !same(got, truth);
    const name = group ? (group[i] || 'Not given').slice(0, 60) : null, key = name?.toLowerCase();
    if (group && !groups.has(key)) { if (groups.size === MAX_GROUPS) return { error: `The groups have more than ${MAX_GROUPS} different values. Use fewer, such as the city instead of the street.` }; groups.set(key, { name, n: 0, off: 0, none: 0, high: 0, low: 0, offs: [] }); }
    for (const x of [all, ...(group ? [groups.get(key)] : [])]) { x.n++; if (got === null) x.none++; else if (off) { x.off++; if (by > 0 || by === null && near && toNumber(got) > 0) x.high++; else if (by < 0 || by === null && near) x.low++; } if (by !== null) x.offs.push(by); }
  }
  if (all.n < MIN) return { error: `Only ${int(all.n)} rows hold a true value. At least ${MIN} are needed.` };

  const missed = all.off + all.none, most = atMost(missed, all.n), over = missed / all.n > far.value, sure = over && beyond(missed, all.n, far.value);
  const side = near && all.offs.length >= MIN ? leanOf(all.offs) : null, leans = !!side && Math.abs(side.mean) > lean.value, leansSure = leans && Math.abs(side.mean) - side.by > 0;
  const rows = [...groups.values()].map((g) => ({ ...g, missed: g.off + g.none, share: (g.off + g.none) / g.n, lean: g.offs.length >= FEW ? leanOf(g.offs) : null, typical: g.offs.length ? middle(g.offs.map(Math.abs)) : null })).sort((a, b) => b.share - a.share || b.n - a.n);
  // Good banks can hide one that fails, so each group is judged too, with room for the luck of many groups.
  const big = rows.filter((g) => g.n >= FEW), bad = big.length > 1 ? big.filter((g) => g.share > far.value && beyond(g.missed, g.n, far.value, big.length)) : [];
  const tilted = near && big.length > 1 ? big.filter((g) => g.lean && Math.abs(g.lean.mean) > lean.value && Math.abs(g.lean.mean) - g.lean.by * 1.5 > 0) : [];
  const unsure = !over && most > far.value, state = sure || leansSure && Math.abs(side.mean) > 2 * lean.value || bad.length ? 'Over' : over || leans || tilted.length ? 'Watch' : unsure ? 'Cannot tell' : 'Within';

  const what = near ? `more than ${pct(tol.value)} off${all.none ? ', or missing' : ''}` : `wrong${all.none ? ' or not read' : ''}`;
  const headline = `${int(missed)} of ${int(all.n)} values were ${what} (${pct(missed / all.n)}). ${own(near ? o.far : o.wrong)} is ${pct(far.value)}.${bad.length ? ` "${bad[0].name}" stands out: ${pct(bad[0].share)}.` : leans ? ` On average they are ${signed(side.mean)}.` : state === 'Cannot tell' ? ' That is within it, but too few cases to be sure.' : ''}`;
  const points = [];
  if (near) {
    points.push(`Half of the values are within ${pct(middle(all.offs.map(Math.abs)))} of the true one. ${int(all.high)} are more than ${pct(tol.value)} too high, and ${int(all.low)} more than ${pct(tol.value)} too low.`);
    if (side) points.push(`On average they are ${signed(side.mean)}, between ${signed(side.mean - side.by)} and ${signed(side.mean + side.by)} allowing for chance. ${own(o.lean)} is ${pct(lean.value)} to either side.${leans && !leansSure ? ' With so few cases this could be chance.' : ''}`);
    if (all.high) points.push('Where the value is the security for a loan, one that is too high lets you lend more than the security is worth. Read those first.');
  }
  points.push(`With this many cases, the true share that is ${near ? 'too far off' : 'wrong'} could be as high as ${pct(most)}.${over && !sure ? ' The share is over the limit, but a few cases more or less could be chance.' : ''}`);
  if (unsure) points.push(`To show that it is under ${pct(far.value)}, about ${int(needed(far.value))} cases without a mistake are needed, and more if some are found.`);
  if (all.none) points.push(`${int(all.none)} ${all.none === 1 ? 'value was' : 'values were'} not given at all. ${all.none === 1 ? 'It counts' : 'They count'} as a miss.`);
  if (bad.length) points.push(`Over the limit in ${bad.slice(0, 5).map((g) => `"${g.name}": ${int(g.missed)} of ${int(g.n)}`).join('; ')}.`);
  if (tilted.length) points.push(`To one side in ${tilted.slice(0, 5).map((g) => `"${g.name}": ${signed(g.lean.mean)}`).join('; ')}.`);
  if (noTruth) points.push(`${int(noTruth)} rows have no true value and were left out. Ask how the others were chosen: checking only the easy ones makes a model look better than it is.`);
  if (!group) points.push('No group was chosen, so nothing shows where it goes wrong. Add a column such as the bank, the city or the name of the field.');
  return { state, result: {
    headline, points,
    numbers: [{ label: 'Values checked', value: int(all.n) }, near ? { label: `Within ${pct(tol.value)}`, value: int(all.n - missed), note: pct((all.n - missed) / all.n) } : { label: 'Right', value: int(all.n - missed), note: pct((all.n - missed) / all.n) }, { label: near ? 'Further off' : 'Wrong', value: int(all.off), note: pct(all.off / all.n) }, ...(all.none ? [{ label: 'Not given', value: int(all.none), note: pct(all.none / all.n) }] : []), ...(side ? [{ label: 'On average', value: signed(side.mean) }] : [])],
    tables: rows.length ? [{ title: 'By group', note: `A group with fewer than ${FEW} cases says little.`, columns: ['Group', 'Values', near ? 'Further off' : 'Wrong', 'Not given', 'Share', ...(near ? ['Half are within', 'On average'] : [])], rows: rows.map((g) => [g.name, int(g.n), int(g.off), int(g.none), pct(g.share), ...(near ? [g.typical === null ? '-' : pct(g.typical), g.lean ? signed(g.lean.mean) : 'Too few'] : [])]) }] : [],
    cannot: ['It takes the true value as the file gives it. Who checked it, and without seeing the answer of the model, is for you to write down.', 'It speaks only for cases like these. A bank, a city or a kind of paper that is not in the file stays unseen.', near ? 'It does not say if a value will hold when prices fall.' : 'It does not show if a forged document would be noticed. Try that apart.'],
    data: { how: o.how, values: all.n, off: all.off, none: all.none, high: all.high, low: all.low, lean: side && side.mean, no_truth: noTruth, limits: near ? { near: tol.value, far: far.value, lean: lean.value } : { wrong: far.value }, most, groups: rows.map(({ offs: _o, lean: l, ...g }) => ({ ...g, lean: l && l.mean })) },
  } };
}

function findings(test, model = {}) {
  const { state, result } = test;
  if (state !== 'Over' && state !== 'Watch') return [];
  return [{
    title: `${result.data.how === 'near' ? 'Values too far from the true ones' : 'Values read wrongly'}, ${test.label}`.slice(0, 300), severity: state === 'Watch' ? 'Low' : model.tier === 'High' ? 'High' : 'Medium',
    detail: [result.headline, ...result.points.filter((p) => /^(Over the limit in|To one side in|On average)/.test(p)), result.cannot[0]].join('\n'), source: 'Performance check', owner: model.owner || null,
  }];
}

module.exports = { look, run, findings, LIMIT };
