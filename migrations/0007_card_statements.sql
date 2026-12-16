CREATE TABLE card_statements (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL CHECK(issuer IN ('woori','hyundai')),
  due_on TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount >= 0),
  detail_total INTEGER NOT NULL,
  detail_json TEXT NOT NULL,
  source_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision_pending INTEGER NOT NULL DEFAULT 0 CHECK(revision_pending IN (0, 1)),
  transaction_id TEXT UNIQUE REFERENCES ledger_transactions(id) ON DELETE SET NULL,
  UNIQUE(issuer, due_on),
  UNIQUE(issuer, source_id)
);
