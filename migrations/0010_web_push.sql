CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  auth_version TEXT NOT NULL,
  last_test_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE push_deliveries (
  endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('withdrawal','recurring')),
  target_id TEXT NOT NULL,
  due_on TEXT NOT NULL,
  PRIMARY KEY (endpoint, kind, target_id, due_on)
);

ALTER TABLE health_notices ADD COLUMN withdrawal_on TEXT;
