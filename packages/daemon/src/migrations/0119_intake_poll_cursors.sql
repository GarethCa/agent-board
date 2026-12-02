-- backward-safe: it only adds a table, which an older daemon never reads.
-- A flow's GitHub and Linear sources (intake-poll.ts): each source's cursor (JSON, a cursor per repo or team) is what
-- it has read up to, kept so a restart reads nothing twice, with how its last poll went and until when it waits.
-- `watch` is what the source watched at its last poll: a source whose config has changed since is polled at once.
CREATE TABLE intake_poll_cursors (
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  cursors TEXT NOT NULL,
  watch TEXT NOT NULL DEFAULT '',
  polled_at INTEGER,
  error TEXT,
  rate_limited INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  PRIMARY KEY (flow_id, source_id)
);
