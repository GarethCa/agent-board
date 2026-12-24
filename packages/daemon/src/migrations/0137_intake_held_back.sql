-- backward-safe: it only adds columns, which an older daemon neither reads nor needs to write.
-- The huddle step that held an item back, and by what: 'cap', 'usage', or 'cap,usage' once the user let it past one and
-- the other held it. Kept while it is held, and after the user lets it go on, until it ends or is held for another
-- reason, so that step alone lets it past those alone, a daemon restart between or not.
ALTER TABLE intake_items ADD COLUMN held_back_at TEXT;
ALTER TABLE intake_items ADD COLUMN held_back_by TEXT;
