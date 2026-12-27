-- backward-safe: it only deletes rows that name an agent no longer there, which an older daemon shows nowhere.
-- An agent keeps a `crew` record of each agent it started. Until now a record stayed after the agent it names was
-- removed for good, so one that starts many carried them all in every update. From here on a record goes with its
-- agent; this clears those left before. A deleted agent that Undo can bring back still has its row, and its record.
DELETE FROM agent_records
WHERE kind = 'crew' AND NOT EXISTS (SELECT 1 FROM agents WHERE agents.session_id = agent_records.key);
