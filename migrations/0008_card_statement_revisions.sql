CREATE TABLE card_statement_revisions (
  statement_id TEXT NOT NULL REFERENCES card_statements(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  source_id TEXT NOT NULL,
  due_on TEXT NOT NULL,
  amount INTEGER NOT NULL,
  detail_total INTEGER NOT NULL,
  detail_json TEXT NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0 CHECK(reviewed IN (0, 1)),
  PRIMARY KEY(statement_id, fingerprint)
);
CREATE UNIQUE INDEX card_statements_month
  ON card_statements(issuer, substr(due_on, 1, 7));
