'use strict';
// Splits text into passages for retrieval. Pure.
//
// Passages break on blank lines first, then on sentence ends, then on spaces,
// and carry a short overlap so a fact split across a boundary is still found.
// Every passage starts with the document's heading ("Customer: Sharma
// Traders") so a passage read on its own says what it is about, and so word
// search on a name finds every passage of that record.

const CHUNK_CHARS = 900;
const OVERLAP_CHARS = 120;
const MAX_CHUNKS = 40;

function cut(text, size) {
  if (text.length <= size) return [text, ''];
  const window = text.slice(0, size);
  let at = window.lastIndexOf('\n\n');
  if (at < size * 0.5) at = Math.max(window.lastIndexOf('. '), window.lastIndexOf('.\n'), window.lastIndexOf('? '), window.lastIndexOf('! '));
  if (at < size * 0.5) at = window.lastIndexOf(' ');
  if (at < size * 0.3) at = size - 1;
  return [text.slice(0, at + 1).trim(), text.slice(at + 1)];
}

/**
 * @param {string} body
 * @param {{ heading?: string, size?: number, overlap?: number, max?: number }} [opts]
 * @returns {string[]}
 */
function chunkText(body, { heading = '', size = CHUNK_CHARS, overlap = OVERLAP_CHARS, max = MAX_CHUNKS } = {}) {
   
  const text = String(body || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const head = String(heading || '').trim();
  if (!text) return head ? [head] : [];
  const room = Math.max(200, size - head.length - 1);
  const out = [];
  let rest = text;
  while (rest && out.length < max) {
    const [piece, after] = cut(rest, room);
    if (piece) out.push(head ? `${head}\n${piece}` : piece);
    if (!after.trim()) break;
    // Overlap: start the next passage a little before the cut, on a word.
    const tail = piece.slice(-overlap);
    const sp = tail.indexOf(' ');
    rest = (sp >= 0 ? tail.slice(sp + 1) : '') + ' ' + after.trimStart();
    rest = rest.trim();
  }
  return out;
}

module.exports = { chunkText, CHUNK_CHARS, MAX_CHUNKS };
