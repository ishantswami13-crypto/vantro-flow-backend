'use strict';
// lib/domain/modelInventory/reviewReport.js — the full review as a PDF, from
// the object that review.js composes. A final report is always made from what
// was saved when it was closed, never from today's data.

const { openPdf, day, INK, SOFT, WASH, BLOOD, BAD, L, W } = require('./pdfKit');
const { RBI } = require('./catalog');
const { TESTS, WHEN, WHEN_SAY } = require('./review');

const SHOW = [['Met', '#2F6B45'], ['Partly met', '#D9A441'], ['Not met', '#8E2B22'], ['Not applicable', '#CFCBC2'], ['Not judged', '#ECEAE4']];
const n = (x, one, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
const SHORT = { details: 'Details', owner: 'Owner', tier: 'Tier', validation: 'Validation', findings: 'Findings', monitoring: 'Watched', changes: 'Version', switch_off: 'Switch-off' };

/** final: null while it is a draft, else { checkedBy, on, second, seal: { line, hash } } */
function reviewReport({ snapshot: s, final = null, demo = false }) {
  const { doc, at, height, write, room, para, h2, table, finish } = openPdf({ title: `Model risk readiness review, ${s.company}`, organisation: s.company });
  const c = s.counts, by = new Map(s.requirements.map((r) => [r.key, r])), plan = s.plan.map((k) => by.get(k));
  const newPage = () => { doc.addPage(); at.y = 54; };

  // Cover
  write('Halvor', L, 54, { f: 'serif', size: 17 });
  if (!final) write('DRAFT, NOT FINAL', L, 58, { f: 'bold', size: 9, color: BAD, align: 'right' });
  at.y = 250;
  para('Model risk readiness review', { f: 'serif', size: 42, color: BLOOD, after: 10, width: 420 });
  para(s.company + (demo ? ' (made-up lender, for demonstration)' : ''), { size: 15, after: 6 });
  para(`Measured against the RBI's model risk guidance of ${day(RBI.date)}`, { size: 11, color: SOFT, after: 150 });
  for (const [k, v] of [['Report date', day(s.on)], ['Review period', `${day(s.started_on)} to ${day(s.on)}`], ['Led by', s.lead], ['Checked by', !final ? 'Not checked yet' : final.second ? final.checkedBy : `${final.checkedBy}, from the same sign-in that prepared it. No second person checked this report.`]]) {
    const h = Math.max(height(v, 'sans', 10.5, W - 120), 14);
    write(k, L, at.y, { size: 10.5, color: SOFT, width: 110 }); write(v, L + 120, at.y, { size: 10.5, width: W - 120 }); at.y += h + 9;
  }
  write(`Confidential. For ${s.company} only.`, L, 740, { size: 9, color: SOFT });

  // For the Board
  newPage();
  para('For the Board', { f: 'serif', size: 28, color: BLOOD, after: 10 });
  para(s.conclusion || 'The conclusion has not been written yet.', { size: 10.5, after: 12 });
  const TILES = [[c.Met, 'Met'], [c['Partly met'], 'Partly met'], [c['Not met'], 'Not met'], [c['Not applicable'], 'Not applicable']];
  TILES.forEach(([x, label], i) => {
    const tw = (W - 30) / 4, tx = L + i * (tw + 10);
    doc.roundedRect(tx, at.y, tw, 66, 5).fill(WASH);
    write(String(x), tx + 12, at.y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, at.y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  at.y += 74;
  para(`Of ${c.total} requirements${c['Not judged'] ? `. ${c['Not judged']} not judged yet` : ''}.${s.earlier ? ` The review of ${day(s.earlier.on)} found ${s.earlier.counts.Met} met, ${s.earlier.counts['Partly met']} partly met and ${s.earlier.counts['Not met']} not met.` : ''}`, { color: SOFT, size: 9 });
  h2('Where you stand, by area');
  for (const a of s.areas) {
    const all = SHOW.reduce((t, [k]) => t + a[k], 0), x0 = L + 105, bw = W - 105;
    let x = x0;
    write(a.area, L, at.y + 2.5, { size: 9, width: 100 });
    for (const [k, color] of SHOW) if (a[k]) { const w = (a[k] / all) * bw; doc.rect(x, at.y, Math.max(w - 1.5, 1), 15).fill(color); write(String(a[k]), x + 5, at.y + 3, { size: 8, f: 'bold', color: k === 'Met' || k === 'Not met' ? '#FFFFFF' : INK, width: 20 }); x += w; }
    at.y += 18.5;
  }
  at.y += 3;
  let lx = L + 105;
  for (const [k, color] of SHOW) if (c[k]) { doc.rect(lx, at.y + 1.5, 8, 8).fill(color); write(k, lx + 12, at.y, { size: 8, color: SOFT, width: 80 }); lx += k.length * 4.6 + 30; }
  at.y += 22;
  if (plan.length) {
    h2('Do these first', undefined, 150);
    table([{ h: '', w: 0.4, get: (r) => plan.indexOf(r) + 1 }, { h: 'Action', w: 5.6, get: (r) => r.action }, { h: 'Owner', w: 2, get: (r) => r.owner || 'Not agreed yet' }, { h: 'By', w: 1.3, get: (r) => (r.due_on ? day(r.due_on) : WHEN_SAY[r.when]) }, { h: 'Para', w: 1.1, get: (r) => r.paragraph }], plan.slice(0, 5));
  }

  // How it was done
  newPage();
  para('How we did this review', { f: 'serif', size: 24, color: BLOOD, after: 8 });
  const got = s.documents.filter((d) => d.status === 'Received').length, none = s.documents.filter((d) => d.status === 'Does not exist').length;
  para(`We asked for ${n(s.documents.length, 'document')}. ${got} came in${none ? `, and ${none} ${none === 1 ? 'does' : 'do'} not exist` : ''}. We spoke to ${n(s.people.length, 'person', 'people')} and tested ${n(s.sample.length, 'model')} out of ${s.inventory.live} live ones, ${s.inventory.high} of them rated High.`);
  table([{ h: 'Rating', w: 1.4, f: 'bold', get: (r) => r[0] }, { h: 'What it means', w: 7, get: (r) => r[1] }], [
    ['Met', 'We saw a document, a tested model or a record in Halvor that shows it. What people told us was never enough.'],
    ['Partly met', 'Something is in place, but a named part is missing.'],
    ['Not met', 'We found nothing that does this, or what exists does not work.'],
    ['Not applicable', 'It does not apply to this lender. The reason is written down.'],
  ]);
  para('Not covered: we did not rebuild any model or check its code, and we did not test every model. A model outside the sample can have problems that we did not see. We relied on the papers we were given.', { color: SOFT });

  if (s.sample.length) {
    h2('Models we tested', 'P is pass, F is fail, and a dash means the test does not apply.', 130);
    const mark = { Pass: 'P', Fail: 'F', 'Not applicable': '-' };
    table([{ h: 'Model', w: 2.6, get: (m) => `${m.name}\n${m.model_ref}, ${m.tier}` }, ...TESTS.map((t) => ({ h: SHORT[t.key], w: 1.05, align: 'center', f: 'bold', get: (m) => mark[m.results[t.key]] || '?', color: (m) => (m.results[t.key] === 'Fail' ? BAD : INK) }))], s.sample);
    const notes = s.sample.filter((m) => m.note);
    if (notes.length) table([{ h: 'Model', w: 2.2, get: (m) => m.name }, { h: 'What we saw', w: 6.4, get: (m) => m.note }], notes);
  }

  // Every gap, one block each
  if (plan.length) {
    newPage();
    para('What we found', { f: 'serif', size: 24, color: BLOOD, after: 4 });
    para('In the order to fix them.', { color: SOFT, size: 9, after: 10 });
    plan.forEach((r, i) => {
      const rows = [
        ['What we saw', `${r.seen}${r.refs.length ? ` (${r.refs.join(', ')})` : ''}`], ["Halvor's record", r.record.open.map((o) => `${o.text}${o.n ? `: ${n(o.n, 'model')}` : ''}`).join('. ')], ['What is missing', r.gap], ['What to do', r.action],
        ['Agreed', `${r.owner || 'No owner yet'}, ${r.due_on ? `by ${day(r.due_on)}` : `no date yet. We suggest ${WHEN_SAY[r.when]}`}`], ['Your reply', r.response || ''],
      ].filter(([, v]) => v);
      const lead = `${i + 1}. ${r.ask}`, tx = L + 105, tw = W - 105;
      const top = height(lead, 'bold', 10, W - 90);
      room(top + 26 + rows.slice(0, 2).reduce((h, [, v]) => h + height(v, 'sans', 9, tw) + 5, 0));
      doc.moveTo(L, at.y).lineTo(L + W, at.y).lineWidth(0.7).strokeColor('#CFCBC2').stroke();
      at.y += 9;
      write(lead, L, at.y, { f: 'bold', size: 10, width: W - 90 });
      write(r.rating, L + W - 85, at.y, { f: 'bold', size: 9, width: 85, align: 'right', color: r.rating === 'Not met' ? BAD : '#8A6114' });
      at.y += top + 3;
      write(`${r.area}. Paragraph ${r.paragraph}${r.before && r.before !== r.rating ? `. Last time: ${r.before.toLowerCase()}` : ''}`, L, at.y, { size: 8, color: SOFT }); at.y += 16;
      for (const [k, v] of rows) {
        const h = height(v, 'sans', 9, tw);
        room(Math.min(h, 200));
        write(k, L, at.y, { size: 8.5, color: SOFT, width: 100 }); write(v, tx, at.y, { size: 9, width: tw }); at.y += h + 5;
      }
      at.y += 9;
    });
    h2('The plan', 'Everything above by when it is due.', 130);
    table([{ h: 'Within', w: 1, f: 'bold', get: (r) => ({ First: '30 days', Next: '90 days', Later: 'Later' }[r.when]) }, { h: 'Action', w: 4.6, get: (r) => r.action }, { h: 'Owner', w: 1.9, get: (r) => r.owner || 'Not agreed yet' }, { h: 'By', w: 1.3, get: (r) => (r.due_on ? day(r.due_on) : '-') }, { h: 'Para', w: 1, get: (r) => r.paragraph }], [...plan].sort((a, b) => WHEN.indexOf(a.when) - WHEN.indexOf(b.when) || (a.due_on || '9').localeCompare(b.due_on || '9')));
  }

  newPage();
  para('Every requirement', { f: 'serif', size: 24, color: BLOOD, after: 8 });
  const changed = s.requirements.some((r) => r.before);
  table([
    { h: 'Para', w: 0.9, get: (r) => r.paragraph }, { h: 'What it asks', w: 3.4, get: (r) => r.ask },
    { h: 'Rating', w: 1.2, f: 'bold', get: (r) => `${r.rating || 'Not judged'}${changed && r.before && r.before !== r.rating ? `\nwas ${r.before.toLowerCase()}` : ''}`, color: (r) => (r.rating === 'Not met' ? BAD : INK) },
    { h: 'What we saw', w: 3.6, get: (r) => [r.rating === 'Not applicable' ? r.gap : r.seen || '-', r.rating === 'Met' && r.record.open.length ? `Halvor's record still shows: ${r.record.open.map((o) => `${o.text}${o.n ? ` (${o.n})` : ''}`).join(', ')}` : ''].filter(Boolean).join('\n') },
    { h: 'Based on', w: 1.5, get: (r) => [...(r.basis || []).map((b) => (b === 'Document' ? r.refs.join(', ') : b))].join(', ') || '-' },
  ], s.requirements);

  h2('Documents', 'The code is the first part of the file\'s SHA-256 fingerprint. It shows later whether a file is the one we read.', 130);
  table([{ h: 'No', w: 0.6, get: (d) => d.no }, { h: 'Document', w: 4, get: (d) => [d.name, d.note].filter(Boolean).join('\n') }, { h: 'Result', w: 1.4, get: (d) => (d.status === 'Received' ? `Received ${day(d.on)}` : d.status), color: (d) => (d.status === 'Does not exist' ? BAD : INK) }, { h: 'File', w: 2.6, get: (d) => (d.file ? `${d.file.name}\n${d.file.sha256.slice(0, 16)}` : '-') }], s.documents);
  if (s.people.length) {
    h2('People we spoke to', undefined, 110);
    table([{ h: 'Name', w: 1.8, get: (p) => p.name }, { h: 'Role', w: 2.2, get: (p) => p.job }, { h: 'Date', w: 1.2, get: (p) => day(p.on) }, { h: 'What we learned', w: 4.6, get: (p) => p.said }], s.people);
  }
  if (final?.seal) {
    h2('Seal of this report', undefined, 100);
    para(`This report is line ${final.seal.line} of the history in Halvor. Type the line and the code under Record check to see that it was not changed.`, { size: 9, after: 3 });
    para(final.seal.hash, { size: 9 });
  }
  para(`The guidance: ${RBI.title}, ${day(RBI.date)}, shortened to our own words. This review is not a statutory audit, a certificate or legal advice, and it does not make a lender compliant. The RBI has not approved it.`, { size: 8.5, color: SOFT });
  return finish(`${s.company}. Model risk readiness review, ${day(s.on)}.${final ? '' : ' Draft.'}`);
}

module.exports = { reviewReport };
