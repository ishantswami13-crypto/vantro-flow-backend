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
const { upTo } = require('./deep/answers');
const { soFew } = require('./chance');

const MIN_ROWS = 200, MIN_KNOWN = 30, MAX_REASONS = 20, MAX_PLACES = 1000, MIN_PLACE = 20, DEFAULT_MOST = 0.1, SURE = 1.96;
const YES = new Set(['1', 'yes', 'y', 'true', 'approved', 'approve', 'accepted', 'accept']), NO = new Set(['0', 'no', 'n', 'false', 'refused', 'refuse', 'rejected', 'reject', 'declined', 'decline']);
// The model did not decide, so nobody could overrule it.
const REFER = new Set(['refer', 'referred', 'review', 'manual', 'manual review']);
const BAD = new Set(['1', 'yes', 'y', 'true', 'bad', 'default']), GOOD = new Set(['0', 'no', 'n', 'false', 'good', 'paid']);
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const num = (x) => x.toLocaleString('en-IN');

/** Counts of the four kinds of decision, or { error }. Error texts never repeat what a cell holds. */
function readDecisions(buffer, cols) {
  const { headings, rows } = openCsv(buffer);
  const at = (name) => (name ? headings.findIndex((h) => h.toLowerCase() === String(name).trim().toLowerCase()) : -1);
  const mi = at(cols.model_said), pi = at(cols.decided), ri = at(cols.reason), oi = at(cols.outcome), wi = at(cols.where);
  if (mi < 0) return { error: 'Choose the column with what the model said.' };
  if (pi < 0) return { error: 'Choose the column with the final decision.' };
  if (cols.reason && ri < 0) return { error: 'Choose the column that holds the reason.' };
  if (cols.outcome && oi < 0) return { error: 'Choose the column that holds the outcome.' };
  if (cols.where && wi < 0) return { error: 'Choose the column that holds the branch or team.' };
  const used = [mi, pi, ri, oi, wi].filter((i) => i >= 0);
  if (new Set(used).size !== used.length) return { error: 'What the model said, the final decision, the reason, the outcome and the branch must be different columns.' };
  const cell = () => ({ n: 0, known: 0, bad: 0 });
  // both: approved by both. up: approved against the model. down: refused against it. none: refused by both.
  const c = { both: cell(), up: cell(), down: cell(), none: cell() }, reasons = new Map(), places = new Map();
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
    if (wi >= 0) {
      const w = (r[wi] || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Not given', k = w.toLowerCase();
      if (!places.has(k)) { if (places.size === MAX_PLACES || w.length > 60) return { error: `The branch column must hold up to ${MAX_PLACES} short names or codes.` }; places.set(k, { name: w, n: 0, over: 0 }); }
      const at2 = places.get(k); at2.n++; if (key === 'up' || key === 'down') at2.over++;
    }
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
  return { counts: c, rows: rowsIn, referred, blank, reasons: ri >= 0 ? [...reasons.values()].sort((a, b) => b.up + b.down - a.up - a.down) : null, places: wi >= 0 ? [...places.values()] : null };
}

function overrides({ counts: c, rows, referred, blank, reasons, places }, most = DEFAULT_MOST) {
  const over = c.up.n + c.down.n, rate = over / rows, why = [];
  let state = 'Within';
  if (!over) why.push(`Nobody decided against the model in ${num(rows)} decisions. Check that staff may do so, and know how.`);
  else {
    let text = `People decided against the model in ${num(over)} of ${num(rows)} decisions, ${pct(rate)}: ${num(c.up.n)} approved that it refused, and ${num(c.down.n)} refused that it approved.`;
    if (rate > most) {
      const sure = (rate - most) / Math.sqrt((most * (1 - most)) / rows) >= SURE;
      state = sure ? 'Over' : 'Watch';
      text += ` Your limit is ${pct(most)}.${sure ? '' : ' With so few decisions this could be chance.'}`;
    } else text += ` Your limit is ${pct(most)}.`;
    why.push(text);
  }
  const badRate = (x) => (x.known >= MIN_KNOWN ? x.bad / x.known : null), mine = badRate(c.up), usual = badRate(c.both);
  if (mine !== null && usual !== null) {
    const asShare = (x) => ({ approved: x.bad, n: x.known }), sure = gapZ(asShare(c.up), asShare(c.both)) >= SURE;
    if (sure && mine > usual) { why.push(`Loans approved against the model went bad more often: ${pct(mine)}, against ${pct(usual)} of those it approved.`); if (state === 'Within') state = 'Watch'; }
    else if (sure) why.push(`Loans approved against the model went bad less often: ${pct(mine)}, against ${pct(usual)} of those it approved. The people may see something that it does not.`);
    else why.push(`Loans approved against the model went bad about as often as the others: ${pct(mine)}, against ${pct(usual)}.`);
  }
  // Too few for a rate, but never passed over: 29 of 29 says enough.
  else if (c.up.known && usual !== null) {
    const extreme = c.up.bad / c.up.known > usual && soFew(c.both.bad, c.both.known, c.up.bad, c.up.known) < 0.025;
    why.push(`Of the loans approved against the model, ${num(c.up.bad)} of the ${num(c.up.known)} with a known outcome went bad, against ${pct(usual)} of those it approved. ${extreme ? 'They are few, but this is too many to be chance.' : 'That is too few loans to say more.'}`);
    if (extreme && state === 'Within') state = 'Watch';
  }
  // A company rate can look fine while one branch goes its own way. With many branches, each needs stronger proof.
  const judged = (places || []).filter((x) => x.n >= MIN_PLACE), far = judged.map((x) => ({ ...x, rate: x.over / x.n })).filter((x) => x.rate > most && 1 - upTo(x.over - 1, x.n, most) < 0.05 / judged.length).sort((a, b) => b.rate - a.rate);
  if (far.length) { why.push(`${far.length === 1 ? 'One branch or team is' : `${far.length} branches or teams are`} over your limit of ${pct(most)} by more than chance: ${far.slice(0, 5).map((x) => `${x.name}, ${num(x.over)} of ${num(x.n)} (${pct(x.rate)})`).join('; ')}${far.length > 5 ? `; and ${far.length - 5} more` : ''}. Ask who decided there, and why.`); if (state === 'Within') state = 'Watch'; }
  else if (judged.length) why.push(`No branch or team is over the limit by more than chance. ${num(judged.length)} of ${num(places.length)} had at least ${MIN_PLACE} decisions.`);
  const blankWhy = reasons?.find((r) => r.name === 'No reason written');
  if (blankWhy) why.push(`No reason is written for ${num(blankWhy.up + blankWhy.down)} of the ${num(over)} decisions against the model.`);
  return {
    state,
    result: { rows, referred, blank, over, up: c.up.n, down: c.down.n, rate, up_bad: mine, usual_bad: usual, by_reason: reasons || [], ...(places && { by_place: places.map((x) => ({ ...x, rate: x.over / x.n, few: x.n < MIN_PLACE, far: far.some((f) => f.name === x.name) })).sort((a, b) => a.few - b.few || b.rate - a.rate || b.n - a.n).slice(0, 50), place_count: places.length }), reasons: why },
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
