-- 106_switch_off_plan.sql — one more detail that can be written down about a
-- model: the steps to switch it off. Needs 105. Additive only.
-- To undo: put the CHECK of mi_claims back as in 105. Lines with
-- claim = 'switch_off' must go first.

ALTER TABLE mi_claims DROP CONSTRAINT IF EXISTS mi_claims_claim_check;
ALTER TABLE mi_claims ADD CONSTRAINT mi_claims_claim_check CHECK (claim IN ('contract', 'notice', 'fallback', 'agent', 'reasons', 'switch_off'));
