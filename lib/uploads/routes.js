'use strict';
// Direct signed uploads (Aegis IV).
//
//   POST   /api/uploads                 { purpose, fileName, contentType, size, sha256 }
//            -> { id, upload: { method, url, headers }, expiresAt }
//   PUT    the signed URL (straight to storage, not through the web proxy)
//   POST   /api/uploads/:id/complete    quarantine checks, then the file is usable
//   GET    /api/uploads/:id             status
//   GET    /api/uploads/:id/download    owner only; short-lived link or the bytes
//   DELETE /api/uploads/:id
//   PUT    /api/uploads/blob/:id        local storage only: the signed upload target
//
// Controls: server-built tenant paths (tenants/<user>/quarantine|files/<id>),
// 10-minute upload authorization, per-purpose type and size limits (Excel
// off), owner checks on every call, quarantine + magic-byte + UTF-8/row-limit
// checks, SHA-256 and size verification, archives refused (nothing is ever
// decompressed), private downloads, per-tenant quota and rate, and cleanup of
// abandoned uploads (cleanupAbandoned, run on a schedule).

const crypto = require('crypto');
const express = require('express');
const objectStore = require('./objectStore');
const validate = require('./validate');

const TTL_SECONDS = 600;
const QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB of pending + ready files per business
const MAX_PENDING = 20;
const MAX_INTENTS_PER_HOUR = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASONS = {
  unknown_purpose: 'This kind of upload is not supported.',
  excel_disabled: 'Excel files are switched off while a spreadsheet-library security fix is pending. Save the sheet as CSV (UTF-8) and upload that.',
  type_not_allowed: 'This file type is not allowed here.',
  too_large: 'The file is larger than allowed for this upload.',
  quota: 'Your business has reached its file storage limit. Delete old uploads and try again.',
  rate: 'Too many uploads started in the last hour. Try again later.',
  pending: 'Too many uploads are still in progress. Finish or cancel them first.',
};

function cleanName(name) {
  // Display only; never part of a storage path.
  return String(name || 'file').replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 200) || 'file';
}

function uploadsRouter({ pool, authMiddleware, env = process.env, store: injected, log = console }) {
  const r = express.Router();
  let cached = injected || null;
  const store = () => { if (!cached) cached = objectStore.fromEnv(env); return cached; };
  const uid = (req) => req.user.userId || req.user.id;
  const fail = (res, status, code, message) => res.status(status).json({ error: message || REASONS[code] || 'The upload was refused.', code });
  const ttl = () => Math.min(Math.max(Number(env.UPLOAD_URL_TTL_SECONDS) || TTL_SECONDS, 60), 900);

  const owned = async (req, res) => {
    if (!UUID.test(req.params.id)) { fail(res, 404, 'not_found', 'Upload not found.'); return null; }
    const { rows } = await pool.query('SELECT * FROM upload_objects WHERE id = $1 AND user_id = $2', [req.params.id, uid(req)]);
    if (!rows[0]) { fail(res, 404, 'not_found', 'Upload not found.'); return null; }
    return rows[0];
  };
  const storageError = (res, err) => {
    if (err && err.code === 'UPLOAD_STORAGE_UNAVAILABLE') return res.status(503).json({ error: err.message, code: err.code });
    log.error?.('[uploads] failed', { code: err && err.code });
    return res.status(500).json({ error: 'The upload could not be processed.' });
  };

  // The signed upload target for local storage (capability URL, no session).
  r.put('/uploads/blob/:id', async (req, res) => {
    try {
      const s = store();
      if (s.kind !== 'local') return res.status(404).end();
      if (!UUID.test(req.params.id)) return res.status(404).end();
      const { rows } = await pool.query("SELECT * FROM upload_objects WHERE id = $1 AND status = 'pending' AND expires_at > NOW()", [req.params.id]);
      const row = rows[0];
      if (!row || !s.verifyUploadSignature({ id: row.id, objectPath: row.object_path, size: Number(row.declared_size), exp: req.query.exp, sig: req.query.sig })) return res.status(403).json({ error: 'This upload link is not valid or has expired.' });
      if (Number(req.headers['content-length'] || 0) > Number(row.declared_size)) return res.status(413).json({ error: REASONS.too_large });
      await s.writeStream(row.object_path, req, Number(row.declared_size));
      res.status(200).json({ ok: true });
    } catch (err) {
      if (err && err.code === 'TOO_LARGE') return res.status(413).json({ error: REASONS.too_large });
      storageError(res, err);
    }
  });

  r.post('/uploads', authMiddleware, async (req, res) => {
    try {
      const b = req.body || {};
      const purpose = String(b.purpose || '');
      const fileName = cleanName(b.fileName);
      const contentType = String(b.contentType || '').toLowerCase().slice(0, 100);
      const size = Number(b.size);
      const sha256 = String(b.sha256 || '').toLowerCase();
      const t = validate.allowedType(purpose, fileName, contentType);
      if (t.error) return fail(res, 400, t.error);
      if (!Number.isInteger(size) || size <= 0) return fail(res, 400, 'bad_size', 'The file size is missing.');
      if (size > t.maxBytes) return fail(res, 413, 'too_large');
      if (!/^[0-9a-f]{64}$/.test(sha256)) return fail(res, 400, 'bad_checksum', 'The file checksum is missing.');
      const userId = uid(req);
      const { rows: [use] } = await pool.query(
        `SELECT COALESCE(SUM(declared_size) FILTER (WHERE status IN ('pending','ready')), 0)::bigint AS bytes,
                COUNT(*) FILTER (WHERE status = 'pending' AND expires_at > NOW())::int AS pending,
                COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS recent
           FROM upload_objects WHERE user_id = $1`, [userId]);
      const quota = Number(env.UPLOAD_QUOTA_BYTES) > 0 ? Number(env.UPLOAD_QUOTA_BYTES) : QUOTA_BYTES;
      if (Number(use.bytes) + size > quota) return fail(res, 413, 'quota');
      if (use.pending >= MAX_PENDING) return fail(res, 429, 'pending');
      if (use.recent >= MAX_INTENTS_PER_HOUR) return fail(res, 429, 'rate');
      const s = store();
      const id = crypto.randomUUID();
      const objectPath = `tenants/${userId}/quarantine/${id}`;
      const expiresAt = new Date(Date.now() + ttl() * 1000);
      await pool.query(
        `INSERT INTO upload_objects (id, user_id, purpose, object_path, file_name, content_type, declared_size, declared_sha256, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, userId, purpose, objectPath, fileName, contentType, size, sha256, expiresAt]);
      const publicBase = (env.PUBLIC_API_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
      const upload = await s.createUploadUrl({ id, objectPath, size, expiresAt, publicBase });
      res.status(201).json({ id, upload, expiresAt: expiresAt.toISOString(), maxBytes: t.maxBytes });
    } catch (err) { storageError(res, err); }
  });

  r.post('/uploads/:id/complete', authMiddleware, async (req, res) => {
    try {
      const row = await owned(req, res); if (!row) return;
      if (row.status === 'ready') return res.json({ id: row.id, status: 'ready', detectedType: row.detected_type });
      if (row.status !== 'pending') return fail(res, 409, 'not_pending', 'This upload can no longer be completed.');
      if (new Date(row.expires_at) <= new Date()) return fail(res, 410, 'expired', 'The upload link expired. Start the upload again.');
      // Claim it so two completions cannot race.
      const claim = await pool.query("UPDATE upload_objects SET expires_at = NOW() + INTERVAL '2 minutes' WHERE id = $1 AND status = 'pending' AND expires_at > NOW() RETURNING id", [row.id]);
      if (!claim.rowCount) return fail(res, 409, 'not_pending', 'This upload can no longer be completed.');
      const s = store();
      const got = await s.read(row.object_path, Number(row.declared_size));
      const t = validate.allowedType(row.purpose, row.file_name, row.content_type);
      let verdict;
      if (!got) verdict = { ok: false, reason: 'not_uploaded' };
      else if (got.tooLarge) verdict = { ok: false, reason: 'size_mismatch' };
      else if (t.error) verdict = { ok: false, reason: t.error };
      else verdict = validate.inspect(got.buffer, { type: t.type, declaredSize: row.declared_size, declaredSha256: row.declared_sha256 });
      if (!verdict.ok) {
        if (verdict.reason === 'not_uploaded') {
          await pool.query('UPDATE upload_objects SET expires_at = $2 WHERE id = $1', [row.id, row.expires_at]);
          return fail(res, 409, 'not_uploaded', 'The file has not arrived yet. Upload it, then try again.');
        }
        await s.remove(row.object_path).catch(() => {});
        await pool.query("UPDATE upload_objects SET status = 'rejected', reject_reason = $2, completed_at = NOW() WHERE id = $1", [row.id, verdict.reason]);
        return fail(res, 422, verdict.reason, 'The file did not pass the safety checks and was deleted.');
      }
      const finalPath = `tenants/${row.user_id}/files/${row.id}`;
      await s.move(row.object_path, finalPath);
      await pool.query("UPDATE upload_objects SET status = 'ready', object_path = $2, detected_type = $3, completed_at = NOW() WHERE id = $1", [row.id, finalPath, verdict.detectedType]);
      res.json({ id: row.id, status: 'ready', detectedType: verdict.detectedType });
    } catch (err) { storageError(res, err); }
  });

  r.get('/uploads/:id', authMiddleware, async (req, res) => {
    try {
      const row = await owned(req, res); if (!row) return;
      res.json({ id: row.id, purpose: row.purpose, status: row.status, fileName: row.file_name, size: Number(row.declared_size), detectedType: row.detected_type, rejectReason: row.reject_reason, createdAt: row.created_at });
    } catch (err) { storageError(res, err); }
  });

  r.get('/uploads/:id/download', authMiddleware, async (req, res) => {
    try {
      const row = await owned(req, res); if (!row) return;
      if (row.status !== 'ready') return fail(res, 409, 'not_ready', 'This file is not available.');
      const s = store();
      const url = await s.downloadUrl(row.object_path, row.file_name);
      res.setHeader('Cache-Control', 'private, no-store');
      if (url) return res.json({ url, expiresIn: 60 });
      const got = await s.read(row.object_path, Number(row.declared_size));
      if (!got || got.tooLarge) return fail(res, 404, 'not_found', 'This file is not available.');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${row.file_name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`);
      res.end(got.buffer);
    } catch (err) { storageError(res, err); }
  });

  r.delete('/uploads/:id', authMiddleware, async (req, res) => {
    try {
      const row = await owned(req, res); if (!row) return;
      if (['deleted', 'expired', 'rejected'].includes(row.status)) return res.json({ id: row.id, status: row.status });
      await store().remove(row.object_path).catch(() => {});
      await pool.query("UPDATE upload_objects SET status = 'deleted', deleted_at = NOW() WHERE id = $1", [row.id]);
      res.json({ id: row.id, status: 'deleted' });
    } catch (err) { storageError(res, err); }
  });

  return r;
}

/** Lets an import route take { uploadId } instead of a multipart body. */
function fileFromUpload({ pool, env = process.env, store: injected, purpose = 'import' }) {
  let cached = injected || null;
  return async (req, res, next) => {
    try {
      if (req.file || !req.body || !req.body.uploadId) return next();
      const id = String(req.body.uploadId);
      if (!UUID.test(id)) return res.status(404).json({ error: 'Upload not found.' });
      const userId = req.user.userId || req.user.id;
      const { rows } = await pool.query("SELECT * FROM upload_objects WHERE id = $1 AND user_id = $2 AND purpose = $3 AND status = 'ready'", [id, userId, purpose]);
      const row = rows[0];
      if (!row) return res.status(404).json({ error: 'Upload not found or not ready.' });
      if (!cached) cached = objectStore.fromEnv(env);
      const got = await cached.read(row.object_path, Number(row.declared_size));
      if (!got || got.tooLarge || crypto.createHash('sha256').update(got.buffer).digest('hex') !== row.declared_sha256) {
        return res.status(409).json({ error: 'The stored file no longer matches what was checked. Upload it again.' });
      }
      req.file = { buffer: got.buffer, originalname: row.file_name, mimetype: row.content_type, size: got.size, uploadId: row.id };
      next();
    } catch (err) {
      if (err && err.code === 'UPLOAD_STORAGE_UNAVAILABLE') return res.status(503).json({ error: err.message, code: err.code });
      res.status(500).json({ error: 'The upload could not be read.' });
    }
  };
}

/** Deletes abandoned uploads (pending past expiry) and their objects. */
async function cleanupAbandoned({ pool, env = process.env, store: injected, limit = 500 }) {
  const s = injected || objectStore.fromEnv(env);
  const { rows } = await pool.query("SELECT id, object_path FROM upload_objects WHERE status = 'pending' AND expires_at < NOW() ORDER BY expires_at LIMIT $1", [limit]);
  let removed = 0;
  for (const row of rows) {
    await s.remove(row.object_path).catch(() => {});
    const u = await pool.query("UPDATE upload_objects SET status = 'expired', completed_at = NOW() WHERE id = $1 AND status = 'pending'", [row.id]);
    removed += u.rowCount;
  }
  return { expired: removed };
}

module.exports = { uploadsRouter, fileFromUpload, cleanupAbandoned, REASONS, TTL_SECONDS };
