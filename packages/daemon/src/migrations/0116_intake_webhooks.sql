-- backward-safe: it only adds tables, which an older daemon never reads.
-- A flow's webhook sources (intake-webhook.ts): each has an address of its own on the hook listener (`/in/<address>`),
-- its secret in the keychain under that address, what it refused by reason (never the refused body), and the last
-- payloads it took, as samples. A row outlives its flow until the daemon lets go of its secret in the keychain too, so
-- it has no foreign key to the flow; its counts and samples go with it.
CREATE TABLE intake_webhooks (
  address TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (flow_id, source_id)
);

CREATE TABLE intake_webhook_refusals (
  address TEXT NOT NULL REFERENCES intake_webhooks (address) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (address, reason)
);

-- A payload a source took, as it came (a stranger's JSON, kept as text and shown as data). The newest 20 are kept.
CREATE TABLE intake_webhook_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address TEXT NOT NULL REFERENCES intake_webhooks (address) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX intake_webhook_samples_address ON intake_webhook_samples (address, id);
