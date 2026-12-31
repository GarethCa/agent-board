-- backward-safe: a new table only, which an older daemon never reads.
-- How many times each skill or command was sent from the board, for its list to put the most used first. Its name and a
-- count only: never the message, who it went to or when.
CREATE TABLE skill_uses (
  name TEXT PRIMARY KEY,
  count INTEGER NOT NULL
) WITHOUT ROWID;
