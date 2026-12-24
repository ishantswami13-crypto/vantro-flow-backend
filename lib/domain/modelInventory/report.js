'use strict';
// lib/domain/modelInventory/report.js — the Board report as a PDF, built on
// the server with bundled fonts so it works with no internet connection.
// Latin and Devanagari text are covered; other scripts are marked with "?"
// rather than printed as wrong letters.

const path = require('path');
const PDFDocument = require('pdfkit');
const { RBI, TIERS, CHECKS } = require('./catalog');
const { reviews } = require('./logic');

const F = (n) => path.join(__dirname, 'fonts', n);
const INK = '#0F0E0D', SOFT = '#6E6A63', LINE = '#DDD9D1', WASH = '#F6F5F1', BLOOD = '#3E0C14', BAD = '#8E2B22';
const TIER_INK = { High: '#7A1626', Medium: '#8A5A12', Low: '#3E6447', 'Not scored': SOFT };
const L = 48, PAGE_W = 595.28, PAGE_H = 841.89, W = PAGE_W - L * 2, BOTTOM = PAGE_H - 56;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');
const pct = (v) => `${Math.round(v * 1000) / 10}%`;

/** data: { organisation, today, models, summary, gaps, gapTotals, settings, decisions, preparedBy } → Promise<Buffer> */
function boardReport(data) {
  const { organisation, today, models, summary, gaps, gapTotals, settings, decisions, preparedBy } = data;
  const coming = reviews(models, gaps, today).filter((r) => r.state === 'Due' && r.days <= 90);
  const off = models.filter((m) => m.switch);
  // This file breaks the pages itself. A bottom margin would make PDFKit add a blank page for each footer.
  const doc = new PDFDocument({ size: 'A4', margins: { top: 54, bottom: 0, left: L, right: L }, bufferPages: true, info: { Title: `Model risk report, ${organisation}`, Author: organisation, Creator: 'Halvor' } });
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  doc.registerFont('serif', F('Newsreader_400Regular.ttf'));
  doc.registerFont('sans', F('Inter_400Regular.ttf'));
  doc.registerFont('bold', F('Inter_600SemiBold.ttf'));
  doc.registerFont('deva', F('NotoSansDevanagari_400Regular.ttf'));

  const HINDI = /[\u0900-\u097F]/;
  // Keep what the fonts hold; anything else becomes one "?" per character.
  const safe = (v) => String(v ?? '').replace(/[^\n\u0020-\u024F\u0900-\u097F\u2010-\u2027\u2030-\u203A\u20AC\u20B9\u200C\u200D]/gu, '?');
  const font = (name, s) => doc.font(HINDI.test(s) ? 'deva' : name);
  const height = (v, name, size, width) => { const s = safe(v); font(name, s).fontSize(size); return doc.heightOfString(s || ' ', { width, lineGap: 1.5 }); };
  const write = (v, x, y, { f = 'sans', size = 9, color = INK, width = W, align = 'left' } = {}) => {
    const s = safe(v);
    font(f, s).fontSize(size).fillColor(color).text(s || ' ', x, y, { width, align, lineGap: 1.5 });
  };
  let y = 54;
  const room = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = 54; } };
  const para = (v, o = {}) => { const h = height(v, o.f || 'sans', o.size || 9.5, o.width || W); room(h); write(v, L, y, { size: 9.5, ...o }); y += h + (o.after ?? 8); };
  const h2 = (v, sub, need = 90) => { room(need); y += 10; write(v, L, y, { f: 'serif', size: 17 }); y += 25; if (sub) para(sub, { color: SOFT, size: 8.5, after: 8 }); };

  // cols: [{ h, w (share), get, color?, f? }]
  const table = (cols, rows, empty) => {
    const total = cols.reduce((a, c) => a + c.w, 0);
    const xs = []; let x = L;
    for (const c of cols) { xs.push([x, (c.w / total) * W]); x += (c.w / total) * W; }
    const header = () => {
      const h = Math.max(...cols.map((c, i) => height(c.h, 'bold', 7.5, xs[i][1] - 8))) + 9;
      doc.rect(L, y, W, h).fill(WASH);
      cols.forEach((c, i) => write(c.h, xs[i][0] + 4, y + 4.5, { f: 'bold', size: 7.5, color: SOFT, width: xs[i][1] - 8, align: c.align }));
      y += h;
    };
    if (!rows.length) { para(empty, { color: SOFT }); return; }
    room(50); header();
    for (const r of rows) {
      const cells = cols.map((c) => String(c.get(r) ?? ''));
      // One very long note must not run off the page.
      const cut = cells.map((v, i) => { let s = v; while (s.length > 40 && height(s, 'sans', 8, xs[i][1] - 8) > 260) s = `${s.slice(0, Math.floor(s.length * 0.85)).trimEnd()}…`; return s; });
      const h = Math.max(...cut.map((v, i) => height(v, cols[i].f || 'sans', 8, xs[i][1] - 8))) + 9;
      if (y + h > BOTTOM) { doc.addPage(); y = 54; header(); }
      cut.forEach((v, i) => write(v, xs[i][0] + 4, y + 4.5, { f: cols[i].f, size: 8, width: xs[i][1] - 8, align: cols[i].align, color: cols[i].color ? cols[i].color(r) : INK }));
      y += h;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.5).strokeColor(LINE).stroke();
    }
    y += 12;
  };

  const active = models.filter((m) => m.kind !== 'Rule' && m.status !== 'Decommissioned');
  const over = summary.limits.filter((l) => l.over);
  const unapproved = active.filter((m) => m.attention.includes('Tier not approved by the risk team'));

  // First page
  write(organisation, L, y, { size: 10, color: SOFT }); y += 24;
  write('Model risk report', L, y, { f: 'serif', size: 32, color: BLOOD }); y += 42;
  para(`For the Board committee. Position on ${day(today)}.`, { size: 10.5, color: SOFT, after: 18 });

  const tiles = [[summary.models, 'Models in the inventory'], [summary.byTier.High, 'High risk'], [summary.withAttention, 'With points to fix'], [gapTotals.overdue, 'RBI actions overdue']];
  const tw = (W - 30) / 4;
  tiles.forEach(([n, label], i) => {
    const tx = L + i * (tw + 10);
    doc.roundedRect(tx, y, tw, 66, 5).fill(WASH);
    write(String(n), tx + 12, y + 10, { f: 'serif', size: 25, width: tw - 24 });
    write(label, tx + 12, y + 43, { size: 8, color: SOFT, width: tw - 16 });
  });
  y += 82;

  h2('What the committee should know');
  const points = [];
  if (!summary.entries) points.push('The inventory is empty, so this report cannot say anything about model risk yet.');
  for (const l of over) points.push(`Over your limit: ${l.name.toLowerCase()}${l.vendor ? ` (${l.vendor})` : ''}. Now ${pct(l.now)}, limit ${pct(l.limit)}.`);
  if (unapproved.length) points.push(`${plural(unapproved.length, 'risk tier')} not yet approved by the risk team.`);
  if (summary.byTier['Not scored']) points.push(`${plural(summary.byTier['Not scored'], 'model')} not scored, so ${summary.byTier['Not scored'] === 1 ? 'its' : 'their'} risk is not known.`);
  if (summary.attention['Validation missing']) points.push(`${plural(summary.attention['Validation missing'], 'live model')} never validated.`);
  if (summary.attention['Switch-off never passed']) points.push(`${plural(summary.attention['Switch-off never passed'], 'live AI model')} never passed a switch-off test.`);
  if (summary.withMissing) points.push(`${plural(summary.withMissing, 'entry', 'entries')} with missing fields, so the picture is not complete.`);
  points.push(`RBI guidance: ${gapTotals.done} of ${gapTotals.total} requirements done, ${gapTotals.open} open, ${gapTotals.noOwner} of those with no owner.`);
  for (const p of points) {
    const h = height(p, 'sans', 9.5, W - 14); room(h);
    doc.circle(L + 3, y + 6, 1.5).fill(BLOOD); write(p, L + 14, y, { size: 9.5, width: W - 14 }); y += h + 5;
  }

  h2('Your limits', 'Set by you in Settings. The share is of live models.');
  table([
    { h: 'Limit', w: 5, get: (l) => l.name + (l.vendor ? ` (now: ${l.vendor})` : '') },
    { h: 'Models', w: 1.5, get: (l) => `${l.count} of ${l.of}` }, { h: 'Now', w: 1, get: (l) => pct(l.now) }, { h: 'Limit', w: 1, get: (l) => pct(l.limit) },
    { h: 'Result', w: 1, f: 'bold', get: (l) => (l.over ? 'Over' : 'Within'), color: (l) => (l.over ? BAD : INK) },
  ], summary.limits);

  h2('Models by risk tier and status', 'Fixed rules are not counted here.', 200);
  const counts = [...TIERS, 'Not scored'].map((t) => ({ h: t, w: 1, align: 'right', get: (r) => r[t] || '-' }));
  table([{ h: 'Status', w: 3, get: (r) => r.name }, ...counts, { h: 'Total', w: 1, align: 'right', f: 'bold', get: (r) => r.total || '-' }], summary.byStatus.filter((r) => r.total), 'No models yet.');

  h2('High-risk models', 'Each one, who answers for it, and when it was last checked.');
  table([
    { h: 'Model', w: 3, get: (m) => `${m.name}\n${m.model_ref}, ${m.status}` },
    { h: 'Owner', w: 1.6, get: (m) => m.owner || 'Not named' },
    { h: 'Tier approved by', w: 1.8, get: (m) => (m.tier_approved ? `${m.decision.decided_by}\n${day(m.decision.decided_on)}` : 'Not approved'), color: (m) => (m.tier_approved ? INK : BAD) },
    { h: 'Last validated', w: 1.4, get: (m) => day(m.last_validated_on) || 'No record', color: (m) => (m.last_validated_on ? INK : BAD) },
    { h: 'Next due', w: 1.4, get: (m) => day(m.next_validation_on) || '-', color: (m) => (m.next_validation_on && m.next_validation_on < today ? BAD : INK) },
    { h: 'Points to fix', w: 3, get: (m) => m.attention.join('; ') || 'None' },
  ], active.filter((m) => m.tier === 'High'), 'No model is High today.');

  h2('Tier decisions in the last 12 months', 'Every approval and change, who made it and why.');
  table([
    { h: 'Date', w: 1.3, get: (d) => day(d.decided_on) },
    { h: 'Model', w: 2.6, get: (d) => `${d.name}\n${d.model_ref}` },
    { h: 'Decision', w: 2.2, get: (d) => (d.action === 'Changed' ? `Changed from ${d.calc_tier} to ${d.tier_after}` : `${d.action === 'Imported' ? 'From the workbook:' : 'Approved'} ${d.tier_after}`), color: (d) => (d.action === 'Changed' ? BAD : INK) },
    { h: 'Who', w: 1.8, get: (d) => d.decided_by },
    { h: 'Why', w: 3.6, get: (d) => d.reason },
  ], decisions, 'No tier decisions in this period.');

  h2('Points to fix', 'What the inventory shows today, and in which models.');
  table([
    { h: 'Point', w: 3, get: (r) => r.k }, { h: 'Models', w: 1, align: 'right', f: 'bold', get: (r) => r.list.length },
    { h: 'Which', w: 5, get: (r) => r.list.slice(0, 12).map((m) => `${m.name} (${m.model_ref})`).join('; ') + (r.list.length > 12 ? `; and ${r.list.length - 12} more` : '') },
  ], CHECKS.map((k) => ({ k, list: models.filter((m) => m.attention.includes(k)) })).filter((r) => r.list.length), summary.entries ? 'Nothing to fix.' : 'The inventory is empty.');

  if (off.length) {
    h2('Switched off now', 'Switched off in Halvor. "Confirmed" means a person checked that the model had stopped.');
    table([
      { h: 'Model', w: 3, get: (m) => `${m.name}\n${m.model_ref}` }, { h: 'Since', w: 1.3, get: (m) => day(m.switch.on) }, { h: 'By', w: 1.8, get: (m) => m.switch.by },
      { h: 'Why', w: 3.4, get: (m) => m.switch.reason }, { h: 'Confirmed', w: 1.8, get: (m) => m.switch.confirmed?.by || 'Not yet', color: (m) => (m.switch.confirmed ? INK : BAD) },
    ], off);
  }

  h2('Reviews due in the next 90 days', 'Overdue ones are in the points to fix above.');
  table([
    { h: 'Due', w: 1.3, get: (r) => day(r.due_on) }, { h: 'Review', w: 1.7, get: (r) => r.what }, { h: 'Of', w: 5, get: (r) => (r.model_ref ? `${r.name} (${r.model_ref})` : r.name) },
    { h: 'Who', w: 2, get: (r) => r.who || 'Not named', color: (r) => (r.who ? INK : BAD) },
  ], coming, 'No review falls due in the next 90 days.');

  h2('RBI guidance: what is still open', `${gapTotals.done} done, ${gapTotals.open} open, ${gapTotals.notApplicable} not applicable, out of ${gapTotals.total}. The due dates are your own: the guidance gives no start date.`);
  table([
    { h: 'Paragraph', w: 1.2, get: (g) => g.paragraph }, { h: 'What the guidance asks, in our words', w: 4.6, get: (g) => g.ask },
    { h: 'Status', w: 1.3, get: (g) => g.status }, { h: 'Owner', w: 1.6, get: (g) => g.owner || 'Not named', color: (g) => (g.owner ? INK : BAD) },
    { h: 'Due', w: 1.3, get: (g) => day(g.due_on) || 'Not set', color: (g) => (g.due_on && g.due_on >= today ? INK : BAD) },
  ], gaps.filter((g) => g.status !== 'Done' && g.status !== 'Not applicable'), 'Nothing is open.');

  const closed = gaps.filter((g) => g.status === 'Done' || g.status === 'Not applicable');
  if (closed.length) {
    h2('RBI guidance: marked done or not applicable');
    table([
      { h: 'Paragraph', w: 1.2, get: (g) => g.paragraph }, { h: 'What the guidance asks, in our words', w: 4, get: (g) => g.ask }, { h: 'Status', w: 1.3, get: (g) => g.status },
      { h: 'Evidence or reason', w: 3, get: (g) => (g.status === 'Done' ? g.evidence || 'No evidence recorded' : g.missing || 'No reason recorded'), color: (g) => ((g.status === 'Done' ? g.evidence : g.missing) ? INK : BAD) },
    ], closed);
  }

  h2('The full inventory', 'Every entry, rules and retired models included.');
  table([
    { h: 'ID', w: 1.1, get: (m) => m.model_ref }, { h: 'Name', w: 3.2, get: (m) => m.name }, { h: 'Type', w: 1.8, get: (m) => (m.kind === 'Rule' ? 'Fixed rule' : m.model_type || 'Not set') },
    { h: 'Status', w: 2, get: (m) => m.status }, { h: 'Tier', w: 1.4, f: 'bold', get: (m) => m.tier + (m.tier === 'Not scored' || m.tier === 'Not needed' || m.tier_approved ? '' : '\nnot approved'), color: (m) => TIER_INK[m.tier] || INK },
    { h: 'Owner', w: 1.8, get: (m) => m.owner || 'Not named' }, { h: 'Missing', w: 1, align: 'right', get: (m) => m.missing.length || '-' },
  ], models, 'No entries yet.');

  h2('How the tiers are worked out');
  const s = settings, w = s.weights;
  para(`Each model is scored 1, 2 or 3 on eleven points in three groups: materiality (${pct(w.Materiality)}), complexity (${pct(w.Complexity)}) and other factors (${pct(w.Other)}). The result runs from 0 to 100. High starts at ${s.cutoffs.High} and Medium at ${s.cutoffs.Medium}.`
    + (s.alwaysHigh.decidesAndHarms ? ' A model that decides and can seriously harm a customer is always High.' : '') + (s.alwaysHigh.bigMoneyRegulated ? ' So is one that moves big money for a regulated duty.' : '')
    + ' A person then approves the tier or changes it, with a reason. If a model is scored again, the higher tier counts until someone approves the new one.');
  para(`Validation is due every ${TIERS.map((t) => `${s.months[t].validate} months for ${t}`).join(', ')}.`);
  para('The guidance names the factors to consider. It does not give a scale, weights, cut-offs or months, so these are your own settings.');
  para(`The guidance: RBI, ${RBI.title}, ${day(RBI.date)}. This report lists what was recorded in Halvor. It does not validate any model, it is not legal advice, and it does not by itself make a lender compliant.`, { color: SOFT, size: 8.5 });

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    write(`${organisation}. Position on ${day(today)}. Prepared in Halvor${preparedBy ? ` from the account ${preparedBy}` : ''}.`, L, PAGE_H - 36, { size: 7.5, color: SOFT, width: W - 80 });
    write(`Page ${i + 1} of ${range.count}`, L + W - 80, PAGE_H - 36, { size: 7.5, color: SOFT, width: 80, align: 'right' });
  }
  doc.end();
  return done;
}

module.exports = { boardReport };
