-- backward-safe: agents.effort keeps its name and values, and an older daemon hands `ultra` to Codex as it reads it.
-- Some Codex models take `ultra`, a reasoning effort above `max`. SQLite can't change a CHECK in place, so the column
-- is made again with `ultra` allowed.
ALTER TABLE agents ADD COLUMN effort_next TEXT CHECK (effort_next IN ('low', 'medium', 'high', 'xhigh', 'max', 'ultra'));
UPDATE agents SET effort_next = effort;
ALTER TABLE agents DROP COLUMN effort;
ALTER TABLE agents RENAME COLUMN effort_next TO effort;
