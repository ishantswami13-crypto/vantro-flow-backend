'use strict';
// lib/routes/retrieval.js — record search (RAG) over HTTP.
//
//   GET    /status                  what is indexed, how fresh, word or word+meaning search
//   POST   /reindex                 rebuild changed records now
//   GET    /search?q=&types=&limit= passages from this workspace's records, with sources
//   GET    /documents               documents people added
//   POST   /documents               add one: JSON {title, content} or a .txt/.md/.csv/.json upload (field "file")
//   GET    /documents/:id           read one back, passage by passage
//   DELETE /documents/:id           remove one
//
// Mounted from server.js at /api/retrieval with authMiddleware. The tenant is
// always the verified JWT user; nothing here reads a user id from the request.
// Read-only over business records: indexing derives search rows and never
// changes an invoice, customer, decision or anything else.

const express = require('express');
const multer = require('multer');
const { safeLog } = require('../observability/logger');
const rag = require('../domain/retrieval');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
const TEXT_TYPES = /\.(txt|md|markdown|csv|tsv|json|log)$/i;
const REINDEX_COOLDOWN_MS = 20 * 1000;

function uid(req) {
  return req.user?.userId || req.user?.id || null;
}

function sendError(res, req, err) {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Upload a file under 2 MB, or paste the text.' });
  if (err && err.status && err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
  if (err && (err.code === '42P01' || err.code === '42703')) return res.status(503).json({ error: 'Record search is not set up on this database yet (migration 096).' });
  safeLog('error', '[retrieval] request failed', { path: req.path, requestId: req.requestId, error: err && err.message });
  return res.status(500).json({ error: 'Something went wrong on our side. Nothing was changed.', requestId: req.requestId || null });
}

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { sendError(res, req, err); }
};

function retrievalRouter({ pool, authMiddleware }) {
  const router = express.Router();
  router.use(authMiddleware);

  router.get('/status', wrap(async (req, res) => {
    res.json(await rag.indexStatus(pool, uid(req)));
  }));

  router.post('/reindex', wrap(async (req, res) => {
    const userId = uid(req);
    const st = await pool.query('SELECT last_synced_at FROM retrieval_index_state WHERE user_id = $1', [userId]);
    const last = st.rows[0]?.last_synced_at ? new Date(st.rows[0].last_synced_at).getTime() : 0;
    let sync = { synced: false, reason: 'Indexed moments ago; nothing to redo yet.' };
    if (!last || Date.now() - last > REINDEX_COOLDOWN_MS) sync = await rag.syncTenant(pool, userId);
    const embedded = sync.synced ? await rag.embedPending(pool, userId, { limit: 512 }) : 0;
    res.json({ ...sync, embedded, status: await rag.indexStatus(pool, userId) });
  }));

  router.get('/search', wrap(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    if (!q.trim()) return res.status(400).json({ error: 'Type what you are looking for.' });
    const types = typeof req.query.types === 'string' && req.query.types ? req.query.types.split(',').map((t) => t.trim()) : null;
    res.json(await rag.retrieve(pool, uid(req), q.slice(0, 500), { limit: req.query.limit || 10, types }));
  }));

  router.get('/documents', wrap(async (req, res) => {
    res.json({ documents: await rag.listDocuments(pool, uid(req)) });
  }));

  router.post('/documents', upload.single('file'), wrap(async (req, res) => {
    let title = req.body?.title;
    let content = req.body?.content;
    let sourceName = typeof req.body?.sourceName === 'string' ? req.body.sourceName.slice(0, 200) : null;
    if (sourceName && !TEXT_TYPES.test(sourceName)) return res.status(415).json({ error: 'Upload a text file (.txt, .md, .csv or .json), or paste the text.' });
    if (req.file) {
      if (!TEXT_TYPES.test(req.file.originalname || '')) return res.status(415).json({ error: 'Upload a text file (.txt, .md, .csv or .json), or paste the text.' });
      sourceName = String(req.file.originalname).slice(0, 200);
      content = req.file.buffer.toString('utf8');
      if (!title) title = sourceName.replace(/\.[a-z]+$/i, '');
    }
    if (typeof content !== 'string') return res.status(400).json({ error: 'Paste the text, or upload a text file.' });
    const doc = await rag.addDocument(pool, uid(req), { title, content, sourceName }, { actorId: uid(req) });
    res.status(201).json({
      document: doc,
      note: doc.quarantined
        ? 'Saved, but held back: parts of the text read like instructions to an AI, so agents and Ask Starlane will never see it. If that is a mistake, delete it and add a copy without those lines.'
        : 'Saved. Agents and Ask Starlane can now find it and will cite it.',
    });
  }));

  router.get('/documents/:id', wrap(async (req, res) => {
    res.json({ document: await rag.readDocument(pool, uid(req), req.params.id) });
  }));

  router.delete('/documents/:id', wrap(async (req, res) => {
    res.json(await rag.deleteDocument(pool, uid(req), req.params.id));
  }));

  return router;
}

module.exports = { retrievalRouter };
