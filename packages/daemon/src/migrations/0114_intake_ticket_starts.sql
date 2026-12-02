-- backward-safe: it only adds a column and an index, which an older daemon never reads.
-- When an intake item's ticket outcome began to start its ticket tile (intake-outcomes.ts). Its flow's hourly cap counts
-- these, not the items that ended routed: a start that overran its step, or failed after the tile was made, still counts.
ALTER TABLE intake_items ADD COLUMN ticket_started_at INTEGER;
CREATE INDEX intake_items_ticket_starts ON intake_items (flow_id, ticket_started_at);
