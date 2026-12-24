-- 084: a demo lender beside the real inventory.
--
-- A demo is a separate, made-up account that only its owner can open. While it
-- is open, that person's model inventory pages use the demo account, so demo
-- lines never enter the real record or its history chain. Leaving the demo
-- deletes the demo account and everything in it.

CREATE TABLE IF NOT EXISTS mi_demos (
  owner_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (owner_id <> tenant_id)
);

-- The demo account goes when the demo is left or its owner's account is deleted.
-- The address check means this can never delete a real account.
CREATE OR REPLACE FUNCTION mi_demo_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM users WHERE id = OLD.tenant_id AND email LIKE 'demo-%@demo.halvor.invalid';
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_mi_demos_gone ON mi_demos;
CREATE TRIGGER trg_mi_demos_gone AFTER DELETE ON mi_demos FOR EACH ROW EXECUTE FUNCTION mi_demo_gone();
