'use strict';
// lib/auth/passwordRule.js — what a new password must be. PASSWORD_MIN_LENGTH
// sets the length: 12 on a lender's own machine, 8 elsewhere.

const MIN = () => { const n = Number(process.env.PASSWORD_MIN_LENGTH); return Number.isInteger(n) && n >= 8 && n <= 64 ? n : 8; };
// The words that lists of stolen passwords are full of. What is left after taking them out must be a password too.
const COMMON = ['password', 'passw0rd', 'p@ssword', 'p@ssw0rd', 'qwerty', 'qwertyuiop', 'asdfgh', 'zxcvbn', 'welcome', 'admin', 'administrator', 'letmein', 'iloveyou', 'changeme', 'default', 'secret', 'halvor', 'india', 'abcdef', 'abc123', 'test', 'user', 'login', 'monkey', 'dragon', 'football', 'cricket'];

/** The sentence that says what is wrong, or null. `about`: words that anyone could guess, such as the email address and the company. */
function passwordProblem(password, about = []) {
  const p = typeof password === 'string' ? password : '', min = MIN();
  if (p.length < min) return `Use a password of at least ${min} characters.`;
  if (p.length > 200) return 'Use a password of at most 200 characters.';
  let rest = p.toLowerCase();
  if (new Set(rest).size < 5) return 'This password repeats a few letters. Use one that is harder to guess.';
  if ('01234567890123456789'.includes(rest) || '98765432109876543210'.includes(rest)) return 'This password is a row of numbers. Use one that is harder to guess.';
  const own = about.flatMap((a) => String(a || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 4);
  for (const w of [...COMMON, ...own].sort((a, b) => b.length - a.length)) rest = rest.split(w).join('');
  // "Password2026!" is a common word with a year and a sign behind it.
  if (rest.replace(/[\d\W_]+/g, '').length < 2 && rest.length < 8) return 'This password is easy to guess: a common word, your company or your name, with little added. Use a few words that do not belong together.';
  return null;
}

module.exports = { passwordProblem, MIN };
