-- not backward-safe: it moves what waited out of waiting_messages, which an older daemon reads, into the outbox, which it never does.
-- The outbox: every message the board delivers to an agent, written before it is typed, so neither a daemon restart nor
-- a dropped connection loses it. Oldest first by id. A row is pending until its text is typed, typed until the agent's
-- turn is seen to start on it (or its transcript shows it taken up, after a restart), then delivered. A delivered row is
-- kept a day, so a sender that retries with the same key is answered, never sent twice.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Tells one delivery from another of the same words: carried in its sender mark, and given again by a caller that retries.
  key TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES agents (session_id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  -- The agent that sent it, told if it is never delivered; NULL for the user's own.
  from_session_id TEXT,
  -- For a notice the board types itself, that a message to another agent was not delivered: that agent.
  about_session_id TEXT,
  -- For such a notice: how many messages it says were not delivered.
  lost INTEGER,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'typed', 'delivered')),
  -- Where the agent's transcript stood as its text was typed: read from there to see whether its harness took it up.
  transcript_path TEXT,
  transcript_at INTEGER,
  at TEXT NOT NULL,
  typed_at TEXT,
  delivered_at TEXT
);
CREATE INDEX outbox_session_state ON outbox (session_id, state);
INSERT INTO outbox (key, session_id, text, from_session_id, about_session_id, lost, at)
SELECT 'w' || id, session_id, text, from_session_id, about_session_id, lost, at FROM waiting_messages ORDER BY id;
DELETE FROM waiting_messages;
