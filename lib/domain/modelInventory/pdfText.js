'use strict';
// lib/domain/modelInventory/pdfText.js — writes a text that needs more than one
// font: a Tamil name beside a Hindi one, or an Urdu one inside an English
// sentence. Each script has a font of its own, so the text is cut into runs,
// wrapped here, and drawn run by run on one base line. The PDF library sets the
// letters of one Arabic word right, but puts several words down first to last
// from the left, so words and numbers are placed here.

// Each font holds one script and the Latin letters.
const SCRIPTS = [['Devanagari', 0x0900, 0x097F], ['Bengali', 0x0980, 0x09FF], ['Gurmukhi', 0x0A00, 0x0A7F], ['Gujarati', 0x0A80, 0x0AFF], ['Oriya', 0x0B00, 0x0B7F], ['Tamil', 0x0B80, 0x0BFF], ['Telugu', 0x0C00, 0x0C7F], ['Kannada', 0x0C80, 0x0CFF], ['Malayalam', 0x0D00, 0x0D7F], ['OlChiki', 0x1C50, 0x1C7F], ['MeeteiMayek', 0xABC0, 0xABFF]];
const ARABIC = 'Arabic', ARABIC_LETTER = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFC]/;
const NOT_PRINTED = /[^\n\u0020-\u024F\u0600-\u06FF\u0750-\u077F\u0900-\u0D7F\u1C50-\u1C7F\uABC0-\uABFF\u2010-\u2027\u2030-\u203A\u20AC\u20B9\u200C\u200D\u2190-\u2193\u2212\u2248\u2260\u2264\u2265\uFB50-\uFDFF\uFE70-\uFEFC]/gu;
/** Keeps what the fonts hold. Anything else becomes one "?" per letter, and is not printed as an empty box. */
const printable = (v) => String(v ?? '').replace(NOT_PRINTED, '?');
const needsRuns = (s) => /[\u0600-\u06FF\u0750-\u077F\u0900-\u0D7F\u1C50-\u1C7F\uABC0-\uABFF\u200C\u200D\u2190-\u2193\uFB50-\uFDFF\uFE70-\uFEFC]/.test(s);

/** The font of one letter. The danda, the joiners and the marks belong to the letters before them. */
function fontOf(ch, base, before) {
  const c = ch.codePointAt(0);
  if (c === 0x0964 || c === 0x0965) return before && before !== base && before !== ARABIC && before !== 'sans' ? before : 'Devanagari';
  if (c === 0x200C || c === 0x200D) return before || base;
  if (ARABIC_LETTER.test(ch)) return ARABIC;
  const s = SCRIPTS.find(([, a, z]) => c >= a && c <= z);
  if (s) return s[0];
  return c >= 0x2190 && c <= 0x2193 && base === 'serif' ? 'sans' : base;
}

/** [{ font, text }] of one word. */
function runs(word, base) {
  const out = [];
  for (const ch of word) { const last = out[out.length - 1], font = fontOf(ch, base, last?.font); if (last && last.font === font) last.text += ch; else out.push({ font, text: ch }); }
  return out;
}

const SPACES = /( +)/, DIGITS = '0-9\u0660-\u0669\u06F0-\u06F9', NUMBER = new RegExp(`^[${DIGITS}]+([.,:/\u066B\u066C-][${DIGITS}]+)*[%\u066A]?$`);
/** Arabic letters, with no letter of another script: such a word is read from the right. */
const fromRight = (w) => ARABIC_LETTER.test(w) && [...w].every((c) => ARABIC_LETTER.test(c) || !/[\p{L}\p{M}]/u.test(c));

/** The words of a line. Arabic words next to each other stay one piece, with the numbers between them, because they are read from the right. */
function pieces(line) {
  const out = [], blank = (x) => x !== undefined && !/\S/.test(x);
  for (const w of line.split(SPACES).filter((x) => x !== '')) {
    const n = out.length;
    if (fromRight(w) && blank(out[n - 1]) && n > 1 && fromRight(out[n - 2])) { const gap = out.pop(); out[n - 2] += gap + w; }
    else if (fromRight(w)) {
      // Numbers and marks between two such words, as in a range, are read in the same direction.
      let k = n - 1;
      while (k >= 0 && !/[\p{L}\p{M}]/u.test(out[k])) k--;
      if (k >= 0 && k < n - 1 && fromRight(out[k]) && blank(out[n - 1])) { const rest = out.splice(k + 1).join(''); out[k] += rest + w; } else out.push(w);
    }
    else out.push(w);
  }
  return out;
}

const TURNED = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '\u00AB': '\u00BB', '\u00BB': '\u00AB' };
/**
 * The runs of a piece from left to right, as they stand on the paper. Words that
 * are read from the right go down last word first; numbers keep their own order,
 * digit by digit, because the font would turn them round too. Marks at the two
 * ends belong to the line, which runs from the left.
 */
function inPlace(piece, base) {
  if (!fromRight(piece.replace(/ /g, ''))) return runs(piece, base);
  const [, first, middle, last] = /^([^\p{L}\p{M}\p{N}]*)([\s\S]*?)([^\p{L}\p{M}\p{N}\u06D4\u061F\u060C\u061B]*)$/u.exec(piece);
  const parts = middle.match(new RegExp(`[${DIGITS}]+(?:[.,:/\u066B\u066C-][${DIGITS}]+)*[%\u066A]?| +|[^${DIGITS} ]+`, 'g')) || [];
  const turned = parts.reverse().flatMap((t) => (NUMBER.test(t) ? [...t].map((c) => runs(c, base)[0])
    : runs(t, base).reverse().map((r) => (r.font === ARABIC ? r : { ...r, text: [...r.text].reverse().map((c) => TURNED[c] || c).join('') }))));
  return [...runs(first, base), ...turned, ...runs(last, base)];
}

/** Lines of runs, each no wider than `width`: [{ parts: [{ font, text, w }], w }]. */
function layout(doc, s, base, size, width) {
  const wide = (font, text) => doc.font(font).fontSize(size).widthOfString(text), lines = [];
  for (const own of s.split('\n')) {
    let parts = [], w = 0;
    const next = () => { while (parts.length && !/\S/.test(parts[parts.length - 1].text)) w -= parts.pop().w; lines.push({ parts, w }); parts = []; w = 0; };
    const add = (r) => { const last = parts[parts.length - 1]; if (last && last.font === r.font && r.font === base) { last.text += r.text; last.w += r.w; } else parts.push(r); w += r.w; };
    for (const piece of pieces(own)) {
      if (!/\S/.test(piece)) { if (parts.length) add({ font: base, text: piece, w: wide(base, piece) }); continue; }
      const set = (t) => { const rs = inPlace(t, base).map((r) => ({ ...r, w: wide(r.font, r.text) })); return { rs, all: rs.reduce((a, r) => a + r.w, 0) }; };
      let { rs, all } = set(piece);
      // Words read from the right are broken between two words, and each line is turned by itself.
      if (w + all > width && fromRight(piece.replace(/ /g, '')) && /\S +\S/.test(piece)) {
        let left = piece.split(SPACES);
        while (left.length) {
          let n = left.length;
          while (n > 1 && w + set(left.slice(0, n).join('').trimEnd()).all > width) n -= 2;
          const some = set(left.slice(0, n).join(''));
          if (n === 1 && w + some.all > width && parts.length) { next(); continue; }
          if (some.all > width) break;
          some.rs.forEach(add); left = left.slice(n + 1);
          if (left.length) next();
        }
        if (!left.length) continue;
        ({ rs, all } = set(left.join('')));
      }
      if (w + all > width && parts.length) next();
      if (all <= width) { rs.forEach(add); continue; }
      // One word wider than its column is cut where it fits.
      for (const r of rs) {
        let rest = [...r.text];
        while (rest.length) {
          let n = rest.length;
          while (n > 1 && w + wide(r.font, rest.slice(0, n).join('')) > width) n--;
          const text = rest.slice(0, n).join('');
          add({ font: r.font, text, w: wide(r.font, text) });
          rest = rest.slice(n);
          if (rest.length) next();
        }
      }
    }
    next();
  }
  return lines;
}

/** How far the letters reach above the base line, and how high one line is, over the fonts used. */
function measure(doc, lines, base, size) {
  const fonts = new Set([base, ...lines.flatMap((l) => l.parts.map((p) => p.font))]);
  let up = 0, down = 0;
  for (const f of fonts) { doc.font(f).fontSize(size); const font = doc._font; up = Math.max(up, (font.ascender / 1000) * size); down = Math.max(down, (-font.descender / 1000) * size); }
  // Some of these fonts leave far more room above a letter than any letter needs.
  return { up: Math.min(up, size * 1.15), high: Math.min(up, size * 1.15) + Math.min(down, size * 0.5) };
}

const GAP = 1.5;
function heightOf(doc, s, base, size, width) {
  const lines = layout(doc, s, base, size, width);
  return lines.length * (measure(doc, lines, base, size).high + GAP);
}
function draw(doc, s, x, y, { base, size, color, width, align }) {
  const lines = layout(doc, s, base, size, width), { up, high } = measure(doc, lines, base, size);
  lines.forEach((l, i) => {
    let at = x + (align === 'right' ? width - l.w : align === 'center' ? (width - l.w) / 2 : 0);
    for (const p of l.parts) { doc.font(p.font).fontSize(size).fillColor(color).text(p.text, at, y + i * (high + GAP) + up, { lineBreak: false, baseline: 'alphabetic' }); at += p.w; }
  });
}

module.exports = { SCRIPTS: [...SCRIPTS.map((x) => x[0]), ARABIC], printable, needsRuns, runs, pieces, inPlace, heightOf, draw };
