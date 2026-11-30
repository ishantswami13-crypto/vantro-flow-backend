'use strict';
// Retrieval over the company's own records (RAG). See migrations/096.
//
//   retrieve(pool, userId, query, opts)  refresh the index if stale, then
//                                        search. Never throws: on failure it
//                                        returns no results and says why, so a
//                                        caller (an agent run, Ask Starlane)
//                                        carries on without retrieved context.

const indexer = require('./indexer');
const search = require('./search');
const context = require('./context');
const sources = require('./sources');
const embeddings = require('./embeddings');

async function retrieve(pool, userId, query, { limit = 6, types = null, exclude = [], waitMs = 4000, log = console } = {}) {
  try {
    const fresh = await indexer.ensureFresh(pool, userId, { waitMs, log });
    if (fresh.unavailable) return { query, mode: 'unavailable', note: 'Record search is not set up on this database yet (migration 096).', results: [] };
    const out = await search.searchRecords(pool, userId, query, { limit, types, exclude });
    if (fresh.pending && !out.results.length) out.note = 'Starlane is still indexing your records; ask again in a moment.';
    return out;
  } catch (err) {
    if (err.code === '42P01') return { query, mode: 'unavailable', note: 'Record search is not set up on this database yet (migration 096).', results: [] };
    log.warn?.('[retrieval] search failed:', err.message);
    return { query, mode: 'unavailable', note: 'Record search failed for this request.', results: [] };
  }
}

module.exports = { ...indexer, ...search, ...context, ...sources, embeddings, retrieve };
