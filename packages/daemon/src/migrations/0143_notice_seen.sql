-- backward-safe: a new table only, which an older daemon never reads.
-- What notifications last knew of things that change while no daemon runs (ADR-0040), so each change is told of once: a
-- pull request's last state and whose it was, as JSON (`source` 'pull-request'), and each flow step whose items are stuck (`flow-step`).
CREATE TABLE notice_seen (
  source TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (source, key)
) WITHOUT ROWID;
