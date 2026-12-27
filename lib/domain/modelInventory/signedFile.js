/* global atob, btoa */
'use strict';
// lib/domain/modelInventory/signedFile.js — the form of a signature, and how to
// check one. The server and the stand-alone check page (scripts/build-file-check.js)
// use this same file, so it needs no Node: the crypto is handed in.
//
// A signature is made of a short text (`payload`) that holds the SHA-256 of the
// file, and two signatures over that text: Ed25519, and ML-DSA-65 of the NIST
// standard FIPS 204, which is meant to hold against quantum computers. Both must
// be right, so a weakness found in one of them later is not enough to forge a file.
//
// In a PDF it stands after the last byte of the report as one more object, the
// way the PDF format adds things to a finished file. Any other file has its
// signature beside it.

const CONTEXT = 'halvor file signature v1';
const MARK = '/Type /HalvorSignature /Data (';
const utf8 = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder().decode(b);
const latin = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const b64 = (b) => btoa(latin(b));
const unb64 = (s) => bytesOf(atob(s));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Eight groups of four, short enough to read out on the phone. It stands for both keys. */
const keyId = (c, ed, pq) => hex(c.sha256(join(ed, pq))).slice(0, 32).toUpperCase().match(/.{4}/g).join('-');

/** What is added to the end of a PDF. Null for a PDF of another form than Halvor writes. */
function tail(pdf, sig) {
  const end = latin(pdf.subarray(Math.max(0, pdf.length - 2048)));
  const at = end.match(/startxref\s+(\d+)\s+%%EOF\s*$/), trailer = end.match(/trailer\s*<<([\s\S]*?)>>\s*startxref/);
  const size = Number(trailer?.[1].match(/\/Size (\d+)/)?.[1]), root = trailer?.[1].match(/\/Root \d+ \d+ R/)?.[0], info = trailer?.[1].match(/\/Info \d+ \d+ R/)?.[0], id = trailer?.[1].match(/\/ID \[[^\]]*\]/)?.[0];
  if (!at || !size || !root) return null;
  const object = `\n${size} 0 obj\n<< ${MARK}${b64(utf8(JSON.stringify(sig)))}) >>\nendobj\n`, xref = pdf.length + object.length;
  return bytesOf(`${object}xref\n${size} 1\n${String(pdf.length + 1).padStart(10, '0')} 00000 n \ntrailer\n<< /Size ${size + 1} ${[root, info, id].filter(Boolean).join(' ')} /Prev ${at[1]} >>\nstartxref\n${xref}\n%%EOF\n`);
}

/** A PDF with its signature in it, or null where it cannot hold one. */
const intoPdf = (pdf, sig) => { const t = tail(pdf, sig); return t && join(pdf, t); };

/** The last signature that stands in a PDF, or null. */
function outOfPdf(file) {
  const s = latin(file), at = s.lastIndexOf(MARK);
  if (at < 0) return null;
  try { return JSON.parse(text(unb64(s.slice(at + MARK.length, s.indexOf(')', at))))); } catch { return null; }
}

/** Whether the text was signed with the keys that are given, and what it says. */
function read(c, sig) {
  try {
    const p = JSON.parse(sig.payload), msg = utf8(sig.payload), ed = unb64(sig.keys.ed25519), pq = unb64(sig.keys.mldsa65);
    const ok = p.v === 1 && c.ed25519(unb64(sig.ed25519), join(utf8(CONTEXT), msg), ed) && c.mldsa65(unb64(sig.mldsa65), msg, pq, utf8(CONTEXT));
    return ok ? { ...p, key: keyId(c, ed, pq) } : null;
  } catch { return null; }
}

/**
 * Checks a file. `beside`: a signature from its own file, for a file that holds none.
 * → { state: 'same' | 'changed' | 'forged' | 'unsigned', says? }
 *   same     every byte is as it was signed
 *   changed  the signature is real, and the file is not the one that was signed
 *   forged   there is a signature, and it does not hold
 *   unsigned there is none. That is no proof of anything: a signature can be cut out.
 */
function check(c, file, beside = null) {
  const inside = beside ? null : outOfPdf(file), sig = beside || inside;
  if (!sig) return { state: 'unsigned' };
  const says = read(c, sig);
  if (!says) return { state: 'forged' };
  if (beside) return { state: hex(c.sha256(file)) === says.sha256 && file.length === says.bytes ? 'same' : 'changed', says };
  const body = file.subarray(0, says.bytes), rest = file.subarray(says.bytes), want = hex(c.sha256(body)) === says.sha256 && tail(body, sig);
  return { state: want && same(want, rest) ? 'same' : 'changed', says };
}

module.exports = { CONTEXT, utf8, b64, unb64, join, keyId, intoPdf, outOfPdf, read, check };
