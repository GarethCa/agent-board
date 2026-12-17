-- not backward-safe: an older daemon's image sweep doesn't know the images on whiteboards, and would delete their files.
-- Whiteboards (ADR-0035): what is on each, and the history of its changes. `huddle` is the session id of the huddle chat
-- it is a tab of; its object on the board is a board item of kind `whiteboard`. `trimmed` is the last change whose
-- edits were let go, as the history is bounded. `made_by`, `changed_by` and `by` are each a WhiteboardWho as JSON. A change's `title`
-- is the one it gave the whiteboard, if it did.
CREATE TABLE whiteboards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  huddle TEXT,
  made_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  change INTEGER NOT NULL DEFAULT 0,
  trimmed INTEGER NOT NULL DEFAULT 0,
  unplaced_at TEXT
);
CREATE INDEX whiteboards_huddle ON whiteboards (huddle);

CREATE TABLE whiteboard_items (
  id TEXT PRIMARY KEY,
  whiteboard_id TEXT NOT NULL REFERENCES whiteboards (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  width REAL NOT NULL,
  height REAL NOT NULL,
  z REAL NOT NULL,
  rotation REAL NOT NULL,
  parent TEXT,
  data TEXT NOT NULL,
  made_by TEXT NOT NULL,
  made_at TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  changed INTEGER NOT NULL,
  mark TEXT
);
CREATE INDEX whiteboard_items_on ON whiteboard_items (whiteboard_id);
CREATE INDEX whiteboard_items_images ON whiteboard_items (kind) WHERE kind = 'image';

CREATE TABLE whiteboard_changes (
  whiteboard_id TEXT NOT NULL REFERENCES whiteboards (id) ON DELETE CASCADE,
  change INTEGER NOT NULL,
  by TEXT NOT NULL,
  at TEXT NOT NULL,
  title TEXT,
  added INTEGER NOT NULL,
  edited INTEGER NOT NULL,
  removed INTEGER NOT NULL,
  kept INTEGER NOT NULL,
  undoes INTEGER,
  undone_by INTEGER,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (whiteboard_id, change)
);

-- What each change did to each item: the fields it changed, before and after, as JSON by name (`x`, `data.text`). No
-- `before` is an item it added or put back; no `after` is one it removed, with all of it in `before`. The item '' is the
-- whiteboard itself, for its title.
CREATE TABLE whiteboard_edits (
  whiteboard_id TEXT NOT NULL,
  change INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  before TEXT,
  after TEXT,
  PRIMARY KEY (whiteboard_id, change, item_id),
  FOREIGN KEY (whiteboard_id, change) REFERENCES whiteboard_changes (whiteboard_id, change) ON DELETE CASCADE
);
CREATE INDEX whiteboard_edits_item ON whiteboard_edits (item_id, change);
CREATE INDEX whiteboard_edits_images ON whiteboard_edits (kind) WHERE kind = 'image';

-- A whiteboard has at most one object on the board. Put there, it has a place; its object gone, however it went, one that
-- is no huddle's tab has none, and its days are counted from then.
CREATE UNIQUE INDEX board_items_whiteboard ON board_items (json_extract(data, '$.whiteboardId')) WHERE kind = 'whiteboard';
CREATE TRIGGER whiteboards_put_on_board AFTER INSERT ON board_items WHEN NEW.kind = 'whiteboard' BEGIN
  UPDATE whiteboards SET unplaced_at = NULL WHERE id = json_extract(NEW.data, '$.whiteboardId');
END;
CREATE TRIGGER whiteboards_off_board AFTER DELETE ON board_items WHEN OLD.kind = 'whiteboard' BEGIN
  UPDATE whiteboards SET unplaced_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = json_extract(OLD.data, '$.whiteboardId') AND huddle IS NULL;
END;
