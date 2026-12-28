'use strict';
// lib/routes/modelInspector.js — reads the history behind "What an inspector
// will ask about" (domain/modelInventory/inspector.js). It only reads. `models`
// comes from loadModels, so the lists on each model are already there.

const { inspector } = require('../domain/modelInventory/inspector');

async function loadInspector(db, userId, models, twoPeople) {
  const rows = async (sql) => (await db.query(sql, [userId])).rows;
  const events = await rows(`SELECT kind, model_id, account_email, created_at, CASE WHEN kind IN ('imported', 'changed', 'suggestion') THEN jsonb_strip_nulls(jsonb_build_object('changes', detail->'changes')) ELSE detail END AS detail FROM mi_events
    WHERE user_id = $1 AND (kind IN ('scored', 'imported', 'finding_edited', 'finding_status', 'settings', 'validated', 'switch_test', 'deleted') OR (kind = 'team' AND detail->>'did' LIKE 'second person rule%') OR (kind = 'changed' AND detail->'changes' ? 'last_validated_on') OR (kind IN ('changed', 'suggestion', 'kind_check') AND detail->'changes'->'kind'->>1 = 'Rule') OR (kind = 'change' AND detail->>'step' = 'Made')) ORDER BY id`);
  const approvals = await rows(`SELECT model_id, step, to_status, done_by, still_open, account_email, created_at FROM mi_go_live WHERE user_id = $1 ORDER BY id`);
  const decisions = await rows(`SELECT model_id, action, calc_tier, tier_before, tier_after, reason, decided_by, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, account_email, created_at FROM mi_tier_decisions WHERE user_id = $1 ORDER BY id`);
  const withdrawals = await rows(`SELECT p.model_id, p.file_name, w.taken_by, w.reason, w.account_email, w.created_at FROM mi_proof_withdrawals w JOIN mi_proofs p ON p.id = w.proof_id AND p.user_id = w.user_id WHERE w.user_id = $1 ORDER BY w.id`);
  const tests = await rows(`SELECT model_id, id, result, stopped, nothing_calls, fallback_worked, tested_by, to_char(tested_on, 'YYYY-MM-DD') AS tested_on, created_at FROM mi_switch_tests WHERE user_id = $1 ORDER BY id`);
  const deep = await rows(`SELECT id, model_id, kind, label, state, result->>'headline' AS headline, run_by, account_email, created_at FROM mi_deep_tests WHERE user_id = $1 ORDER BY created_at`);
  const drills = await rows(`SELECT d.id, d.model_id, d.place, d.started_by, d.account_email AS started_account, d.created_at, s.done_by, s.account_email AS checked_account, s.result, (SELECT min(x.created_at) FROM mi_drill_steps x WHERE x.drill_id = d.id AND x.user_id = d.user_id AND x.kind = 'Stopped') AS stopped_at
    FROM mi_drills d JOIN mi_drill_steps s ON s.drill_id = d.id AND s.user_id = d.user_id AND s.kind = 'Finished' WHERE d.user_id = $1 ORDER BY d.created_at`);
  return inspector({ models, events, approvals, decisions, withdrawals, tests, drills, deep, twoPeople });
}

module.exports = { loadInspector };
