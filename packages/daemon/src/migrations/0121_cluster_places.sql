-- backward-safe: it only adds a column, which an older daemon never reads.
-- What the user placed in a zone's clusters (`Zone.clusterPlaces`), as JSON: for each cluster style, the clusters kept
-- where they are, the tiles laid out by hand, and the tiles put in an order. Nothing placed until the user moves one.
ALTER TABLE zones ADD COLUMN cluster_places TEXT NOT NULL DEFAULT '{}';
