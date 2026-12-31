-- backward-safe: it only adds a column, which an older daemon never reads; an agent one starts has null here, and is read as below.
-- 1 when an agent's description is its issue's own text rather than what was typed for it, 0 when it is not.
-- Null for an agent an older daemon started: then it is the issue's when the agent has an issue. The agents already here
-- are settled now, while each still names the issue it started from.
ALTER TABLE agents ADD COLUMN issue_words INTEGER;
UPDATE agents SET issue_words = 1 WHERE issue_provider IS NOT NULL AND description <> '';
