-- backward-safe: it adds a column and a table. An older daemon reads a stuck item as one it stopped in the middle of:
-- it walks it on from its router, and holds it for the user's OK if its destination is still gone.
-- An item whose destination is gone (its zone, its queue, its agent) is stuck: it stays running at the step that sent
-- it there, from `stuck_at`, and runs again only once its flow is saved. Its `reason` says why.
ALTER TABLE intake_items ADD COLUMN stuck_at INTEGER;

-- What an item's outcome made: a huddle's agent, a message to an agent, or a job on a queue, each by its session id
-- or job id, so a tile or a job links back to the flow and item that made it. Kept while the flow is.
CREATE TABLE intake_made (
  ref TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('huddle', 'message', 'job')),
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (ref, item_id)
);
CREATE INDEX intake_made_item ON intake_made (item_id);
