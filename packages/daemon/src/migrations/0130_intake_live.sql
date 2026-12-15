-- backward-safe: it only adds a column and two indexes, which an older daemon neither reads nor needs to write.
-- What a flow board's live state reads.
-- When a polled source's reads began to fail in a row (null while its last read went well), so a flow board can say
-- since when a failing source is stuck. A source failing as this comes in began no later than its last read.
ALTER TABLE intake_poll_cursors ADD COLUMN failing_since INTEGER;
UPDATE intake_poll_cursors SET failing_since = polled_at WHERE error IS NOT NULL;
-- The lines items took in the last hour, and the last few steps at a node.
CREATE INDEX intake_trail_at ON intake_trail (at);
CREATE INDEX intake_trail_node ON intake_trail (node_id, at);
