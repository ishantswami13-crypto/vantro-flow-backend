'use strict';
// lib/domain/modelInventory/chance.js — could a difference be luck? Small
// samples differ by themselves, so a limit alone raises an alarm on customers
// that did not change at all. Pure functions.

/** Share of a normal curve below z (Abramowitz and Stegun 26.2.17, error under 1e-7). */
function below(z) {
  if (z < 0) return 1 - below(-z);
  const t = 1 / (1 + 0.2316419 * z);
  return 1 - Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
}
/** The z that luck alone passes with chance p on one side. */
function zFor(p) { let lo = 0, hi = 8; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (1 - below(m) > p) lo = m; else hi = m; } return (lo + hi) / 2; }

/** Two-sided 5%, shared over `tests` looks, so that many groups together raise a false alarm no more often than two. */
const zShared = (tests) => zFor(0.025 / Math.max(1, tests));

/**
 * The largest PSI that two samples of the same customers reach by luck, 99 times
 * in 100. PSI between a sample of n and one of m over b groups behaves like
 * (1/n + 1/m) times a chi-square with b - 1 degrees of freedom (Yurdakul and
 * Naranjo, 2020). The quantile is Wilson and Hilferty's.
 */
function psiByLuck(n, m, b, p = 0.01) {
  const k = b - 1;
  if (k < 1) return 0;
  const chi = k * Math.max(0, 1 - 2 / (9 * k) + zFor(p) * Math.sqrt(2 / (9 * k))) ** 3;
  return (1 / n + 1 / m) * chi;
}

const lf = [0];
const logFact = (n) => { for (let i = lf.length; i <= n; i++) lf.push(lf[i - 1] + Math.log(i)); return lf[n]; };
/** Fisher's exact test, one side: the chance that so few (or fewer) of n are approved when the group makes no difference. */
function soFew(a, n, b, m) {
  const yes = a + b, all = n + m, pick = (x, k) => logFact(x) - logFact(k) - logFact(x - k), total = pick(all, n);
  let p = 0;
  for (let k = Math.max(0, n - (all - yes)); k <= a; k++) p += Math.exp(pick(yes, k) + pick(all - yes, n - k) - total);
  return Math.min(1, p);
}

module.exports = { zFor, zShared, psiByLuck, soFew };
