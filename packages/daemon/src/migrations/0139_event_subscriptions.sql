-- backward-safe: new tables only, which an older daemon never reads.
-- Event subscriptions (ADR-0039): the board events each agent asked to be woken for, and the events that fired for it.
-- An event is written as it fires, once per subscriber (`key`), and kept until the message that tells it is in the
-- outbox (`posted`); `batch` is the one message it goes in, set before it is posted, so a restart between the two posts
-- the same message, never a second. `event_facts` is what each subscriber last knew of a thing whose change is news (a
-- pull request green or not), so a change while the daemon was down is news as it starts, and is told once.
CREATE TABLE event_subscriptions (
  session_id TEXT NOT NULL REFERENCES agents (session_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (session_id, kind)
) WITHOUT ROWID;

CREATE TABLE board_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES agents (session_id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  kind TEXT NOT NULL,
  line TEXT NOT NULL,
  at TEXT NOT NULL,
  batch TEXT,
  posted INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, key)
);
CREATE INDEX board_events_unposted ON board_events (session_id) WHERE posted = 0;

CREATE TABLE event_facts (
  session_id TEXT NOT NULL REFERENCES agents (session_id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (session_id, subject)
) WITHOUT ROWID;
