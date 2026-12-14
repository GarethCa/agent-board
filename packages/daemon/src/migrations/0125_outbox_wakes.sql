-- backward-safe: it only adds columns, with defaults, which an older daemon neither reads nor needs to write.
-- What each outbox row is, for the log and the tile ("A message", "Hand-off from impl"), and whether it wakes a paused
-- agent: one that does is typed as the agent's first prompt as it is woken, after a restart too.
ALTER TABLE outbox ADD COLUMN what TEXT;
ALTER TABLE outbox ADD COLUMN wakes INTEGER NOT NULL DEFAULT 0 CHECK (wakes IN (0, 1));
