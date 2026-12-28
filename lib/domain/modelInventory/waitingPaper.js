'use strict';
// lib/domain/modelInventory/waitingPaper.js — "Decisions for this meeting": one
// or two pages for a committee or the managing director, with room to write each
// decision and sign it. It never recommends, and signing it changes nothing.

const { openPdf, day, INK, SOFT, BLOOD, BAD, L } = require('./pdfKit');
const { isLive } = require('./logic');
const { openIfLive } = require('./proof');
const { rowsOf, cut, end } = require('./waiting');
const { undecided, sayDecision } = require('./limitDecisions');

// Every decision is listed, the highest risk first, on more pages if it needs them. Of
// the late work and the exceptions, the two pages hold what fits, and the list behind them holds every line.
const MOST = { late: 7, exceptions: 5 };
const TIER = { High: 0, 'Not scored': 1, Medium: 2, Low: 3 };
const FOR_THEM = new Set(['go_live', 'tier', 'change', 'list', 'incident', 'live', 'report', 'policy', 'confirm', 'committee']);
const REQUEST = new Set(['go_live', 'tier', 'change', 'list', 'incident']);
// What a request itself says is not listed again as a point that is open.
const ITSELF = { go_live: ['Waiting for approval to go live'], tier: ['Tier not approved by the risk team'], change: ['Change waiting for approval'], live: ['Live without approval', 'Changed since approval'], incident: ['Incident not closed'], report: ['Validation not reported in time'] };

const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const some = (list, most = 3) => (list.length > most ? `${list.slice(0, most).join('; ')}; and ${list.length - most} more` : list.join('; '));

/** The three lists of the paper. Open to a test without a PDF. */
function meeting(facts) {
  const { models, settings, today } = facts, byId = new Map(models.map((m) => [m.id, m]));
  // The committee is not one sign-in, so the two-person rule hides nothing here.
  const rows = rowsOf({ ...facts, twoPeople: false }), of = (r) => byId.get(r.model?.id) || null;
  const decide = rows.filter((r) => FOR_THEM.has(r.kind)).map((r) => {
    const m = of(r), open = !m ? [] : r.kind === 'go_live' ? openIfLive(m, m.go_live.ask.to_status, settings, today) : m.attention;
    return { ...r, request: REQUEST.has(r.kind), terms: r.kind === 'go_live' ? m.go_live.ask.record?.controls || null : null, open: open.filter((x) => !(ITSELF[r.kind] || []).includes(x)) };
  }).sort((a, b) => b.request - a.request || (TIER[a.model?.tier] ?? 1) - (TIER[b.model?.tier] ?? 1));
  // "Is it in use" is a question to the team, not a decision of the committee: one line names them all.
  const unsure = decide.filter((r) => r.kind === 'confirm');
  const late = rows.filter((r) => r.late && r.group === 'do').map((r) => {
    const m = of(r), who = r.named.find((x) => x && x !== 'Not public') || null;
    return { ...r, who, holds: !m ? 'An RBI requirement stays open' : m.go_live?.ask ? 'It is asked to go live with this open' : isLive(m) ? 'It is live with this open' : 'It is not live' };
  });
  // Paragraph 14: once the risk is over the appetite, somebody acts in time and tells the committee.
  const over = (facts.limits || []).filter(undecided).map((l) => ({ kind: 'limit', model: null, request: false, open: [], terms: null, what: `Over the limit. ${l.name}${l.vendor ? ` (${l.vendor})` : ''}: ${l.count} of ${l.of}, ${pct(l.now)}. The limit is ${pct(l.limit)}`, why: `${l.decision ? `${sayDecision(l)} ` : ''}Agree what is done, who does it and by when, or allow more and say why (paragraph 14).` }));
  return { decide: [...decide.filter((r) => r.kind !== 'confirm' && r.request), ...over, ...decide.filter((r) => r.kind !== 'confirm' && !r.request)], unsure, late, exceptions: rows.filter((r) => r.kind === 'exception'), settled: (facts.limits || []).filter((l) => l.over && !undecided(l)) };
}

/** data: { organisation, preparedBy, demo, today, ...facts of rowsOf } */
function meetingPaper({ organisation, preparedBy, demo, ...facts }) {
  const lists = meeting(facts);
  // Long names take more room, so lines are left out, and counted, until it fits.
  for (let less = 0; ; less++) {
    const most = Object.fromEntries(Object.entries(MOST).map(([k, v]) => [k, Math.max(1, v - less)]));
    const page = lay({ organisation, preparedBy, demo, today: facts.today, ...lists, most });
    if (page.count <= 2 || less >= 6) return page.finish();
  }
}

function lay({ organisation, preparedBy, demo, today, decide, unsure, late, exceptions, settled = [], most }) {
  const { doc, at, write, para, h2, table, finish } = openPdf({ title: `Decisions for this meeting, ${organisation}`, organisation });
  write(organisation, L, at.y, { size: 10, color: SOFT }); at.y += 24;
  para('Decisions for this meeting', { f: 'serif', size: 30, color: BLOOD, after: 4 });
  para(`Models that wait for a decision, from the record on ${day(today)}.${demo ? ' This lender is made up.' : ''} Halvor does not recommend a decision.`, { color: SOFT, size: 9.5, after: 4 });

  const name = (r) => (r.model ? `${cut(r.model.name, 70)}\n${r.model.model_ref}, ${r.model.tier}` : 'Whole company');
  // Three empty lines leave room for a pen.
  const sign = [{ h: 'Decision', w: 1.7, get: () => '\n\n ' }, { h: 'Name and signature', w: 1.8, get: () => '\n\n ' }];
  const rest = (list, max) => { if (list.length > max) para(`${list.length - max} more. The full list is behind these pages.`, { size: 8.5, color: SOFT }); };

  h2('To decide');
  table([
    { h: 'Model', w: 2, f: 'bold', get: name },
    { h: 'What is asked', w: 3, get: (r) => `${end(cut(r.what, 120))}${r.asked_by ? `\n${cut(r.asked_by, 60)}${r.since ? `, ${day(r.since)}` : ''}` : ''}${r.due_on ? `\nBy ${day(r.due_on)}` : ''}${r.request && r.why ? `\nWhy: ${end(cut(r.why, 140))}` : ''}${r.terms ? `\nControls: ${end(cut(r.terms, 140))}` : ''}` },
    { h: 'Still open', w: 2.4, get: (r) => some(r.open) || (r.model ? 'Nothing else is open' : cut(r.why, 150)), color: (r) => (r.open.length ? BAD : INK) }, ...sign,
  ], decide, late.length ? 'Nobody has asked for a decision. What is late is below, and may need one.' : 'Nothing on record waits for a decision.');
  if (unsure.length) para(`Nobody has said yet whether ${unsure.length === 1 ? 'this entry is' : `these ${unsure.length} entries are`} in use, so nothing can be decided on ${unsure.length === 1 ? 'it' : 'them'}: ${some(unsure.map((r) => `${cut(r.model.name, 60)} (${r.model.model_ref})`), 12)}.`, { size: 9 });

  for (const l of settled) para(`Over the limit, with a decision that stands. ${l.name}: ${pct(l.now)}, limit ${pct(l.limit)}. ${sayDecision(l)}`, { size: 9 });

  h2('Who is late');
  table([
    { h: 'Who', w: 1.7, f: 'bold', get: (r) => cut(r.who, 60) || 'Nobody is named', color: (r) => (r.who ? INK : BAD) },
    { h: 'What', w: 3.2, get: (r) => `${r.model ? `${cut(r.model.name, 60)} (${r.model.model_ref}): ` : ''}${cut(r.what, 110)}` },
    { h: 'Was due', w: 1.2, get: (r) => (r.due_on ? day(r.due_on) : r.id === 'Switch-off test' && /not passed/.test(r.what) ? 'Not passed' : 'Never done'), color: () => BAD },
    { h: 'What it holds up', w: 1.7, get: (r) => r.holds }, { h: 'New date, and signature', w: 2, get: () => '\n ' },
  ], late.slice(0, most.late), 'Nobody is late.');
  rest(late, most.late);

  h2('Exceptions that have ended, or end within 30 days', 'These are decisions too: a new date, an approval without an exception, or out of use.');
  table([
    { h: 'Model', w: 2, f: 'bold', get: name },
    { h: 'Ends', w: 1.3, get: (r) => (!r.due_on ? 'No end date' : r.late ? `Ended ${day(r.due_on)}, still running` : day(r.due_on)), color: (r) => (!r.due_on || r.late ? BAD : INK) },
    { h: 'Why it was allowed', w: 3.6, get: (r) => cut(r.why, 150) || 'No reason on record' }, ...sign,
  ], exceptions.slice(0, most.exceptions), 'None.');
  rest(exceptions, most.exceptions);
  para('Then enter each decision in Halvor: those on a model on its own page, and those on a limit on the Models page, under Over your limits. Signing this paper does not change the record.', { size: 8.5, color: SOFT });
  const count = doc.bufferedPageRange().count;
  // A committee cannot open Halvor from the paper, so whoever is late is named on it, all of them.
  if (late.length > most.late || exceptions.length > most.exceptions) {
    doc.addPage(); at.y = 54;
    h2('Full list: who is late', `${late.length} on record on ${day(today)}. Nothing here needs a signature.`);
    table([
      { h: 'Who', w: 1.8, f: 'bold', get: (r) => cut(r.who, 60) || 'Nobody is named', color: (r) => (r.who ? INK : BAD) },
      { h: 'Model', w: 2.4, get: (r) => (r.model ? `${cut(r.model.name, 60)} (${r.model.model_ref})` : 'Whole company') },
      { h: 'What', w: 3.6, get: (r) => cut(r.what, 110) }, { h: 'Was due', w: 1.3, get: (r) => (r.due_on ? day(r.due_on) : r.id === 'Switch-off test' && /not passed/.test(r.what) ? 'Not passed' : 'Never done'), color: () => BAD },
    ], late, 'Nobody is late.');
    if (exceptions.length > most.exceptions) {
      h2('Full list: exceptions that have ended, or end within 30 days');
      table([{ h: 'Model', w: 3, f: 'bold', get: (r) => (r.model ? `${cut(r.model.name, 70)} (${r.model.model_ref}), ${r.model.tier}` : 'Whole company') }, { h: 'Ends', w: 1.6, get: (r) => (r.due_on ? day(r.due_on) : 'No end date'), color: (r) => (!r.due_on || r.late ? BAD : INK) }, { h: 'Why it was allowed', w: 4, get: (r) => cut(r.why, 150) || 'No reason on record' }], exceptions, 'None.');
    }
  }
  return { count, finish: () => finish(`${organisation}. Decisions for the meeting, ${day(today)}${preparedBy ? `, printed from the account ${preparedBy}` : ''}.`) };
}

module.exports = { meeting, meetingPaper };
