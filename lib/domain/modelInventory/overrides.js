'use strict';
// lib/domain/modelInventory/overrides.js — how often do people decide against
// a model, and were they right? Reads a CSV with one row per decision and
// keeps counts only. Pure functions, no database.
//
// The RBI guidance asks for trained people who can challenge results, and for
// a review of overrides (paragraphs 56 to 59). It gives no number, so the
// limit is the lender's own.

const { openCsv } = require('./performance');
const { gapZ } = require('./fairness');

const MIN_ROWS = 200, MIN_KNOWN = 30, MAX_REASONS = 20, DEFAULT_MOST = 0.1, SURE = 1.96;
const YES = new Set(['1', 'yes', 'y', 'true', 'approved', 'approve', 'accepted', 'accept']), NO = new Set(['0', 'no', 'n', 'false', 'refused', 'refuse', 'rejected', 'reject', 'declined', 'decline']);
// The model did not decide, so nobody could overrule it.
const REFER = new Set(['refer', 'referred', 'review', 'manual', 'manual review']);
const BAD = new Set(['1', 'yes', 'y', 'true', 'bad', 'default']), GOOD = new Set(['0', 'no', 'n', 'false', 'good', 'paid']);
const round = (x) => Math.round(x * 1e4) / 1e4;
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const num = (x) => x.toLocaleString('en-IN');

/** Counts of the four kinds of decision, or { error }. Error texts never repeat what a cell holds. */
function readDecisions(buffer, cols) {
  const { headings, rows } = openCsv(buffer);
  const at = (name) => (name ? headings.findIndex((h) => h.toLowerCase() === String(name).trim().toLowerCase()) : -1);
  const mi = at(cols.model_said), pi = at(cols.decided), ri = at(cols.reason), oi = at(cols.outcome);
  if (mi < 0) return { error: 'Choose the column with what the model said.' };
  if (pi < 0) return { error: 'Choose the column with the final decision.' };
  if (cols.reason && ri < 0) return { error: 'Choose the column that holds the reason.' };
  if (cols.outcome && oi < 0) return { error: 'Choose the column that holds the outcome.' };
  const used = [mi, pi, ri, oi].filter((i) => i >= 0);
  if (new Set(used).size !== used.length) return { error: 'What the model said, the final decision, the reason and the outcome must be different columns.' };
  const cell = () => ({ n: 0, known: 0, bad: 0 });
  // both: approved by both. up: approved against the model. down: refused against it. none: refused by both.
  const c = { both: cell(), up: cell(), down: cell(), none: cell() }, reasons = new Map();
  let blank = 0, referred = 0, line = 1;
  for (const r of rows) {
    line++;
    const m = (r[mi] || '').trim().toLowerCase(), p = (r[pi] || '').trim().toLowerCase();
    if (!m || !p) { blank++; continue; }
    if (!YES.has(p) && !NO.has(p)) return { error: `Line ${line}: the final decision must be 1 (approved) or 0 (refused).` };
    if (REFER.has(m)) { referred++; continue; }
    if (!YES.has(m) && !NO.has(m)) return { error: `Line ${line}: what the model said must be 1 (approve), 0 (refuse) or "refer".` };
    const yes = YES.has(p), key = YES.has(m) ? (yes ? 'both' : 'down') : yes ? 'up' : 'none', x = c[key];
    x.n++;
    if (oi >= 0 && yes) {
      const o = (r[oi] || '').trim().toLowerCase();
      if (o && !BAD.has(o) && !GOOD.has(o)) return { error: `Line ${line}: the outcome must be 1 (went bad) or 0 (did not).` };
      if (o) { x.known++; if (BAD.has(o)) x.bad++; }
    }
    if (ri >= 0 && (key === 'up' || key === 'down')) {
      const why = (r[ri] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim() || 'No reason written', k = why.toLowerCase();
      if (!reasons.has(k)) {
        // Free text can name a customer, so only a short list of codes is kept.
        if (reasons.size === MAX_REASONS || why.length > 60) return { error: `The reason column must hold up to ${MAX_REASONS} short reasons, such as "Income proof seen". Free text could name a customer, so Halvor does not read it. Leave the column out if you have no such list.` };
        reasons.set(k, { name: why, up: 0, down: 0 });
      }
      reasons.get(k)[key]++;
    }
  }
  const rowsIn = c.both.n + c.up.n + c.down.n + c.none.n;
  if (rowsIn < MIN_ROWS) return { error: `At least ${MIN_ROWS} decisions of the model are needed. The file has ${num(rowsIn)}.` };
  return { counts: c, rows: rowsIn, referred, blank, reasons: ri >= 0 ? [...reasons.values()].sort((a, b) => b.up + b.down - a.up - a.down) : null };
}

function overrides({ counts: c, rows, referred, blank, reasons }, most = DEFAULT_MOST) {
  const over = c.up.n + c.down.n, rate = over / rows, why = [];
  let state = 'Within';
  if (!over) why.push(`Nobody decided against the model in ${num(rows)} decisions. Check that staff may do so, and know how.`);
  else {
    let text = `People decided against the model in ${num(over)} of ${num(rows)} decisions, ${pct(rate)}: ${num(c.up.n)} approved that it refused, and ${num(c.down.n)} refused that it approved.`;
    if (rate > most) {
      const sure = (rate - most) / Math.sqrt((most * (1 - most)) / rows) >= SURE;
      state = sure ? 'Over' : 'Watch';
      text += ` Your limit is ${pct(most)}.${sure ? '' : ' With so few decisions this could be chance.'}`;
    }
    why.push(text);
  }
  const badRate = (x) => (x.known >= MIN_KNOWN ? x.bad / x.known : null), mine = badRate(c.up), usual = badRate(c.both);
  if (mine !== null && usual !== null) {
    const asShare = (x) => ({ approved: x.bad, n: x.known }), sure = gapZ(asShare(c.up), asShare(c.both)) >= SURE;
    if (sure && mine > usual) { why.push(`Loans approved against the model went bad more often: ${pct(mine)}, against ${pct(usual)} of those it approved.`); if (state === 'Within') state = 'Watch'; }
    else if (sure) why.push(`Loans approved against the model went bad less often: ${pct(mine)}, against ${pct(usual)} of those it approved. The people may see something that it does not.`);
    else why.push(`Loans approved against the model went bad about as often as the others: ${pct(mine)}, against ${pct(usual)}.`);
  }
  const blankWhy = reasons?.find((r) => r.name === 'No reason written');
  if (blankWhy) why.push(`${num(blankWhy.up + blankWhy.down)} of them ${blankWhy.up + blankWhy.down === 1 ? 'has' : 'have'} no reason written.`);
  return {
    state,
    result: { rows, referred, blank, over, up: c.up.n, down: c.down.n, rate: round(rate), up_bad: mine === null ? null : round(mine), usual_bad: usual === null ? null : round(usual), by_reason: reasons || [], reasons: why },
  };
}

function mostLimit(v) {
  const x = v === undefined || v === '' ? DEFAULT_MOST : Number(v) / 100;
  return x >= 0.001 && x <= 0.5 ? { value: x } : { error: 'The limit must be between 0.1 and 50 percent.' };
}

/** A finding to propose for this review, or null. A person raises it or turns it down. */
function overrideFinding({ label, data_to: to, state, result }, model) {
  if (state === 'Within') return null;
  return {
    title: `${state === 'Over' ? 'People often decide against the model' : 'Decisions against the model need a look'}: ${label}`.slice(0, 300), severity: state === 'Watch' ? 'Low' : model.tier === 'High' ? 'High' : 'Medium',
    detail: `${result.reasons.join('\n')}\nCounted on ${num(result.rows)} decisions, with data up to ${to}. This can mean that the model is wrong for some customers, or that staff go round it. It does not say which.`,
    source: 'Performance check', owner: model.owner || null,
  };
}

module.exports = { readDecisions, overrides, mostLimit, overrideFinding, MIN_ROWS, MAX_REASONS, DEFAULT_MOST };
