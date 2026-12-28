'use strict';
// lib/domain/modelInventory/documentText.js — the words of a PDF, Word or text
// file, read on this server. Nothing is sent anywhere and the file is not kept.

const zlib = require('zlib');

const MAX_PAGES = 200, MAX_TEXT = 2_000_000, MAX_XML = 30 * 1024 * 1024;
const bad = (message) => Object.assign(new Error(message), { readable: true });

/** One named file out of a zip, or null. Stops at MAX_XML, so a tiny file cannot unpack into a huge one. */
function unzipOne(buf, name) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > buf.length) return null;
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0 && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; i--) {
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), n = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    if (buf.toString('utf8', at + 46, at + 46 + n) === name) {
      const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(from, from + size);
      return method === 0 ? data.subarray(0, MAX_XML) : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_XML }) : null;
    }
    at += 46 + n + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return null;
}

function docxText(buf) {
  let xml;
  try { xml = unzipOne(buf, 'word/document.xml'); } catch { xml = null; }
  if (!xml) throw bad('This Word file could not be read. Save it again as .docx or PDF.');
  return xml.toString('utf8').replace(/<w:(tab|br)\b[^>]*>/g, ' ').replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, ' ').replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, n) => (n < 0x110000 ? String.fromCodePoint(Number(n)) : '')).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

async function pdfText(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  try {
    const doc = await task.promise, out = [];
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
      const page = await doc.getPage(i);
      out.push((await page.getTextContent()).items.map((x) => (x.str || '') + (x.hasEOL ? '\n' : '')).join(''));
      page.cleanup();
    }
    return out.join('\n');
  } catch (err) {
    throw bad(err?.name === 'PasswordException' ? 'This PDF has a password. Remove it and try again.' : 'This PDF could not be read.');
  } finally { await task.destroy().catch(() => {}); }
}

/** The text of a file, tidied. Throws an Error a person can read. */
async function documentText(buf, name) {
  const type = (/\.(pdf|docx|txt|md)$/i.exec(name || '') || [])[1]?.toLowerCase();
  if (!type) throw bad('Choose a PDF, a Word file (.docx) or a text file.');
  const raw = type === 'pdf' ? await pdfText(buf) : type === 'docx' ? docxText(buf) : buf.toString('utf8');
  const text = raw.slice(0, MAX_TEXT).replace(/[\u0000-\u0009\u000B-\u001F\u00A0]/g, ' ').replace(/ {2,}/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 40) throw bad('No text was found in this file. It may be a scan.');
  return text;
}

module.exports = { unzipOne, documentText };
