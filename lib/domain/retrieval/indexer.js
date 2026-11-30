'use strict';
// Keeps one tenant's retrieval index in step with its records.
//
//   syncTenant(pool, userId)       rebuild changed documents, drop deleted ones
//   ensureFresh(pool, userId)      sync only when the index is older than maxAgeMs
//   embedPending(pool, userId)     embed passages that have no vector yet (flag-gated)
//   addDocument / listDocuments / deleteDocument   documents a person adds
//   indexStatus(pool, userId)      what is indexed, how fresh, which search mode
//
// A document is rewritten only when its text hash changed, so a sync of an
// unchanged workspace writes nothing. One sync per tenant at a time: a second
// caller does not wait, it searches the index as it stands.

const crypto = require('crypto');
const { chunkText } = require('./chunk');
const { LOADERS, SOURCE_TYPES, TYPE_LABEL } = require('./sources');
const embeddings = require('./embeddings');
const { detectPromptInjection } = require('../../services/orchestrator/promptGuard.service');

const MANAGED = Object.keys(LOADERS); // rebuilt from records; 'document' is never pruned
const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;
const MAX_DOCUMENT_CHARS = 200000;

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const httpError = (status, message) => Object.assign(new Error(message), { status });

function screen(text) {
  const g = detectPromptInjection(text);
  return { quarantined: !!(g.isSuspicious || g.hardBlock), safety: { flags: g.flags, score: g.score, hardBlock: !!g.hardBlock } };
}

async function writeDocument(client, userId, type, doc, { createdBy = null } = {}) {
  const body = String(doc.body || '');
  const hash = sha(`${doc.title}\n${body}`);
  const { quarantined, safety } = screen(`${doc.title}\n${body}`);
  const up = await client.query(
    `INSERT INTO retrieval_documents (user_id, source_type, source_id, title, link, content_sha256, metadata, safety, quarantined, byte_size, created_by, indexed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
     ON CONFLICT (user_id, source_type, source_id) DO UPDATE SET
       title = EXCLUDED.title, link = EXCLUDED.link, content_sha256 = EXCLUDED.content_sha256, metadata = EXCLUDED.metadata,
       safety = EXCLUDED.safety, quarantined = EXCLUDED.quarantined, byte_size = EXCLUDED.byte_size, indexed_at = NOW()
     RETURNING id`,
    [userId, type, String(doc.sourceId), String(doc.title).slice(0, 300), doc.link || null, hash, JSON.stringify(doc.metadata || {}),
      JSON.stringify(safety), quarantined, Buffer.byteLength(body), createdBy]
  );
  const id = up.rows[0].id;
  await client.query('DELETE FROM retrieval_chunks WHERE document_id = $1', [id]);
  const passages = chunkText(body, { heading: doc.title });
  for (let i = 0; i < passages.length; i += 1) {
    await client.query('INSERT INTO retrieval_chunks (user_id, document_id, ordinal, content) VALUES ($1,$2,$3,$4)', [userId, id, i, passages[i]]);
  }
  return { id, chunks: passages.length, quarantined };
}

/** Rebuild what changed. Returns { synced, changes } or { synced:false, reason } when another sync holds the lock. */
async function syncTenant(pool, userId) {
  if (!userId) throw new Error('syncTenant: userId required');
  const started = Date.now();
  // Read the sources outside the write transaction (plain reads, tenant-scoped).
  const loaded = {};
  for (const type of MANAGED) loaded[type] = await LOADERS[type](pool, userId);

  const client = await pool.connect();
  const changes = { added: 0, updated: 0, removed: 0, unchanged: 0, quarantined: 0, byType: {} };
  try {
    await client.query('BEGIN');
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('retrieval:sync'), hashtext($1::text)) AS ok", [userId]);
    if (!lock.rows[0].ok) { await client.query('ROLLBACK'); return { synced: false, reason: 'A sync for this workspace is already running.' }; }
    const existing = new Map();
    const ex = await client.query('SELECT id, source_type, source_id, content_sha256 FROM retrieval_documents WHERE user_id = $1 AND source_type = ANY($2::text[])', [userId, MANAGED]);
    for (const r of ex.rows) existing.set(`${r.source_type}:${r.source_id}`, r);

    for (const type of MANAGED) {
      const { ok, docs } = loaded[type];
      const t = (changes.byType[type] = { documents: docs.length, written: 0, removed: 0, readable: ok });
      if (!ok) continue;
      const seen = new Set();
      for (const doc of docs) {
        const key = `${type}:${doc.sourceId}`;
        seen.add(key);
        const prev = existing.get(key);
        const hash = sha(`${doc.title}\n${doc.body || ''}`);
        if (prev && prev.content_sha256 === hash) { changes.unchanged += 1; continue; }
        const w = await writeDocument(client, userId, type, doc);
        if (w.quarantined) changes.quarantined += 1;
        if (prev) changes.updated += 1; else changes.added += 1;
        t.written += 1;
      }
      const gone = [...existing.values()].filter((r) => r.source_type === type && !seen.has(`${type}:${r.source_id}`)).map((r) => r.id);
      if (gone.length) {
        await client.query('DELETE FROM retrieval_documents WHERE user_id = $1 AND id = ANY($2::uuid[])', [userId, gone]);
        changes.removed += gone.length;
        t.removed = gone.length;
      }
    }
    const ms = Date.now() - started;
    await client.query(
      `INSERT INTO retrieval_index_state (user_id, last_synced_at, last_duration_ms, last_changes, last_error, updated_at)
       VALUES ($1, NOW(), $2, $3, NULL, NOW())
       ON CONFLICT (user_id) DO UPDATE SET last_synced_at = NOW(), last_duration_ms = $2, last_changes = $3, last_error = NULL, updated_at = NOW()`,
      [userId, ms, JSON.stringify(changes)]
    );
    await client.query('COMMIT');
    return { synced: true, durationMs: ms, changes };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    await pool.query(
      `INSERT INTO retrieval_index_state (user_id, last_error, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (user_id) DO UPDATE SET last_error = $2, updated_at = NOW()`, [userId, String(err.message).slice(0, 500)]
    ).catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const embedding = new Set();
/** Embed passages of this tenant that have no vector from the current model. Returns how many were written. */
async function embedPending(pool, userId, { limit = 256, batch = 32, log = console } = {}) {
  const { embedder } = embeddings.current();
  if (!embedder || embedding.has(userId)) return 0;
  embedding.add(userId);
  let written = 0;
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.content FROM retrieval_chunks c JOIN retrieval_documents d ON d.id = c.document_id
        WHERE c.user_id = $1 AND d.quarantined = FALSE AND (c.embedding IS NULL OR c.embedding_model IS DISTINCT FROM $2)
        ORDER BY c.id LIMIT $3`, [userId, embedder.model, limit]);
    for (let i = 0; i < rows.length; i += batch) {
      const slice = rows.slice(i, i + batch);
      const t0 = Date.now();
      const { vectors, inputTokens } = await embeddings.embedAll(embedder, slice.map((r) => r.content));
      for (let j = 0; j < slice.length; j += 1) {
        await pool.query('UPDATE retrieval_chunks SET embedding = $3::real[], embedding_model = $4 WHERE id = $1 AND user_id = $2', [slice[j].id, userId, vectors[j], embedder.model]);
        written += 1;
      }
      await recordUsage(pool, userId, embedder, { inputTokens, latencyMs: Date.now() - t0, ok: true });
    }
  } catch (err) {
    await recordUsage(pool, userId, embedder, { ok: false, error: err.message });
    if (!['42P01', '42703'].includes(err.code)) log.warn?.('[retrieval] embedding paused:', err.message);
  } finally {
    embedding.delete(userId);
  }
  return written;
}

// Every embeddings call is recorded in ai_usage (purpose retrieval_embeddings)
// next to chat calls. input_tokens is what the provider reported; Gemini's
// batch endpoint reports none, so those rows carry 0 rather than a guess.
async function recordUsage(pool, userId, embedder, { inputTokens = null, latencyMs = null, ok, error = null }) {
  await pool.query(
    `INSERT INTO ai_usage (user_id, purpose, provider, model, input_tokens, output_tokens, latency_ms, ok, error)
     VALUES ($1,'retrieval_embeddings',$2,$3,$4,0,$5,$6,$7)`,
    [userId, embedder.provider || String(embedder.model).split('/')[0], embedder.model, Number.isFinite(inputTokens) ? inputTokens : 0, latencyMs, ok, error ? String(error).slice(0, 300) : null]
  ).catch(() => {});
}

/**
 * Sync when the index is older than maxAgeMs (or empty). Never throws: a
 * failed sync leaves the index as it was and the caller searches that.
 * Waits at most waitMs for the sync; past that, the sync finishes in the
 * background and the caller searches what is indexed now.
 */
async function ensureFresh(pool, userId, { maxAgeMs = DEFAULT_MAX_AGE_MS, waitMs = 4000, log = console } = {}) {
  try {
    const st = await pool.query('SELECT last_synced_at FROM retrieval_index_state WHERE user_id = $1', [userId]);
    const last = st.rows[0]?.last_synced_at ? new Date(st.rows[0].last_synced_at).getTime() : 0;
    if (last && Date.now() - last < maxAgeMs) return { fresh: true, synced: false };
    const job = syncTenant(pool, userId)
      .then((r) => { embedPending(pool, userId, { log }).catch(() => {}); return r; })
      .catch((err) => { log.warn?.('[retrieval] sync failed:', err.message); return { synced: false, error: err.message }; });
    const r = await Promise.race([job, new Promise((res) => setTimeout(() => res({ synced: false, pending: true }), waitMs).unref?.())]);
    return { fresh: !!r.synced, ...r };
  } catch (err) {
    if (err.code === '42P01') return { fresh: false, unavailable: true };
    return { fresh: false, error: err.message };
  }
}

// ── Documents a person adds ───────────────────────────────────────────

function cleanText(v, max) {
   
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

async function addDocument(pool, userId, { title, content, sourceName = null }, { actorId } = {}) {
  const t = cleanText(title || sourceName || '', 200);
  const body = cleanText(content, MAX_DOCUMENT_CHARS + 1);
  if (!t) throw httpError(400, 'Give the document a title.');
  if (body.length < 20) throw httpError(400, 'The document has no readable text. Paste the text, or upload a .txt, .md, .csv or .json file.');
  if (body.length > MAX_DOCUMENT_CHARS) throw httpError(413, `Keep a document under ${MAX_DOCUMENT_CHARS.toLocaleString('en-IN')} characters, or split it into parts.`);
  const sourceId = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const w = await writeDocument(client, userId, 'document', {
      sourceId, title: t, link: `/knowledge?doc=${sourceId}`, body,
      metadata: { sourceName: sourceName ? cleanText(sourceName, 200) : null, characters: body.length },
    }, { createdBy: actorId ? String(actorId) : null });
    await client.query('COMMIT');
    embedPending(pool, userId).catch(() => {});
    return { id: w.id, sourceId, title: t, chunks: w.chunks, quarantined: w.quarantined, characters: body.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function listDocuments(pool, userId) {
  const { rows } = await pool.query(
    `SELECT d.id, d.source_id, d.title, d.metadata, d.quarantined, d.safety, d.byte_size, d.indexed_at, d.created_by,
            COUNT(c.id)::int AS chunks, COUNT(c.embedding)::int AS embedded
       FROM retrieval_documents d LEFT JOIN retrieval_chunks c ON c.document_id = d.id
      WHERE d.user_id = $1 AND d.source_type = 'document'
      GROUP BY d.id ORDER BY d.indexed_at DESC LIMIT 500`, [userId]);
  return rows.map((d) => ({
    id: d.id, sourceId: d.source_id, title: d.title, sourceName: d.metadata?.sourceName || null,
    characters: d.metadata?.characters ?? d.byte_size, chunks: d.chunks, embedded: d.embedded,
    quarantined: d.quarantined, quarantineFlags: d.quarantined ? d.safety?.flags || [] : [], addedAt: d.indexed_at,
  }));
}

async function readDocument(pool, userId, sourceId) {
  const d = await pool.query(`SELECT id, source_id, title, metadata, quarantined, indexed_at FROM retrieval_documents WHERE user_id = $1 AND source_type = 'document' AND source_id = $2`, [userId, String(sourceId)]);
  if (!d.rows[0]) throw httpError(404, 'Document not found');
  const c = await pool.query('SELECT ordinal, content FROM retrieval_chunks WHERE document_id = $1 AND user_id = $2 ORDER BY ordinal', [d.rows[0].id, userId]);
  return { ...d.rows[0], passages: c.rows.map((r) => r.content) };
}

async function deleteDocument(pool, userId, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw httpError(404, 'Document not found');
  const r = await pool.query(`DELETE FROM retrieval_documents WHERE user_id = $1 AND source_type = 'document' AND (id = $2 OR source_id = $2::text) RETURNING id`, [userId, id]);
  if (!r.rows[0]) throw httpError(404, 'Document not found');
  return { deleted: true, id: r.rows[0].id };
}

async function indexStatus(pool, userId) {
  const { embedder, reason } = embeddings.current();
  const [state, byType] = await Promise.all([
    pool.query('SELECT last_synced_at, last_duration_ms, last_changes, last_error FROM retrieval_index_state WHERE user_id = $1', [userId]),
    pool.query(
      `SELECT d.source_type, COUNT(DISTINCT d.id)::int AS documents, COUNT(c.id)::int AS passages,
              COUNT(c.id) FILTER (WHERE c.embedding IS NOT NULL AND c.embedding_model = $2)::int AS embedded,
              COUNT(DISTINCT d.id) FILTER (WHERE d.quarantined)::int AS quarantined
         FROM retrieval_documents d LEFT JOIN retrieval_chunks c ON c.document_id = d.id
        WHERE d.user_id = $1 GROUP BY d.source_type`, [userId, embedder?.model || null]),
  ]);
  const types = Object.fromEntries(byType.rows.map((r) => [r.source_type, r]));
  const sum = (k) => byType.rows.reduce((n, r) => n + (r[k] || 0), 0);
  const s = state.rows[0] || {};
  return {
    mode: embedder ? 'hybrid' : 'keyword',
    modeNote: embedder ? `Word search plus meaning search (${embedder.model}).` : reason,
    embeddingModel: embedder?.model || null,
    lastSyncedAt: s.last_synced_at || null,
    lastDurationMs: s.last_duration_ms ?? null,
    lastChanges: s.last_changes || null,
    lastError: s.last_error || null,
    totals: { documents: sum('documents'), passages: sum('passages'), embedded: sum('embedded'), quarantined: sum('quarantined') },
    sources: SOURCE_TYPES.map((t) => ({
      type: t, label: TYPE_LABEL[t],
      documents: types[t]?.documents || 0, passages: types[t]?.passages || 0,
      embedded: types[t]?.embedded || 0, quarantined: types[t]?.quarantined || 0,
    })),
  };
}

module.exports = { syncTenant, ensureFresh, embedPending, addDocument, listDocuments, readDocument, deleteDocument, indexStatus, MAX_DOCUMENT_CHARS };
