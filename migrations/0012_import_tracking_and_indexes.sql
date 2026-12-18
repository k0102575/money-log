-- Account detail and matching an existing withdrawal by amount and date.
CREATE INDEX ledger_transactions_account_date ON ledger_transactions(account_id, occurred_on);
CREATE INDEX ledger_transactions_destination_date ON ledger_transactions(destination_id, occurred_on) WHERE destination_id IS NOT NULL;
CREATE INDEX ledger_expense_amount_date ON ledger_transactions(amount_krw, occurred_on) WHERE kind='expense';
CREATE INDEX investment_products_account ON investment_products(account_id);
CREATE INDEX health_notice_imports_status ON health_notice_imports(status);

-- Record fully processed card messages, including identical reissued statements.
CREATE TABLE card_statement_imports (source_id TEXT PRIMARY KEY);
INSERT INTO card_statement_imports (source_id)
SELECT source_id FROM card_statements UNION SELECT source_id FROM card_statement_revisions;
