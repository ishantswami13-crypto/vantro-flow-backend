'use strict';
// Retrieval: the passages of this tenant's records that best answer a query,
// each with the record it came from.
//
// Two rankings, fused by reciprocal rank (k = 60):
//   words    tsvector match on any query word (prefix). Ranked by the summed
//            rarity (IDF, over this tenant's passages) of the query words a
//            passage contains, so a passage holding the rare words of the
//            question beats one that only repeats a common field label like
//            "bill" or "due"; then a title boost; then ts_rank_cd
//   meaning  dot product of unit embeddings, only when embeddings are on,
//            only against passages embedded by the same model
// Results are one per record (its best passage). Quarantined records are
// never returned. Every query is scoped by user_id.

const embeddings = require('./embeddings');
const { SOURCE_TYPES, TYPE_LABEL } = require('./sources');

const RRF_K = 60;
const CANDIDATES = 40;
const MIN_SIMILARITY = 0.25;
const WEAK_TAIL = 0.5; // see the words ranking below
// A party's summary answers "about Sharma" better than any one of its
// invoices, and what a person wrote or decided better than a ledger line,
// so these kinds get a small lift (about ten places in a 40-long list).
const TYPE_PRIOR = { customer: 1.15, supplier: 1.15, decision: 1.1, document: 1.1, knowledge: 1.1 };

// Words that say nothing about which record is meant (English + common Hinglish).
const STOP = new Set(('a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our please show tell than that the their them then there these they this to us was we were what when where which who whom why will with would you your ' +
  'about all also any anything get got give given know last many much need next now some still today ' +
  'owe owes owed ' +
  'kya kaun kitna kitne hai hain ka ki ke ko se me mein aur bhi tha thi kar karo batao bata do de mujhe hum ham ye yeh wo woh').split(' '));

/** Query words usable in a tsquery: letters and digits only, so the tsquery cannot be malformed. */
function queryTerms(q, max = 12) {
  const words = String(q || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const w of words) {
    if (w.length < 2 && !/\d/.test(w)) continue;
    if (STOP.has(w)) continue;
    if (!out.includes(w)) out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

function snippetOf(content, terms, max = 420) {
  const lines = String(content || '').split('\n');
  const head = (lines[0] || '').toLowerCase();
  const body = lines.slice(1).join('\n').trim() || lines[0] || '';
  const low = body.toLowerCase();
  // Centre on a word the title does not already show ("dispute", not "Rao").
  const telling = terms.filter((t) => !head.includes(t));
  let at = -1;
  for (const t of telling.length ? telling : terms) { const i = low.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (body.length <= max) return body;
  let start = 0;
  if (at > max / 2) {
    // Start at the line holding the match when it is close, else a little before the match on a word.
    const nl = body.lastIndexOf('\n', at);
    start = nl >= 0 && at - nl < max / 2 ? nl + 1 : Math.max(0, body.indexOf(' ', at - 120) + 1);
  }
  const cut = body.slice(start, start + max);
  return `${start > 0 ? '… ' : ''}${cut.trim()}${start + max < body.length ? ' …' : ''}`;
}

function fuse(lists) {
  const byChunk = new Map();
  for (const { name, rows } of lists) {
    rows.forEach((r, i) => {
      const prev = byChunk.get(r.chunk_id) || { ...r, score: 0, matchedBy: [] };
      // The words list is already ordered with TYPE_PRIOR in SQL; the
      // meaning list gets the same lift here.
      prev.score += (name === 'meaning' ? TYPE_PRIOR[r.source_type] || 1 : 1) / (RRF_K + i + 1);
      prev.matchedBy.push(name);
      if (r.similarity != null) prev.similarity = r.similarity;
      byChunk.set(r.chunk_id, prev);
    });
  }
  // One result per record: its best passage.
  const byDoc = new Map();
  for (const c of byChunk.values()) {
    const prev = byDoc.get(c.document_id);
    if (!prev || c.score > prev.score) byDoc.set(c.document_id, c);
  }
  return [...byDoc.values()].sort((a, b) => b.score - a.score);
}

/**
 * Top n, with no kind of record taking more than about half the places, so a
 * customer's summary is not pushed out by ten of its own invoices. Places a
 * capped kind cannot use go to the next best results of any kind.
 */
function diversify(ranked, n) {
  const cap = Math.max(2, Math.ceil(n / 2));
  const picked = [];
  const perType = {};
  const spill = [];
  for (const r of ranked) {
    if (picked.length >= n) break;
    if ((perType[r.source_type] || 0) < cap) { picked.push(r); perType[r.source_type] = (perType[r.source_type] || 0) + 1; } else spill.push(r);
  }
  for (const r of spill) { if (picked.length >= n) break; picked.push(r); }
  return picked.sort((a, b) => b.score - a.score);
}

/**
 * @param {import('pg').Pool} pool
 * @param {string} userId
 * @param {string} query
 * @param {{ limit?: number, types?: string[], excludeSourceIds?: string[], embedQuery?: boolean }} [opts]
 */
async function searchRecords(pool, userId, query, { limit = 8, types = null, exclude = [], embedQuery = true } = {}) {
  if (!userId) throw new Error('searchRecords: userId required');
  const q = String(query || '').trim().slice(0, 500);
  const n = Math.max(1, Math.min(25, Number(limit) || 8));
  const wanted = Array.isArray(types) && types.length ? types.filter((t) => SOURCE_TYPES.includes(t)) : SOURCE_TYPES;
  const { embedder, reason } = embeddings.current();
  const base = { query: q, mode: embedder ? 'hybrid' : 'keyword', note: embedder ? null : reason, results: [] };
  if (!q) return { ...base, note: 'Nothing to search for.' };
  const terms = queryTerms(q);
  const excludeKeys = (exclude || []).map((e) => `${e.type}:${e.id}`);

  const lists = [];
  if (terms.length) {
    const tsq = terms.map((t) => `${t}:*`).join(' | ');
    // How many of this tenant's passages hold each word: rare words weigh more.
    const df = await pool.query(
      `SELECT x.t, COUNT(c.id)::int AS df, (SELECT COUNT(*)::int FROM retrieval_chunks WHERE user_id = $1) AS n
         FROM unnest($2::text[]) AS x(t)
         LEFT JOIN retrieval_chunks c ON c.user_id = $1 AND c.tsv @@ to_tsquery('simple', x.t || ':*')
        GROUP BY x.t`, [userId, terms]);
    const weights = terms.map((t) => {
      const row = df.rows.find((r) => r.t === t) || { df: 0, n: 0 };
      return Math.log(1 + (row.n - row.df + 0.5) / (row.df + 0.5));
    });
    const r = await pool.query(
      `SELECT * FROM (
         SELECT c.id AS chunk_id, c.document_id, c.content, d.source_type, d.source_id, d.title, d.link, d.metadata, d.indexed_at,
                (SELECT COALESCE(SUM(x.w), 0) FROM unnest($6::text[], $7::float8[]) AS x(t, w) WHERE c.tsv @@ to_tsquery('simple', x.t || ':*'))
                  + 0.25 * (SELECT COALESCE(SUM(x.w), 0) FROM unnest($6::text[], $7::float8[]) AS x(t, w) WHERE to_tsvector('simple', d.title) @@ to_tsquery('simple', x.t || ':*'))
                  AS weight,
                (SELECT COUNT(*) FROM unnest($6::text[]) AS x(t) WHERE c.tsv @@ to_tsquery('simple', x.t || ':*'))::int AS matched,
                ts_rank_cd(c.tsv, to_tsquery('simple', $2)) AS rank,
                COALESCE(($8::jsonb ->> d.source_type)::float8, 1) AS prior
           FROM retrieval_chunks c JOIN retrieval_documents d ON d.id = c.document_id
          WHERE c.user_id = $1 AND d.user_id = $1 AND d.quarantined = FALSE AND d.source_type = ANY($3::text[])
            AND NOT ((d.source_type || ':' || d.source_id) = ANY($4::text[]))
            AND c.tsv @@ to_tsquery('simple', $2)
       ) x
       ORDER BY weight * prior DESC, rank DESC, chunk_id LIMIT $5`, [userId, tsq, wanted, excludeKeys, CANDIDATES, terms, weights, JSON.stringify(TYPE_PRIOR)]);
    // Drop the weak tail: when the best passages hold several of the
    // question's words, one that shares only a single common word ("30",
    // "days") is noise. Kept: passages holding at least half as many of the
    // question's words as the best one.
    const most = r.rows.reduce((m, x) => Math.max(m, Number(x.matched) || 0), 0);
    lists.push({ name: 'words', rows: r.rows.filter((x) => Number(x.matched) >= Math.max(1, Math.ceil(most * WEAK_TAIL))) });
  }

  let note = base.note;
  if (embedder && embedQuery) {
    try {
      const { vectors } = await embeddings.embedAll(embedder, [q], { timeoutMs: 5000 });
      const r = await pool.query(
        `SELECT * FROM (
           SELECT c.id AS chunk_id, c.document_id, c.content, d.source_type, d.source_id, d.title, d.link, d.metadata, d.indexed_at,
                  retrieval_dot(c.embedding, $2::real[]) AS similarity
             FROM retrieval_chunks c JOIN retrieval_documents d ON d.id = c.document_id
            WHERE c.user_id = $1 AND d.user_id = $1 AND d.quarantined = FALSE AND c.embedding_model = $3 AND c.embedding IS NOT NULL
              AND d.source_type = ANY($4::text[]) AND NOT ((d.source_type || ':' || d.source_id) = ANY($5::text[]))
         ) x WHERE similarity >= $6 ORDER BY similarity DESC LIMIT $7`,
        [userId, vectors[0], embedder.model, wanted, excludeKeys, MIN_SIMILARITY, CANDIDATES]);
      lists.push({ name: 'meaning', rows: r.rows });
    } catch (err) {
      note = `Meaning search was unavailable for this question (${String(err.message).slice(0, 120)}), so these are word matches only.`;
    }
  }

  if (!lists.length) return { ...base, note: note || 'Ask with a name, number or a few words about what you need.' };
  // The same text twice (an agent asked the same thing again) shows once.
  const seenText = new Set();
  const unique = fuse(lists).filter((r) => {
    const key = `${r.source_type}:${String(r.content).split('\n').slice(1).join('\n')}`;
    if (seenText.has(key)) return false;
    seenText.add(key);
    return true;
  });
  const fused = diversify(unique, n);
  return {
    ...base,
    mode: lists.some((l) => l.name === 'meaning') ? 'hybrid' : 'keyword',
    note,
    results: fused.map((r) => ({
      sourceType: r.source_type,
      sourceLabel: TYPE_LABEL[r.source_type] || r.source_type,
      sourceId: r.source_id,
      title: r.title,
      link: r.link || null,
      snippet: snippetOf(r.content, terms),
      matchedBy: r.matchedBy,
      similarity: r.similarity != null ? Number(Number(r.similarity).toFixed(3)) : null,
      score: Number(r.score.toFixed(5)),
      indexedAt: r.indexed_at,
    })),
  };
}

module.exports = { searchRecords, queryTerms, snippetOf, fuse, diversify };
