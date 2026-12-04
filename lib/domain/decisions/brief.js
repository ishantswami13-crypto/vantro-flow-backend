// FILE: lib/domain/decisions/brief.js
// The daily executive brief: one read that answers, for one tenant,
//
//   1. What changed since the reader last looked      (decision_events)
//   2. What exposure is open, per currency            (active decisions + receivables)
//   3. What needs a decision, with its evidence       (decisions)
//   4. What actions are prepared and waiting          (ai_actions, pending)
//   5. Whether earlier actions produced results       (decision_contracts.verification)
//
// Everything is read from records Starlane already keeps; nothing is computed
// by a model and nothing is written. Amounts are never added across
// currencies. Every query is scoped by the authenticated user id.
'use strict';

const DAY = 86400000;
const NEEDS_HUMAN = ['OPEN', 'NEEDS_INFORMATION', 'SELECTED', 'APPROVED'];
const UNDER_WATCH = ['SHADOWED', 'EXECUTED'];
const RESULT_STATUSES = ['ON_TRACK', 'OFF_TRACK', 'MET', 'NOT_MET', 'ABORTED', 'UNKNOWN'];

// Event types an executive cares about, in plain words. Anything else is
// counted under "other" so the brief never hides that something happened.
const CHANGE_LABELS = {
  DISCOVERED: { group: 'new', label: 'New decision raised' },
  REVISED: { group: 'revised', label: 'Facts changed, decision revised' },
  SUPERSEDED: { group: 'retired', label: 'Replaced by a newer decision' },
  RESOLVED_BY_REALITY: { group: 'retired', label: 'Resolved by what actually happened' },
  NOTICE_WITHDRAWN: { group: 'retired', label: 'Prepared update withdrawn, facts changed' },
  OPTION_SELECTED: { group: 'acted', label: 'Option chosen' },
  APPROVED: { group: 'acted', label: 'Approved' },
  REJECTED: { group: 'acted', label: 'Rejected' },
  SHADOW_RECORDED: { group: 'acted', label: 'Run in shadow mode (nothing sent)' },
  EXECUTION_STARTED: { group: 'acted', label: 'Run started' },
  EXECUTION_FAILED: { group: 'acted', label: 'Run failed' },
  EXECUTION_OVERTAKEN: { group: 'acted', label: 'Run stopped, facts changed during it' },
  CONTRACT_CHECKED: { group: 'outcome', label: 'Outcome checked against the forecast' },
  VERIFIED: { group: 'outcome', label: 'Outcome verified from the ledger' },
  SUPPLIER_DELAY_REPORTED: { group: 'new', label: 'Supplier delay reported' },
};

function clampSince(sinceRaw, nowMs) {
  const parsed = sinceRaw ? Date.parse(String(sinceRaw)) : NaN;
  if (!Number.isFinite(parsed)) return { sinceMs: nowMs - DAY, source: 'default' };
  return { sinceMs: Math.min(nowMs, Math.max(nowMs - 30 * DAY, parsed)), source: 'reader' };
}

function stakeOf(d) {
  const m = d.materiality || {};
  const v = m.expectedUncollected90 ?? m.workingCapitalTiedUp ?? m.revenueExposure ?? null;
  return v == null ? null : Number(v);
}

function addTo(map, cur, v) {
  if (!cur || v == null || !Number.isFinite(v)) return;
  map[cur] = Math.round(((map[cur] || 0) + v) * 100) / 100;
}

function len(x) {
  return Array.isArray(x) ? x.length : 0;
}

/**
 * @param {import('pg').Pool} pool
 * @param {string} userId  from the JWT, never from the request body
 * @param {{ since?: string, nowMs?: number, baseCurrency?: string, receivables?: object }} opts
 */
async function buildDailyBrief(pool, userId, { since, nowMs = Date.now(), baseCurrency = 'INR', receivables = null } = {}) {
  const { sinceMs, source } = clampSince(since, nowMs);
  const sinceIso = new Date(sinceMs).toISOString();
  const resultsFromIso = new Date(nowMs - 30 * DAY).toISOString();

  const [decisions, events, prepared, contracts] = await Promise.all([
    pool.query(
      `SELECT id, kind, title, status, currency, decision_deadline, decision_window, why_now, materiality,
              confidence, recommendation, evidence, unknowns, attention_score, updated_at
         FROM decisions
        WHERE user_id = $1 AND status = ANY($2)
        ORDER BY attention_score DESC NULLS LAST, updated_at DESC
        LIMIT 200`,
      [userId, [...NEEDS_HUMAN, ...UNDER_WATCH]]
    ),
    pool.query(
      `SELECT e.event_type, e.decision_id, e.actor_type, e.created_at, d.title, d.status AS decision_status
         FROM decision_events e
         LEFT JOIN decisions d ON d.id = e.decision_id AND d.user_id = e.user_id
        WHERE e.user_id = $1 AND e.created_at > $2
        ORDER BY e.created_at DESC
        LIMIT 500`,
      [userId, sinceIso]
    ),
    pool.query(
      `SELECT a.id, a.title, a.action_type, a.decision_id, a.created_at, d.title AS decision_title, d.status AS decision_status
         FROM ai_actions a
         LEFT JOIN decisions d ON d.id = a.decision_id AND d.user_id = a.user_id
        WHERE a.user_id = $1 AND a.status = 'pending'
        ORDER BY a.created_at DESC
        LIMIT 50`,
      [userId]
    ),
    pool.query(
      `SELECT c.id, c.decision_id, c.mode, c.status, c.attribution, c.verification, c.last_checked_at, c.verified_at,
              d.title, d.currency, d.kind
         FROM decision_contracts c
         JOIN decisions d ON d.id = c.decision_id AND d.user_id = c.user_id
        WHERE c.user_id = $1 AND c.status <> 'DRAFT' AND c.status <> 'SUPERSEDED'
          AND COALESCE(c.last_checked_at, c.activated_at, c.created_at) > $2
        ORDER BY COALESCE(c.verified_at, c.last_checked_at, c.created_at) DESC
        LIMIT 50`,
      [userId, resultsFromIso]
    ),
  ]);

  // 1. What changed
  const counts = { new: 0, revised: 0, retired: 0, acted: 0, outcome: 0, other: 0 };
  const items = [];
  const seen = new Set();
  for (const e of events.rows) {
    const meta = CHANGE_LABELS[e.event_type];
    counts[meta ? meta.group : 'other'] += 1;
    if (!meta) continue;
    // One line per decision per kind of change, newest first.
    const key = `${e.decision_id}:${meta.group}`;
    if (seen.has(key) || items.length >= 10) continue;
    seen.add(key);
    items.push({ decisionId: e.decision_id, title: e.title || null, type: e.event_type, group: meta.group, label: meta.label, by: e.actor_type, at: e.created_at });
  }

  // 2 + 3. Exposure and attention
  const atStake = {};
  const attention = [];
  let underWatch = 0;
  for (const d of decisions.rows) {
    if (UNDER_WATCH.includes(d.status)) { underWatch += 1; continue; }
    const stake = stakeOf(d);
    addTo(atStake, d.currency || baseCurrency, stake);
    attention.push({
      id: d.id,
      kind: d.kind,
      title: d.title,
      status: d.status,
      currency: d.currency || baseCurrency,
      stake,
      deadline: d.decision_deadline || d.decision_window?.latestSafeAt || null,
      whyNow: d.why_now || null,
      recommendation: d.recommendation ? { key: d.recommendation.key, label: d.recommendation.label } : null,
      confidence: d.confidence ?? null,
      evidenceCount: len(d.evidence),
      unknownCount: len(d.unknowns),
    });
  }
  attention.sort((a, b) => {
    const da = a.deadline ? Date.parse(a.deadline) : Infinity;
    const db = b.deadline ? Date.parse(b.deadline) : Infinity;
    if (da !== db) return da - db;
    return (b.stake || 0) - (a.stake || 0);
  });

  // 4. Prepared actions
  const preparedItems = prepared.rows.slice(0, 5).map((a) => ({
    id: a.id,
    title: a.title,
    actionType: a.action_type,
    decisionId: a.decision_id,
    decisionTitle: a.decision_title || null,
    createdAt: a.created_at,
  }));

  // 5. Results of earlier actions
  const results = [];
  let awaitingFirstCheck = 0;
  for (const c of contracts.rows) {
    if (!RESULT_STATUSES.includes(c.status)) { awaitingFirstCheck += 1; continue; }
    const v = c.verification || {};
    results.push({
      decisionId: c.decision_id,
      title: c.title,
      mode: c.mode,
      status: c.status,
      reason: v.reason || null,
      attribution: c.attribution || null,
      attributionNote: v.attributionNote || null,
      checkedAt: c.verified_at || c.last_checked_at,
    });
  }

  const headlineParts = [];
  if (attention.length) headlineParts.push(`${attention.length} decision${attention.length === 1 ? '' : 's'} need${attention.length === 1 ? 's' : ''} you`);
  if (prepared.rows.length) headlineParts.push(`${prepared.rows.length} prepared action${prepared.rows.length === 1 ? '' : 's'} waiting for approval`);
  const changedTotal = counts.new + counts.revised + counts.retired + counts.acted + counts.outcome;
  if (changedTotal) headlineParts.push(`${changedTotal} change${changedTotal === 1 ? '' : 's'} since ${source === 'reader' ? 'your last look' : 'yesterday'}`);

  return {
    asOf: new Date(nowMs).toISOString(),
    since: sinceIso,
    sinceSource: source,
    headline: headlineParts.length ? headlineParts.join(', ') + '.' : 'Nothing needs you right now.',
    method: 'deterministic: read from decisions, decision events, prepared actions and outcome checks; no model',
    changed: { counts, items },
    exposure: {
      atStakeByCurrency: atStake,
      receivablesByCurrency: receivables?.totalsByCurrency || null,
    },
    attention: attention.slice(0, 8),
    attentionTotal: attention.length,
    prepared: { pending: prepared.rows.length, items: preparedItems },
    results: results.slice(0, 6),
    awaitingFirstCheck,
    underWatch,
  };
}

module.exports = { buildDailyBrief, clampSince, CHANGE_LABELS };
