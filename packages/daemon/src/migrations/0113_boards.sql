-- not backward-safe: an older daemon adds zones, agents, shells and items with no board, which the triggers here refuse.
-- Boards (boards.ts, ADR 0030): the level above zones. This install gets an id of its own, which owns its boards and is
-- the viewer its mutes are kept for. Every zone, agent, shell and item goes on one board, My board, made here; an item on
-- a ticket's board has none of its own, as it is on its tile's. board_id is required by triggers, not NOT NULL: SQLite
-- adds a NOT NULL column only with a constant default, which would put a row given no board on My board without a word.
-- The camera is copied to My board's own key, and the board opens on My board.

-- A ULID (Crockford base32: ten characters of the millisecond clock, sixteen random), a new one each time it is read.
CREATE TEMP VIEW new_ulid AS
WITH RECURSIVE
  now (ms) AS (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  digits (i, s) AS (
    SELECT 0, ''
    UNION ALL
    SELECT i + 1, s || substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
      ((CASE WHEN i < 10 THEN (SELECT ms FROM now) >> (5 * (9 - i)) ELSE random() END) & 31) + 1, 1)
    FROM digits WHERE i < 26
  )
SELECT s AS ulid FROM digits WHERE i = 26;

CREATE TABLE install (
  only INTEGER PRIMARY KEY CHECK (only = 1),
  id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO install (only, id) SELECT 1, 'ins_' || ulid FROM new_ulid;

CREATE TABLE boards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT NOT NULL,
  default_repo TEXT,
  default_folder TEXT,
  position REAL NOT NULL,
  paused_at TEXT,
  created_at TEXT NOT NULL,
  last_opened_at TEXT,
  owner TEXT NOT NULL
);

-- Each viewer's own settings for a board; no row is the defaults.
CREATE TABLE board_prefs (
  board_id TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
  viewer TEXT NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  PRIMARY KEY (board_id, viewer)
);

INSERT INTO boards (id, name, color, position, created_at, last_opened_at, owner)
SELECT 'brd_' || ulid, 'My board', '#4c6ef5', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), (SELECT id FROM install)
FROM new_ulid;

DROP VIEW new_ulid;

ALTER TABLE zones ADD COLUMN board_id TEXT REFERENCES boards (id);
ALTER TABLE agents ADD COLUMN board_id TEXT REFERENCES boards (id);
ALTER TABLE shells ADD COLUMN board_id TEXT REFERENCES boards (id);
ALTER TABLE board_items ADD COLUMN board_id TEXT REFERENCES boards (id);

UPDATE zones SET board_id = (SELECT id FROM boards);
UPDATE agents SET board_id = (SELECT id FROM boards);
UPDATE shells SET board_id = (SELECT id FROM boards);
UPDATE board_items SET board_id = (SELECT id FROM boards) WHERE ticket IS NULL;

CREATE INDEX zones_board ON zones (board_id);
CREATE INDEX agents_board ON agents (board_id);
CREATE INDEX shells_board ON shells (board_id);
CREATE INDEX board_items_board ON board_items (board_id);

CREATE TRIGGER zones_need_board_on_insert BEFORE INSERT ON zones WHEN NEW.board_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'zones.board_id is required');
END;
CREATE TRIGGER zones_need_board_on_update BEFORE UPDATE OF board_id ON zones WHEN NEW.board_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'zones.board_id is required');
END;

-- A tile in a zone is on its zone's board (a zone that isn't there is the foreign key's to refuse). A zone moving board
-- updates itself first, then its tiles.
CREATE TRIGGER agents_need_board_on_insert BEFORE INSERT ON agents
BEGIN
  SELECT RAISE(ABORT, 'agents.board_id is required') WHERE NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'agents.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;
CREATE TRIGGER agents_need_board_on_update BEFORE UPDATE OF board_id, zone_id ON agents
BEGIN
  SELECT RAISE(ABORT, 'agents.board_id is required') WHERE NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'agents.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;

CREATE TRIGGER shells_need_board_on_insert BEFORE INSERT ON shells
BEGIN
  SELECT RAISE(ABORT, 'shells.board_id is required') WHERE NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'shells.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;
CREATE TRIGGER shells_need_board_on_update BEFORE UPDATE OF board_id, zone_id ON shells
BEGIN
  SELECT RAISE(ABORT, 'shells.board_id is required') WHERE NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'shells.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;

-- An item on a ticket's board is on its tile's board, and has none of its own; every other item has one.
CREATE TRIGGER board_items_need_board_on_insert BEFORE INSERT ON board_items
BEGIN
  SELECT RAISE(ABORT, 'board_items.board_id is required') WHERE NEW.ticket IS NULL AND NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'board_items.board_id is set only off a ticket board') WHERE NEW.ticket IS NOT NULL AND NEW.board_id IS NOT NULL;
  SELECT RAISE(ABORT, 'board_items.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;
CREATE TRIGGER board_items_need_board_on_update BEFORE UPDATE OF board_id, ticket, zone_id ON board_items
BEGIN
  SELECT RAISE(ABORT, 'board_items.board_id is required') WHERE NEW.ticket IS NULL AND NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'board_items.board_id is set only off a ticket board') WHERE NEW.ticket IS NOT NULL AND NEW.board_id IS NOT NULL;
  SELECT RAISE(ABORT, 'board_items.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;

INSERT INTO view_state (key, value) SELECT 'camera:' || (SELECT id FROM boards), value FROM view_state WHERE key = 'viewport';
INSERT INTO view_state (key, value) SELECT 'lastBoard', json_quote(id) FROM boards;
