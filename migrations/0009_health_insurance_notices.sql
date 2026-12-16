CREATE TABLE health_notice_imports (
  source_id TEXT PRIMARY KEY,
  link_hash TEXT UNIQUE,

  status TEXT NOT NULL CHECK(status IN ('claimed','downloaded','done','failed')),
  pdf BLOB,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE health_notices (
  billing_month TEXT PRIMARY KEY,
  due_on TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount >= 0),
  source_id TEXT NOT NULL UNIQUE REFERENCES health_notice_imports(source_id),
  transaction_id TEXT UNIQUE REFERENCES ledger_transactions(id) ON DELETE SET NULL
);
