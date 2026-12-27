'use strict';
// lib/routes/modelHandover.js — the end of an engagement. Mounted by modelInventory.js.
//
//   GET    /handover                   the last copy, whether it is still up to date, and past deletions
//   POST   /handover/copy              everything in one zip file (Admin)
//   POST   /handover/erase             delete it all; needs a copy made after the last change (Admin)
//   GET    /handover/erasures/:id/pdf  the record of a deletion

const fs = require('fs/promises');
const { CHECKER } = require('./modelSigned');
const V = require('../domain/modelInventory/validate');
const H = require('../domain/modelInventory/handover');
const logic = require('../domain/modelInventory/logic');
const { reviewSlides } = require('../domain/modelInventory/reviewSlides');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PDFS = 300;
const PROOF = `id, company, erased_by, elsewhere, counts, copy_sha256, to_char(copy_on, 'YYYY-MM-DD') AS copy_on, seal, account_email, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS at`;

function addHandoverRoutes(router, { pool, uid, email, safely, tx, signed, stamp, sign, Refused, sealOf, twoPeople, inventoryFile, boardPdf, evidencePdf, validationPdf, reviewFiles }) {
  const nameOf = async (db, userId) => { const u = (await db.query(`SELECT business_name, email FROM users WHERE id = $1`, [userId])).rows[0]; return String(u?.business_name || u?.email || '').trim(); };
  const lastCopy = async (db, userId) => (await db.query(`SELECT id::text, detail, account_email, created_at, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on FROM mi_events WHERE user_id = $1 AND kind = 'handover' ORDER BY mi_events.id DESC LIMIT 1`, [userId])).rows[0] || null;
  /** Nothing was written after this copy: it is the last line of the history, and the record is the same. */
  const upToDate = async (db, userId, copy) => {
    if (!copy) return false;
    const last = (await db.query(`SELECT line_table, line_id FROM mi_ledger WHERE user_id = $1 ORDER BY seq DESC LIMIT 1`, [userId])).rows[0];
    return last?.line_table === 'mi_events' && last.line_id === copy.id && H.digest(await H.readAll(db, userId)) === copy.detail.digest;
  };
  // Signed, and not written down: after a deletion nothing more is kept.
  const pdf = async (req, res, buf, name) => { res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"` }); res.send(await stamp(req, buf, 'Record of a deletion', name)); };

  router.get('/handover', safely(async (req, res) => {
    const userId = uid(req), copy = await lastCopy(pool, userId);
    const past = await pool.query(`SELECT ${PROOF} FROM mi_erasures WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [userId]);
    res.json({
      company: await nameOf(pool, userId), two_people: await twoPeople(pool, userId),
      copy: copy && { at: copy.created_at, by: copy.account_email, mine: copy.account_email === email(req), sha256: copy.detail.sha256, current: await upToDate(pool, userId, copy) },
      erasures: past.rows.map(({ id, company, erased_by: by, at }) => ({ id, company, by, at })),
    });
  }));

  router.post('/handover/copy', safely(async (req, res) => {
    const userId = uid(req), today = logic.todayIST(), company = await nameOf(pool, userId);
    const before = H.digest(await H.readAll(pool, userId));
    const files = [['', 'Model inventory', 'xlsx', await inventoryFile(req)], ['', 'Board report', 'pdf', await stamp(req, await boardPdf(req), 'Board report', 'Board report.pdf')], ['', 'RBI evidence report', 'pdf', await stamp(req, await evidencePdf(req), 'RBI evidence report', 'RBI evidence report.pdf')]];
    for (const r of (await pool.query(`SELECT id FROM mi_reviews WHERE user_id = $1 ORDER BY created_at`, [userId])).rows) {
      const f = await reviewFiles(req, r.id), name = `${f.snapshot.company} ${f.snapshot.on}${f.final ? '' : ' draft'}`;
      files.push(['Reviews', `${name} report`, 'pdf', await stamp(req, f.report, 'Report of the review', `${name} report.pdf`)], ['Reviews', `${name} slides`, 'pptx', reviewSlides({ snapshot: f.snapshot, final: f.final, demo: !!req.mi.demo })]);
    }
    const done = (await pool.query(`SELECT id, count(*) OVER ()::int AS n FROM mi_validations WHERE user_id = $1 ORDER BY finished_on DESC, id LIMIT ${MAX_PDFS}`, [userId])).rows;
    for (const v of done) { const f = await validationPdf(req, v.id); files.push(['Validation reports', `${f.model.model_ref} ${f.validation.finished_on}`, 'pdf', await stamp(req, f.pdf, 'Validation report', `${f.model.model_ref} ${f.validation.finished_on}.pdf`)]); }
    files.push(['', 'Check a file, open in a browser', 'html', await fs.readFile(CHECKER)]);
    const proofs = await pool.query(`SELECT p.file_name, p.about, p.gap_key, m.model_ref, f.bytes FROM mi_proof_files f JOIN mi_proofs p ON p.id = f.proof_id AND p.user_id = f.user_id LEFT JOIN mi_models m ON m.id = p.model_id AND m.user_id = p.user_id WHERE f.user_id = $1 ORDER BY p.created_at, p.id`, [userId]);
    for (const f of proofs.rows) { const cut = f.file_name.lastIndexOf('.'); files.push(['Proof files', `${f.model_ref || 'Company'} ${f.gap_key || f.about} ${f.file_name.slice(0, cut)}`, f.file_name.slice(cut + 1).toLowerCase(), f.bytes]); }
    const out = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const all = await H.readAll(db, userId), now = H.digest(all);
      if (now !== before) throw new Refused(409, 'Someone changed the inventory while the copy was being made. Make it again.', { code: 'STATE_CHANGED' });
      return signed(req, { db, kind: 'handover', what: 'Copy of everything', file: `model-inventory-copy-${today}.zip`, type: 'application/zip', detail: { digest: now, files: files.length }, bytes: await H.handoverZip({ sign: (sums) => sign(req, sums, 'Fingerprints of the copy', 'SHA256SUMS.txt'), company, today, all, files, pdfs: { shown: done.length, total: done[0]?.n || 0 } }) });
    });
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="model-inventory-copy-${today}.zip"` });
    res.send(out);
  }));

  router.post('/handover/erase', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    if (req.mi.demo) throw new Refused(409, 'This is the made-up lender. Leave the demo and it is deleted.', { code: 'DEMO' });
    const by = V.text(b.erased_by, 'Your name', 200, { required: true }), elsewhere = V.text(b.elsewhere, 'Copies outside Halvor', 2000, { long: true });
    if (by.error || elsewhere.error) throw new Refused(400, by.error || elsewhere.error, { field: by.error ? 'erased_by' : 'elsewhere' });
    const proof = await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      // Every table points at this row, so nothing can be added for this account until we are done.
      await db.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);
      const company = await nameOf(db, userId);
      if (String(b.confirm || '').trim().toLowerCase() !== company.toLowerCase()) throw new Refused(400, `Type ${company} exactly to confirm.`, { field: 'confirm' });
      const copy = await lastCopy(db, userId);
      if (!await upToDate(db, userId, copy)) throw new Refused(409, copy ? 'Something changed after the last copy. Download a new copy first.' : 'Download a copy of everything first.', { code: 'COPY_FIRST' });
      if (await twoPeople(db, userId) && copy.account_email === email(req)) throw new Refused(403, 'A second person must approve here. Someone else with Admin rights has to delete it.', { code: 'SECOND_PERSON' });
      if ((await db.query(`SELECT 1 FROM mi_gateways WHERE user_id = $1 LIMIT 1`, [userId])).rowCount) throw new Refused(409, 'Some models still send their calls through Halvor, and those calls would fail. Stop the routing on each model first.', { code: 'ROUTED' });
      const seal = await sealOf(db, userId), counts = {};
      for (const [t] of H.TABLES) counts[t] = (await db.query(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [userId])).rows[0].n;
      for (const [t] of H.TABLES) await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
      for (const [t] of H.TABLES) if ((await db.query(`SELECT 1 FROM ${t} WHERE user_id = $1 LIMIT 1`, [userId])).rowCount) throw new Error(`Deletion left rows in ${t}`);
      return (await db.query(`INSERT INTO mi_erasures (user_id, company, erased_by, elsewhere, counts, copy_sha256, copy_on, seal, account_email) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${PROOF}`,
        [userId, company, by.value, elsewhere.value, JSON.stringify(counts), copy.detail.sha256, copy.on, JSON.stringify(seal), email(req)])).rows[0];
    });
    await pdf(req, res, await H.erasureRecord(proof), 'record-of-deletion.pdf');
  }));

  router.get('/handover/erasures/:id/pdf', safely(async (req, res) => {
    const r = UUID.test(req.params.id) && (await pool.query(`SELECT ${PROOF} FROM mi_erasures WHERE id = $1 AND user_id = $2`, [req.params.id, uid(req)])).rows[0];
    if (!r) throw new Refused(404, 'Record not found.');
    await pdf(req, res, await H.erasureRecord(r), 'record-of-deletion.pdf');
  }));
}

module.exports = { addHandoverRoutes };
