-- 098: invoice facts carry the receivables contract's verdict per row, so the
-- analytics cube's "outstanding" equals the contract's gross open amount:
-- a duplicate copy, a credit note and a row with an unrecognised status get
-- their own status group and open_amount 0 instead of being counted as open.
ALTER TABLE fact_invoices DROP CONSTRAINT IF EXISTS fact_invoices_status_group_check;
ALTER TABLE fact_invoices ADD CONSTRAINT fact_invoices_status_group_check
  CHECK (status_group IN ('open', 'paid', 'cancelled', 'duplicate', 'credit', 'unrecognized', 'incomplete'));
