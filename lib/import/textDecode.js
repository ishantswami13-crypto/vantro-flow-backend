'use strict';
// Decode an uploaded text file (CSV, TSV) to a string without guessing wrong.
//   - UTF-8 BOM: stripped
//   - UTF-16 LE/BE BOM (Excel "Unicode Text", some Tally exports): decoded
//   - valid UTF-8: used as is
//   - otherwise Windows-1252 (old Excel "CSV" on Windows), reported so the UI
//     can say which encoding was assumed
// It never throws on content; a non-Buffer input is a programming error.

function decodeTextUpload(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('decodeTextUpload expects a Buffer');
  const b = buffer;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: b.subarray(3).toString('utf8'), encoding: 'utf-8-bom' };
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le' };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), encoding: 'utf-16be' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' }; } catch { /* not UTF-8 */ }
  return { text: new TextDecoder('windows-1252').decode(b), encoding: 'windows-1252' };
}

const decodeText = (buffer) => decodeTextUpload(buffer).text;

module.exports = { decodeTextUpload, decodeText };
