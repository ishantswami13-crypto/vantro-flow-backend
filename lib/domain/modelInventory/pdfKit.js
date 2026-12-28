'use strict';
// lib/domain/modelInventory/pdfKit.js — the page layout shared by the Board
// report and the validation report. Bundled fonts, so it works with no
// internet connection. Latin letters and nine Indian scripts are covered; others
// are marked with "?" rather than printed as wrong letters.

const path = require('path');
const PDFDocument = require('pdfkit');

const F = (n) => path.join(__dirname, 'fonts', n);
const INK = '#0F0E0D', SOFT = '#6E6A63', LINE = '#DDD9D1', WASH = '#F6F5F1', BLOOD = '#3E0C14', BAD = '#8E2B22';
const L = 48, PAGE_W = 595.28, PAGE_H = 841.89, W = PAGE_W - L * 2, BOTTOM = PAGE_H - 56;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');

// Each font holds one script and the Latin letters.
const SCRIPTS = [['Devanagari', '\u0900-\u097F'], ['Bengali', '\u0980-\u09FF'], ['Gurmukhi', '\u0A00-\u0A7F'], ['Gujarati', '\u0A80-\u0AFF'], ['Oriya', '\u0B00-\u0B7F'], ['Tamil', '\u0B80-\u0BFF'], ['Telugu', '\u0C00-\u0C7F'], ['Kannada', '\u0C80-\u0CFF'], ['Malayalam', '\u0D00-\u0D7F']].map(([name, range]) => [name, new RegExp(`[${range}]`, 'g')]);
/** The Indian script that a text uses most, or undefined. The danda belongs to all of them. */
const scriptOf = (s) => { let best, most = 0; for (const x of SCRIPTS) { const n = (s.replace(/[\u0964\u0965]/g, '').match(x[1]) || []).length; if (n > most) { best = x; most = n; } } return best || (/[\u0964\u0965]/.test(s) ? SCRIPTS[0] : undefined); };
/** Keeps what the fonts hold. One text gets one font, so letters of a second Indian script become "?" too, and are not printed as empty boxes. */
function printable(v) {
  const s = String(v ?? ''), mine = scriptOf(s);
  return s.replace(/[^\n\u0020-\u024F\u0900-\u0D7F\u2010-\u2027\u2030-\u203A\u20AC\u20B9\u200C\u200D]/gu, '?').replace(/[\u0900-\u0963\u0966-\u0D7F]/g, (c) => (c.replace(mine[1], '') ? '?' : c));
}

/** A page to write on from the top down. `at.y` is where the next thing goes. */
// Set by the routes that sign what they send. A script that makes a PDF by itself signs nothing, and must not say so.
const PDF_IS_SIGNED = { on: false };

function openPdf({ title, organisation }) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 54, bottom: 0, left: L, right: L }, bufferPages: true, info: { Title: title, Author: organisation, Creator: 'Halvor' } });
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  doc.registerFont('serif', F('Newsreader_400Regular.ttf'));
  doc.registerFont('sans', F('Inter_400Regular.ttf'));
  doc.registerFont('bold', F('Inter_600SemiBold.ttf'));
  // A font is read only when a page needs it.
  for (const [name] of SCRIPTS) doc.registerFont(name, F(`NotoSans${name}_400Regular.ttf`));

  // Keep what the fonts hold; anything else becomes one "?" per character.
  const safe = printable, font = (name, s) => doc.font(scriptOf(s)?.[0] || name);
  const height = (v, name, size, width) => { const s = safe(v); font(name, s).fontSize(size); return doc.heightOfString(s || ' ', { width, lineGap: 1.5 }); };
  const write = (v, x, y, { f = 'sans', size = 9, color = INK, width = W, align = 'left' } = {}) => {
    const s = safe(v);
    font(f, s).fontSize(size).fillColor(color).text(s || ' ', x, y, { width, align, lineGap: 1.5 });
  };
  // A heading waits until the thing under it is known, so that it never stands alone at the foot of a page.
  let y = 54, waits = null;
  const put = (h = 0) => {
    if (!waits) return;
    const { v, sub, need } = waits, own = 35 + (sub ? height(sub, 'sans', 8.5, W) + 8 : 0);
    waits = null;
    if (y + Math.max(need, own + h) > BOTTOM) { doc.addPage(); y = 54; }
    y += 10; write(v, L, y, { f: 'serif', size: 17 }); y += 25;
    if (sub) { const sh = height(sub, 'sans', 8.5, W); write(sub, L, y, { color: SOFT, size: 8.5 }); y += sh + 8; }
  };
  const at = { get y() { put(); return y; }, set y(v) { y = v; } };
  const room = (h) => { put(h); if (y + h > BOTTOM) { doc.addPage(); y = 54; } };
  const para = (v, o = {}) => { const h = height(v, o.f || 'sans', o.size || 9.5, o.width || W); room(h); write(v, L, at.y, { size: 9.5, ...o }); at.y += h + (o.after ?? 8); };
  const h2 = (v, sub, need = 90) => { put(); waits = { v, sub, need }; };

  // cols: [{ h, w (share), get, color?, f? }]
  const table = (cols, rows, empty) => {
    const total = cols.reduce((a, c) => a + c.w, 0);
    const xs = []; let x = L;
    for (const c of cols) { xs.push([x, (c.w / total) * W]); x += (c.w / total) * W; }
    const header = () => {
      const h = Math.max(...cols.map((c, i) => height(c.h, 'bold', 7.5, xs[i][1] - 8))) + 9;
      doc.rect(L, at.y, W, h).fill(WASH);
      cols.forEach((c, i) => write(c.h, xs[i][0] + 4, at.y + 4.5, { f: 'bold', size: 7.5, color: SOFT, width: xs[i][1] - 8, align: c.align }));
      at.y += h;
    };
    if (!rows.length) { para(empty, { color: SOFT }); return; }
    const first = Math.max(...cols.map((c, i) => Math.min(height(c.get(rows[0]), c.f || 'sans', 8, xs[i][1] - 8), 260)));
    room(first + 35); header();
    for (const r of rows) {
      const cells = cols.map((c) => String(c.get(r) ?? ''));
      // One very long note must not run off the page.
      const cut = cells.map((v, i) => { let s = v; while (s.length > 40 && height(s, 'sans', 8, xs[i][1] - 8) > 260) s = `${s.slice(0, Math.floor(s.length * 0.85)).trimEnd()}…`; return s; });
      const h = Math.max(...cut.map((v, i) => height(v, cols[i].f || 'sans', 8, xs[i][1] - 8))) + 9;
      if (at.y + h > BOTTOM) { doc.addPage(); at.y = 54; header(); }
      cut.forEach((v, i) => write(v, xs[i][0] + 4, at.y + 4.5, { f: cols[i].f, size: 8, width: xs[i][1] - 8, align: cols[i].align, color: cols[i].color ? cols[i].color(r) : INK }));
      at.y += h;
      doc.moveTo(L, at.y).lineTo(L + W, at.y).lineWidth(0.5).strokeColor(LINE).stroke();
    }
    at.y += 12;
  };

  const finish = (footer) => {
    put();
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      write(footer, L, PAGE_H - 42, { size: 7.5, color: SOFT, width: W - 80 });
      write(`Page ${i + 1} of ${range.count}`, L + W - 80, PAGE_H - 42, { size: 7.5, color: SOFT, width: 80, align: 'right' });
      if (PDF_IS_SIGNED.on) write('This file is signed. Halvor\'s file check shows whether anything in it was changed.', L, PAGE_H - 20, { size: 6.5, color: SOFT });
    }
    doc.end();
    return done;
  };
  return { doc, at, height, write, room, para, h2, table, finish };
}

/** A name as it was typed, with the account it was typed from. The account cannot be typed. */
const signed = (name, account) => `${name}\n${account ? `Sign-in: ${account}` : 'Sign-in not recorded'}`;

module.exports = { printable, PDF_IS_SIGNED, openPdf, day, signed, INK, SOFT, WASH, BLOOD, BAD, L, W };
