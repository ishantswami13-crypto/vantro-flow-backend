'use strict';
// lib/routes/modelSigned.js — every file Halvor hands out is signed here. Mounted by modelInventory.js.
//
//   POST   /trust/file                 is this file as Halvor made it, or as it was added?
//   GET    /trust/signatures/:id       the signature of a file that cannot hold it itself (Word, Excel, proof)
//   GET    /trust/key                  the key of this lender, to read out to somebody outside
//   GET    /trust/checker              one web page that checks a file with no account and no network
//
// What it cannot do is said on the screen as well: a signature shows a change, it
// does not stop one, and whoever holds the server and its secret can sign anything.

const fs = require('fs/promises');
const path = require('path');
const multer = require('multer');
const S = require('../domain/modelInventory/signing');
const { PDF_IS_SIGNED } = require('../domain/modelInventory/pdfKit');
const { todayIST } = require('../domain/modelInventory/logic');

const CHECKER = path.join(__dirname, '../domain/modelInventory/halvor-file-check.html');
const PDF = 'application/pdf';
const LATEST = 300; // signatures looked at in one record check

const lenderOf = async (db, userId) => (await db.query(`SELECT business_name FROM users WHERE id = $1`, [userId])).rows[0]?.business_name || 'Your company';
const daily = new Map(); // lender → the last day on which its history was signed

/**
 * Once a day the first line that is written also holds a signature over the
 * history so far. Rebuilding the fingerprints in the database does not rebuild
 * these. A failure here never stops somebody's work.
 */
async function withDaily(db, userId, detail, sealOf) {
  const today = todayIST();
  if (detail.signature || daily.get(userId) === today) return detail;
  try {
    const seal = await sealOf(db, userId);
    if (!seal) return detail;
    const signature = await S.sign(userId, Buffer.from(seal.hash), { lender: await lenderOf(db, userId), what: 'The history', file: null, seal });
    if (daily.size > 5000) daily.clear();
    daily.set(userId, today);
    return { ...detail, signature };
  } catch (err) { console.error('[signing] The history was not signed today:', err.message); return detail; }
}

/** The signatures on record, against the keys of this lender and the history. `db` is inside one snapshot. */
async function signaturesOf(db, userId) {
  const rows = (await db.query(`SELECT e.id::text, e.detail->'signature' AS signature, e.created_at, count(*) OVER ()::int AS n, min(e.created_at) OVER () AS since
    FROM mi_events e WHERE e.user_id = $1 AND e.detail ? 'signature' ORDER BY e.id DESC LIMIT ${LATEST}`, [userId])).rows;
  const { id: key } = await S.keysOf(userId), problems = [], others = new Set();
  const read = [];
  for (const r of rows) read.push({ r, says: await S.readSignature(r.signature) });
  const lines = read.map((x) => x.says?.seal?.line).filter(Number.isInteger);
  const now = new Map((await db.query(`SELECT seq::int AS seq, hash FROM mi_ledger WHERE user_id = $1 AND seq = ANY($2::int[])`, [userId, lines])).rows.map((x) => [x.seq, x.hash]));
  for (const { r, says } of read) {
    if (!says) problems.push({ problem: 'signature', line_table: 'mi_events', line_id: r.id, seq: null });
    else if (says.key !== key) others.add(says.key);
    else if (says.seal && now.get(says.seal.line) !== says.seal.hash) problems.push({ problem: 'rewritten', line_table: 'mi_ledger', line_id: says.signed_at, seq: says.seal.line });
  }
  // The settings in force hold the limits that every report is judged by, so they must be the ones that somebody saved.
  const drift = await db.query(`SELECT 1 FROM mi_settings s WHERE s.user_id = $1 AND s.settings IS DISTINCT FROM (SELECT e.detail->'after' FROM mi_events e WHERE e.user_id = $1 AND e.kind = 'settings' ORDER BY e.id DESC LIMIT 1)`, [userId]);
  if (drift.rowCount) problems.push({ problem: 'record', line_table: 'mi_settings', line_id: 'The settings in force are not the ones that were last saved', seq: null });
  // Only what this lender signed was compared. A line signed with another key proves nothing here, and is said apart.
  const own = read.filter((x) => x.says?.key === key).length;
  return { problems, signed: { key, count: rows[0]?.n || 0, compared: own, other: read.filter((x) => x.says && x.says.key !== key).length, since: rows[0]?.since || null, other_keys: [...others] } };
}

function addSignedRoutes(router, { pool, uid, safely, Refused, sealOf, event }) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: 1 } });

  /** A PDF that goes into another file, such as the copy of everything. */
  const sign = async (req, bytes, what, file) => S.sign(uid(req), bytes, { lender: await lenderOf(pool, uid(req)), what, file, seal: await sealOf(pool, uid(req)), demo: !!req.mi.demo });
  const stamp = async (req, bytes, what, file) => S.intoPdf(bytes, await sign(req, bytes, what, file));

  /** Signs a file, writes down that it was made, and sends it. `db` only inside a transaction. */
  const signed = async (req, { db = pool, kind, model = null, what, file, type, bytes, detail = {} }) => {
    const userId = uid(req), signature = await S.sign(userId, bytes, { lender: await lenderOf(db, userId), what, file, seal: await sealOf(db, userId), demo: !!req.mi.demo });
    const out = type === PDF ? S.intoPdf(bytes, signature) : bytes;
    await event(db, userId, req, kind, model, { ...detail, file, sha256: S.sha(out), signature });
    return out;
  };
  const hand = async (req, res, f) => {
    const out = await signed(req, f);
    res.set({ 'Content-Type': f.type, 'Content-Disposition': `attachment; filename="${f.file}"` });
    res.send(out);
  };

  router.post('/trust/file', upload.single('file'), safely(async (req, res) => {
    if (!req.file) throw new Refused(400, 'Choose a file.');
    const userId = uid(req), bytes = req.file.buffer, print = S.sha(bytes), { id: key } = await S.keysOf(userId);
    const event = (await pool.query(`SELECT id::text, kind, detail->>'file' AS file, detail->>'did' AS did, account_email, created_at, detail->'signature' AS signature FROM mi_events
      WHERE user_id = $1 AND detail->>'sha256' = $2 AND kind <> 'proof' OR user_id = $1 AND kind = 'proof' AND detail->>'did' = 'added' AND detail->>'sha256' = $2 ORDER BY id LIMIT 1`, [userId, print])).rows[0];
    let r = await S.checkFile(bytes);
    // A Word or Excel file, or a proof, holds nothing itself. Its signature is on record. (That of a PDF is in the PDF.)
    const beside = event?.signature && JSON.parse(event.signature.payload).sha256 === print ? event.signature : null;
    if (r.state === 'unsigned' && beside) r = await S.checkFile(bytes, beside);
    const line = r.says?.key === key && r.says.seal ? (await pool.query(`SELECT hash FROM mi_ledger WHERE user_id = $1 AND seq = $2`, [userId, r.says.seal.line])).rows[0]?.hash : undefined;
    res.json({
      sha256: print, state: r.state, says: r.says || null, key, ours: r.says ? r.says.key === key : null,
      history: r.says?.key === key && r.says.seal ? (line === r.says.seal.hash ? 'same' : 'rewritten') : null,
      known: event ? { id: event.id, proof: event.kind === 'proof', file: event.file, by: event.account_email, at: event.created_at, signature: !!beside } : null,
    });
  }));

  router.get('/trust/signatures/:id', safely(async (req, res) => {
    const r = /^\d{1,18}$/.test(req.params.id) && (await pool.query(`SELECT detail->'signature' AS signature, detail->>'file' AS file FROM mi_events WHERE id = $1 AND user_id = $2 AND detail ? 'signature' AND (detail->'signature'->>'payload')::jsonb->>'sha256' = detail->>'sha256'`, [req.params.id, uid(req)])).rows[0];
    if (!r) throw new Refused(404, 'There is no signature for this file.');
    res.set({ 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${(r.file || 'file').replace(/[^\w. -]+/g, '_')}.signature.json"` });
    res.send(JSON.stringify(r.signature, null, 1));
  }));

  router.get('/trust/key', safely(async (req, res) => { res.json({ key: (await S.keysOf(uid(req))).id }); }));

  router.get('/trust/checker', safely(async (_req, res) => {
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'attachment; filename="halvor-file-check.html"', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    res.send(await fs.readFile(CHECKER));
  }));

  PDF_IS_SIGNED.on = true;
  return { hand, signed, stamp, sign };
}

/** For a file somebody else made and added: it stays as it is, and its signature stands in the history. */
const signProof = async (db, req, userId, file, sealOf) => S.sign(userId, file.bytes, { lender: await lenderOf(db, userId), what: 'Proof file, as it was added', file: file.file_name, seal: await sealOf(db, userId), demo: !!req.mi.demo });

module.exports = { addSignedRoutes, withDaily, signaturesOf, signProof, CHECKER };
