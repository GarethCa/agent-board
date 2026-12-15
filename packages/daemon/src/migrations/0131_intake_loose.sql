-- backward-safe: it only adds a table, which an older daemon neither reads nor needs to write.
-- A flow board's loose steps: sources and steps placed on it but joined to nothing, in no flow. `graph` is an
-- IntakeGraph as JSON whose every line out names no step (''); `places` each one's place on the board, by id.
CREATE TABLE intake_loose (
  board_id TEXT PRIMARY KEY REFERENCES boards (id) ON DELETE CASCADE,
  graph TEXT NOT NULL,
  places TEXT NOT NULL DEFAULT '{}'
);
