'use strict';
// Decode an uploaded text file (CSV, TSV) to a string without guessing wrong.
//   - UTF-8 BOM: stripped
//   - UTF-16 LE/BE BOM (Excel "Unicode Text", some Tally exports): decoded
//   - valid UTF-8: used as is
//   - otherwise Windows-1252 (old Excel "CSV" on Windows), reported so the UI
//     can say which encoding was assumed
// It never throws on content; a non-Buffer input is a programming error.

// Windows-1252 differs from Latin-1 only in 0x80-0x9F. Decoded here with an
// explicit table: Node 20's TextDecoder('windows-1252') treats those bytes as
// Latin-1 control characters (so "€" from old Excel CSVs was silently lost).
const CP1252_HIGH = [0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0xfffd, 0x017d, 0xfffd,
  0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0xfffd, 0x017e, 0x0178];
function decodeWindows1252(b) {
  let out = '';
  for (let i = 0; i < b.length; i += 8192) {
    const chunk = b.subarray(i, i + 8192);
    out += String.fromCharCode(...Array.from(chunk, (x) => (x >= 0x80 && x <= 0x9f ? CP1252_HIGH[x - 0x80] : x)));
  }
  return out;
}
function decodeUtf16be(b) {
  const sw = Buffer.from(b.subarray(0, b.length - (b.length % 2)));
  sw.swap16();
  return sw.toString('utf16le');
}

function decodeTextUpload(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('decodeTextUpload expects a Buffer');
  const b = buffer;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: b.subarray(3).toString('utf8'), encoding: 'utf-8-bom' };
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { text: b.subarray(2, b.length - (b.length % 2)).toString('utf16le'), encoding: 'utf-16le' };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { text: decodeUtf16be(b.subarray(2)), encoding: 'utf-16be' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' }; } catch { /* not UTF-8 */ }
  return { text: decodeWindows1252(b), encoding: 'windows-1252' };
}

const decodeText = (buffer) => decodeTextUpload(buffer).text;

module.exports = { decodeTextUpload, decodeText };
