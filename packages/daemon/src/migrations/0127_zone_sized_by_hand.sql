-- backward-safe: it only adds a column, with a default, which an older daemon neither reads nor needs to write.
-- Whether the user gave a zone its size, dragging its edges: a zone on shelves or in clusters is otherwise fitted to
-- what its layout draws, and one saved bigger than that shrinks to it.
ALTER TABLE zones ADD COLUMN sized_by_hand INTEGER NOT NULL DEFAULT 0 CHECK (sized_by_hand IN (0, 1));
