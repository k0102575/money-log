-- A live check already includes this much of the day's net movement.
-- NULL keeps the original cutoff rules for historical observations.
ALTER TABLE account_observations ADD COLUMN included_day_net TEXT;

-- Reject stale balance previews even when a transaction changes during a save.
CREATE TABLE ledger_revision (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL
);
INSERT INTO ledger_revision VALUES(1, 0);
CREATE TRIGGER ledger_revision_insert AFTER INSERT ON ledger_transactions
BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER ledger_revision_edit AFTER UPDATE ON ledger_transactions
BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER ledger_revision_delete AFTER DELETE ON ledger_transactions
BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
